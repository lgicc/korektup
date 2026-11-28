/** Result of the last backup run, written by backup.sh into /opt/korektup/state. */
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

// ── Live progress of a running backup (/run/korektup.progress) ──────────────────────────────────

/** "update"/"restore": the backup waits for a running update or restore to finish; "prepare": pre-backup script and stopping containers. */
export type BackupPhase = "update" | "restore" | "paths" | "prepare" | "backup" | "retention" | "check" | "finish";
const PHASES: BackupPhase[] = ["update", "restore", "paths", "prepare", "backup", "retention", "check", "finish"];

export interface BackupProgress {
  pid: number;
  /** epoch seconds */
  start: number;
  phase: BackupPhase;
  /** 0–100, only once restic knows the total size */
  percent?: number;
  /** "0:35" */
  eta?: string;
  files?: number;
  bytes?: string;
  totalFiles?: number;
  totalBytes?: string;
  errors?: number;
  /** A file restic is reading right now. */
  file?: string;
}

/**
 * restic's status line (text mode with RESTIC_PROGRESS_FPS), e.g.
 *   [0:02] 5 files, 1.234 MiB, 0 errors                                    (total not known yet)
 *   [1:05] 12.34%  10 files 1.200 MiB, total 100 files 10.000 MiB, 0 errors ETA 0:35
 */
const RE_STATUS = /^\[[\d:]+\]\s+(?:([\d.]+)%\s+)?(\d+) files,? ([\d.]+ [KMGTPE]?i?B)(?:, total (\d+) files ([\d.]+ [KMGTPE]?i?B))?, (\d+) errors?(?: ETA (\S+))?/;

/** "306.517 MiB" → bytes (restic's binary units), null if unreadable. */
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

/** The backup running right now (cron or manual), or null. A file left over after a crash is ignored. */
export function runningBackup(): BackupProgress | null {
  const p = parseProgress(readSafe(P.progress));
  return p && pidAlive(p.pid) ? p : null;
}
