/** State shared between steps, the engine and the screens. */
import type { BackupState } from "../config/backup-state.ts";
import { syncGenerated } from "../generators/sync.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import type { ScanItem } from "../services/scan.ts";
import { log } from "../ui/page.ts";
import type { Status, StepId } from "./types.ts";

/** Result of the last check of every step. */
export const status = new Map<StepId, Status>();
/** Network checks that were skipped (`korektup --status` without --full). */
export const notChecked = new Set<StepId>();
/** Cached results of network checks. */
export const netCache = new Map<StepId, Status>();
/** DEV mode: steps that were "run" in this simulation. */
export const sim = new Set<StepId>();
/** Last scan result. */
export const scan: { items: ScanItem[] } = { items: [] };
/** Last backup result (from the state file). */
export const backup: { state: BackupState | null } = { state: null };

export const satisfied = (s?: Status) => s?.state === "done" || s?.state === "warn";

/** Brings backup.sh / cron up to date after a change and says so. */
export async function regenerate(reason: string) {
  const changed = await syncGenerated();
  if (changed.includes("script")) log.ok(`${t("steps.common.scriptUpdated")} ${c.gray(`(${reason})`)}`);
  if (changed.includes("cron")) log.ok(`${t("steps.common.cronUpdated")} ${c.gray(`(${reason})`)}`);
  if (changed.includes("ssh")) log.ok(`${t("steps.common.sshUpdated")} ${c.gray(`(${reason})`)}`);
}

/**
 * Answers the setup wizard collected up front. Steps use them instead of asking, so the run after
 * the questions needs no input. Only kept in memory, cleared when the wizard ends.
 */
export const preset: { boxPassword?: string; repoPassword?: string } = {};
export const clearPreset = () => { delete preset.boxPassword; delete preset.repoPassword; };
