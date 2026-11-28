/**
 * All setup steps in the order they are shown and run.
 * To add a step: create a file with `defineStep({...})`, add its id to StepId in types.ts,
 * add `steps.<id>.title/short/desc` to the locales, and list it here.
 */
import { cron } from "./cron.ts";
import { creds } from "./creds.ts";
import { harden } from "./harden.ts";
import { password } from "./password.ts";
import { paths } from "./paths.ts";
import { repo } from "./repo.ts";
import { restic } from "./restic.ts";
import { script } from "./script.ts";
import { sshConfig } from "./ssh-config.ts";
import { sshKey } from "./ssh-key.ts";
import { testBackup } from "./test-backup.ts";
import type { Step, StepId } from "./types.ts";
import { upload } from "./upload.ts";

export const STEPS: Step[] = [harden, creds, sshKey, sshConfig, upload, restic, password, repo, paths, script, cron, testBackup];

export const stepById = (id: StepId) => STEPS.find((s) => s.id === id)!;

/** All steps that (also indirectly) depend on id. */
export function dependents(id: StepId): StepId[] {
  const res = new Set<StepId>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of STEPS) {
      if (!res.has(s.id) && s.deps.some((d) => d === id || res.has(d))) { res.add(s.id); grew = true; }
    }
  }
  return [...res];
}
