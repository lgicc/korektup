/** Settings form: schedule, retention, scan, excludes, own folders, containers to stop, hooks, integrity check, auto-update, language, e-mail reports. */
import { existsSync } from "node:fs";
import { DEV, P, VERSION } from "../constants.ts";
import { autoUpdateLabel, scanLabel, settingsSummary } from "../config/labels.ts";
import { DEFAULT_SETTINGS, isSafePath, RE_TIME, RE_URL, type Settings } from "../config/schema.ts";
import { cfg, S, saveConfig } from "../config/store.ts";
import { upgradeTime } from "../generators/cron.ts";
import { locale, LOCALE_NAMES, LOCALES, setLocale, t, tn, type Locale } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { clock, shiftTime, timeZone } from "../lib/format.ts";
import { clean, pad } from "../lib/text.ts";
import { containerChoices } from "../services/scan.ts";
import { regenerate } from "../steps/state.ts";
import { record } from "../system/session.ts";
import { ask, CancelError, log, StepError, task, withPage } from "../ui/page.ts";
import { checkboxWidget, confirm, editList, formWidget, input, pressEnter, type FormField } from "../ui/widgets/index.ts";
import { hooksMenu, hooksSummary } from "./hooks.ts";
import { mailMenu, mailSummary } from "./mail.ts";
import { showRecovery } from "./recovery.ts";
import { chooseVersion } from "./version.ts";

/** What the settings page can end with besides saving: the wizard, uninstall, or exit (another version was installed). */
export type SettingsExit = "wizard" | "uninstall" | "exit";

type KeepKey = "keepDaily" | "keepWeekly" | "keepMonthly" | "keepYearly";

/** The current settings as an editable copy (language filled in). */
export const currentSettings = (): Settings => copySettings({ ...S(), language: S().language ?? locale() });

/** A copy whose lists can be edited without touching the original. */
const copySettings = (s: Settings): Settings => ({ ...s, excludes: [...s.excludes], extraPaths: [...s.extraPaths], stopContainers: [...s.stopContainers] });

/** System folders that are no data (or the whole disk) – not allowed as an own folder. */
const NOT_DATA = /^\/(?:$|proc(?:\/|$)|sys(?:\/|$)|dev(?:\/|$)|run(?:\/|$)|tmp$)/;

/** An own folder: absolute, existing, not a system folder. Null if fine, else the reason. */
export function extraPathProblem(v: string, exists: (p: string) => boolean = existsSync): string | null {
  const p = v.length > 1 ? v.replace(/\/+$/, "") : v;
  if (!isSafePath(p) || NOT_DATA.test(p)) return t("settings.input.extraInvalid");
  if (!exists(p)) return t("settings.input.extraMissing");
  return null;
}

/** Which containers stop during the backup: all containers of the server, the chosen ones ticked. */
async function chooseStopContainers(current: string[]): Promise<string[]> {
  const found = await task(t("settings.stop.loading"), () => containerChoices(), { transient: true });
  const names = new Set(found.map((x) => x.name));
  const items = [
    ...found.map((x) => ({ label: x.name, value: x.name, hint: x.hint, badge: x.db ? "DB" : undefined, checked: current.includes(x.name), tree: x.tree })),
    // chosen earlier, but not found now (e.g. redeployed under a new name) – stays until unticked
    ...current.filter((n) => !names.has(n)).map((n) => ({ label: n, value: n, hint: t("settings.stop.notFound"), checked: true, tree: [t("settings.stop.missingGroup")] })),
  ];
  if (!items.length) { log.info(t("settings.stop.none")); return current; }
  log.info(c.gray(t("settings.stop.hint")));
  return ask(checkboxWidget(t("settings.stop.question"), items, { collapseDepth: 3 }));
}

const sameSettings = (a: Settings, b: Settings) => JSON.stringify(a) === JSON.stringify(b);

function preview(d: Settings, dirty: boolean): string[] {
  const total = d.keepDaily + d.keepWeekly + d.keepMonthly + d.keepYearly;
  const reach = d.keepYearly ? tn("settings.reach.years", d.keepYearly)
    : d.keepMonthly ? tn("settings.reach.months", d.keepMonthly)
    : d.keepWeekly ? tn("settings.reach.weeks", d.keepWeekly)
    : tn("settings.reach.days", d.keepDaily);
  const plan = d.scan === "off" ? t("settings.plan.backupOnly", { time: d.backupTime })
    : d.scan === "hourly" ? t("settings.plan.hourly", { time: d.backupTime })
    : t("settings.plan.daily", { scan: shiftTime(d.backupTime, -15), time: d.backupTime });
  const w = 14;
  return [
    c.faint("─".repeat(60)),
    ` ${c.gray(pad(t("settings.preview.schedule"), w))} ${plan} ${c.gray(`(${timeZone()})`)}`,
    ` ${c.gray(pad(t("settings.preview.retention"), w))} ${total ? t("settings.preview.retentionValue", { total, reach }) : c.red(t("settings.preview.retentionInvalid"))}`,
    ` ${c.gray(pad(t("settings.preview.newFolders"), w))} ${d.scan === "off" ? t("settings.preview.notSearched") : d.autoInclude ? t("settings.preview.added") : t("settings.preview.reported")}`,
    ` ${c.gray(pad(t("settings.preview.updates"), w))} ${d.autoUpdate === "off" ? t("settings.preview.updatesManual") : t("settings.preview.updatesAuto", { time: upgradeTime(d), scope: autoUpdateLabel(d.autoUpdate) })}`,
    dirty ? ` ${c.yellow(`● ${t("settings.preview.unsaved")}`)}` : ` ${c.gray(`○ ${t("settings.preview.noChanges")}`)}`,
  ];
}

/**
 * The settings form on the current page. Returns the edited settings, or null if discarded.
 * `full` adds the e-mail section (applied immediately – it is not part of the draft), the language
 * and – tucked away at the end – "run the setup wizard again", which returns "wizard".
 */
export function editSettings(initial: Settings, o: { saveLabel: string; full: true }): Promise<Settings | null | SettingsExit>;
export function editSettings(initial: Settings, o: { saveLabel: string; full?: false }): Promise<Settings | null>;
export async function editSettings(initial: Settings, o: { saveLabel: string; full?: boolean }): Promise<Settings | null | SettingsExit> {
  const draft: Settings = copySettings(initial);
  const st = { cursor: 0 };
  const isDirty = () => !sameSettings(draft, initial);
  const keep = (key: KeepKey, section?: string): FormField => ({
    id: key, label: t(`settings.keep.${key}` as const), section, edit: true,
    value: () => t("settings.keep.value", { n: draft[key] }),
    adjust: (d) => { draft[key] = Math.max(0, Math.min(999, draft[key] + d)); },
  });
  const SCANS: Settings["scan"][] = ["daily", "hourly", "off"];
  const CHECKS = [0, 1, 5, 10, 25];
  const UPDATES: Settings["autoUpdate"][] = ["off", "minor", "all"];
  const cycle = <T,>(arr: T[], cur: T, d: number) => arr[(Math.max(0, arr.indexOf(cur)) + d + arr.length) % arr.length]!;
  const fields: FormField[] = [
    { id: "time", label: t("settings.fields.time"), section: t("settings.sections.schedule"), edit: true, value: () => clock(draft.backupTime), adjust: (d) => { draft.backupTime = shiftTime(draft.backupTime, d * 15); } },
    { id: "scan", label: t("settings.fields.scan"), value: () => scanLabel(draft), adjust: (d) => { draft.scan = cycle(SCANS, draft.scan, d); } },
    { id: "auto", label: t("settings.fields.newFolders"), value: () => (draft.autoInclude ? t("settings.newFolders.auto") : t("settings.newFolders.report")), adjust: () => { draft.autoInclude = !draft.autoInclude; } },
    keep("keepDaily", t("settings.sections.retention")),
    keep("keepWeekly"),
    keep("keepMonthly"),
    keep("keepYearly"),
    { id: "ex", label: t("settings.fields.excludes"), section: t("settings.sections.content"), value: () => tn("settings.excludes.count", draft.excludes.length) },
    { id: "extra", label: t("settings.fields.extraPaths"), value: () => (draft.extraPaths.length ? tn("settings.extra.count", draft.extraPaths.length) : c.gray(t("settings.extra.none"))) },
    { id: "stop", label: t("settings.fields.stopContainers"), value: () => (draft.stopContainers.length ? tn("settings.stop.count", draft.stopContainers.length) : c.gray(t("settings.stop.off"))) },
    ...(o.full ? [{ id: "hooks", label: t("settings.fields.hooks"), value: hooksSummary }] : []),
    { id: "check", label: t("settings.fields.check"), value: () => (draft.checkPercent ? t("settings.check.on", { percent: draft.checkPercent }) : t("common.off")), adjust: (d) => { draft.checkPercent = cycle(CHECKS, CHECKS.includes(draft.checkPercent) ? draft.checkPercent : 5, d); } },
    { id: "update", label: t("settings.fields.autoUpdate"), section: t("settings.sections.updates"), value: () => autoUpdateLabel(draft.autoUpdate), adjust: (d) => { draft.autoUpdate = cycle(UPDATES, draft.autoUpdate, d); } },
    { id: "resticUpdate", label: t("settings.fields.resticUpdate"), value: () => (draft.resticAutoUpdate ? t("settings.resticUpdate.on") : t("common.off")), adjust: () => { draft.resticAutoUpdate = !draft.resticAutoUpdate; } },
    ...(o.full ? [
      { id: "version", label: t("settings.fields.version"), value: () => `v${VERSION} ${c.gray(t("settings.version.value"))}` },
      { id: "mail", label: t("settings.fields.mail"), section: t("settings.sections.mail"), value: mailSummary },
      { id: "monitor", label: t("settings.fields.monitor"), value: () => (draft.monitorUrl ? clean(draft.monitorUrl) : c.gray(t("common.off"))) },
      { id: "lang", label: t("settings.fields.language"), section: t("settings.sections.general"), value: () => LOCALE_NAMES[draft.language ?? locale()], adjust: (d: number) => { draft.language = cycle<Locale>(LOCALES, draft.language ?? locale(), d); } },
      { id: "recovery", label: t("settings.fields.recovery"), value: () => c.gray(t("settings.recovery.value")) },
      { id: "wizard", label: t("settings.fields.wizard"), value: () => c.gray(t("settings.wizard.value")), paint: c.gray },
      { id: "uninstall", label: t("settings.fields.uninstall"), value: () => c.gray(t("settings.uninstall.value")), paint: c.gray },
    ] : []),
    { id: "save", label: o.saveLabel, section: "", value: () => "", paint: c.green },
    { id: "reset", label: t("settings.actions.reset"), value: () => "" },
    { id: "discard", label: t("settings.actions.discard"), value: () => "", paint: c.gray },
  ];
  for (;;) {
    let action: string;
    try { action = await ask(formWidget(fields, st, () => preview(draft, isDirty()))); }
    catch (e) { if (e instanceof CancelError) action = "discard"; else throw e; }
    try {
      if (action === "time") {
        draft.backupTime = await input({ message: t("settings.input.time"), default: draft.backupTime, hint: t("settings.input.timeHint", { tz: timeZone() }), validate: (v) => (RE_TIME.test(v) ? null : t("validate.time")) });
      } else if (action === "keepDaily" || action === "keepWeekly" || action === "keepMonthly" || action === "keepYearly") {
        draft[action] = Number(await input({ message: fields.find((f) => f.id === action)!.label, default: String(draft[action]), validate: (v) => (/^\d{1,3}$/.test(v) ? null : t("validate.number999")) }));
      } else if (action === "ex") {
        draft.excludes = await editList({
          message: t("settings.input.excludes"), items: draft.excludes, addLabel: t("settings.input.excludesAdd"),
          placeholder: "*.log", hint: t("settings.input.excludesHint"),
          validate: (x) => (/[\x00-\x1f]/.test(x) || x !== clean(x) ? t("validate.noControlChars") : null),
        });
      } else if (action === "extra") {
        draft.extraPaths = (await editList({
          message: t("settings.input.extra"), items: draft.extraPaths, addLabel: t("settings.input.extraAdd"),
          placeholder: "/srv/data", hint: t("settings.input.extraHint"),
          validate: (x) => (DEV ? (isSafePath(x.replace(/\/+$/, "")) ? null : t("settings.input.extraInvalid")) : extraPathProblem(x)),
        })).map((x) => (x.length > 1 ? x.replace(/\/+$/, "") : x)).filter((x, i, a) => a.indexOf(x) === i);
      } else if (action === "stop") {
        draft.stopContainers = await chooseStopContainers(draft.stopContainers);
      } else if (action === "hooks") {
        await hooksMenu();
      } else if (action === "monitor") {
        const url = (await input({
          message: t("settings.input.monitor"), default: draft.monitorUrl, allowEmpty: true,
          placeholder: "https://hc-ping.com/…", hint: t("settings.input.monitorHint"),
          // empty keeps the current URL, "-" switches the heartbeat off
          validate: (v) => (v === "" || v === "-" || (v.length < 500 && RE_URL.test(v)) ? null : t("validate.url")),
        })).trim();
        if (url === "-") delete draft.monitorUrl;
        else if (url) draft.monitorUrl = url;
      } else if (action === "mail") {
        try { await mailMenu(); }
        catch (e) {
          if (!(e instanceof StepError)) throw e;
          log.err(e.message);
          for (const h of e.hints) log.sub(c.gray(h));
        }
      } else if (action === "recovery") {
        await showRecovery();
      } else if (action === "version") {
        if (isDirty() && !(await confirm(t("settings.wizard.confirmDiscard"), true))) continue;
        if (await chooseVersion()) return "exit";
      } else if (action === "reset") {
        Object.assign(draft, copySettings({ ...DEFAULT_SETTINGS, language: draft.language }));
      } else if (action === "uninstall") {
        if (isDirty() && !(await confirm(t("settings.wizard.confirmDiscard"), true))) continue;
        return "uninstall";
      } else if (action === "wizard") {
        if (isDirty() && !(await confirm(t("settings.wizard.confirmDiscard"), true))) continue;
        return "wizard";
      } else if (action === "discard") {
        if (isDirty() && !(await confirm(t("settings.confirmDiscard"), true))) continue;
        return null;
      } else if (action === "save") {
        if (!draft.keepDaily && !draft.keepWeekly && !draft.keepMonthly && !draft.keepYearly) { log.warn(t("settings.preview.retentionInvalid")); continue; }
        return draft;
      }
    } catch (e) { if (!(e instanceof CancelError)) throw e; }
  }
}

/** Stores settings, switches the language and brings backup.sh / cron up to date. */
export async function applySettings(next: Settings) {
  cfg.settings = copySettings(next);
  if (next.language && next.language !== locale()) setLocale(next.language);
  await saveConfig();
}

/** The settings page. Returns "wizard" / "uninstall" / "exit" if the user chose one of those. */
export async function settingsScreen(): Promise<SettingsExit | undefined> {
  let exit: SettingsExit | undefined;
  await withPage(t("settings.title"), async () => {
    const before = currentSettings();
    const next = await editSettings(before, { saveLabel: t("settings.actions.save"), full: true });
    if (next === "wizard" || next === "uninstall" || next === "exit") { exit = next; return; }
    if (!next || sameSettings(next, before)) return;
    await applySettings(next);
    log.ok(t("settings.saved", { summary: settingsSummary(next) }));
    record(t("settings.record", { summary: settingsSummary(next) }));
    await regenerate(t("settings.reason"));
    if (!DEV && !existsSync(P.script)) log.info(t("settings.appliedLater"));
    await pressEnter(t("common.backToMenu"));
  });
  return exit;
}
