import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { P } from "../constants.ts";
import { readSafe } from "../lib/fsutil.ts";
import { clean } from "../lib/text.ts";
import { pidAlive } from "../system/lock.ts";

export interface BackupState { status: "ok" | "warn" | "fail"; start: number; end: number; snapshot?: string; snapshots?: number; message?: string }

export function parseState(text: string): BackupState | null {
  const kv: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) kv[line.slice(0, i)] = clean(line.slice(i + 1));
  }
  const status = kv.status;
  const end = Number(kv.end);
  if ((status !== "ok" && status !== "warn" && status !== "fail") || !Number.isFinite(end) || end <= 0) return null;
  const n = Number(kv.snapshots);
  return {
    status, end, start: Number(kv.start) || end,
    snapshot: kv.snapshot || undefined,
    snapshots: kv.snapshots && Number.isFinite(n) ? n : undefined,
    message: kv.message || undefined,
  };
}

export const readBackupState = () => parseState(readSafe(P.state));

export type BackupPhase = "update" | "restore" | "paths" | "prepare" | "backup" | "retention" | "check" | "finish";
const PHASES: BackupPhase[] = ["update", "restore", "paths", "prepare", "backup", "retention", "check", "finish"];

export interface BackupProgress {
  pid: number;
  start: number;
  phase: BackupPhase;
  percent?: number;
  eta?: string;
  files?: number;
  bytes?: string;
  totalFiles?: number;
  totalBytes?: string;
  errors?: number;
  file?: string;
  upload?: Upload;
}

/** Bytes that reached the Storage Box, rate in bytes per second once there are enough samples. */
export interface Upload { bytes: number; rate?: number }

/**
 * restic's status line (text mode with RESTIC_PROGRESS_FPS), e.g.
 *   [0:02] 5 files, 1.234 MiB, 0 errors                                    (total not known yet)
 *   [1:05] 12.34%  10 files 1.200 MiB, total 100 files 10.000 MiB, 0 errors ETA 0:35
 */
const RE_STATUS = /^\[[\d:]+\]\s+(?:([\d.]+)%\s+)?(\d+) files,? ([\d.]+ [KMGTPE]?i?B)(?:, total (\d+) files ([\d.]+ [KMGTPE]?i?B))?, (\d+) errors?(?: ETA (\S+))?/;

function sizeBytes(s: string): number | null {
  const m = /^([\d.]+) ([KMGTPE]?)i?B$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 1024 ** " KMGTPE".indexOf(m[2] || " ");
}

export function parseProgress(text: string): BackupProgress | null {
  const kv: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) kv[line.slice(0, i)] = clean(line.slice(i + 1));
  }
  const pid = Number(kv.pid);
  const phase = kv.phase as BackupPhase;
  if (!Number.isInteger(pid) || pid <= 0 || !PHASES.includes(phase)) return null;
  const p: BackupProgress = { pid, phase, start: Number(kv.start) || 0 };
  const m = RE_STATUS.exec(kv.status ?? "");
  if (m) {
    if (m[1]) p.percent = Math.max(0, Math.min(100, Number(m[1])));
    p.files = Number(m[2]);
    p.bytes = m[3];
    if (m[4]) { p.totalFiles = Number(m[4]); p.totalBytes = m[5]; }
    p.errors = Number(m[6]);
    if (m[7]) p.eta = m[7];
    // restic only prints the percentage once it can estimate the remaining time – until then
    // compute it from the sizes, so the bar does not sit at 0 although the total is known.
    if (p.percent === undefined && p.totalBytes) {
      const done = sizeBytes(p.bytes ?? "");
      const total = sizeBytes(p.totalBytes);
      if (done !== null && total) p.percent = Math.min(100, (done / total) * 100);
    }
  }
  if (kv.file) p.file = kv.file;
  return p;
}

function descendants(root: number, name: string): Set<number> {
  const kids = new Map<number, { pid: number; comm: string }[]>();
  let dirs: string[] = [];
  try { dirs = readdirSync("/proc"); } catch { /* not Linux */ }
  for (const d of dirs) {
    if (!/^\d+$/.test(d)) continue;
    const m = /^\d+ \((.*)\) \S+ (\d+)/s.exec(readSafe(`/proc/${d}/stat`));
    if (!m) continue;
    const ppid = Number(m[2]);
    kids.set(ppid, [...(kids.get(ppid) ?? []), { pid: Number(d), comm: m[1]! }]);
  }
  const found = new Set<number>();
  const queue = [root];
  while (queue.length) {
    for (const k of kids.get(queue.pop()!) ?? []) {
      if (k.comm === name) found.add(k.pid);
      queue.push(k.pid);
    }
  }
  return found;
}

/** Sum of bytes_acked over the TCP sockets of `pids` in `ss -tinpH` output, null if none matched. */
export function ackedBytes(ssOutput: string, pids: Set<number>): number | null {
  let mine = false;
  let sum: number | null = null;
  for (const line of ssOutput.split("\n")) {
    if (!/^\s/.test(line)) { mine = [...line.matchAll(/pid=(\d+)/g)].some((m) => pids.has(Number(m[1]))); continue; }
    const m = mine ? /\bbytes_acked:(\d+)/.exec(line) : null;
    if (m) sum = (sum ?? 0) + Number(m[1]);
  }
  return sum;
}

let samples: { pid: number; t: number; bytes: number }[] = [];

/**
 * restic only reports what it has read, not what has reached the Storage Box. The ssh process it
 * starts for sftp carries the upload, so the bytes its TCP connection got acknowledged are the real amount.
 */
export function measureUpload(pid: number, now = Date.now()): Upload | undefined {
  const ssh = descendants(pid, "ssh");
  if (!ssh.size) return undefined;
  const r = spawnSync("ss", ["-tinpH", "state", "established"], { encoding: "utf8", timeout: 2000 });
  const bytes = r.status === 0 ? ackedBytes(r.stdout, ssh) : null;
  if (bytes === null) return undefined;
  samples = samples.filter((s) => s.pid === pid && s.bytes <= bytes && now - s.t <= 5000);
  samples.push({ pid, t: now, bytes });
  const first = samples[0]!;
  const dt = (now - first.t) / 1000;
  return { bytes, rate: dt >= 1.5 ? (bytes - first.bytes) / dt : undefined };
}

export function runningBackup(): BackupProgress | null {
  const p = parseProgress(readSafe(P.progress));
  if (!p || !pidAlive(p.pid)) return null;
  if (p.phase === "backup") p.upload = measureUpload(p.pid);
  return p;
}
