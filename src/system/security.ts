import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { P } from "../constants.ts";

export function insecurePath(p: string): boolean {
  if (process.platform !== "linux") return false;
  let cur: string;
  try { cur = realpathSync(p); } catch { return false; }
  for (;;) {
    try {
      const st = statSync(cur);
      if (st.uid !== 0) return true;
      const sticky = st.isDirectory() && (st.mode & 0o1000) !== 0;
      if ((st.mode & 0o022) !== 0 && !sticky) return true;
    } catch { return true; }
    const parent = path.posix.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

export function exposed(p: string): boolean {
  if (process.platform !== "linux") return false;
  try { const st = lstatSync(p); return !st.isSymbolicLink() && (st.uid !== 0 || (st.mode & 0o077) !== 0); } catch { return false; }
}

export const SECRETS: [string, number][] = [
  [P.installDir, 0o700], [P.tmp, 0o700], [P.sshDir, 0o700], [P.sshKey, 0o600], [P.sshConfig, 0o600],
  [path.posix.dirname(P.passFile), 0o700], [P.passFile, 0o600], [P.config, 0o600], [P.smtp, 0o600],
  [P.script, 0o700], [P.envFile, 0o600], [P.state, 0o600], [P.notes, 0o600], [P.log, 0o600],
];

export function permProblems(): string[] {
  const bad = SECRETS.filter(([f]) => existsSync(f) && exposed(f)).map(([f]) => f);
  for (const f of [P.launcher, P.cron]) if (existsSync(f) && insecurePath(f)) bad.push(f);
  return bad;
}
