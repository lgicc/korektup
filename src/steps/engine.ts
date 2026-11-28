/** Checking and running steps: dependency locking, caching of network checks, "run all". */
import { DEV } from "../constants.ts";
import { readBackupState } from "../config/backup-state.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { clean } from "../lib/text.ts";
import { scanPaths } from "../services/scan.ts";
import { CancelError, emit, hasPageContent, log, StepError, task } from "../ui/page.ts";
import { confirm } from "../ui/widgets/index.ts";
import { dependents, STEPS, stepById } from "./index.ts";
import { backup, netCache, notChecked, satisfied, scan, sim, status } from "./state.ts";
import type { Status, Step, StepId } from "./types.ts";

async function evaluate(s: Step, offline: boolean): Promise<Status> {
  if (DEV && sim.has(s.id)) return { state: "done", note: t("steps.common.simulated") };
  // Offline (fast --status): network checks are assumed fine – the last backup's result tells more.
  if (offline && s.net) { notChecked.add(s.id); return { state: "done", note: t("status.notCheckedNote") }; }
  notChecked.delete(s.id);
  const missing = s.deps.filter((d) => !satisfied(status.get(d)));
  const locked = (): Status => ({ state: "locked", note: t("steps.common.needs", { steps: missing.map((id) => stepById(id).short).join(", ") }) });
  if (missing.length && !s.local) return locked();
  let st = s.net ? netCache.get(s.id) : undefined;
  if (!st) {
    try { st = await s.check(); } catch (e) { st = { state: "error", note: (e as Error).message }; }
    if (s.net) netCache.set(s.id, st);
  }
  if (missing.length && !satisfied(st)) return locked();
  return st;
}

/**
 * Checks the state of all steps. Network checks (SSH login, repository) only run again if a step
 * ran that affects them – otherwise every return to the menu would take seconds.
 */
export async function refresh(o: { invalidate?: StepId[] | "all"; scan?: boolean; offline?: boolean } = {}) {
  if (o.invalidate === "all") netCache.clear();
  else for (const id of o.invalidate ?? []) netCache.delete(id);
  await task(t("steps.common.checking"), async (tc) => {
    if (o.scan || (!scan.items.length && !o.offline)) { tc.detail(t("steps.common.scanning")); scan.items = await scanPaths(); }
    backup.state = readBackupState();
    for (const s of STEPS) { tc.detail(s.title); status.set(s.id, await evaluate(s, !!o.offline)); }
  }, { transient: true });
}

export const refreshAfter = (s: Step) => refresh({ invalidate: [s.id, ...dependents(s.id), ...(s.invalidates ?? [])], scan: s.id === "paths" });

export const needsWork = (s: Step) => {
  const st = status.get(s.id);
  return !!st && (st.state === "ready" || st.state === "error" || (st.state === "warn" && !!s.fixWarn));
};

/** Runs one step on the current page. Returns false if it failed or was cancelled. */
export async function execStep(s: Step, auto = false): Promise<boolean> {
  emit(`${hasPageContent() ? "\n" : ""} ${c.accent("●")} ${c.bold(s.title)}${DEV ? c.yellow(`  (${t("steps.common.simulation")})`) : ""}`);
  try {
    await s.run(auto);
    if (DEV && !["creds", "paths"].includes(s.id)) sim.add(s.id);
    return true;
  } catch (e) {
    if (e instanceof CancelError) { log.info(`↩ ${t("steps.common.cancelled")}`); return false; }
    log.err((e as Error).message);
    for (const h of e instanceof StepError ? e.hints : []) log.sub(c.gray(clean(h)));
    return false;
  }
}

/** Runs every open step in order; optional steps are confirmed first. */
export async function runAll() {
  let ran = 0;
  for (const s of STEPS) {
    if (!needsWork(s)) continue;
    if (s.optional) {
      let yes = false;
      try { yes = await confirm(t("steps.common.optionalQuestion", { step: s.title }), true); } catch { /* esc = no */ }
      if (!yes) continue;
    }
    const ok = await execStep(s, true);
    ran++;
    if (!ok) { log.warn(t("steps.common.runAllStopped")); return; }
    await refreshAfter(s);
  }
  const open = STEPS.filter((s) => !satisfied(status.get(s.id)) && !s.optional);
  if (!ran) log.ok(t("steps.common.allDone"));
  else if (!open.length) emit(`\n ${c.accent("✻")} ${c.bold(t("steps.common.setupComplete"))} ${c.gray(t("steps.common.setupCompleteHint"))}`);
}
