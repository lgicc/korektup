/**
 * The setup wizard: all questions first, a review, then everything runs without further input.
 *
 *   1 Storage Box   access + its password (used once for the key upload, never stored)
 *   2 Encryption    repository password: keep / generate / own
 *   3 Paths         what to back up
 *   4 Schedule      recommended settings or the settings form
 *   5 Test backup   run one right after the setup?
 *   → Review        change any section, start or cancel – nothing is changed before "start"
 *   → Run           all open steps in order; on an error: retry or stop
 *
 * Started automatically on the first `korektup` (after a language choice), again any time with `korektup setup` (answers are
 * prefilled from the current configuration). E-mail reports are optional and live in the settings.
 */
import { repoPathLabel, settingsSummary } from "../config/labels.ts";
import { DEFAULT_SETTINGS, REPO_HOME, type Settings } from "../config/schema.ts";
import { cfg, S } from "../config/store.ts";
import { DEV } from "../constants.ts";
import { locale, LOCALE_NAMES, LOCALES, setLocale, t, type Locale } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { clock, timeZone } from "../lib/format.ts";
import { pad, vis, wrap } from "../lib/text.ts";
import { repo } from "../services/restic.ts";
import { askCreds, saveCreds, type Creds } from "../steps/creds.ts";
import { execStep, needsWork, refresh, refreshAfter } from "../steps/engine.ts";
import { STEPS } from "../steps/index.ts";
import { askNewPassword, revealPassword, storedPassword } from "../steps/password.ts";
import { askPaths, countSelected, savePaths, type PathSelection } from "../steps/paths.ts";
import { offerTakeover } from "../steps/repo.ts";
import { clearPreset, preset, satisfied, scan, status } from "../steps/state.ts";
import type { StepId } from "../steps/types.ts";
import { CancelError, emit, log, logWidth, StepError, withPage } from "../ui/page.ts";
import { confirm, input, pressEnter, select } from "../ui/widgets/index.ts";
import { applySettings, currentSettings, editSettings } from "./settings.ts";

type RepoPassword = { kind: "keep" } | { kind: "new"; value: string; generated: boolean };

interface Answers {
  box: { creds: Creds; boxPassword: string };
  password: RepoPassword;
  paths: PathSelection;
  schedule: Settings;
  test: boolean;
}
type Section = keyof Answers;
const ORDER: Section[] = ["box", "password", "paths", "schedule", "test"];

/** "menu": the user wants to continue in the menu. */
export type WizardResult = "done" | "stopped" | "cancelled" | "menu";

const BACK = Symbol("back");

const boxPasswordInput = () => input({
  message: t("wizard.box.password"), mask: true, allowEmpty: true, hint: t("wizard.box.passwordHint"),
});

const sameSettings = (a: Settings, b: Settings) =>
  JSON.stringify({ ...a, language: undefined }) === JSON.stringify({ ...b, language: undefined });

// ── The questions ────────────────────────────────────────────────────────────────────────────────

const ask: { [K in Section]: (prev: Partial<Answers>) => Promise<Answers[K]> } = {
  async box(prev) {
    const creds = await askCreds(prev.box?.creds ?? cfg);
    const sameBox = cfg.host === creds.host && cfg.user === creds.user && cfg.port === creds.port;
    if (sameBox && status.get("upload")?.state === "done") {
      log.ok(t("wizard.box.keyWorks"));
      return { creds, boxPassword: "" };
    }
    log.info(t("wizard.box.passwordIntro"));
    return { creds, boxPassword: await boxPasswordInput() };
  },

  async password() {
    if (storedPassword()) {
      for (;;) {
        const choice = await select(t("wizard.password.question"), [
          { label: t("wizard.password.keep"), value: "keep", hint: t("wizard.password.keepHint") },
          { label: t("steps.password.show"), value: "show", hint: t("steps.password.showHint") },
          { label: t("steps.password.setNew"), value: "new", hint: t("steps.password.setNewHint") },
        ]);
        if (choice === "keep") return { kind: "keep" };
        if (choice === "show") { await revealPassword(storedPassword()); continue; }
        if (status.get("repo")?.state === "done") {
          log.info(t("steps.password.repoChange"));
          if (!(await confirm(t("steps.password.reallyChange"), true))) continue;
        }
        break;
      }
    }
    const pw = await askNewPassword();
    return { kind: "new", ...pw };
  },

  paths: (prev) => askPaths(prev.paths ?? cfg),

  async schedule(prev) {
    const cur = prev.schedule ?? currentSettings();
    const recommended = sameSettings(cur, { ...DEFAULT_SETTINGS, excludes: [...DEFAULT_SETTINGS.excludes] });
    const choice = await select(t("wizard.schedule.question"), [
      { label: recommended ? t("wizard.schedule.recommended") : t("wizard.schedule.keep"), value: "keep", hint: settingsSummary(cur) },
      { label: t("wizard.schedule.customize"), value: "custom", hint: t("wizard.schedule.customizeHint") },
    ]);
    if (choice === "keep") return cur;
    return (await editSettings(cur, { saveLabel: t("wizard.schedule.apply") })) ?? cur;
  },

  test: (prev) => confirm(t("wizard.test.question"), prev.test ?? !(repo.info?.count)),
};

/** One section on its own page. esc asks whether to leave (or, from the review, goes back). */
async function section<K extends Section>(k: K, prev: Partial<Answers>, fromReview: boolean): Promise<Answers[K] | typeof BACK> {
  const n = ORDER.indexOf(k) + 1;
  return withPage(t("wizard.progress", { n, total: ORDER.length, section: t(`wizard.sections.${k}` as const) }), async () => {
    if (n === 1 && !fromReview && cfg.host) emit(` ${c.gray(t("wizard.rerun"))}\n`);
    for (;;) {
      try { return await ask[k](prev); }
      catch (e) {
        if (e instanceof StepError) {
          log.err(e.message);
          for (const h of e.hints) log.sub(c.gray(h));
          continue;
        }
        if (!(e instanceof CancelError)) throw e;
        if (fromReview) return BACK;
        if (await reallyCancel()) return BACK;
      }
    }
  });
}

// ── Welcome and review ───────────────────────────────────────────────────────────────────────────

/** "Really cancel?" – esc on the question itself also cancels. */
async function reallyCancel(): Promise<boolean> {
  try { return await confirm(t("wizard.cancelQuestion"), false); } catch { return true; }
}

/** Language choice (first run) and the initial check. false = the user cancelled. */
async function welcome(firstRun: boolean): Promise<boolean> {
  return withPage(t("wizard.title"), async () => {
    if (firstRun) {
      const idx = Math.max(0, LOCALES.indexOf(locale()));
      for (;;) {
        try {
          setLocale(await select<Locale>("Language · Sprache", LOCALES.map((x) => ({ label: LOCALE_NAMES[x], value: x })), idx));
          break;
        } catch (e) {
          if (!(e instanceof CancelError)) throw e;
          if (await reallyCancel()) return false;
        }
      }
    }
    await refresh({ invalidate: "all", scan: true });
    return true;
  });
}

function reviewLines(a: Answers): [string, string][] {
  const pw = a.password.kind === "keep" ? t("wizard.review.pwKeep")
    : a.password.generated ? t("wizard.review.pwGenerate") : t("wizard.review.pwOwn");
  const { creds, boxPassword } = a.box;
  return [
    [t("wizard.sections.box"), `${creds.user}@${creds.host}:${creds.port} · ${repoPathLabel(creds.repoPath)}`],
    [t("wizard.review.keyUpload"), boxPassword ? t("wizard.review.keyWithPassword") : status.get("upload")?.state === "done" ? t("wizard.review.keyWorks") : t("wizard.review.keyAsk")],
    [t("wizard.sections.password"), pw],
    [t("wizard.sections.paths"), t("wizard.review.pathsValue", { n: countSelected(a.paths), total: a.paths.known.length })],
    [t("wizard.sections.schedule"), settingsSummary(a.schedule)],
    [t("wizard.sections.test"), a.test ? t("wizard.review.testYes") : t("wizard.review.testNo")],
  ];
}

async function review(a: Answers): Promise<Section | "start" | "cancel"> {
  return withPage(t("wizard.sections.review"), async () => {
    emit(` ${c.gray(t("wizard.review.intro"))}\n`);
    const rows = reviewLines(a);
    const w = Math.max(...rows.map(([l]) => vis(l))) + 3;
    for (const [l, v] of rows) emit(`   ${c.gray(pad(l, w))}${v}`);
    emit("");
    try {
      return await select<Section | "start" | "cancel">(t("wizard.review.question"), [
        { label: t("wizard.review.start"), value: "start", hint: t("wizard.review.startHint") },
        ...ORDER.map((k) => ({ label: t("wizard.review.change", { section: t(`wizard.sections.${k}` as const) }), value: k })),
        { label: t("wizard.review.cancel"), value: "cancel", hint: t("wizard.review.cancelHint") },
      ]);
    } catch { return "cancel"; }
  });
}

// ── Running ──────────────────────────────────────────────────────────────────────────────────────

/** `quick`: back to the menu without "press enter" when every step went through. */
async function execute(a: Answers, fromMenu: boolean, quick = false): Promise<WizardResult> {
  return withPage(t("wizard.sections.run"), async () => {
    await saveCreds(a.box.creds);
    await savePaths(a.paths);
    await applySettings(a.schedule);
    preset.boxPassword = a.box.boxPassword || undefined;
    preset.repoPassword = a.password.kind === "new" ? a.password.value : undefined;
    // Steps that must run even though their check says "done".
    const force = new Set<StepId>(a.password.kind === "new" ? ["password"] : []);
    if (a.test) force.add("test");
    let stopped = false;
    try {
      await refresh({ invalidate: "all" });
      for (const s of STEPS) {
        const st = status.get(s.id);
        if (s.id === "test" && !a.test) continue;
        if (!force.has(s.id) && !needsWork(s)) {
          if (satisfied(st) && !s.optional) emit(` ${c.green("✔")} ${s.title}${st?.note ? c.gray(`  ${st.note}`) : ""}`);
          continue;
        }
        if (st?.state === "locked") continue;
        for (;;) {
          const ok = await execStep(s, true);
          await refreshAfter(s);
          if (ok) break;
          emit("");
          const next = await select(t("wizard.run.failed", { step: s.title }), [
            { label: t("wizard.run.retry"), value: "retry" },
            { label: t("wizard.run.stop"), value: "stop", hint: t("wizard.run.stopHint") },
          ]).catch(() => "stop" as const);
          if (next === "stop") { stopped = true; break; }
          if (s.id === "upload" && a.box.boxPassword) preset.boxPassword = (await boxPasswordInput().catch(() => "")) || undefined;
        }
        if (stopped) break;
      }
      // New server, existing backups (the repository step did not need to run): continue them?
      if (!stopped && status.get("repo")?.state === "done") {
        try { await offerTakeover(); } catch (e) { if (!(e instanceof CancelError)) throw e; }
      }
      // A generated password is shown once it has really been written.
      if (a.password.kind === "new" && a.password.generated) {
        const written = DEV ? status.get("password")?.state === "done" : storedPassword() === a.password.value;
        if (written) { emit(""); await revealPassword(a.password.value); }
      }
    } finally {
      clearPreset();
    }
    emit("");
    if (stopped) log.warn(t("wizard.run.stopped"));
    else {
      emit(` ${c.accent("✻")} ${c.bold(t("wizard.done.title"))} ${t("wizard.done.text", { time: clock(S().backupTime), tz: timeZone() })}`);
      for (const l of wrap(t("wizard.done.mail"), logWidth())) emit(`   ${c.gray(l)}`);
      for (const l of wrap(t("wizard.done.excludes"), logWidth())) emit(`   ${c.gray(l)}`);
      for (const l of wrap(t("wizard.done.recovery"), logWidth())) emit(`   ${c.yellow(l)}`);
    }
    emit("");
    const result = stopped ? "stopped" : "done";
    if (quick && !stopped) return result;
    if (fromMenu) { await pressEnter(t("common.backToMenu")); return result; }
    const next = await select<"exit" | "menu">(t("wizard.next.question"), [
      { label: t("wizard.next.exit"), value: "exit", hint: stopped ? t("wizard.run.stopHint") : t("wizard.next.exitHint") },
      { label: t("wizard.next.menu"), value: "menu", hint: t("wizard.next.menuHint") },
    ], stopped ? 1 : 0).catch(() => "exit" as const);
    return next === "menu" ? "menu" : result;
  });
}

/**
 * DEV: answers for every section with example data (the placeholders of the questions, the paths
 * found by the scan, the current settings, no test backup). Nothing is written in DEV,
 * the run afterwards only simulates – but the menu then looks like a finished setup.
 */
function exampleAnswers(): Answers {
  const found = scan.items.map((i) => i.path);
  const paths = found.length ? found : ["/data/coolify/source", "/data/coolify/databases", "/data/coolify/applications"];
  return {
    box: { creds: { host: "u123456-sub1.your-storagebox.de", user: "u123456-sub1", port: 23, repoPath: REPO_HOME }, boxPassword: "dev-password" },
    password: { kind: "new", value: "dev-password", generated: false },
    paths: { paths, excluded: [], known: paths },
    schedule: currentSettings(),
    test: false,
  };
}

/**
 * Runs the whole wizard. `firstRun` starts with the language choice; `fromMenu` returns to the
 * menu at the end instead of asking whether to finish or open it.
 */
export async function wizard(o: { firstRun: boolean; fromMenu: boolean; example?: boolean }): Promise<WizardResult> {
  // DEV only ("skip tutorial"): no questions, no review – every step runs with example data.
  if (DEV && o.example) return execute(exampleAnswers(), o.fromMenu, true);
  if (!(await welcome(o.firstRun))) return "cancelled";
  const a: Partial<Answers> = {};
  for (const k of ORDER) {
    const r = await section(k, a, false);
    if (r === BACK) return "cancelled";
    (a as Record<Section, unknown>)[k] = r;
  }
  for (;;) {
    const choice = await review(a as Answers);
    if (choice === "cancel") return "cancelled";
    if (choice === "start") return execute(a as Answers, o.fromMenu);
    const r = await section(choice, a, true);
    if (r !== BACK) (a as Record<Section, unknown>)[choice] = r;
  }
}
