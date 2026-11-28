/**
 * Restore (menu → "Restore"): pick a snapshot, optionally a folder or file inside it, and where
 * to put it – into a new folder (default, nothing is overwritten) or back to its original place.
 *
 * Back to the original place:
 *   - "overwrite": the backed-up files replace the current ones, files added since stay;
 *   - "exact": additionally deletes what is not in the backup (restic ≥ 0.17, `--delete`), so the
 *     folder looks exactly like at backup time. Always limited to the chosen paths (`--include`),
 *     with the backup's own excludes, and a dry run first shows how many files would be deleted.
 * The containers using the restored data are stopped first and started again afterwards (also
 * after an error; an interruption is caught by /opt/korektup/stopped). Meanwhile the restore holds
 * the backup lock, so no backup reads half-restored data.
 *
 * Everything goes through restic with the stored repository settings; the restored files are
 * verified afterwards (`restic restore --verify`).
 */
import { existsSync, readdirSync } from "node:fs";
import { DEV } from "../constants.ts";
import { cfg, resticEnv, resticPath } from "../config/store.ts";
import { excludePatterns } from "../generators/backup-script.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { fmtBytes, pad2, stamp } from "../lib/format.ts";
import { globEscape } from "../lib/shell.ts";
import { clean, lastLines } from "../lib/text.ts";
import { cmpVer } from "../lib/version.ts";
import { isSafePath } from "../config/schema.ts";
import { resticVersion } from "../services/restic.ts";
import { containersUsing, dockerContainers } from "../services/scan.ts";
import { startContainers, stopContainers } from "../system/containers.ts";
import { acquireUpdateLock, releaseUpdateLock } from "../system/lock.ts";
import { run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { ask, CancelError, emit, log, StepError, task, withPage } from "../ui/page.ts";
import { confirm, input, pressEnter, select, selectWidget, type Opt } from "../ui/widgets/index.ts";

export interface Snapshot { id: string; short: string; time: number; host: string; paths: string[]; files?: number; bytes?: number }
export interface Entry { name: string; path: string; type: "dir" | "file" | "other"; size?: number }
type Mode = "folder" | "overwrite" | "exact";

/** Parses `restic snapshots --json`, newest first. */
export function parseSnapshots(json: string): Snapshot[] {
  let arr: unknown;
  try { arr = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const res: Snapshot[] = [];
  for (const x of arr as Record<string, unknown>[]) {
    const id = typeof x.id === "string" ? x.id : "";
    const time = Date.parse(String(x.time ?? ""));
    if (!/^[0-9a-f]{8,64}$/.test(id) || !Number.isFinite(time)) continue;
    const summary = (x.summary ?? {}) as Record<string, unknown>;
    res.push({
      id, short: typeof x.short_id === "string" ? x.short_id : id.slice(0, 8), time: Math.floor(time / 1000),
      host: clean(String(x.hostname ?? "")),
      paths: Array.isArray(x.paths) ? (x.paths as unknown[]).filter(isSafePath) : [],
      files: typeof summary.total_files_processed === "number" ? summary.total_files_processed : undefined,
      bytes: typeof summary.total_bytes_processed === "number" ? summary.total_bytes_processed : undefined,
    });
  }
  return res.sort((a, b) => b.time - a.time);
}

/** Parses `restic ls --json <id> <dir>` (one JSON object per line): the direct children of dir. */
export function parseLs(out: string, dir: string): Entry[] {
  const res: Entry[] = [];
  for (const line of out.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let n: Record<string, unknown>;
    try { n = JSON.parse(line); } catch { continue; }
    if (n.struct_type === "snapshot" || typeof n.path !== "string" || typeof n.name !== "string") continue;
    const p = n.path;
    if (p === dir || !isSafePath(p) || p.slice(0, p.lastIndexOf("/") || 1) !== dir) continue;
    res.push({ name: clean(n.name), path: p, type: n.type === "dir" ? "dir" : n.type === "file" ? "file" : "other", size: typeof n.size === "number" ? n.size : undefined });
  }
  return res.sort((a, b) => (a.type === "dir") === (b.type === "dir") ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1);
}

/** Sum of the file sizes in `restic ls --json --recursive <id> <paths…>`, only below `roots`. */
export function lsTotal(out: string, roots: string[]): number {
  let sum = 0;
  for (const line of out.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const n = JSON.parse(line) as Record<string, unknown>;
      if (n.type === "file" && typeof n.size === "number" && typeof n.path === "string" && within(n.path, roots)) sum += n.size;
    } catch { /* not a node */ }
  }
  return sum;
}

/** `p` is one of `roots` or lies below one of them. */
export const within = (p: string, roots: string[]) => roots.some((r) => r === "/" || p === r || p.startsWith(r + "/"));

/** Paths `restic restore --dry-run -vv --delete` would delete ("deleted  /path …"). */
export function dryRunDeletions(out: string): string[] {
  const res: string[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*deleted\s+(\/\S.*?)(?:\s+with size\s.*)?\s*$/.exec(line);
    if (m) res.push(m[1]!);
  }
  return res;
}

/** The include arguments: every root as a literal path (restic patterns treat * ? [ \ specially). */
export const includeArgs = (roots: string[]) => roots.flatMap((r) => ["--include", globEscape(r)]);

/** Available bytes in the file system that would hold `dir` (its nearest existing parent), or null. */
async function freeBytes(dir: string): Promise<number | null> {
  if (DEV) return 40e9;
  let d = dir;
  while (d !== "/" && !existsSync(d)) d = d.slice(0, d.lastIndexOf("/")) || "/";
  const r = await run("df", ["-Pk", d], { timeout: 15000 });
  const f = r.out.trim().split("\n").pop()?.trim().split(/\s+/) ?? [];
  const kb = Number(f[3]);
  return r.code === 0 && Number.isFinite(kb) ? kb * 1024 : null;
}

const fmtTime = (epoch: number) => {
  const d = new Date(epoch * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

// ── restic calls (with example data in DEV mode) ────────────────────────────────────────────────

const mock = () => DEV && !resticPath();

function bin(): string {
  const b = resticPath();
  if (!b) throw new StepError(t("restore.noRestic"));
  return b;
}

async function loadSnapshots(): Promise<Snapshot[]> {
  if (mock()) {
    const now = Math.floor(Date.now() / 1000);
    const paths = ["/data/coolify/applications", "/data/coolify/databases", "/var/lib/docker/volumes/n8n-data-x7d1/_data"];
    return [0, 1, 2, 9].map((d, i) => ({ id: `4f2a9c1e${i}`.padEnd(64, "0"), short: `4f2a9c1${i}`, time: now - d * 86400 - 3600, host: "dev-host", paths, files: 48211 - i * 40, bytes: 6.2e9 - i * 1e7 }));
  }
  const r = await run(bin(), ["snapshots", "--json", "--no-lock"], { env: resticEnv(), timeout: 120000 });
  if (r.code !== 0) throw new StepError(t("restore.snapshotsFailed", { error: lastLines(r.err, 1) || String(r.code) }));
  return parseSnapshots(r.out);
}

async function listDir(snap: Snapshot, dir: string): Promise<Entry[]> {
  if (mock()) {
    const names = ["app-1", "app-2", "docker-compose.yml", ".env", "storage"];
    return names.map((n) => ({ name: n, path: `${dir}/${n}`, type: n.includes(".") ? "file" as const : "dir" as const, size: n.includes(".") ? 2048 : undefined }));
  }
  const r = await run(bin(), ["ls", "--json", "--no-lock", snap.id, dir], { env: resticEnv(), timeout: 300000 });
  if (r.code !== 0) throw new StepError(t("restore.lsFailed", { error: lastLines(r.err, 1) || String(r.code) }));
  return parseLs(r.out, dir);
}

/** Size of what will be restored (null if restic cannot list it). */
async function restoreSize(snap: Snapshot, roots: string[]): Promise<number | null> {
  if (mock()) return snap.bytes ?? 1e9;
  const r = await run(bin(), ["ls", "--json", "--no-lock", "--recursive", snap.id, ...roots], { env: resticEnv(), timeout: 600000 });
  return r.code === 0 ? lsTotal(r.out, roots) : null;
}

/** A choice list that leaves no line in the history (browsing would flood it). */
const pick = <T>(message: string, opts: Opt<T>[], initial = 0) => ask({ ...selectWidget(message, opts, initial), summary: undefined });

// ── The steps of the screen ─────────────────────────────────────────────────────────────────────

async function chooseSnapshot(snaps: Snapshot[]): Promise<Snapshot> {
  return select(t("restore.whichSnapshot"), snaps.map((s, i) => ({
    label: `${fmtTime(s.time)}  ${c.gray(s.short)}`,
    value: s,
    hint: [i === 0 ? t("restore.newest") : "", s.host, s.bytes ? fmtBytes(s.bytes) : "", t("restore.nPaths", { n: s.paths.length })].filter(Boolean).join(" · "),
  })));
}

/** Browses the snapshot. Returns the chosen folder or file, or null for "everything". */
async function choosePath(snap: Snapshot): Promise<{ path: string; type: "dir" | "file" } | null> {
  const whole = await select(t("restore.what"), [
    { label: t("restore.whole"), value: true, hint: t("restore.wholeHint", { n: snap.paths.length }) },
    { label: t("restore.part"), value: false, hint: t("restore.partHint") },
  ]);
  if (whole) return null;
  let dir: string | null = null; // null = the snapshot's top level (its backup paths)
  for (;;) {
    const entries: Entry[] = dir === null
      ? snap.paths.map((p) => ({ name: p, path: p, type: "dir" as const }))
      : await task(t("restore.reading", { dir }), () => listDir(snap, dir!), { transient: true });
    type V = { kind: "this" } | { kind: "up" } | { kind: "open"; e: Entry };
    const opts: Opt<V>[] = [];
    if (dir !== null) {
      opts.push({ label: c.green(t("restore.thisFolder")), value: { kind: "this" }, hint: dir });
      opts.push({ label: "..", value: { kind: "up" }, hint: t("restore.up") });
    }
    for (const e of entries) {
      opts.push({
        label: e.type === "dir" ? `${e.name}/` : e.name,
        value: { kind: "open", e },
        hint: e.type === "dir" ? "" : e.size !== undefined ? fmtBytes(e.size) : "",
      });
    }
    if (!entries.length) log.info(t("restore.emptyFolder"));
    let v: V;
    try { v = await pick(dir ?? t("restore.topLevel"), opts); }
    catch (e) {
      if (!(e instanceof CancelError) || dir === null) throw e;
      v = { kind: "up" }; // esc inside a folder goes one level up
    }
    if (v.kind === "this") return { path: dir!, type: "dir" };
    if (v.kind === "up") {
      const top = snap.paths.includes(dir!);
      dir = top ? null : dir!.slice(0, dir!.lastIndexOf("/")) || "/";
      continue;
    }
    if (v.e.type === "dir") { dir = v.e.path; continue; }
    if (await confirm(t("restore.thisFile", { file: v.e.path }), true)) return { path: v.e.path, type: "file" };
  }
}

/** Where to: a new folder (default) or the original place (overwrite / exact). */
async function chooseTarget(snap: Snapshot, isFile: boolean, exactOk: boolean): Promise<{ target: string; mode: Mode }> {
  const def = `/root/korektup-restore/${snap.short}-${stamp()}`;
  const opts: Opt<Mode>[] = [
    { label: t("restore.toFolder"), value: "folder", hint: t("restore.toFolderHint") },
    { label: c.yellow(t("restore.inPlace")), value: "overwrite", hint: t("restore.inPlaceHint") },
  ];
  if (!isFile && exactOk) opts.push({ label: c.yellow(t("restore.exact")), value: "exact", hint: t("restore.exactHint") });
  if (!isFile && !exactOk) log.info(c.gray(t("restore.exactTooOld")));
  const mode = await select(t("restore.where"), opts);
  if (mode !== "folder") return { target: "/", mode };
  const target = await input({
    message: t("restore.targetDir"), default: def, hint: t("restore.targetHint"),
    validate: (v) => {
      if (!isSafePath(v) || v === "/") return t("restore.targetInvalid");
      try { if (existsSync(v) && readdirSync(v).length) return t("restore.targetNotEmpty"); } catch { /* not a directory → restic reports it */ }
      return null;
    },
  });
  return { target: target.replace(/\/+$/, ""), mode };
}

/** Enough room for the restore? A new folder must fit; in place only a warning (files are replaced). */
async function checkSpace(snap: Snapshot, roots: string[], target: string, mode: Mode) {
  const need = await task(t("restore.space.measuring"), () => restoreSize(snap, roots), { transient: true });
  const free = await freeBytes(mode === "folder" ? target : roots[0]!);
  if (need === null || free === null) { log.warn(t("restore.space.unknown")); return; }
  const vars = { need: fmtBytes(need), free: fmtBytes(free) };
  // 5 % / 200 MB headroom: restic writes temporary files, and the disk fills up meanwhile
  const margin = Math.max(need * 0.05, 200e6);
  if (need + margin <= free) { log.ok(t("restore.space.ok", vars)); return; }
  if (mode === "folder") {
    log.err(t("restore.space.tooSmall", vars));
    if (!(await confirm(t("restore.space.continueAnyway"), false))) throw new CancelError();
  } else {
    log.warn(t("restore.space.tight", vars));
  }
}

/** Exact mode: what would be deleted? Refuses anything outside the chosen paths. */
async function previewDeletions(args: string[], roots: string[]) {
  if (mock()) { log.dev(`$ restic ${[...args, "--dry-run", "-vv"].join(" ")}`); return; }
  const r = await task(t("restore.exactDryRun"), () => run(bin(), [...args, "--dry-run", "-vv"], { env: resticEnv(), timeout: 3600000 }), { transient: true });
  if (r.code !== 0) throw new StepError(t("restore.failed", { code: r.code }), r.err.trim() ? [lastLines(r.err, 3)] : []);
  const del = dryRunDeletions(r.out);
  const outside = del.filter((p) => !within(p, roots));
  if (outside.length) throw new StepError(t("restore.exactOutside", { n: outside.length }), outside.slice(0, 5));
  if (!del.length) { log.ok(t("restore.exactNothing")); return; }
  log.warn(t("restore.exactDeletes", { n: del.length }));
  for (const p of del.slice(0, 8)) log.sub(c.gray(p));
  if (del.length > 8) log.sub(c.gray(t("restore.andMore", { n: del.length - 8 })));
  if (!(await confirm(t("restore.exactConfirm", { n: del.length }), false))) throw new CancelError();
}

/** The running containers that use the restored data. Asks before they are stopped. */
async function affectedContainers(roots: string[]): Promise<string[]> {
  const { containers, ok } = await task(t("restore.containers.checking"), () => dockerContainers(), { transient: true });
  if (!ok) log.warn(t("restore.containers.unknown"));
  const names = containersUsing(containers, roots);
  if (!names.length) { log.info(t("restore.containers.none")); return []; }
  log.warn(t("restore.containers.willStop", { n: names.length }));
  for (const n of names) log.sub(n);
  if (!(await confirm(t("restore.containers.confirm"), true))) throw new CancelError();
  return names;
}

/** The restore page. */
export async function restoreScreen() {
  await withPage(t("restore.title"), async () => {
    let stopped: string[] = [];
    let locked = false;
    try {
      const snaps = await task(t("restore.loading"), () => loadSnapshots(), { doneLabel: (s) => t("restore.found", { n: s.length }) });
      if (!snaps.length) { log.warn(t("restore.none")); await pressEnter(t("common.backToMenu")); return; }
      const snap = await chooseSnapshot(snaps);
      const what = await choosePath(snap);
      const roots = what ? [what.path] : snap.paths;
      if (!roots.length) throw new StepError(t("restore.none"));
      const ver = mock() ? "0.17.0" : await resticVersion(bin());
      const { target, mode } = await chooseTarget(snap, what?.type === "file", !!ver && cmpVer(ver, "0.17.0") >= 0);
      const inPlace = mode !== "folder";

      emit("");
      emit(`   ${c.gray(t("restore.summary.snapshot"))} ${snap.short} · ${fmtTime(snap.time)} · ${snap.host}`);
      emit(`   ${c.gray(t("restore.summary.what"))} ${what?.path ?? t("restore.whole")}`);
      emit(`   ${c.gray(t("restore.summary.where"))} ${inPlace ? c.yellow(mode === "exact" ? t("restore.exact") : t("restore.inPlace")) : target}`);
      emit("");

      await checkSpace(snap, roots, target, mode);

      // Always limited to the chosen paths – nothing else of the snapshot, and with --delete
      // nothing outside of them is ever touched.
      const args = ["restore", snap.id, "--target", target, ...includeArgs(roots)];
      if (mode === "exact") {
        // what the backup left out on purpose (caches, logs, deselected folders) is not deleted either
        const ex = excludePatterns(cfg.paths ?? []);
        args.push("--delete", ...[...ex.global, ...ex.deselected].flatMap((e) => ["--exclude", e]));
      }

      if (inPlace) {
        log.warn(t("restore.inPlaceWarning", { what: roots.join(", ") }));
        const ok = await acquireUpdateLock({ waitSec: 6 * 3600, kind: "restore", onWait: () => log.info(t("restore.waitingForBackup")) });
        if (!ok) throw new StepError(t("restore.backupTooLong"));
        locked = true;
        if (mode === "exact") await previewDeletions(args, roots);
        const names = await affectedContainers(roots);
        if (!(await confirm(t("restore.inPlaceConfirm"), false))) throw new CancelError();
        if (names.length) {
          await task(t("restore.containers.stopping", { n: names.length }), async () => { stopped = await stopContainers(names); });
        }
      } else if (!(await confirm(t("restore.start"), true))) throw new CancelError();

      args.push("--verify");
      const r = await task(t("restore.running"), (tc) => (mock()
        ? (log.dev(`$ restic ${args.join(" ")}`), new Promise<{ code: number; out: string; err: string }>((res) => setTimeout(() => res({ code: 0, out: "", err: "" }), 900)))
        : run(bin(), args, { env: { ...resticEnv(), RESTIC_PROGRESS_FPS: "1" }, onLine: (l) => tc.detail(l) })));
      if (r.code !== 0) throw new StepError(t("restore.failed", { code: r.code }), r.err.trim() ? [lastLines(r.err, 3)] : []);
      const summary = lastLines(r.out, 2);
      if (summary) log.sub(c.gray(summary));
      log.ok(inPlace ? t("restore.doneInPlace") : t("restore.done", { target }));
      if (!inPlace) log.info(t("restore.doneHint", { dir: what ? `${target}${what.path}` : target }));
      record(t("restore.record", { snapshot: snap.short, what: what?.path ?? t("restore.whole"), target: inPlace ? t("restore.inPlace") : target }));
    } catch (e) {
      if (e instanceof CancelError) log.info(`↩ ${t("restore.cancelled")}`);
      else if (e instanceof StepError) { log.err(e.message); for (const h of e.hints) log.sub(c.gray(clean(h))); }
      else throw e;
    } finally {
      // whatever happened: the stopped containers run again, the next backup may start
      if (stopped.length) {
        const failed = await task(t("restore.containers.starting", { n: stopped.length }), () => startContainers(stopped)).catch(() => stopped);
        if (failed.length) { log.err(t("restore.containers.startFailed", { names: failed.join(", ") })); log.sub(c.gray("docker start " + failed.join(" "))); }
        else log.ok(t("restore.containers.started", { n: stopped.length }));
      }
      if (locked) releaseUpdateLock();
    }
    emit("");
    await pressEnter(t("common.backToMenu")).catch(() => undefined);
  });
}
