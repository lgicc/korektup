/**
 * `korektup --rescan` – run by cron: add new folders/volumes, drop the ones whose container/volume
 * was deleted. Other missing paths stay (backup.sh warns if they are still missing next time).
 */
import { appendFileSync, existsSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { cfg, S, saveConfig } from "../config/store.ts";
import { generateScript } from "../generators/backup-script.ts";
import { ownScript } from "../generators/sync.ts";
import { t } from "../i18n/index.ts";
import { nowStr, sleep } from "../lib/format.ts";
import { planRescan, removedWithApp, scanAll } from "../services/scan.ts";
import { writeFileAct } from "../system/fs.ts";
import { setupLockHolder, updateRunning } from "../system/lock.ts";

/**
 * Takes a rescan plan over into the config. All three lists: `excluded` holds the new folders that
 * must be left out explicitly ("only report" inside a folder that is backed up as a whole).
 */
export function applyRescan(plan: Pick<ReturnType<typeof planRescan>, "paths" | "known" | "excluded">) {
  cfg.paths = plan.paths;
  cfg.known = plan.known;
  cfg.excluded = plan.excluded;
}

export async function rescanCommand(): Promise<number> {
  const say = (m: string) => console.log(`[${nowStr()}] scan: ${DEV ? "[DEV] " : ""}${m}`);
  const warn = t("script.tag.warn");
  if (!DEV && process.getuid?.() !== 0) { say(`${t("script.tag.error")}: ${t("cli.mustBeRoot")}`); return 1; }
  if (!cfg.paths?.length) { say(t("rescan.notSetUp")); return 0; }
  const holder = DEV ? null : setupLockHolder();
  if (holder !== null) { say(t("rescan.setupOpen", { pid: holder })); return 0; }
  // An update rewrites config/backup.sh too: wait for it (at most 30 min).
  for (let i = 0; !DEV && updateRunning() && i < 360; i++) {
    if (i === 0) say(t("rescan.waitingForUpdate"));
    await sleep(5000);
  }
  const { items, docker } = await scanAll();
  if (!items.length) { say(`${warn}: ${t("rescan.empty")}`); return 1; }
  const plan = planRescan(
    { paths: cfg.paths, known: cfg.known ?? [], excluded: cfg.excluded ?? [] }, items, S().autoInclude,
    (p) => DEV || existsSync(p), (p) => removedWithApp(p, docker),
  );
  // Notes end up in the next e-mail report.
  const notes: string[] = [];
  for (const p of plan.gone) { const n = `- ${t("rescan.removed", { path: p })}`; say(n); notes.push(n); }
  for (const p of plan.missing) say(`? ${t("rescan.missingKept", { path: p })}`);
  for (const f of plan.added) {
    say(`+ ${t("rescan.added", { path: f.path, label: f.label + (f.hint ? ", " + f.hint : "") })}`);
    notes.push(`+ ${t("rescan.addedNote", { path: f.path })}`);
  }
  for (const f of plan.skipped) say(`? ${t("rescan.skipped", { path: f.path })}`);
  if (!plan.changed) { say(t("rescan.unchanged", { n: plan.paths.length })); return 0; }
  if (!plan.paths.length) { say(`${warn}: ${t("rescan.wouldBeEmpty")}`); return 1; }
  applyRescan(plan);
  await saveConfig();
  if (existsSync(P.script) && ownScript()) {
    await writeFileAct(P.script, generateScript(plan.paths), 0o700, { quiet: true });
    say(t("rescan.scriptUpdated", { n: plan.paths.length }));
  }
  if (!DEV && notes.length) {
    try { appendFileSync(P.notes, notes.join("\n") + "\n", { mode: 0o600 }); } catch { /* not critical */ }
  }
  return 0;
}
