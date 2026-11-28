import type { BackupState } from "../config/backup-state.ts";
import { syncGenerated } from "../generators/sync.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import type { ScanItem } from "../services/scan.ts";
import { log } from "../ui/page.ts";
import type { Status, StepId } from "./types.ts";

export const status = new Map<StepId, Status>();
export const notChecked = new Set<StepId>();
export const netCache = new Map<StepId, Status>();
export const sim = new Set<StepId>();
export const scan: { items: ScanItem[] } = { items: [] };
export const backup: { state: BackupState | null } = { state: null };

export const satisfied = (s?: Status) => s?.state === "done" || s?.state === "warn";

export async function regenerate(reason: string) {
  const changed = await syncGenerated();
  if (changed.includes("script")) log.ok(`${t("steps.common.scriptUpdated")} ${c.gray(`(${reason})`)}`);
  if (changed.includes("cron")) log.ok(`${t("steps.common.cronUpdated")} ${c.gray(`(${reason})`)}`);
  if (changed.includes("ssh")) log.ok(`${t("steps.common.sshUpdated")} ${c.gray(`(${reason})`)}`);
}

/** Wizard answers, kept in memory only and cleared when the wizard ends. */
export const preset: { boxPassword?: string; repoPassword?: string } = {};
export const clearPreset = () => { delete preset.boxPassword; delete preset.repoPassword; };
