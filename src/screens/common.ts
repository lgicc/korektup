/** Status pieces shared by the menu, the summary and `--status`. */
import { statSync } from "node:fs";
import { P } from "../constants.ts";
import { repoPathLabel, scanLabel } from "../config/labels.ts";
import { cfg, S } from "../config/store.ts";
import { t, tn } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { fmtDuration, nextRun, relTime } from "../lib/format.ts";
import { repo } from "../services/restic.ts";
import { boxSpace } from "../services/ssh.ts";
import { STEPS } from "../steps/index.ts";
import { backup, satisfied, status } from "../steps/state.ts";
import type { Status, Step } from "../steps/types.ts";
import { mailSummary } from "./mail.ts";

export function icon(st?: Status, optional = false): string {
  switch (st?.state) {
    case "done": return c.green("✔");
    case "warn": return c.yellow("▲");
    case "error": return c.red("✘");
    case "ready": return optional ? c.gray("◇") : c.accent("◆");
    default: return c.gray("○");
  }
}

export const stateLabel = (s: Status["state"]) => t(`labels.state.${s}` as const);

/** true if a schedule is active but the last backup is more than 36 hours ago. */
/** Since when backups are scheduled (set by the cron step; older setups: the cron file's age). */
export function scheduledSince(): number | null {
  if (cfg.scheduledAt) return cfg.scheduledAt;
  try { return Math.floor(statSync(P.cron).mtimeMs / 1000); } catch { return null; }
}

export function backupOverdue(now = Date.now()): boolean {
  // "warn" (e.g. the cron file differs from the current settings) still means a schedule exists.
  if (!satisfied(status.get("cron"))) return false;
  const st = backup.state;
  if (st) return now / 1000 - st.end > 36 * 3600;
  // No backup ever ran although one is scheduled for more than a day and a half: just as bad.
  const since = scheduledSince();
  return !!since && now / 1000 - since > 36 * 3600;
}

/** Last backup, with an icon. */
function lastBackup(): string {
  const st = backup.state;
  if (st) {
    const when = relTime(st.end);
    const dur = fmtDuration(Math.max(0, st.end - st.start));
    if (backupOverdue()) return c.yellow(`▲ ${t("status.overdue", { when })}`);
    if (st.status === "ok") return `${c.green("✔")} ${t("status.lastOk", { when })} ${c.gray(`(${dur})`)}`;
    if (st.status === "warn") return c.yellow(`▲ ${t("status.lastWarn", { when })}`);
    return c.red(`✘ ${t("status.lastFail", { when })}${st.message ? ": " + st.message : ""}`);
  }
  if (backupOverdue()) return c.yellow(`▲ ${t("status.neverOverdue", { since: relTime(scheduledSince() ?? 0) })}`);
  if (repo.info?.lastTime) return `${c.green("✔")} ${t("status.lastSnapshot", { when: relTime(repo.info.lastTime) })}`;
  return c.gray(`○ ${t("status.never")}`);
}

const nextText = () => (satisfied(status.get("cron")) ? t("status.next", { when: nextRun(S().backupTime) }) : t("status.noSchedule"));

/** One line: last backup, snapshot count, next run, reports. */
export function statusLine(): string {
  const parts = [lastBackup()];
  if (repo.info) parts.push(c.gray(tn("status.snapshots", repo.info.count)));
  parts.push(c.gray(nextText()));
  if (cfg.mail && cfg.mail.mode !== "off") {
    parts.push(c.gray(t(cfg.mail.mode === "problems" ? "status.reportsProblems" : "status.reports", { to: cfg.mail.to[0]! })));
  }
  return parts.join(c.faint("  ·  "));
}

/** Storage Box: "☁ 184G of 1.0T used · 840G free (18 %)" – yellow from 80 %, red from 90 %. */
export function spaceRow(): string | null {
  const b = boxSpace();
  if (!b || !cfg.host) return null;
  const text = t("status.space", { used: b.used, size: b.size, avail: b.avail, percent: b.percent });
  const col = b.percent >= 90 ? c.red : b.percent >= 80 ? c.yellow : (x: string) => x;
  return `${col(b.percent >= 80 ? "▲" : c.accent("☁"))} ${col(text)}${c.gray(`  ·  ${relTime(b.at)}`)}`;
}

/** The status block of the menu and the summary: one fact per line. */
export function statusRows(): string[] {
  const rows = [lastBackup()];
  const snaps = repo.info ? tn("status.snapshots", repo.info.count) : "";
  rows.push(`${c.accent("◷")} ${nextText()}${c.gray(`  ·  ${scanLabel(S())}${snaps ? `  ·  ${snaps}` : ""}`)}`);
  if (cfg.host) {
    rows.push(`${c.accent("⇡")} ${tn("status.paths", (cfg.paths?.length ?? 0) + S().extraPaths.length)} ${c.gray(`→ ${cfg.user}@${cfg.host} · ${repoPathLabel(cfg.repoPath)}`)}`);
  }
  rows.push(`${c.accent("✉")} ${cfg.mail ? mailSummary() : c.gray(t("status.noMail"))}`);
  const space = spaceRow();
  if (space) rows.push(space);
  return rows;
}

/** Required steps that are not in order (after the setup: something broke or is outdated). */
export function problems(): { step: Step; st: Status }[] {
  return STEPS.filter((s) => !s.optional)
    .map((s) => ({ step: s, st: status.get(s.id) ?? { state: "locked" as const } }))
    .filter(({ st }) => st.state !== "done");
}
