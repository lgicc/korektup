/** Human-readable descriptions of settings (used in menus, mails and generated files). */
import { VERSION } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { clock, shiftTime } from "../lib/format.ts";
import type { Opt } from "../ui/widgets/choice.ts";
import { REPO_HOME, type MailCfg, type Settings } from "./schema.ts";
import { S } from "./store.ts";

/** The repository path for display: "." becomes "home directory". */
export const repoPathLabel = (p?: string) => (p === REPO_HOME ? t("labels.repoHome") : p ?? "");

export function scanLabel(s: Settings): string {
  if (s.scan === "off") return t("labels.scan.off");
  if (s.scan === "hourly") return t("labels.scan.hourly");
  return t("labels.scan.daily", { time: shiftTime(s.backupTime, -15) });
}

/** "7d / 4w / 6m / 1y" */
export const retentionLabel = (s: Settings) =>
  t("labels.retention", { d: s.keepDaily, w: s.keepWeekly, m: s.keepMonthly, y: s.keepYearly });

export const settingsSummary = (s = S()) =>
  t("labels.settingsSummary", { time: clock(s.backupTime), retention: retentionLabel(s), scan: scanLabel(s) });

/** "off" · "only v2.x" · "all new versions" */
export const autoUpdateLabel = (m: Settings["autoUpdate"]) =>
  m === "minor" ? t("labels.autoUpdate.minor", { major: VERSION.split(".")[0]! }) : t(`labels.autoUpdate.${m}` as const);

export const mailModeLabel =(m: MailCfg["mode"]) => t(`labels.mailMode.${m}` as const);

export const mailModeOptions = (): Opt<MailCfg["mode"]>[] => [
  { label: t("mail.modes.always"), value: "always", hint: t("mail.modes.alwaysHint") },
  { label: t("mail.modes.problems"), value: "problems", hint: t("mail.modes.problemsHint") },
  { label: t("mail.modes.off"), value: "off", hint: t("mail.modes.offHint") },
];
