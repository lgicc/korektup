/**
 * `korektup --status` – plain-text status, e.g. for monitoring. Exit code 1 if the last backup
 * failed or is overdue (also: none ever ran although one is scheduled for more than 36 h).
 *
 * Fast by default (fit for a monitoring loop): only local checks, version lookups cached for 12 h.
 * `--status --full` also logs in to the Storage Box, opens the repository and scans for new folders.
 */
import { ARGS, DEV, HOSTNAME, VERSION } from "../constants.ts";
import { autoUpdateLabel, settingsSummary } from "../config/labels.ts";
import { S } from "../config/store.ts";
import { upgradeTime } from "../generators/cron.ts";
import { t } from "../i18n/index.ts";
import { nextRun } from "../lib/format.ts";
import { pad, strip } from "../lib/text.ts";
import { autoUpdateAllowed, cmpVer } from "../lib/version.ts";
import { backupOverdue, spaceRow, stateLabel, statusLine } from "../screens/common.ts";
import { refreshBoxSpace } from "../services/ssh.ts";
import { latestSelf } from "../services/self.ts";
import { refresh } from "../steps/engine.ts";
import { STEPS } from "../steps/index.ts";
import { backup, notChecked, satisfied, status } from "../steps/state.ts";
import { LATEST_MAX_AGE } from "../system/net.ts";

export async function statusCommand(): Promise<number> {
  const full = ARGS.includes("--full");
  await refresh({ invalidate: "all", scan: full, offline: !full });
  const titleW = Math.max(...STEPS.map((s) => s.title.length)) + 2;
  const labelW = Math.max(t("status.notCheckedLabel").length, ...(["done", "ready", "warn", "error", "locked"] as const).map((s) => stateLabel(s).length)) + 3;
  console.log(`korektup v${VERSION} – ${HOSTNAME}${DEV ? " (DEV)" : ""}\n`);
  for (const s of STEPS) {
    const st = status.get(s.id)!;
    const label = notChecked.has(s.id) ? t("status.notCheckedLabel") : stateLabel(st.state);
    console.log(`  ${pad(`[${label}]`, labelW)} ${pad(s.title, titleW)}${st.note ?? ""}`);
  }
  console.log(`\n  ${strip(statusLine())}`);
  // Not an error (exit code stays 0), but worth saying plainly: there is no backup yet.
  if (!backup.state && !backupOverdue()) {
    const cron = satisfied(status.get("cron"));
    console.log(`  ▲ ${t(cron ? "status.noBackupYetNext" : "status.noBackupYet", { when: nextRun(S().backupTime) })}`);
  }
  if (full) await refreshBoxSpace();
  const space = spaceRow();
  if (space) console.log(`  ${strip(space)}`);
  console.log(`  ${t("status.settings", { summary: settingsSummary() })}`);
  const latest = await latestSelf(full ? 0 : LATEST_MAX_AGE);
  const s = S();
  console.log(`  ${s.autoUpdate === "off" ? t("status.autoUpdateOff") : t("status.autoUpdate", { scope: autoUpdateLabel(s.autoUpdate), time: upgradeTime(s) })}`);
  if (latest && cmpVer(latest, VERSION) > 0) {
    const auto = autoUpdateAllowed(s.autoUpdate, VERSION, latest);
    console.log(`  ${t(auto ? "status.updateAvailableAuto" : "status.updateAvailable", { current: VERSION, latest })}`);
  }
  if (!full) console.log(`  ${t("status.fullHint")}`);
  console.log("");
  return backup.state?.status === "fail" || backupOverdue() ? 1 : 0;
}
