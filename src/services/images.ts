import { IMAGE_TAG, P } from "../constants.ts";
import { isSafePath } from "../config/schema.ts";
import { clean } from "../lib/text.ts";
import type { ContainerInfo } from "./scan.ts";

export interface ImageRecord {
  container: string; ref: string; id: string; running: boolean;
  project: string; env: string; resource: string;
  /** what the container mounted at backup time, so a restore can group a snapshot like the backup selection */
  labels: Record<string, string>; volumes: string[]; binds: string[]; sources: string[];
  digests: string[]; local: boolean;
}

/** The labels resourceOf() needs. Only these: other labels (traefik, caddy) can hold auth hashes. */
export const LABEL_KEYS = [
  "coolify.type", "coolify.applicationUuid", "coolify.serviceUuid", "coolify.databaseUuid", "coolify.name",
  "coolify.projectName", "coolify.environmentName", "coolify.resourceName", "coolify.pullRequestId",
  "coolify.database.subType", "coolify.service.subName", "coolify.service.subType",
] as const;

/** One "c" line of images.tsv per container (docker inspect --format), fields separated by tabs. */
export const CONTAINER_FMT = [
  "c", "{{.Name}}", "{{.Config.Image}}", "{{.Image}}", "{{.State.Running}}",
  "{{range .Mounts}}{{.Type}}::{{.Name}}::{{.Source}};;{{end}}",
  ...LABEL_KEYS.map((k) => `{{index .Config.Labels "${k}"}}`),
].join("\t");

const ID = /^sha256:[0-9a-f]{64}$/;
/**
 * Coolify tags what it builds "<uuid>:<commit>" (or "<uuid>_<service>"). With Docker's containerd
 * image store even such local builds get a RepoDigest, so a digest alone does not mean "pullable".
 * Must match COOLIFY_BUILT_RE in save_images (generators/backup-script.ts).
 */
export const COOLIFY_BUILT = /^[a-z0-9]{24}([_-][a-z0-9_.-]+)?:/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,255}$/;
export const isImageRef = (s: string) => REF.test(s);

/** Reads images.tsv as backup.sh writes it (write_images in generators/backup-script.ts). */
export function parseImages(text: string): ImageRecord[] {
  const lines = text.split("\n");
  if (!lines[0]?.startsWith("korektup-images\t")) return [];
  const digests = new Map<string, string[]>();
  for (const l of lines) {
    const [kind, id, dig, tags] = l.split("\t");
    if (kind !== "i" || !id || !ID.test(id)) continue;
    const built = (tags ?? "").split(" ").some((x) => COOLIFY_BUILT.test(x));
    digests.set(id, built ? [] : (dig ?? "").split(" ").filter((d) => REF.test(d) && d.includes("@sha256:")));
  }
  const res: ImageRecord[] = [];
  for (const l of lines) {
    const [kind, name, ref, id, running, mounts, ...vals] = l.split("\t");
    if (kind !== "c" || !name || !ref || !id || !REF.test(ref) || !ID.test(id)) continue;
    const labels: Record<string, string> = {};
    LABEL_KEYS.forEach((k, i) => { if (vals[i]) labels[k] = vals[i]!; });
    const volumes: string[] = [];
    const binds: string[] = [];
    const sources: string[] = [];
    for (const m of (mounts ?? "").split(";;").filter(Boolean)) {
      const [type, vname, src] = m.split("::");
      if (!src || !isSafePath(src)) continue;
      sources.push(src);
      if (type === "volume" && vname && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(vname)) volumes.push(vname);
      else if (type === "bind") binds.push(src);
    }
    const dig = digests.get(id) ?? [];
    res.push({
      container: clean(name.replace(/^\//, "")), ref, id, running: running === "true",
      project: clean(labels["coolify.projectName"] ?? ""), env: clean(labels["coolify.environmentName"] ?? ""),
      resource: clean(labels["coolify.resourceName"] ?? ""),
      labels, volumes, binds, sources, digests: dig, local: !dig.length,
    });
  }
  return res;
}

/** Where versions before image snapshots saved a self-built image inside the main snapshot. */
export const tarOf = (r: { id: string }) => `${P.imagesDir}/${r.id.slice(7)}.tar`;

export interface ImageSnap { id: string; hex: string; time: number }
const IMAGE_FILE = /^\/([0-9a-f]{64})\.tar$/;

/** Image snapshots as save_images in backup.sh makes them: tag IMAGE_TAG, one file "/<id hex>.tar". Newest first. */
export function parseImageSnaps(json: string): ImageSnap[] {
  let arr: unknown;
  try { arr = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const res: ImageSnap[] = [];
  for (const x of arr as Record<string, unknown>[]) {
    if (!Array.isArray(x.tags) || !x.tags.includes(IMAGE_TAG) || typeof x.id !== "string" || !/^[0-9a-f]{64}$/.test(x.id)) continue;
    const paths = Array.isArray(x.paths) ? x.paths : [];
    const m = paths.length === 1 ? IMAGE_FILE.exec(String(paths[0])) : null;
    const time = Date.parse(String(x.time ?? ""));
    if (m && Number.isFinite(time)) res.push({ id: x.id, hex: m[1]!, time: Math.floor(time / 1000) });
  }
  return res.sort((a, b) => b.time - a.time);
}

/** Image snapshots no remaining backup lists in its images.tsv, and older duplicates of one image. `snaps` newest first, as parseImageSnaps returns them. */
export function orphanImageSnaps(snaps: ImageSnap[], used: Set<string>): ImageSnap[] {
  const kept = new Set<string>();
  return snaps.filter((s) => {
    if (used.has(s.hex) && !kept.has(s.hex)) { kept.add(s.hex); return false; }
    return true;
  });
}

/** "repo" of a reference: a ":tag" after the last "/" is cut off (a ":port" before it stays). */
export const repoOf = (ref: string) => {
  const at = ref.split("@")[0]!;
  const slash = at.lastIndexOf("/");
  const colon = at.lastIndexOf(":");
  return colon > slash ? at.slice(0, colon) : at;
};

/** The exact image to pin in Coolify, or null for an image built on the server (no registry digest). */
export function pinRef(r: ImageRecord): string | null {
  if (!r.digests.length) return null;
  const repo = repoOf(r.ref);
  return r.digests.find((d) => repoOf(d) === repo) ?? r.digests[0]!;
}

const overlaps = (a: string, b: string) => b === "/" || a === b || a.startsWith(b + "/") || b.startsWith(a + "/");

/** Containers whose data lies in the restored paths, one per Coolify resource part. */
export function relevantImages(records: ImageRecord[], roots: string[]): ImageRecord[] {
  const seen = new Set<string>();
  return records
    .filter((r) => r.sources.some((s) => roots.some((p) => overlaps(s, p))))
    .filter((r) => {
      const k = r.resource ? `${r.project}\0${r.env}\0${r.resource}\0${r.ref}` : r.container;
      return seen.has(k) ? false : (seen.add(k), true);
    });
}

/** Does the matching container run a different image now? undefined: no such container any more. */
export function changedSince(r: ImageRecord, now: ContainerInfo[]): boolean | undefined {
  const c = now.find((x) => x.name === r.container) ??
    (r.resource ? now.find((x) => x.labels["coolify.resourceName"] === r.resource && x.labels["coolify.projectName"] === r.project && x.image === r.ref) : undefined);
  if (!c?.imageId) return undefined;
  return c.imageId !== r.id;
}
