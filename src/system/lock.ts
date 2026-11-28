/**
 * Setup lock: a flock on /run/korektup-setup.lock through korektup's own open fd, so it is held
 * until korektup exits (even kill -9), without a PID file race. Without flock(1): PID file only.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, constants, ftruncateSync, openSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { readSafe } from "../lib/fsutil.ts";
import { onExit } from "../ui/screen.ts";

/** true if a process with this PID exists (EPERM: it exists, but belongs to someone else). */
export const pidAlive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

let lockFd: number | null = null;
let holdsPidLock = false;

const pidInFile = () => { const pid = parseInt(readSafe(P.setupLock), 10); return Number.isInteger(pid) && pid > 0 ? pid : 0; };

function pidHolder(): number | null {
  const pid = pidInFile();
  return pid && pid !== process.pid && pidAlive(pid) ? pid : null;
}

export function setupLockHolder(): number | null {
  if (DEV || process.platform !== "linux") return null;
  if (lockFd !== null || holdsPidLock) return null;
  const r = spawnSync("flock", ["-n", P.setupLock, "true"], { timeout: 5000 });
  if (r.error || r.status === null) return pidHolder(); // no flock(1)
  return r.status === 0 ? null : pidInFile();
}

export function acquireSetupLock(): number | null {
  if (DEV || process.platform !== "linux") return null;
  let fd: number;
  try { fd = openSync(P.setupLock, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600); }
  catch { return null; } // /run not writable → continue without a lock
  const r = spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", fd], timeout: 5000 });
  if (r.error || r.status === null) { closeSync(fd); return acquirePidLock(); }
  if (r.status !== 0) { closeSync(fd); return pidInFile(); }
  try { ftruncateSync(fd, 0); writeSync(fd, String(process.pid), 0); } catch { /* the PID is only informative */ }
  lockFd = fd;
  return null;
}

function acquirePidLock(): number | null {
  const holder = pidHolder();
  if (holder) return holder;
  try {
    try { unlinkSync(P.setupLock); } catch { /* did not exist */ }
    writeFileSync(P.setupLock, String(process.pid), { mode: 0o600, flag: "wx" });
    holdsPidLock = true;
  } catch { /* continue without a lock */ }
  return null;
}

onExit(() => releaseSetupLock());

export function releaseSetupLock() {
  if (lockFd !== null) {
    // Empty the PID first, then closing the file releases the kernel lock. The file itself stays:
    // deleting a flock file would let two processes lock two different files.
    try { ftruncateSync(lockFd, 0); } catch { /* ignore */ }
    try { closeSync(lockFd); } catch { /* ignore */ }
    lockFd = null;
  }
  if (holdsPidLock) {
    holdsPidLock = false;
    try { unlinkSync(P.setupLock); } catch { /* ignore */ }
  }
}

// Updates and restores hold backup.sh's lock (/run/korektup.lock) and write their PID to
// /run/korektup.updating, so a backup waits for them and they wait for a backup.

let updateFd: number | null = null;

export type Maintenance = "update" | "restore";

export function updateRunning(): boolean {
  const pid = parseInt(readSafe(P.updating), 10);
  return Number.isInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid);
}

function flockFd(fd: number, waitSec: number | null): Promise<boolean | null> {
  return new Promise((res) => {
    const args = waitSec === null ? ["-n", "3"] : ["-w", String(waitSec), "3"];
    const p = spawn("flock", args, { stdio: ["ignore", "ignore", "ignore", fd] });
    p.on("error", () => res(null)); // no flock(1)
    p.on("exit", (code) => res(code === 0));
  });
}

export async function acquireUpdateLock(o: { waitSec: number | null; onWait?: () => void; kind?: Maintenance }): Promise<boolean> {
  if (DEV || process.platform !== "linux" || updateFd !== null) return true;
  let fd: number;
  try { fd = openSync(P.backupLock, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600); }
  catch { return true; } // /run not writable → nothing to coordinate with
  let got = await flockFd(fd, null);
  if (got === null) { closeSync(fd); return true; } // without flock(1) backup.sh cannot lock either
  if (!got) {
    o.onWait?.();
    got = await flockFd(fd, o.waitSec ?? 7 * 24 * 3600);
    if (!got) { closeSync(fd); return false; }
  }
  updateFd = fd;
  try { writeFileSync(P.updating, `${process.pid} ${o.kind ?? "update"}`, { mode: 0o600 }); } catch { /* informative */ }
  return true;
}

export function releaseUpdateLock() {
  if (updateFd === null) return;
  try { unlinkSync(P.updating); } catch { /* ignore */ }
  try { closeSync(updateFd); } catch { /* ignore */ }
  updateFd = null;
}

onExit(() => releaseUpdateLock());
process.on("exit", () => releaseUpdateLock());
