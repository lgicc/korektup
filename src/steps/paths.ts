/** Step 9 – choose what to back up. Everything found is preselected. */
import { existsSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { readSafe } from "../lib/fsutil.ts";
import { clean } from "../lib/text.ts";
import { cfg, S, saveConfig } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { computeSizes, covered, scanPaths, selectionToPaths, type ScanItem } from "../services/scan.ts";
import { record } from "../system/session.ts";
import { ask, log, StepError, task } from "../ui/page.ts";
import { invalidate } from "../ui/screen.ts";
import { checkboxWidget, type CItem } from "../ui/widgets/index.ts";
import { readBackupState } from "../config/backup-state.ts";
import { regenerate, scan } from "./state.ts";
import { defineStep } from "./types.ts";

export interface PathSelection { paths: string[]; excluded: string[]; known: string[] }

/** Paths backup.sh found missing, with the epoch since when (from /opt/korektup/missing). */
export function missingSince(): Map<string, number> {
  const m = new Map<string, number>();
  for (const line of readSafe(P.missing).split("\n")) {
    const i = line.indexOf(" ");
    const since = Number(line.slice(0, i));
    if (i > 0 && Number.isInteger(since)) m.set(line.slice(i + 1), since);
  }
  return m;
}

/** Backed-up paths that do not exist right now. */
export const missingPaths = () => (DEV ? [] : (cfg.paths ?? []).filter((p) => !existsSync(p)));

/** How many of the found paths are selected (a deselected parent folder deselects everything below). */
export function countSelected(sel: { known?: string[]; excluded?: string[] }): number {
  const ex = new Set(sel.excluded ?? []);
  return (sel.known ?? []).filter((p) => !covered(p, ex)).length;
}

/**
 * Scans and lets the user pick – grouped like Coolify: project › environment › resource › folders.
 * Everything is selected unless it was deselected before. `prev` decides what counts as new.
 */
export async function askPaths(prev: Partial<PathSelection> = cfg): Promise<PathSelection> {
  const items = await task(t("steps.paths.scanning"), () => scanPaths(), { doneLabel: (it) => t("steps.paths.found", { n: it.length }) });
  if (!items.length) throw new StepError(t("steps.paths.nothingFound"), [t("steps.paths.nothingFoundHint")]);
  scan.items = items;
  const excluded = new Set(prev.excluded ?? []);
  const known = new Set(prev.known ?? []);
  const newBadge = t("steps.paths.newBadge");
  const citems: (CItem<string> & { item?: ScanItem })[] = items.map((it) => ({
    label: it.label, value: it.path, tree: it.tree, hint: it.hint, item: it,
    badge: [known.size && !covered(it.path, known) ? newBadge : "", it.badge ?? ""].filter(Boolean).join(" ") || undefined,
    checked: !covered(it.path, excluded),
  }));
  // Selected earlier but not found by this scan: missing right now (skipped by backup.sh), or no
  // longer offered. Shown, so they can be deselected – a parent folder of found items is not one.
  const found = new Set(items.map((i) => i.path));
  const roots = new Set(items.map((i) => i.root).filter((r): r is string => !!r));
  const since = missingSince();
  const extra = (prev.paths ?? []).filter((p) => !found.has(p) && !roots.has(p));
  for (const p of extra) {
    const gone = !DEV && !existsSync(p);
    const s = since.get(p);
    citems.push({
      label: clean(p), value: p, checked: true,
      tree: [t(gone ? "steps.paths.groupMissing" : "steps.paths.groupEarlier")],
      hint: !gone ? t("steps.paths.earlierHint") : s ? t("steps.paths.missingSince", { since: new Date(s * 1000).toLocaleString() }) : t("steps.paths.missingNow"),
    });
  }
  const sizes = computeSizes(citems, invalidate);
  let chosen: string[];
  try { chosen = await ask(checkboxWidget(t("steps.paths.question"), citems, { status: sizes.status, collapseDepth: 2 })); }
  finally { sizes.cancel(); }
  if (citems.some((i) => i.badge?.includes("DB") && i.checked)) log.info(t("steps.paths.dbHint"));
  const picked = new Set(chosen);
  const sel = selectionToPaths(items, (it) => picked.has(it.path));
  return {
    paths: [...new Set([...sel.paths, ...extra.filter((p) => picked.has(p))])],
    excluded: sel.excluded,
    // an extra path that was deselected is forgotten: if it comes back, it counts as new
    known: [...items.map((i) => i.path), ...extra.filter((p) => picked.has(p))],
  };
}

/** Saves the selection; true if what is backed up changed. */
export async function savePaths(sel: PathSelection): Promise<boolean> {
  const before = JSON.stringify([cfg.paths ?? [], cfg.excluded ?? []]);
  Object.assign(cfg, sel);
  await saveConfig();
  const changed = before !== JSON.stringify([sel.paths, sel.excluded]);
  if (changed) record(t("steps.paths.record", { n: countSelected(sel), total: sel.known.length }));
  return changed;
}

export const paths = defineStep({
  id: "paths", deps: [], local: true, free: true, fixWarn: true,
  touches: () => [P.config, P.script],
  async check() {
    if (!cfg.paths?.length) return { state: "ready", note: t("steps.paths.open", { n: scan.items.length }) };
    // A warning only once backup.sh has skipped a path at two backups in a row.
    const gone = missingPaths();
    if (gone.length) {
      const since = missingSince();
      const last = readBackupState()?.start ?? 0;
      const long = gone.filter((p) => (since.get(p) ?? Infinity) < last);
      if (long.length) return { state: "warn", note: t("steps.paths.missingWarn", { n: long.length, path: long[0]! }) };
    }
    const known = new Set(cfg.known ?? []);
    const fresh = scan.items.filter((i) => !covered(i.path, known));
    if (fresh.length) {
      const next = S().autoInclude && S().scan !== "off" ? ` – ${t("steps.paths.nextScanAdds")}` : "";
      return { state: "warn", note: t("steps.paths.newFound", { n: fresh.length }) + next };
    }
    return { state: "done", note: t("steps.paths.selected", { n: countSelected(cfg), total: Math.max(scan.items.length, cfg.known?.length ?? 0) }) };
  },
  async run() {
    if (await savePaths(await askPaths())) await regenerate(t("steps.paths.reason"));
  },
});
