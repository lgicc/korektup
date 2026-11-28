/** Printed to the normal terminal after leaving the full-screen setup. */
import { DEV, P } from "../constants.ts";
import { settingsSummary } from "../config/labels.ts";
import { t, tn } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { pad, truncate } from "../lib/text.ts";
import { actions } from "../system/session.ts";
import { box, cols, out } from "../ui/screen.ts";
import { icon, problems, statusRows } from "./common.ts";

export function printSummary() {
  const w = cols();
  const lines = statusRows().map((r) => truncate(r, w - 8));
  const p0 = problems();
  if (p0.length) {
    const titleW = Math.max(...p0.map(({ step }) => step.title.length)) + 2;
    lines.push("", c.yellow(c.bold(`▲ ${tn("dashboard.attention", p0.length)}`)));
    for (const { step, st } of p0) lines.push(`${icon(st)} ${pad(step.title, titleW)}${c.gray(truncate(st.note ?? "", Math.max(10, w - titleW - 10)))}`);
  }
  lines.push("", `${c.accent("≡")} ${t("settings.title")}  ${c.gray(settingsSummary())}`);
  const p = (s = "") => out.write(s + "\n");
  p();
  p(box(lines, { title: c.bold(t(DEV ? "summary.titleDev" : "summary.title")), color: c.accent }));
  p();
  if (actions.length) {
    p(c.bold(` ${t(DEV ? "summary.sessionDev" : "summary.session")}`));
    for (const a of actions) p(`  ${c.green("+")} ${a}`);
  } else p(c.gray(`  ${t("summary.nothingChanged")}`));
  p();
  p(c.bold(` ${t("summary.commands")}`));
  const cmd = (l: string, v: string) => p(`  ${c.gray(pad(l, 22))} ${c.accent(v)}`);
  cmd(t("summary.cmd.menu"), "korektup");
  cmd(t("summary.cmd.setup"), "korektup setup");
  cmd(t("summary.cmd.status"), "korektup --status");
  cmd(t("summary.cmd.upgrade"), "korektup upgrade");
  cmd(t("summary.cmd.backup"), P.script);
  cmd(t("summary.cmd.snapshots"), `source ${P.envFile} && restic snapshots`);
  cmd(t("summary.cmd.restore"), `source ${P.envFile} && restic restore latest --target /tmp/restore`);
  cmd(t("summary.cmd.log"), `tail -f ${P.log}`);
  p();
}
