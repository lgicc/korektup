/**
 * "overwrite" replaces the backed-up files, "exact" also deletes what is not in the backup
 * (restic ≥ 0.17 --delete), always limited to the chosen paths and the backup's excludes.
 * Affected containers are stopped meanwhile (tracked in /opt/korektup/stopped) and the backup
 * lock is held, so no backup reads half-restored data.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { DEV, HOST_SAFE, HOSTNAME, IMAGE_TAG, P } from "../constants.ts";
import { cfg, resticEnv, resticPath, S } from "../config/store.ts";
import { excludePatterns } from "../generators/backup-script.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { fmtBytes, nowStr, pad2, stamp } from "../lib/format.ts";
import { globEscape } from "../lib/shell.ts";
import { clean, lastLines, vis } from "../lib/text.ts";
import { cmpVer } from "../lib/version.ts";
import { isSafePath } from "../config/schema.ts";
import { sendMail } from "../services/mail.ts";
import { resticVersion } from "../services/restic.ts";
import { changedSince, parseImages, parseImageSnaps, pinRef, relevantImages, tarOf, type ImageRecord } from "../services/images.ts";
import { appTarget, DropInError, localDropIn, PIN_STEP, pinInCoolify, pinTarget, queueRollback, reportFailure, waitDeployment, waitPinned, type PinTarget } from "../services/coolify-dropin.ts";
import { LISTED_DIRS, MOCK_PATHS, mockRestoreItems, restoreItems, teamDirs, type RestoreItem } from "../services/restore-tree.ts";
import { containersUsing, dedupeNested, dockerContainers } from "../services/scan.ts";
import { startContainers, stopContainers } from "../system/containers.ts";
import { acquireUpdateLock, releaseUpdateLock } from "../system/lock.ts";
import { act, run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { ask, CancelError, emit, log, StepError, task, withPage } from "../ui/page.ts";
import { checkboxWidget, confirm, input, pressEnter, select, selectWidget, type Opt } from "../ui/widgets/index.ts";

/** `images` / `savedImages`: the snapshot carries P.images / P.imagesDir, which are kept out of `paths` (never restored over the live ones). */
export interface Snapshot { id: string; short: string; time: number; host: string; paths: string[]; files?: number; bytes?: number; images?: boolean; savedImages?: boolean; dumps?: boolean }
export interface Entry { name: string; path: string; type: "dir" | "file" | "other"; size?: number }
type Mode = "folder" | "overwrite" | "exact";

export function parseSnapshots(json: string): Snapshot[] {
  let arr: unknown;
  try { arr = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const res: Snapshot[] = [];
  for (const x of arr as Record<string, unknown>[]) {
    const id = typeof x.id === "string" ? x.id : "";
    const time = Date.parse(String(x.time ?? ""));
    if (!/^[0-9a-f]{8,64}$/.test(id) || !Number.isFinite(time)) continue;
    if (Array.isArray(x.tags) && x.tags.includes(IMAGE_TAG)) continue;
    const summary = (x.summary ?? {}) as Record<string, unknown>;
    const paths = Array.isArray(x.paths) ? (x.paths as unknown[]).filter(isSafePath) : [];
    res.push({
      id, short: typeof x.short_id === "string" ? x.short_id : id.slice(0, 8), time: Math.floor(time / 1000),
      host: clean(String(x.hostname ?? "")),
      paths: paths.filter((p) => p !== P.images && p !== P.imagesDir),
      images: paths.includes(P.images) || undefined,
      savedImages: paths.includes(P.imagesDir) || undefined,
      files: typeof summary.total_files_processed === "number" ? summary.total_files_processed : undefined,
      bytes: typeof summary.total_bytes_processed === "number" ? summary.total_bytes_processed : undefined,
      dumps: (Array.isArray(x.tags) && x.tags.includes("coolify-dumps")) || undefined,
    });
  }
  return res.sort((a, b) => b.time - a.time);
}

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

export const within = (p: string, roots: string[]) => roots.some((r) => r === "/" || p === r || p.startsWith(r + "/"));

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

const mock = () => DEV && !resticPath();

function bin(): string {
  const b = resticPath();
  if (!b) throw new StepError(t("restore.noRestic"));
  return b;
}

/** image id hex → its newest image snapshot (any server: the id names the content) */
type ImageSnaps = Map<string, string>;

async function loadSnapshots(): Promise<{ snaps: Snapshot[]; imageSnaps: ImageSnaps }> {
  if (mock()) {
    const now = Math.floor(Date.now() / 1000);
    const paths = MOCK_PATHS;
    const snaps = [0, 1, 2, 9].map((d, i) => ({ id: `4f2a9c1e${i}`.padEnd(64, "0"), short: `4f2a9c1${i}`, time: now - d * 86400 - 3600, host: "dev-host", paths, files: 48211 - i * 40, bytes: 6.2e9 - i * 1e7 }));
    return { snaps, imageSnaps: new Map() };
  }
  const r = await run(bin(), ["snapshots", "--json", "--no-lock"], { env: resticEnv(), timeout: 120000 });
  if (r.code !== 0) throw new StepError(t("restore.snapshotsFailed", { error: lastLines(r.err, 1) || String(r.code) }));
  const imageSnaps: ImageSnaps = new Map();
  for (const s of parseImageSnaps(r.out)) if (!imageSnaps.has(s.hex)) imageSnaps.set(s.hex, s.id);
  return { snaps: parseSnapshots(r.out), imageSnaps };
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

async function restoreSize(snap: Snapshot, roots: string[]): Promise<number | null> {
  if (mock()) return snap.bytes ?? 1e9;
  const r = await run(bin(), ["ls", "--json", "--no-lock", "--recursive", snap.id, ...roots], { env: resticEnv(), timeout: 600000 });
  return r.code === 0 ? lsTotal(r.out, roots) : null;
}

/** A choice list that leaves no line in the history (browsing would flood it). */
const pick = <T>(message: string, opts: Opt<T>[], initial = 0) => ask({ ...selectWidget(message, opts, initial), summary: undefined });

async function chooseSnapshot(snaps: Snapshot[]): Promise<Snapshot> {
  return select(t("restore.whichSnapshot"), snaps.map((s, i) => ({
    label: `${fmtTime(s.time)}  ${c.gray(s.short)}`,
    value: s,
    hint: [i === 0 ? t("restore.newest") : "", s.dumps ? t("restore.dumpsOnly") : "", s.host, s.bytes ? fmtBytes(s.bytes) : "", t("restore.nPaths", { n: s.paths.length })].filter(Boolean).join(" · "),
  })));
}

interface Selection { roots: string[]; images: ImageRecord[]; labels: string[]; file: boolean }

async function chooseWhat(snap: Snapshot, records: ImageRecord[], imageSnaps: ImageSnaps): Promise<Selection> {
  const how = await select<"list" | "browse" | "whole">(t("restore.what"), [
    { label: t("restore.fromList"), value: "list", hint: t("restore.fromListHint") },
    { label: t("restore.part"), value: "browse", hint: t("restore.partHint") },
    { label: t("restore.whole"), value: "whole", hint: t("restore.wholeHint", { n: snap.paths.length }) },
  ]);
  if (how === "whole") return { roots: snap.paths, images: [], labels: [t("restore.whole")], file: false };
  const items = how === "list" ? await task(t("restore.tree.loading"), () => snapshotTree(snap, records, imageSnaps), { transient: true }) : [];
  if (!items.length) {
    const p = await browse(snap);
    return { roots: [p.path], images: [], labels: [p.path], file: p.type === "file" };
  }
  log.info(c.gray(t("restore.tree.hint")));
  const chosen = new Set(await ask(checkboxWidget(t("restore.tree.question"),
    items.map((it) => ({ label: it.label, value: it.path, tree: it.tree, hint: it.hint, badge: it.badge, checked: false })), { collapseDepth: 2 })));
  const picked = items.filter((i) => chosen.has(i.path));
  return {
    roots: dedupeNested(picked.filter((i) => !i.image).map((i) => i.path)),
    images: picked.flatMap((i) => (i.image ? [i.image] : [])),
    labels: picked.map((i) => [i.tree.at(-1), i.label].filter(Boolean).join(" › ")),
    file: false,
  };
}

async function snapshotTree(snap: Snapshot, records: ImageRecord[], imageSnaps: ImageSnaps): Promise<RestoreItem[]> {
  if (mock()) return mockRestoreItems();
  const dirs = new Map<string, string[]>();
  const ls = async (list: string[]) => {
    const want = list.filter((d) => within(d, snap.paths) || snap.paths.some((p) => p.startsWith(d + "/")));
    if (!want.length) return [];
    const r = await run(bin(), ["ls", "--json", "--no-lock", snap.id, ...want], { env: resticEnv(), timeout: 300000 });
    return r.code === 0 ? want.map((d) => ({ d, entries: parseLs(r.out, d) })) : [];
  };
  for (const { d, entries } of await ls(LISTED_DIRS)) dirs.set(d, entries.filter((e) => e.type === "dir").map((e) => e.name));
  for (const { d, entries } of await ls(teamDirs(dirs))) dirs.set(d, entries.filter((e) => e.type === "dir").map((e) => e.name));
  const tars = new Set<string>();
  if (snap.savedImages) for (const { entries } of await ls([P.imagesDir])) for (const e of entries) if (e.type === "file") tars.add(e.path);
  for (const r of records) if (imageSnaps.has(r.id.slice(7))) tars.add(tarOf(r));
  return restoreItems({ paths: snap.paths, records, dirs, tars, own: S().extraPaths });
}

async function browse(snap: Snapshot): Promise<{ path: string; type: "dir" | "file" }> {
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

/** The containers recorded in the snapshot; none for snapshots made before images.tsv existed. */
async function loadRecords(snap: Snapshot): Promise<ImageRecord[]> {
  if (!snap.images || mock()) return [];
  const r = await run(bin(), ["dump", "--no-lock", snap.id, P.images], { env: resticEnv(), timeout: 120000 });
  return r.code === 0 ? parseImages(r.out) : [];
}

/** Which image the restored data was used with, and how to get exactly that version again. */
async function showImageInfo(records: ImageRecord[], roots: string[], loading: ImageRecord[]) {
  const list = relevantImages(records, roots);
  if (!list.length) return;
  const { containers } = await task(t("restore.containers.checking"), () => dockerContainers(), { transient: true });
  log.info(t("restore.images.title"));
  for (const x of list) {
    const name = x.resource ? `${x.resource} (${[x.project, x.env].filter(Boolean).join("/")})` : x.container;
    const ch = changedSince(x, containers);
    const state = ch === undefined ? "" : ch ? c.yellow(t("restore.images.changed")) : c.gray(t("restore.images.same"));
    const pin = pinRef(x);
    log.sub(`${name}  ${c.gray(x.ref)}${state ? "  " + state : ""}`);
    log.sub(c.gray("  " + (pin ? t("restore.images.pin", { ref: pin })
      : loading.some((l) => l.id === x.id) ? t("restore.images.willLoad")
      : t("restore.images.local", { id: x.id.slice(7, 19) }))));
  }
}

/**
 * Restored into P.tmp first (restic dump into a pipe would need a shell), loaded, then deleted. From the
 * image's own snapshot, or for older backups from the tar inside the main snapshot. Returns the images now in Docker.
 */
async function loadImages(snap: Snapshot, list: ImageRecord[], imageSnaps: ImageSnaps): Promise<ImageRecord[]> {
  const dir = `${P.tmp}/images-${stamp()}`;
  const done: ImageRecord[] = [];
  try {
    for (const x of list.filter((r) => r.local)) {
      const label = x.resource || x.container;
      if (!mock() && (await run("docker", ["image", "inspect", "--format", "{{.Id}}", x.id], { timeout: 15000 })).code === 0) {
        log.info(t("restore.images.already", { name: label }));
        done.push(x);
        continue;
      }
      const ok = await task(t("restore.images.loading", { name: label }), async () => {
        const own = imageSnaps.get(x.id.slice(7));
        const args = own ? ["restore", own, "--target", dir] : ["restore", snap.id, "--target", dir, "--include", globEscape(tarOf(x))];
        const r = await act(mock() ? "restic" : bin(), args, { env: resticEnv(), timeout: 3600000 });
        if (r.code !== 0) return false;
        return (await act("docker", ["load", "-i", own ? `${dir}/${x.id.slice(7)}.tar` : `${dir}${tarOf(x)}`], { timeout: 3600000 })).code === 0;
      });
      if (ok) { log.ok(t("restore.images.loaded", { name: label })); done.push(x); }
      else log.err(t("restore.images.loadFailed", { name: label }));
    }
  } finally {
    if (!DEV) rmSync(dir, { recursive: true, force: true });
  }
  return done;
}

/** One entry per resource for the report mail, with its Coolify page or the issue link. */
export interface Outcome { ok: boolean; text: string; hint?: string; url?: string; issue?: string }

/** The report follows the mail setting: "problems" only gets it when a drop-in failed. */
const mailFor = (failed: boolean) => !!cfg.mail && (cfg.mail.mode === "always" || (cfg.mail.mode === "problems" && failed));

async function dropInFailed(e: unknown, what: string, name: string, hint: string, out: Outcome[], url?: string) {
  const detail = clean(e instanceof Error ? e.message : String(e)).slice(0, 300);
  log.err(t("restore.dropin.failed", { name, detail }));
  log.sub(c.gray(hint));
  const issue = await reportFailure(e, what);
  log.sub(t(mailFor(true) ? "restore.dropin.issueMailed" : "restore.dropin.issue"));
  log.sub(c.accent(issue));
  out.push({ ok: false, text: t("restore.dropin.failed", { name, detail }), hint, url, issue });
}

export function reportBody(head: string[], out: Outcome[]): string {
  const failed = out.filter((o) => !o.ok).length;
  const L = [t(failed ? "restore.mail.introFailed" : "restore.mail.intro", { host: HOSTNAME, n: failed }), "", ...head];
  if (out.length) L.push("", t("restore.mail.images"));
  for (const o of out) {
    L.push("", `${o.ok ? "OK" : t("script.tag.error")}: ${o.text}`);
    if (o.hint) L.push(`  ${o.hint}`);
    if (o.url) L.push(`  ${t("restore.mail.coolify")} ${o.url}`);
    if (o.issue) L.push(`  ${t("restore.mail.issue")}`, `  ${o.issue}`);
  }
  return L.join("\n") + "\n";
}

/** Subject like the backup mails: "[korektup] <tag> - <server> (<note>) - <time>". */
export const reportSubject = (failed: boolean) =>
  `[korektup] ${failed ? t("script.tag.error") : "OK"} - ${HOST_SAFE} (${t("restore.mail.note")}) - ${nowStr().slice(0, 16)}`;

async function sendReport(head: string[], out: Outcome[]) {
  const failed = out.some((o) => !o.ok);
  if (!mailFor(failed)) return;
  const subject = reportSubject(failed);
  const r = await task(t("restore.mail.sending"), () => sendMail(subject, reportBody(head, out))).catch(() => ({ code: 1, out: "", err: "" }));
  if (r.code !== 0) log.warn(t("restore.mail.failed"));
}

/** Loads the chosen images and lets Coolify run them again: a rollback for built apps, a pinned digest for registry images. */
async function putBack(snap: Snapshot, list: ImageRecord[], imageSnaps: ImageSnaps, out: Outcome[]) {
  const loaded = await loadImages(snap, list, imageSnaps);
  const apps = loaded.flatMap((r) => { const a = appTarget(r); return a ? [{ r, a }] : []; });
  const pinned = new Map<string, { name: string; kind: PinTarget["kind"]; uuid: string; pins: PinTarget[] }>();
  for (const r of list) {
    const p = pinTarget(r);
    if (!p) continue;
    const g = pinned.get(`${p.kind}:${p.uuid}`) ?? { name: r.resource || r.container, kind: p.kind, uuid: p.uuid, pins: [] };
    if (!g.pins.some((x) => x.part === p.part)) g.pins.push(p);
    pinned.set(`${p.kind}:${p.uuid}`, g);
  }
  for (const { r, a } of apps) {
    const name = r.resource || r.container;
    if (!(await confirm(t("restore.dropin.appConfirm", { name, commit: a.commit.slice(0, 7) }), true))) continue;
    let url: string | undefined;
    try {
      const q = await task(t("restore.dropin.queueing", { name }), () => queueRollback(a));
      url = q.url;
      const d = await task(t("restore.dropin.deploying", { name }), () => waitDeployment(q.deployment));
      if (d.status !== "finished") throw new DropInError("deployment", t("restore.dropin.deployStatus", { status: d.status }));
      const text = d.built ? t("restore.dropin.rebuilt", { name }) : t("restore.dropin.appDone", { name, commit: a.commit.slice(0, 7) });
      if (d.built) log.warn(text); else log.ok(text);
      if (url) log.sub(c.gray(url));
      out.push({ ok: true, text, url });
    } catch (e) {
      await dropInFailed(e, "application", name, t("restore.dropin.appManual", { commit: a.commit.slice(0, 7) }), out, url);
      log.warn(t("restore.dropin.localNote"));
      if (!(await confirm(t("restore.dropin.localConfirm", { name }), false))) continue;
      try {
        await task(t("restore.dropin.localRunning", { name }), () => localDropIn(a));
        log.ok(t("restore.dropin.localDone", { name }));
        out.push({ ok: true, text: t("restore.dropin.localDone", { name }), hint: t("restore.dropin.localNote"), url });
      } catch (e2) {
        await dropInFailed(e2, "application-local", name, t("restore.dropin.appManual", { commit: a.commit.slice(0, 7) }), out, url);
      }
    }
  }
  for (const g of pinned.values()) {
    const { name, kind, uuid, pins } = g;
    for (const p of pins) log.sub(c.gray(`${p.part ? p.part + ": " : ""}${p.pin}`));
    if (!(await confirm(t("restore.dropin.pinConfirm", { name, n: pins.length }), true))) continue;
    let url: string | undefined;
    try {
      const res = await task(t("restore.dropin.pinning", { name }), () => pinInCoolify(kind, uuid, pins));
      url = res.url;
      if (kind === "dockerimage") {
        const d = await task(t("restore.dropin.deploying", { name }), () => waitDeployment(res.deployment!));
        if (d.status !== "finished") throw new DropInError(PIN_STEP[kind], t("restore.dropin.deployStatus", { status: d.status }));
      } else {
        const ok = await task(t("restore.dropin.waitingPinned", { name }), () => waitPinned(kind, uuid, pins.map((p) => p.pin)));
        if (!ok) throw new DropInError(PIN_STEP[kind], t("restore.dropin.pinTimeout"));
      }
      log.ok(t("restore.dropin.pinDone", { name }));
      const undo = Object.entries(res.old).map(([part, old]) => t(kind === "dockerimage" ? "restore.dropin.undoTag" : "restore.dropin.undoImage", { part: part || name, old }));
      for (const u of undo) log.sub(c.gray(u));
      if (url) log.sub(c.gray(url));
      out.push({ ok: true, text: t("restore.dropin.pinDone", { name }), hint: undo.join("\n  "), url });
    } catch (e) {
      await dropInFailed(e, kind, name, t(`restore.dropin.pinManual.${kind}`, { pin: pins.map((p) => p.pin).join(", ") }), out, url);
    }
  }
}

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

export async function restoreScreen() {
  await withPage(t("restore.title"), async () => {
    let stopped: string[] = [];
    let locked = false;
    let images: ImageRecord[] = [];
    let snapshot: Snapshot | null = null;
    let imageSnaps: ImageSnaps = new Map();
    let head: string[] | null = null; // set once something was restored: then the report mail goes out
    try {
      const loaded = await task(t("restore.loading"), () => loadSnapshots(), { doneLabel: (s) => t("restore.found", { n: s.snaps.length }) });
      const snaps = loaded.snaps;
      imageSnaps = loaded.imageSnaps;
      if (!snaps.length) { log.warn(t("restore.none")); await pressEnter(t("common.backToMenu")); return; }
      const snap = await chooseSnapshot(snaps);
      snapshot = snap;
      const records = await task(t("restore.images.reading"), () => loadRecords(snap).catch(() => []), { transient: true });
      const sel = await chooseWhat(snap, records, imageSnaps);
      const roots = sel.roots;
      if (!roots.length && !sel.images.length) throw new StepError(t("restore.none"));
      let target = "/";
      let mode: Mode = "overwrite";
      if (roots.length) {
        const ver = mock() ? "0.17.0" : await resticVersion(bin());
        ({ target, mode } = await chooseTarget(snap, sel.file, !!ver && cmpVer(ver, "0.17.0") >= 0));
      }
      const inPlace = roots.length > 0 && mode !== "folder";

      emit("");
      emit(`   ${c.gray(t("restore.summary.snapshot"))} ${snap.short} · ${fmtTime(snap.time)} · ${snap.host}`);
      const shown = sel.labels.slice(0, 6);
      shown.forEach((l, i) => emit(`   ${c.gray(i ? " ".repeat(vis(t("restore.summary.what"))) : t("restore.summary.what"))} ${l}`));
      if (sel.labels.length > shown.length) emit(`   ${" ".repeat(vis(t("restore.summary.what")))} ${c.gray(t("restore.andMore", { n: sel.labels.length - shown.length }))}`);
      if (roots.length) emit(`   ${c.gray(t("restore.summary.where"))} ${inPlace ? c.yellow(mode === "exact" ? t("restore.exact") : t("restore.inPlace")) : target}`);
      emit("");

      const headFor = (where: string) => [
        `${t("restore.summary.snapshot")} ${snap.short} · ${fmtTime(snap.time)} · ${snap.host}`,
        ...sel.labels.map((l, i) => `${i ? " ".repeat(vis(t("restore.summary.what"))) : t("restore.summary.what")} ${l}`),
        `${t("restore.summary.where")} ${where}`,
      ];
      if (!roots.length) {
        if (!(await confirm(t("restore.images.confirmOnly", { n: sel.images.length }), true))) throw new CancelError();
        images = sel.images;
        head = headFor("docker");
        record(t("restore.record", { snapshot: snap.short, what: sel.labels.join(", "), target: "docker" }));
      } else {

        await checkSpace(snap, roots, target, mode);
        await showImageInfo(records, roots, sel.images);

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
        if (sel.images.length) images = sel.images;
        if (!inPlace) log.info(t("restore.doneHint", { dir: roots.length === 1 ? `${target}${roots[0]}` : target }));
        record(t("restore.record", { snapshot: snap.short, what: sel.labels.join(", "), target: inPlace ? t("restore.inPlace") : target }));
        head = headFor(inPlace ? (mode === "exact" ? t("restore.exact") : t("restore.inPlace")) : target);
      }
    } catch (e) {
      if (e instanceof CancelError) log.info(`↩ ${t("restore.cancelled")}`);
      else if (e instanceof StepError) { log.err(e.message); for (const h of e.hints) log.sub(c.gray(clean(h))); }
      else throw e;
    } finally {
      if (stopped.length) {
        const failed = await task(t("restore.containers.starting", { n: stopped.length }), () => startContainers(stopped)).catch(() => stopped);
        if (failed.length) { log.err(t("restore.containers.startFailed", { names: failed.join(", ") })); log.sub(c.gray("docker start " + failed.join(" "))); }
        else log.ok(t("restore.containers.started", { n: stopped.length }));
      }
      if (locked) releaseUpdateLock();
    }
    // after the stopped containers are back: a rollback replaces them
    const out: Outcome[] = [];
    if (images.length && snapshot) {
      await putBack(snapshot, images, imageSnaps, out).catch((e) => (e instanceof CancelError ? log.info(`↩ ${t("restore.dropin.cancelled")}`) : log.err(clean(String((e as Error).message ?? e)))));
    }
    if (head) await sendReport(head, out);
    emit("");
    await pressEnter(t("common.backToMenu")).catch(() => undefined);
  });
}
