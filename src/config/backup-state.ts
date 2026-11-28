import { readdirSync, readlinkSync } from "node:fs";
import { P } from "../constants.ts";
import { readSafe } from "../lib/fsutil.ts";
import { clean } from "../lib/text.ts";
import { pidAlive } from "../system/lock.ts";
import { run } from "../system/process.ts";

export interface BackupState { status: "ok" | "warn" | "fail"; start: number; end: number; snapshot?: string; snapshots?: number; message?: string }

function parseKv(text: string): Record<string, string> {
  const kv: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) kv[line.slice(0, i)] = clean(line.slice(i + 1));
  }
  return kv;
}

export function parseState(text: string): BackupState | null {
  const kv = parseKv(text);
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
  const kv = parseKv(text);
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
    // restic prints the percentage only once it can estimate the time left: until then from the sizes
    if (p.percent === undefined && p.totalBytes) {
      const done = sizeBytes(p.bytes ?? "");
      const total = sizeBytes(p.totalBytes);
      if (done !== null && total) p.percent = Math.min(100, (done / total) * 100);
    }
  }
  if (kv.file) p.file = kv.file;
  return p;
}

function descendants(root: number, name: string): number[] {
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
  const found: number[] = [];
  const queue = [root];
  while (queue.length) {
    for (const k of kids.get(queue.pop()!) ?? []) {
      if (k.comm === name) found.push(k.pid);
      queue.push(k.pid);
    }
  }
  return found;
}

function socketInodes(pids: number[]): Set<string> {
  const res = new Set<string>();
  for (const pid of pids) {
    let fds: string[] = [];
    try { fds = readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (m) res.add(m[1]!);
      } catch { /* closed meanwhile */ }
    }
  }
  return res;
}

/** Sum of bytes_acked over the TCP sockets with these inodes in `ss -tieH` output, null if none matched. */
export function ackedBytes(ssOutput: string, inodes: Set<string>): number | null {
  let mine = false;
  let sum: number | null = null;
  for (const line of ssOutput.split("\n")) {
    if (!/^\s/.test(line)) { mine = inodes.has(/\bino:(\d+)/.exec(line)?.[1] ?? ""); continue; }
    const m = mine ? /\bbytes_acked:(\d+)/.exec(line) : null;
    if (m) sum = (sum ?? 0) + Number(m[1]);
  }
  return sum;
}

/**
 * restic only reports what it has read. The ssh process it starts for sftp carries the upload, so
 * the bytes its TCP connection got acknowledged are what reached the Storage Box. Sampled in the
 * background every 2 s at most; `ss -p` is avoided, it reads the fds of every process.
 */
const sampler = { pid: 0, ssh: [] as number[], at: 0, busy: false, value: undefined as Upload | undefined, samples: [] as { t: number; bytes: number }[] };

async function sampleUpload(pid: number): Promise<Upload | undefined> {
  if (!sampler.ssh.length || !sampler.ssh.every(pidAlive)) sampler.ssh = descendants(pid, "ssh");
  const inodes = socketInodes(sampler.ssh);
  if (!inodes.size) return undefined;
  const r = await run("ss", ["-tieH", "state", "established"], { timeout: 5000 });
  const bytes = r.code === 0 ? ackedBytes(r.out, inodes) : null;
  if (bytes === null) return undefined;
  const now = Date.now();
  sampler.samples = sampler.samples.filter((s) => s.bytes <= bytes && now - s.t <= 6000);
  sampler.samples.push({ t: now, bytes });
  const first = sampler.samples[0]!;
  const dt = (now - first.t) / 1000;
  return { bytes, rate: dt >= 1.5 ? (bytes - first.bytes) / dt : undefined };
}

function upload(pid: number): Upload | undefined {
  if (sampler.pid !== pid) Object.assign(sampler, { pid, ssh: [], at: 0, value: undefined, samples: [] });
  if (!sampler.busy && Date.now() - sampler.at >= 2000) {
    sampler.busy = true;
    sampleUpload(pid)
      .then((v) => { if (sampler.pid === pid) sampler.value = v; }, () => undefined)
      .finally(() => { sampler.busy = false; sampler.at = Date.now(); });
  }
  return sampler.value;
}

export function runningBackup(): BackupProgress | null {
  const p = parseProgress(readSafe(P.progress));
  if (!p || !pidAlive(p.pid)) return null;
  if (p.phase === "backup") p.upload = upload(p.pid);
  return p;
}
