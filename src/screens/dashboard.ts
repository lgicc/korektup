/**
 * The main menu after the setup: status at a glance, problems (if any) and the few things you do
 * later – back up now, settings (which also holds "run the setup wizard again"). The single setup
 * steps live in the wizard; they only show up here when one of them is no longer in order.
 *
 * Setup not finished yet (e.g. the first wizard was cancelled): "Continue setup" comes first, with
 * the progress, and only the steps that can be done right now are listed – steps that still wait
 * for another one are summed up in one line instead of being shown as entries that cannot be opened.
 */
import { DEV } from "../constants.ts";
import { readBackupState, runningBackup, type BackupProgress } from "../config/backup-state.ts";
import { scanLabel, settingsSummary } from "../config/labels.ts";
import { S } from "../config/store.ts";
import { t, tn } from "../i18n/index.ts";
import { c, plain, type Paint } from "../lib/colors.ts";
import { clock, timeZone } from "../lib/format.ts";
import { joinLR, pad, strip, truncate, vis, wrap } from "../lib/text.ts";
import { STEPS, stepById } from "../steps/index.ts";
import { backup, satisfied, status } from "../steps/state.ts";
import { progressLines } from "../steps/test-backup.ts";
import type { Step } from "../steps/types.ts";
import { busy } from "../ui/page.ts";
import { appHeader, invalidate, popView, pushView, spinFrame, windowAround, type View } from "../ui/screen.ts";
import { icon, problems, stateLabel, statusRows } from "./common.ts";
import { mailSummary } from "./mail.ts";

type ActionKind = "setup" | "all" | "backup" | "restore" | "settings" | "devExample" | "quit";
type Action = { [K in ActionKind]: { kind: K } }[ActionKind];
export type Choice = { kind: "step"; step: Step } | Action | { kind: "refresh" } | { kind: "help" };

const ICONS: Record<ActionKind, string> = { setup: "▶", all: "▶", backup: "⇡", restore: "⇣", settings: "≡", devExample: "⚑", quit: "✕" };
const actionLabel = (k: ActionKind) => t(`dashboard.actions.${k}` as const);

type Entry = { kind: "step"; step: Step } | Action;

/** A backup running right now (cron or manual) – polled every second while the menu is open. */
let live: BackupProgress | null = null;

/** The setup was never completed: no backup schedule yet. */
const setupOpen = () => problems().length > 0 && !satisfied(status.get("cron"));
/** Open steps that can be done now, and those still waiting for another step. */
const doable = () => problems().filter(({ st }) => st.state !== "locked");
const waiting = () => problems().filter(({ st }) => st.state === "locked");

function entries(): Entry[] {
  const setup = setupOpen();
  const ready = doable();
  const list: Entry[] = [];
  if (setup) list.push({ kind: "setup" });
  list.push(...ready.map(({ step }) => ({ kind: "step" as const, step })));
  if (!setup && ready.length > 1) list.push({ kind: "all" });
  // Without a repository there is nothing to back up yet ("b" still explains why).
  if (!setup) list.push({ kind: "backup" });
  // Restoring needs a repository that opens.
  if (!setup && (DEV || satisfied(status.get("repo")))) list.push({ kind: "restore" });
  list.push({ kind: "settings" });
  // DEV only: "skip tutorial" runs every setup step with example data, so the menu looks set up (e.g. to try "Start backup").
  if (DEV) list.push({ kind: "devExample" });
  list.push({ kind: "quit" });
  return list;
}

/** "━━━━──────" */
function bar(done: number, total: number, w: number): string {
  const n = total ? Math.round((done / total) * w) : 0;
  return c.accent("━".repeat(n)) + c.faint("─".repeat(w - n));
}

function progress() {
  const total = STEPS.filter((s) => !s.optional).length;
  return { done: total - problems().length, total };
}

/** Detail lines for the highlighted entry (right pane, or one-line hint at the bottom). */
function detailLines(e: Entry, w: number): string[] {
  const L: string[] = [];
  const labelW = 10;
  const row = (label: string, text: string, paint: Paint = plain) =>
    wrap(text, w - labelW - 1).forEach((l, i) => L.push(`${c.gray(pad(i ? "" : label, labelW))} ${paint(l)}`));
  const para = (s: string) => { for (const l of wrap(s, w)) L.push(l); };
  if (e.kind === "step") {
    const s = e.step;
    const st = problems().find((x) => x.step === s)?.st ?? { state: "locked" as const };
    L.push(`${icon(st)} ${c.bold(s.title)}`, "");
    para(s.desc);
    L.push("");
    const paint = st.state === "error" ? c.red : st.state === "warn" ? c.yellow : plain;
    row(t("dashboard.detail.status"), stateLabel(st.state) + (st.note ? ` – ${st.note}` : ""), paint);
    s.touches().forEach((x, i) => row(i ? "" : t("dashboard.detail.changes"), x, c.gray));
    L.push("", st.state === "locked" ? c.gray(t("dashboard.detail.locked")) : `${c.accent("enter")}  ${t("dashboard.detail.fix")}`);
    return L;
  }
  L.push(`${c.accent(ICONS[e.kind])} ${c.bold(actionLabel(e.kind))}`, "");
  if (e.kind === "setup") {
    para(t("dashboard.setup.desc"));
    L.push("");
    const { done, total } = progress();
    row(t("dashboard.setup.progress"), `${bar(done, total, 12)}  ${t("dashboard.setup.count", { done, total })}`);
    L.push("");
    const next = doable()[0]?.step;
    for (const s of STEPS.filter((x) => !x.optional)) {
      const st = status.get(s.id) ?? { state: "locked" as const };
      const title = st.state === "locked" ? c.gray(s.title) : s.title;
      L.push(`${icon(st)} ${title}${s === next ? c.accent(`  ← ${t("dashboard.setup.nextMark")}`) : ""}`);
    }
    L.push("", `${c.accent("enter")}  ${t("dashboard.setup.enter")}`);
  } else if (e.kind === "all") {
    para(t("dashboard.all.desc"));
    L.push("");
    for (const { step, st } of problems()) L.push(`${icon(st)} ${step.title}`);
  } else if (e.kind === "backup") {
    if (live) {
      L.push(...progressLines(live, w), "", c.gray(t("dashboard.backup.watch")));
    } else para(t("dashboard.backup.desc"));
  } else if (e.kind === "restore") {
    para(t("dashboard.restore.desc"));
  } else if (e.kind === "devExample") {
    para(t("dashboard.devExample.desc"));
  } else if (e.kind === "settings") {
    const s = S();
    row(t("dashboard.settings.backup"), t("dashboard.settings.daily", { time: clock(s.backupTime), tz: timeZone() }));
    row(t("dashboard.settings.keep"), t("dashboard.settings.keepValue", { d: s.keepDaily, w: s.keepWeekly, m: s.keepMonthly, y: s.keepYearly }));
    row(t("dashboard.settings.scan"), `${scanLabel(s)} – ${s.autoInclude ? t("settings.newFolders.auto") : t("settings.newFolders.report")}`);
    row(t("dashboard.settings.exclude"), s.excludes.join(", ") || t("common.none"));
    row(t("dashboard.settings.check"), s.checkPercent ? t("settings.check.on", { percent: s.checkPercent }) : t("common.off"));
    row(t("dashboard.settings.mail"), mailSummary());
  } else {
    para(t("dashboard.quit.desc"));
  }
  return L;
}

const same = (a: Entry, b: Entry) => a.kind === b.kind && (a.kind !== "step" || (b.kind === "step" && a.step === b.step));

let cursor = 0;

export function renderDashboard(w: number, h: number): string[] {
  const list = entries();
  cursor = Math.max(0, Math.min(cursor, list.length - 1));
  const head = appHeader(w, null, h >= 30);
  const wide = w >= 110;
  const paneW = wide ? Math.min(80, Math.max(40, w - 3 - Math.min(84, Math.floor(w * 0.58)))) : 0;
  const leftW = wide ? w - paneW - 3 : w;

  const body: string[] = [];
  let focus = 0;
  const sp = busy.spinner;
  const statusHead = ` ${c.bold(t("dashboard.status"))}`;
  body.push(sp ? joinLR(statusHead, `${c.accent(spinFrame())} ${sp.label}${c.gray("…")} `, leftW) : statusHead);
  if (live) {
    body.push(`   ${c.accent("⇡")} ${c.bold(t("progress.running"))}`);
    for (const l of progressLines(live, leftW - 8)) body.push(`     ${l}`);
  }
  for (const r of statusRows()) body.push(`   ${truncate(r, leftW - 4)}`);
  body.push("");

  const p = problems();
  const ready = doable();
  const later = waiting();
  // Not set up yet (e.g. the first wizard was cancelled): how far it got, and what to do next.
  if (setupOpen()) {
    const { done, total } = progress();
    const title = ` ${c.yellow(c.bold(`▲ ${t("dashboard.incomplete")}`))}`;
    body.push(joinLR(title, `${bar(done, total, 12)}  ${c.gray(t("dashboard.setup.count", { done, total }))} `, leftW));
  } else if (p.length) body.push(` ${c.yellow(c.bold(`▲ ${tn("dashboard.attention", p.length)}`))}`);
  else body.push(` ${c.green("✔")} ${c.gray(t("dashboard.healthy"))}`);
  const titleW = Math.max(0, ...ready.map(({ step }) => vis(step.title))) + 2;
  const labelW = Math.max(...list.map((e) => (e.kind === "step" || e.kind === "setup" ? 0 : vis(actionLabel(e.kind)))));
  const lastStep = list.map((e) => e.kind).lastIndexOf("step");
  const firstRegular = list.findIndex((e) => e.kind === "backup" || e.kind === "settings");
  list.forEach((e, i) => {
    const on = cursor === i;
    const arrow = on ? c.accent("❯") : " ";
    if (e.kind === "setup") {
      if (on) focus = body.length;
      const label = actionLabel("setup");
      const next = ready[0] ? t("dashboard.setup.next", { step: ready[0].step.title }) : "";
      body.push(` ${arrow} ${c.accent(ICONS.setup)}  ${c.bold(on ? c.accent(label) : label)}   ${c.gray(truncate(next, Math.max(0, leftW - vis(label) - 10)))}`);
      body.push("");
      if (ready.length) body.push(`   ${c.gray(t("dashboard.setup.oneByOne"))}`);
      return;
    }
    if (e.kind === "step") {
      const st = ready.find((x) => x.step === e.step)!.st;
      const title = pad(e.step.title, titleW);
      const note = truncate(st.note ?? "", Math.max(0, leftW - titleW - 10));
      if (on) focus = body.length;
      body.push(` ${arrow} ${icon(st)}  ${on ? c.bold(c.accent(title)) : title}${st.state === "error" ? c.red(note) : st.state === "warn" ? c.yellow(note) : c.gray(note)}`);
      // Steps that wait for the ones above: one line, not a list of entries that cannot be opened.
      if (i === lastStep && later.length) {
        const names = later.map(({ step }) => step.short).join(", ");
        body.push(`   ${c.faint("↳")}  ${c.gray(truncate(t("dashboard.later", { steps: names }), Math.max(0, leftW - 8)))}`);
      }
      return;
    }
    // A blank line between the problems and the regular actions.
    if (i === firstRegular && i > 0) body.push("");
    if (on) focus = body.length;
    const hint = e.kind === "settings" ? settingsSummary()
      : e.kind === "backup" && live ? t("dashboard.backup.running", { percent: live.percent !== undefined ? ` ${live.percent.toFixed(0)} %` : "" })
      : "";
    const label = pad(actionLabel(e.kind), labelW + 2);
    const ic = e.kind === "devExample" ? c.yellow(ICONS[e.kind]) : on ? c.accent(ICONS[e.kind]) : c.gray(ICONS[e.kind]);
    const text = e.kind === "devExample" && !on ? c.yellow(label) : on ? c.bold(c.accent(label)) : label;
    body.push(` ${arrow} ${ic}  ${text}${c.gray(truncate(hint, Math.max(0, leftW - vis(label) - 8)))}`);
  });

  const bottom: string[] = [c.faint("─".repeat(w))];
  const current = list[cursor]!;
  if (!wide) bottom.push(" " + c.gray(truncate(strip(detailLines(current, 400)[2] ?? ""), w - 2)));
  const keys = w >= 104 ? t("dashboard.keys.long") : w >= 78 ? t("dashboard.keys.medium") : t("dashboard.keys.short");
  bottom.push(" " + c.gray(sp ? t("dashboard.wait") : keys));

  const avail = Math.max(1, h - head.length - 1 - bottom.length);
  const shown = windowAround(body, focus, avail);
  const bodyH = Math.max(shown.length, avail);
  const rowsOut: string[] = [""];
  if (wide) {
    const detail = detailLines(current, paneW - 1);
    for (let i = 0; i < bodyH - 1; i++) rowsOut.push(pad(truncate(shown[i] ?? "", leftW), leftW) + " " + c.faint("│") + " " + (detail[i] ?? ""));
  } else {
    for (let i = 0; i < bodyH - 1; i++) rowsOut.push(shown[i] ?? "");
  }
  return [...head, ...rowsOut, ...bottom].slice(0, h);
}

/** Shows the menu until the user picks something. */
export function dashboard(keepCursor = false): Promise<Choice> {
  const start = entries();
  if (!keepCursor) cursor = start[0]?.kind === "step" || start[0]?.kind === "setup" ? 0 : Math.max(0, start.findIndex((e) => e.kind === "backup"));
  live = runningBackup();
  // While the menu is open: follow a running backup; when it ends, show its result.
  const poll = setInterval(() => {
    const was = live;
    live = runningBackup();
    if (was && !live) backup.state = readBackupState();
    if (was || live) invalidate();
  }, 1000);
  return new Promise<Choice>((resolve) => {
    const finish = (ch: Choice) => { clearInterval(poll); popView(view); resolve(ch); };
    const pick = (e: Entry) => finish(e);
    const view: View = {
      render: renderDashboard,
      key(k) {
        if (busy.spinner) return;
        const list = entries();
        const total = list.length;
        if (k.name === "up" || k.name === "shift-tab") cursor = cursor > 0 ? cursor - 1 : total - 1;
        else if (k.name === "down" || k.name === "tab") cursor = cursor < total - 1 ? cursor + 1 : 0;
        else if (k.name === "home" || k.name === "pageup") cursor = 0;
        else if (k.name === "end" || k.name === "pagedown") cursor = total - 1;
        else if (k.name === "enter" || k.name === "space") pick(list[cursor]!);
        else if (k.name === "a" && list.some((e) => same(e, { kind: "all" }))) finish({ kind: "all" });
        else if (k.name === "b") finish({ kind: "backup" });
        else if (k.name === "s") finish({ kind: "settings" });
        else if (k.name === "r") finish({ kind: "refresh" });
        else if (k.name === "?" || k.name === "h") finish({ kind: "help" });
        else if (k.name === "q" || k.name === "escape") finish({ kind: "quit" });
      },
    };
    pushView(view);
  });
}

/** The step behind "back up now". */
export const backupStep = () => stepById("test");
