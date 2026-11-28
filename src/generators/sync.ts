/**
 * Keeps generated files in line with the config. Only touches files that korektup created itself
 * (recognised by MARKER) and that already exist – it never creates them on its own.
 */
import { existsSync } from "node:fs";
import { MARKER, P } from "../constants.ts";
import { cfg } from "../config/store.ts";
import { readSafe } from "../lib/fsutil.ts";
import { buildSshBlock, mergeSshConfig, ownSshBlock } from "../services/ssh.ts";
import { writeFileAct } from "../system/fs.ts";
import { generateScript } from "./backup-script.ts";
import { cronContent } from "./cron.ts";

export const ownScript = () => readSafe(P.script).includes(MARKER);
export const ownCron = () => readSafe(P.cron).includes(MARKER);

/** Rewrites backup.sh, the cron file and korektup's own SSH block if they are outdated. Returns what changed. */
export async function syncGenerated(o: { quiet?: boolean } = {}): Promise<("script" | "cron" | "ssh")[]> {
  const changed: ("script" | "cron" | "ssh")[] = [];
  if (cfg.paths?.length && existsSync(P.script) && ownScript() && readSafe(P.script) !== generateScript(cfg.paths)) {
    await writeFileAct(P.script, generateScript(cfg.paths), 0o700, { quiet: o.quiet });
    changed.push("script");
  }
  if (existsSync(P.cron) && ownCron() && readSafe(P.cron) !== cronContent()) {
    await writeFileAct(P.cron, cronContent(), 0o644, { quiet: o.quiet });
    changed.push("cron");
  }
  // Only the "Host storagebox" block korektup wrote (e.g. a newer keepalive setting) – the rest of
  // the SSH config stays as it is.
  const ssh = readSafe(P.sshConfig);
  if (cfg.host && cfg.user && cfg.port && ownSshBlock(ssh)) {
    const next = mergeSshConfig(ssh, buildSshBlock());
    if (next !== ssh) {
      await writeFileAct(P.sshConfig, next, 0o600, { quiet: o.quiet });
      changed.push("ssh");
    }
  }
  return changed;
}
