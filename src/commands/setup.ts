/**
 * The interactive, full-screen part of korektup.
 *
 *   korektup         first start: setup wizard · afterwards: the menu (status, single steps, settings)
 *   korektup setup   the setup wizard again, with the current answers prefilled
 */
import { existsSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { backupStep, dashboard, renderDashboard } from "../screens/dashboard.ts";
import { helpScreen } from "../screens/help.ts";
import { settingsScreen } from "../screens/settings.ts";
import { restoreScreen } from "../screens/restore.ts";
import { printSummary } from "../screens/summary.ts";
import { wizard } from "../screens/wizard.ts";
import { execStep, refresh, refreshAfter, runAll } from "../steps/engine.ts";
import { stepById } from "../steps/index.ts";
import { satisfied, status } from "../steps/state.ts";
import { runningBackup } from "../config/backup-state.ts";
import { boxSpace, refreshBoxSpace } from "../services/ssh.ts";
import { startContainers, stoppedContainers } from "../system/containers.ts";
import { acquireSetupLock, releaseSetupLock } from "../system/lock.ts";
import { emit, log, task, withPage } from "../ui/page.ts";
import { abortExit, invalidate, out, popView, pushView, TTY, uiReset, uiStart, uiStop, type View } from "../ui/screen.ts";
import { confirm, pressEnter } from "../ui/widgets/index.ts";
import { uninstallScreen } from "./uninstall.ts";
import { fatal } from "./util.ts";

/**
 * The setup was completed once: the cron file (the last required step) exists.
 * DEV writes nothing, so KOREKTUP_DEV_MENU=1 opens the menu directly for development.
 */
const isSetUp = () => existsSync(P.cron) || (DEV && process.env.KOREKTUP_DEV_MENU === "1");

function finish(): never {
  uiStop();
  releaseSetupLock();
  printSummary();
  process.exit(0);
}

/** After `uninstall`: there is nothing left to summarise. */
function finishUninstalled(): never {
  uiStop();
  releaseSetupLock();
  console.log(`\n  ${c.green("✔")} ${t("uninstall.done")}\n`);
  process.exit(0);
}

export async function interactiveCommand(o: { wizard: boolean; uninstall?: boolean }): Promise<never> {
  if (!TTY) fatal(t("cli.needsTerminal"), t("cli.needsTerminalHint"));
  const tc = out.columns || 0;
  const tr = out.rows || 0;
  if ((tc > 0 && tc < 60) || (tr > 0 && tr < 16)) fatal(t("cli.terminalTooSmall"));
  if (!DEV) {
    if (process.platform !== "linux") fatal(t("cli.linuxOnly"), t("cli.linuxOnlyHint"));
    if (process.getuid?.() !== 0) fatal(t("cli.needsRoot"), o.wizard ? "sudo korektup setup" : "sudo korektup");
    const holder = acquireSetupLock();
    if (holder !== null) fatal(t("cli.setupRunning", { pid: holder }), t("cli.setupRunningHint"));
  }

  process.on("exit", () => uiReset());
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => abortExit());

  uiStart();

  if (o.uninstall) {
    if (await uninstallScreen()) finishUninstalled();
    uiStop();
    releaseSetupLock();
    process.exit(1);
  }

  const firstRun = !isSetUp();
  if (o.wizard || firstRun) {
    const result = await wizard({ firstRun: firstRun && !o.wizard, fromMenu: false });
    if (result === "done" || result === "stopped") finish();
    // Cancelled (nothing was changed) or "continue in the menu": the menu lists what is still
    // missing for a backup first. Only check the state here – change nothing.
    if (result === "cancelled") await withPage(t("setup.start"), () => refresh({ invalidate: "all", scan: true }));
  } else {
    // Menu start: check the state and bring the installation up to date (e.g. after a new download).
    await withPage(t("setup.start"), async () => {
      await refresh({ invalidate: "all", scan: true });
      const h = status.get("harden")!;
      if (h.state === "ready" || h.state === "warn") {
        emit(` ${c.gray(t("setup.updating"))}`);
        const harden = stepById("harden");
        const ok = await execStep(harden, true);
        await refreshAfter(harden);
        // Only stop here if something went wrong – otherwise straight on to the menu.
        if (!ok) { emit(""); await pressEnter(t("setup.toMenuAnyway")); }
      }
    });
  }

  // While checking, the dashboard stays visible (spinner top right) and keys are ignored.
  const refreshVisible = async (r: Parameters<typeof refresh>[0]) => {
    const idle: View = { render: renderDashboard, key() {} };
    pushView(idle);
    try { await refresh(r); } finally { popView(idle); }
  };

  await offerStartLeftovers();
  refreshSpaceInBackground();

  let keepCursor = false;
  for (;;) {
    const choice = await dashboard(keepCursor);
    // After help/settings/refresh the highlight stays where it was.
    keepCursor = choice.kind === "help" || choice.kind === "settings" || choice.kind === "refresh";
    if (choice.kind === "quit") break;
    if (choice.kind === "help") { await helpScreen(); continue; }
    if (choice.kind === "settings") {
      // "Run the setup wizard again" is tucked away at the end of the settings.
      const next = await settingsScreen();
      if (next === "wizard") { await wizard({ firstRun: false, fromMenu: true }); await refreshVisible({ invalidate: "all" }); }
      else if (next === "uninstall") { if (await uninstallScreen()) finishUninstalled(); await refreshVisible({ invalidate: "all" }); }
      else if (next === "exit") break; // another version was installed: end this (old) process
      else await refreshVisible({});
      continue;
    }
    if (choice.kind === "setup") { await wizard({ firstRun: false, fromMenu: true }); await refreshVisible({ invalidate: "all" }); continue; }
    // DEV only (the entry exists only there): "skip tutorial" – every step runs with example data.
    if (choice.kind === "devExample") { await wizard({ firstRun: false, fromMenu: true, example: true }); await refreshVisible({ invalidate: "all" }); continue; }
    if (choice.kind === "restore") { await restoreScreen(); continue; }
    if (choice.kind === "refresh") { await refreshVisible({ invalidate: "all", scan: true }); continue; }
    if (choice.kind === "all") {
      await withPage(t("dashboard.actions.all"), async () => {
        await runAll();
        emit("");
        await pressEnter(t("common.backToMenu"));
      });
      continue;
    }
    const s = choice.kind === "backup" ? backupStep() : choice.step;
    await withPage(s.title, async () => {
      const st = status.get(s.id)!;
      if (st.state === "locked") {
        log.warn(t("setup.locked", { step: s.title, note: st.note ?? "" }));
        log.info(t("setup.lockedHint"));
      } else {
        if (st.state === "done" && !s.free) {
          let again = false;
          try { again = await confirm(t("setup.alreadyDone", { step: s.title, note: st.note ? ` (${st.note})` : "" }), false); } catch { /* esc */ }
          if (!again) return;
        }
        await execStep(s);
        await refreshAfter(s);
      }
      emit("");
      await pressEnter(t("common.backToMenu"));
    });
  }
  finish();
}

/**
 * Containers an interrupted backup or restore left stopped (listed in /opt/korektup/stopped).
 * Not while a backup runs – it stopped them on purpose and starts them itself.
 */
async function offerStartLeftovers() {
  const left = stoppedContainers();
  if (!left.length || runningBackup()) return;
  await withPage(t("setup.leftover.title"), async () => {
    log.warn(t("setup.leftover.found", { n: left.length }));
    for (const n of left) log.sub(n);
    let yes = true;
    try { yes = await confirm(t("setup.leftover.confirm"), true); } catch { yes = false; }
    if (!yes) return;
    const failed = await task(t("setup.leftover.starting"), () => startContainers(left));
    if (failed.length) { log.err(t("setup.leftover.failed", { names: failed.join(", ") })); await pressEnter(t("common.backToMenu")).catch(() => undefined); }
  });
}

/** Storage Box space for the dashboard: asked in the background if the last answer is older than 15 min. */
function refreshSpaceInBackground() {
  const b = boxSpace();
  if (!satisfied(status.get("upload")) || (b && Date.now() / 1000 - b.at < 900)) return;
  refreshBoxSpace().then((r) => { if (r) invalidate(); }, () => undefined);
}
