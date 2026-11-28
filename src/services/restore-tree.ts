import { P } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { overlaps, within } from "../lib/paths.ts";
import { clean } from "../lib/text.ts";
import { pinTarget } from "./coolify-dropin.ts";
import type { ImageRecord } from "./images.ts";
import { classify, mockInput, PER_RESOURCE, resourceOf, resourceTree, type ScanItem } from "./scan.ts";

export interface RestoreItem extends ScanItem { image?: ImageRecord }

/** Folders of a snapshot whose subfolders are listed (one `restic ls` level each) to build the tree. */
export const LISTED_DIRS = [P.coolify, ...Object.keys(PER_RESOURCE).map((d) => `${P.coolify}/${d}`), `${P.coolify}/backups/databases`, `${P.coolify}/backups/coolify`];
export const teamDirs = (dirs: Map<string, string[]>) => (dirs.get(`${P.coolify}/backups/databases`) ?? []).map((team) => `${P.coolify}/backups/databases/${team}`);

const VOLUME = /^\/var\/lib\/docker\/volumes\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/_data$/;

/**
 * What a snapshot holds, grouped like the backup selection: the containers recorded in it
 * (images.tsv) place volumes, binds and Coolify folders under project › environment › resource,
 * also for resources deleted since. Saved images become items of their resource.
 */
export function restoreItems(o: { paths: string[]; records: ImageRecord[]; dirs: Map<string, string[]>; saved: Set<string>; own: string[] }): RestoreItem[] {
  const sub = (d: string) => o.dirs.get(d) ?? [];
  const items: RestoreItem[] = classify({
    coolifyDirs: sub(P.coolify).map((name) => ({ name, subdirs: name in PER_RESOURCE ? sub(`${P.coolify}/${name}`) : [] })),
    dumpDirs: teamDirs(o.dirs).flatMap((dir) => sub(dir).map((db) => `${dir.split("/").pop()}/${db}`)),
    coolifyDumpDirs: sub(`${P.coolify}/backups/coolify`),
    volumes: o.paths.flatMap((p) => { const m = VOLUME.exec(p); return m ? [{ name: m[1]!, mountpoint: p }] : []; }),
    containers: o.records.map((r) => ({ name: r.container, labels: r.labels, volumes: r.volumes, binds: r.binds })),
    bindOk: (src) => within(src, o.paths),
  }).filter((i) => within(i.path, o.paths));

  for (const p of o.paths) {
    if (items.some((i) => overlaps(i.path, p))) continue;
    const own = o.own.includes(p);
    items.push({ path: p, label: clean(p), tree: [t(own ? "restore.tree.own" : "restore.tree.other")], hint: own ? t("restore.tree.ownHint") : "" });
  }

  const seen = new Set<string>();
  for (const r of o.records) {
    const hex = r.id.slice(7);
    const key = `image:${hex}`;
    if (!r.local || !o.saved.has(hex) || seen.has(key)) continue;
    seen.add(key);
    const res = resourceOf(r.labels, r.container);
    items.push({ path: key, label: t("restore.tree.image"), hint: r.ref, badge: "IMG", image: r, tree: res ? resourceTree(res) : [t("restore.tree.other")] });
  }
  for (const r of o.records) {
    const s = pinTarget(r);
    const key = s && `registry:${s.uuid}:${s.part ?? ""}:${s.pin}`;
    if (!s || !key || seen.has(key)) continue;
    seen.add(key);
    const res = resourceOf(r.labels, r.container)!;
    const label = s.part ? t("restore.tree.registryPart", { part: s.part }) : t("restore.tree.registryImage");
    items.push({ path: key, label, hint: s.pin, badge: "IMG", image: r, tree: resourceTree(res) });
  }

  // the checkbox list draws a group once per run of equal trees, so equal trees must be adjacent
  const first = new Map<string, number>();
  items.forEach((i, n) => { if (!first.has(i.tree.join("\0"))) first.set(i.tree.join("\0"), n); });
  return items
    .map((i, n) => ({ i, n }))
    .sort((a, b) => first.get(a.i.tree.join("\0"))! - first.get(b.i.tree.join("\0"))! || Number(!!a.i.image) - Number(!!b.i.image) || a.n - b.n)
    .map((x) => x.i);
}

export const MOCK_PATHS = [P.coolify, ...mockInput().volumes.map((v) => v.mountpoint), "/srv/shop/media", "/srv/nextcloud", "/home/notes"];

export function mockRestoreItems(): RestoreItem[] {
  const m = mockInput();
  const records: ImageRecord[] = m.containers.map((c) => {
    const built = c.name === "k8s3j2wq";
    return {
      container: c.name, ref: built ? "k8s3j2wq:4f2a9c1e" : "postgres:16", id: "sha256:" + (built ? "a" : "b").repeat(64), running: true,
      project: "", env: "", resource: "", labels: c.labels, volumes: c.volumes, binds: c.binds, sources: [],
      digests: built ? [] : [`postgres@sha256:${"c".repeat(64)}`], local: built,
    };
  });
  const dirs = new Map<string, string[]>([[P.coolify, m.coolifyDirs.map((d) => d.name)]]);
  for (const d of m.coolifyDirs) if (d.subdirs.length) dirs.set(`${P.coolify}/${d.name}`, d.subdirs);
  dirs.set(`${P.coolify}/backups/databases`, [...new Set(m.dumpDirs.map((x) => x.split("/")[0]!))]);
  for (const x of m.dumpDirs) {
    const [team, db] = x.split("/");
    const k = `${P.coolify}/backups/databases/${team}`;
    dirs.set(k, [...(dirs.get(k) ?? []), db!]);
  }
  dirs.set(`${P.coolify}/backups/coolify`, m.coolifyDumpDirs);
  return restoreItems({ paths: MOCK_PATHS, records, dirs, saved: new Set(["a".repeat(64)]), own: ["/home/notes"] });
}
