/**
 * Finds what should be backed up and sorts it the way Coolify shows it:
 *
 *   Coolify itself                         /data/coolify/source, ssh, proxy, … + dumps of coolify-db
 *   <project> › <environment> › <resource>  its configuration folder, database dumps, volumes, bind mounts
 *   Not assigned                           folders of resources that no longer exist
 *   Not managed by Coolify / unused volumes
 *
 * The project/environment/resource of a container comes from the labels Coolify puts on every
 * container it deploys (coolify.projectName, coolify.environmentName, coolify.resourceName,
 * coolify.type, coolify.<type>Uuid – see coolify bootstrap/helpers/docker.php). Folders are tied to
 * a resource through it: volumes and bind mounts via the container using them,
 * /data/coolify/{applications,services,databases}/<uuid> via the uuid, and Coolify's database
 * dumps (/data/coolify/backups/databases/<team>/<name>-<container>) via the container name.
 *
 * Folders inside /data/coolify/{applications,services,databases,backups} carry a `root`: that
 * parent folder is backed up as a whole, and a deselected folder below it becomes an --exclude.
 * So anything new or unknown in there is backed up by default.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { DEV, INSTALL_DIR, P } from "../constants.ts";
import { isSafePath } from "../config/schema.ts";
import { t, type MessageKey } from "../i18n/index.ts";
import { sleep } from "../lib/format.ts";
import { which } from "../lib/fsutil.ts";
import { clean } from "../lib/text.ts";
import { run } from "../system/process.ts";

export interface ScanItem {
  path: string;
  label: string;
  /** Groups from the outside in, e.g. ["shop", "production", "api · App"] */
  tree: string[];
  hint: string;
  badge?: string;
  /** Backed up through this parent folder (a deselected item becomes an --exclude). */
  root?: string;
}

/**
 * What Docker still knows about: the mountpoints of all volumes and the sources of all bind mounts
 * of all containers (also stopped ones, also paths that do not exist right now). `ok` is false if
 * Docker could not be asked – then nothing may be treated as deleted.
 */
export interface DockerRefs { ok: boolean; refs: Set<string> }

export interface ContainerInfo {
  name: string; labels: Record<string, string>; volumes: string[]; binds: string[];
  /** Host paths of all mounts (a volume's mountpoint, a bind mount's source). */
  sources?: string[];
  running?: boolean;
}

/** A Coolify resource (application, service or standalone database), from a container's labels. */
export interface Resource { kind: "application" | "service" | "database"; uuid: string; project: string; env: string; name: string; dbType?: string; part?: string; pr?: number }

const COOLIFY_DIRS = ["source", "ssh", "applications", "databases", "services", "backups", "proxy", "sentinel", "metrics", "webhooks-during-maintenance"] as const;
const coolifyHint = (name: string) =>
  (COOLIFY_DIRS as readonly string[]).includes(name) ? t(`services.scan.coolify.${name}` as MessageKey) : "";
/** Folders with one subfolder per resource (named by its uuid). */
const PER_RESOURCE = { applications: "application", services: "service", databases: "database" } as const;

/** Bind mounts below these paths are system/runtime data and are never suggested. */
const SYSTEM_PREFIXES = [
  "/proc", "/sys", "/dev", "/run", "/var/run", "/etc", "/usr", "/lib", "/lib64", "/bin", "/sbin", "/boot", "/tmp",
  "/var/lib/docker", "/var/log", "/var/cache", "/var/tmp", "/snap", "/root/.ssh", INSTALL_DIR,
];
const DB_RE = /postgres|mysql|maria|mongo|redis|keydb|dragonfly|clickhouse|(^|[-_])db([-_]|$)/i;
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/;

/** Is a bind mount source a backup candidate? (no system path, not too high up, not inside /data/coolify) */
export function bindCandidate(src: string): boolean {
  if (!isSafePath(src)) return false;
  if (src === P.coolify || src.startsWith(P.coolify + "/")) return false; // already covered by /data/coolify
  if (SYSTEM_PREFIXES.some((p) => src === p || src.startsWith(p + "/"))) return false;
  if (src.split("/").filter(Boolean).length < 2) return false; // /home, /var, /opt … would be too broad
  return true;
}

/** The Coolify resource a container belongs to, or null (Coolify itself, or not deployed by Coolify). */
export function resourceOf(labels: Record<string, string>): Resource | null {
  const kind = labels["coolify.type"];
  if (kind !== "application" && kind !== "service" && kind !== "database") return null;
  const uuid = labels[`coolify.${kind}Uuid`] ?? "";
  const project = labels["coolify.projectName"] ?? "";
  if (!SAFE_NAME.test(uuid) || !project) return null;
  const pr = Number(labels["coolify.pullRequestId"] ?? 0);
  const dbType = (labels["coolify.database.subType"] ?? (labels["coolify.service.subType"] === "database" ? "database" : "")).replace(/^standalone-/, "");
  return {
    kind, uuid, project: clean(project), env: clean(labels["coolify.environmentName"] ?? "") || "-",
    name: clean(labels["coolify.resourceName"] ?? labels["coolify.name"] ?? uuid),
    dbType: dbType || undefined,
    part: labels["coolify.service.subName"] ? clean(labels["coolify.service.subName"]) : undefined,
    pr: Number.isInteger(pr) && pr > 0 ? pr : undefined,
  };
}

/** Coolify's own containers (coolify, coolify-db, coolify-redis, coolify-proxy, …). */
const isCoolifyItself = (c: ContainerInfo) => /^coolify(-|$)/.test(c.name) && !resourceOf(c.labels);

const groupName = {
  coolify: () => t("services.scan.tree.coolify"),
  unassigned: () => t("services.scan.tree.unassigned"),
  other: () => t("services.scan.tree.other"),
  unused: () => t("services.scan.tree.unused"),
};
const kindLabel = (r: Resource) =>
  r.kind === "database" ? (r.dbType ? r.dbType : t("services.scan.tree.database")) : t(`services.scan.tree.${r.kind}` as const);
const resourceTree = (r: Resource) => [r.project, r.env, `${r.name} · ${kindLabel(r)}`];

const volumeLabel = (name: string) => (/^[0-9a-f]{40,}$/.test(name) ? `${name.slice(0, 12)}… ${t("services.scan.anonymous")}` : clean(name));

export interface ScanInput {
  /** Folders directly in /data/coolify, with their subfolders. */
  coolifyDirs: { name: string; subdirs: string[] }[];
  /** Folders in /data/coolify/backups/databases/<team>/ ("<team>/<name>") and /data/coolify/backups/coolify/ */
  dumpDirs: string[];
  coolifyDumpDirs: string[];
  volumes: { name: string; mountpoint: string }[];
  containers: ContainerInfo[];
  /** keep a bind mount source? (exists and is a file/folder) */
  bindOk?: (src: string) => boolean;
}

/** Turns what was found into the grouped list (pure – the tests and DEV mode feed it directly). */
export function classify(input: ScanInput): ScanItem[] {
  const items: ScanItem[] = [];
  const byUuid = new Map<string, Resource>();
  const owner = new Map<string, { res: Resource | null; coolify: boolean; users: string[] }>(); // volume name / bind source → owner
  const dbContainers: { name: string; res: Resource }[] = [];
  for (const c of input.containers) {
    const res = resourceOf(c.labels);
    if (res && !byUuid.has(res.uuid)) byUuid.set(res.uuid, res);
    if (res && (res.kind === "database" || res.dbType || DB_RE.test(c.name))) dbContainers.push({ name: c.name, res });
    for (const key of [...c.volumes.map((v) => `v:${v}`), ...c.binds.map((b) => `b:${b}`)]) {
      const o = owner.get(key) ?? { res: null, coolify: false, users: [] };
      if (!o.res && res) o.res = res;
      if (isCoolifyItself(c)) o.coolify = true;
      if (!o.users.includes(c.name)) o.users.push(c.name);
      owner.set(key, o);
    }
  }
  const place = (o: { res: Resource | null; coolify: boolean; users: string[] } | undefined) =>
    o?.res ? resourceTree(o.res) : o?.coolify ? [groupName.coolify()] : o?.users.length ? [groupName.other()] : [groupName.unused()];

  // 1. /data/coolify
  for (const d of input.coolifyDirs) {
    const dir = `${P.coolify}/${d.name}`;
    if (!isSafePath(dir)) continue;
    const kind = PER_RESOURCE[d.name as keyof typeof PER_RESOURCE];
    if (kind && d.subdirs.length) {
      for (const uuid of d.subdirs) {
        const path = `${dir}/${uuid}`;
        if (!isSafePath(path)) continue;
        const res = byUuid.get(uuid);
        items.push(res
          ? { path, root: dir, tree: resourceTree(res), label: t("services.scan.item.config"), hint: t(`services.scan.coolify.${d.name}` as MessageKey) }
          : { path, root: dir, tree: [groupName.unassigned()], label: clean(`${d.name}/${uuid}`), hint: t("services.scan.item.noResource") });
      }
    } else if (d.name === "backups" && (input.dumpDirs.length || input.coolifyDumpDirs.length)) {
      for (const rel of input.dumpDirs) {
        const path = `${dir}/databases/${rel}`;
        if (!isSafePath(path)) continue;
        const folder = rel.split("/").pop() ?? rel;
        // Coolify names the folder "<name>-<container>" (container = uuid, or "<db>-<serviceUuid>" in a service)
        const hit = dbContainers.find((x) => folder === x.name || folder.endsWith(`-${x.name}`));
        items.push(hit
          ? { path, root: dir, tree: resourceTree(hit.res), label: t("services.scan.item.dumps"), hint: hit.res.part ? `→ ${hit.res.part}` : t("services.scan.item.dumpsHint"), badge: "DB" }
          : { path, root: dir, tree: [groupName.unassigned()], label: clean(`backups/${rel}`), hint: t("services.scan.item.dumpsNoResource"), badge: "DB" });
      }
      for (const rel of input.coolifyDumpDirs) {
        const path = `${dir}/coolify/${rel}`;
        if (isSafePath(path)) items.push({ path, root: dir, tree: [groupName.coolify()], label: t("services.scan.item.coolifyDumps"), hint: clean(rel), badge: "DB" });
      }
    } else {
      items.push({ path: dir, tree: [groupName.coolify()], label: clean(dir), hint: coolifyHint(d.name) });
    }
  }

  // 2. Docker volumes
  for (const v of input.volumes) {
    if (!v.name || !isSafePath(v.mountpoint)) continue;
    const o = owner.get(`v:${v.name}`);
    const users = o?.users ?? [];
    items.push({
      path: v.mountpoint, tree: place(o), label: t("services.scan.item.volume", { name: volumeLabel(v.name) }),
      hint: users.length ? "→ " + users.join(", ") : t("services.scan.unused"),
      badge: DB_RE.test(v.name) || users.some((u) => DB_RE.test(u)) || !!o?.res?.dbType ? "DB" : undefined,
    });
  }

  // 3. Bind mounts
  for (const [key, o] of owner) {
    if (!key.startsWith("b:")) continue;
    const src = key.slice(2);
    if (!bindCandidate(src) || (input.bindOk && !input.bindOk(src))) continue;
    items.push({ path: src, tree: place(o), label: t("services.scan.item.bind", { path: clean(src) }), hint: "→ " + o.users.join(", ") });
  }

  // Unique paths; Coolify first, then the projects, then everything not assigned.
  const seen = new Set<string>();
  const rank = (it: ScanItem) => {
    const g = it.tree[0];
    return g === groupName.coolify() ? 0 : g === groupName.unassigned() ? 2 : g === groupName.other() ? 3 : g === groupName.unused() ? 4 : 1;
  };
  // folders of Coolify first, then database dumps, volumes, bind mounts
  const order = (it: ScanItem) => (!it.badge && it.path.startsWith(P.coolify + "/") ? 0 : it.badge && it.root ? 1 : it.path.startsWith("/var/lib/docker") ? 2 : 3);
  return items
    .filter((i) => (seen.has(i.path) ? false : (seen.add(i.path), true)))
    .sort((a, b) => rank(a) - rank(b) || a.tree.join("\0").localeCompare(b.tree.join("\0")) || order(a) - order(b) || a.label.localeCompare(b.label));
}

const subdirs = (dir: string): string[] => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return []; }
};

/** Parses the `docker inspect` lines of dockerContainers() (pure – tested directly). */
export function parseInspect(out: string): ContainerInfo[] {
  const containers: ContainerInfo[] = [];
  for (const line of out.split("\n")) {
    const [rawName, mounts, json, running] = line.split("\t");
    if (!rawName || mounts === undefined) continue;
    let labels: Record<string, string> = {};
    try { const l = JSON.parse(json || "null"); if (l && typeof l === "object") labels = l as Record<string, string>; } catch { /* no labels */ }
    const c: ContainerInfo = { name: clean(rawName.replace(/^\//, "")), labels, volumes: [], binds: [], sources: [], running: running?.trim() === "true" };
    for (const m of mounts.split(";;").filter(Boolean)) {
      const [type, vname, src] = m.split("::");
      if (type === "volume" && vname) c.volumes.push(vname);
      else if (type === "bind" && src) c.binds.push(src);
      if ((type === "volume" || type === "bind") && src && isSafePath(src)) c.sources!.push(src);
    }
    containers.push(c);
  }
  return containers;
}

export async function dockerContainers(): Promise<{ containers: ContainerInfo[]; ok: boolean }> {
  if (DEV && !which("docker")) {
    const vols = new Map(mockInput().volumes.map((v) => [v.name, v.mountpoint]));
    const containers = mockInput().containers.map((c) => ({ ...c, running: true, sources: [...c.volumes.map((v) => vols.get(v) ?? ""), ...c.binds].filter(Boolean) }));
    return { containers, ok: true };
  }
  const ps = await run("docker", ["ps", "-aq"], { timeout: 15000 });
  const ids = ps.out.split(/\s+/).filter((x) => /^[0-9a-f]+$/.test(x));
  if (!ids.length) return { containers: [], ok: ps.code === 0 };
  // One line per container: name, mounts, labels as JSON (JSON never contains a raw tab or newline), running.
  const r = await run("docker", ["inspect", "--format", "{{.Name}}\t{{range .Mounts}}{{.Type}}::{{.Name}}::{{.Source}};;{{end}}\t{{json .Config.Labels}}\t{{.State.Running}}", ...ids], { timeout: 30000 });
  return { containers: parseInspect(r.out), ok: r.code === 0 };
}

const overlaps = (a: string, b: string) => a === b || a.startsWith(b + "/") || b.startsWith(a + "/");

/**
 * The running containers whose data lies in `paths` – they must be stopped while it is restored:
 * a mount (volume or bind) inside or above one of the paths, or – for Coolify's per-resource
 * folders (/data/coolify/applications/<uuid>, …) – the containers of that resource.
 */
export function containersUsing(containers: ContainerInfo[], paths: string[]): string[] {
  const hit = new Set<string>();
  for (const c of containers) {
    if (!c.running) continue;
    if ((c.sources ?? []).some((s) => paths.some((p) => overlaps(s, p)))) { hit.add(c.name); continue; }
    const res = resourceOf(c.labels);
    if (!res) continue;
    for (const p of paths) {
      // the folder above /data/coolify (or itself): every resource's configuration comes back
      if (P.coolify === p || P.coolify.startsWith(p + "/") || p === "/") { hit.add(c.name); break; }
      const m = /^\/data\/coolify\/(applications|services|databases)(?:\/([^/]+))?/.exec(p);
      if (m && PER_RESOURCE[m[1] as keyof typeof PER_RESOURCE] === res.kind && (!m[2] || m[2] === res.uuid)) { hit.add(c.name); break; }
    }
  }
  return [...hit].sort();
}

/** Containers to choose from (Settings → stop during backup), grouped like the path selection. */
export async function containerChoices(): Promise<{ name: string; tree: string[]; hint: string; db: boolean; running: boolean }[]> {
  const { containers } = await dockerContainers();
  return containers.map((c) => {
    const res = resourceOf(c.labels);
    return {
      name: c.name,
      tree: res ? resourceTree(res) : [isCoolifyItself(c) ? groupName.coolify() : groupName.other()],
      hint: [res?.part, c.running ? "" : t("services.scan.stopped")].filter(Boolean).join(" · "),
      db: !!(res?.kind === "database" || res?.dbType || DB_RE.test(c.name)),
      running: !!c.running,
    };
  }).sort((a, b) => a.tree.join("\0").localeCompare(b.tree.join("\0")) || a.name.localeCompare(b.name));
}

export async function scanPaths(): Promise<ScanItem[]> {
  return (await scanAll()).items;
}

/** The scan plus what Docker still references (for the nightly rescan). */
export async function scanAll(): Promise<{ items: ScanItem[]; docker: DockerRefs | null }> {
  const input: ScanInput = { coolifyDirs: [], dumpDirs: [], coolifyDumpDirs: [], volumes: [], containers: [] };
  if (existsSync(P.coolify)) {
    for (const name of subdirs(P.coolify)) {
      input.coolifyDirs.push({ name, subdirs: name in PER_RESOURCE ? subdirs(`${P.coolify}/${name}`) : [] });
    }
    const teams = `${P.coolify}/backups/databases`;
    for (const team of subdirs(teams)) for (const db of subdirs(`${teams}/${team}`)) input.dumpDirs.push(`${team}/${db}`);
    input.coolifyDumpDirs = subdirs(`${P.coolify}/backups/coolify`);
  }
  let docker: DockerRefs | null = null;
  if (which("docker")) {
    const cs = await dockerContainers();
    input.containers = cs.containers;
    const ls = await run("docker", ["volume", "ls", "-q"], { timeout: 15000 });
    const names = ls.out.split(/\s+/).filter(Boolean);
    docker = { ok: cs.ok && ls.code === 0, refs: new Set(cs.containers.flatMap((c) => c.binds)) };
    if (names.length) {
      const r = await run("docker", ["volume", "inspect", "--format", "{{.Name}}|{{.Mountpoint}}", ...names], { timeout: 30000 });
      if (r.code !== 0) docker.ok = false;
      for (const line of r.out.split("\n")) {
        const sep = line.indexOf("|");
        if (sep < 0) continue;
        const name = line.slice(0, sep).trim();
        const mountpoint = line.slice(sep + 1).trim();
        if (mountpoint) docker.refs.add(mountpoint);
        if (name) input.volumes.push({ name, mountpoint });
      }
    }
  }
  // only real files/folders (no sockets, devices, vanished paths)
  input.bindOk = DEV ? undefined : (src) => { try { const st = lstatSync(src); return st.isDirectory() || st.isFile(); } catch { return false; } };
  const items = classify(input);
  if (DEV && !items.length) return { items: mockItems(), docker };
  return { items, docker };
}

/**
 * Was a backup path deleted together with its app? True if Docker answered and neither a volume
 * nor a container refers to it any more. Coolify's own folders never count as "deleted with the app".
 */
export function removedWithApp(p: string, docker: DockerRefs | null): boolean {
  if (!docker?.ok) return false;
  if (p === P.coolify || p.startsWith(P.coolify + "/")) return false;
  return !docker.refs.has(p);
}

/** Example data for DEV mode on machines without Coolify/Docker – a small, realistic server. */
export function mockInput(): ScanInput {
  const app = (uuid: string, project: string, env: string, name: string, extra: Record<string, string> = {}) =>
    ({ "coolify.type": "application", "coolify.applicationUuid": uuid, "coolify.projectName": project, "coolify.environmentName": env, "coolify.resourceName": name, ...extra });
  const db = (uuid: string, project: string, env: string, name: string, type: string) =>
    ({ "coolify.type": "database", "coolify.databaseUuid": uuid, "coolify.projectName": project, "coolify.environmentName": env, "coolify.resourceName": name, "coolify.database.subType": `standalone-${type}` });
  const svc = (uuid: string, project: string, env: string, name: string, part: string, subType: string) =>
    ({ "coolify.type": "service", "coolify.serviceUuid": uuid, "coolify.projectName": project, "coolify.environmentName": env, "coolify.resourceName": name, "coolify.service.subName": part, "coolify.service.subType": subType });
  const vol = (n: string) => ({ name: n, mountpoint: `/var/lib/docker/volumes/${n}/_data` });
  return {
    coolifyDirs: [
      { name: "source", subdirs: [] }, { name: "ssh", subdirs: [] }, { name: "proxy", subdirs: [] },
      { name: "applications", subdirs: ["k8s3j2wq", "x7d1m0pa", "gone4711"] },
      { name: "databases", subdirs: ["a1b2c3d4"] },
      { name: "services", subdirs: ["zz9q1w2e"] },
      { name: "backups", subdirs: [] },
    ],
    dumpDirs: ["my-team-0/shop-db-a1b2c3d4", "my-team-0/plausible-postgresql-zz9q1w2e"],
    coolifyDumpDirs: ["coolify-db-203-0-113-10"],
    volumes: ["coolify-db", "coolify-redis", "shop-uploads-k8s3j2wq", "shop-db-data-a1b2c3d4", "plausible-events-zz9q1w2e", "plausible-db-zz9q1w2e", "old-test-volume"].map(vol),
    containers: [
      { name: "coolify", labels: {}, volumes: [], binds: [] },
      { name: "coolify-db", labels: {}, volumes: ["coolify-db"], binds: [] },
      { name: "coolify-redis", labels: {}, volumes: ["coolify-redis"], binds: [] },
      { name: "k8s3j2wq", labels: app("k8s3j2wq", "shop", "production", "shop-frontend"), volumes: ["shop-uploads-k8s3j2wq"], binds: ["/srv/shop/media"] },
      { name: "x7d1m0pa", labels: app("x7d1m0pa", "shop", "staging", "shop-frontend"), volumes: [], binds: [] },
      { name: "a1b2c3d4", labels: db("a1b2c3d4", "shop", "production", "shop-db", "postgresql"), volumes: ["shop-db-data-a1b2c3d4"], binds: [] },
      { name: "plausible-zz9q1w2e", labels: svc("zz9q1w2e", "analytics", "production", "plausible", "plausible", "application"), volumes: [], binds: [] },
      { name: "postgresql-zz9q1w2e", labels: svc("zz9q1w2e", "analytics", "production", "plausible", "postgresql", "database"), volumes: ["plausible-db-zz9q1w2e"], binds: [] },
      { name: "clickhouse-zz9q1w2e", labels: svc("zz9q1w2e", "analytics", "production", "plausible", "clickhouse", "database"), volumes: ["plausible-events-zz9q1w2e"], binds: [] },
      { name: "nextcloud-manual", labels: {}, volumes: [], binds: ["/srv/nextcloud"] },
    ],
  };
}

export const mockItems = (): ScanItem[] => classify(mockInput());

/** Computes sizes in the background (4 in parallel); onUpdate after every result. */
export function computeSizes(targets: { value: string; size?: number }[], onUpdate: () => void) {
  let cancelled = false;
  let done = 0;
  const abort = new AbortController();
  const queue = [...targets];
  const hasDu = !!which("du");
  const worker = async () => {
    for (let it = queue.shift(); it && !cancelled; it = queue.shift()) {
      if (DEV && !existsSync(it.value)) {
        const h = createHash("md5").update(it.value).digest();
        await sleep(60 + (h[3]! % 5) * 60);
        it.size = (h[0]! * 256 + h[1]!) * (h[2]! % 3 === 0 ? 400_000 : 9_000);
      } else if (hasDu) {
        const r = await run("du", ["-sk", it.value], { timeout: 120000, signal: abort.signal });
        const kb = parseInt(r.out, 10);
        if (!cancelled && !Number.isNaN(kb)) it.size = kb * 1024;
      }
      done++;
      if (!cancelled) onUpdate();
    }
  };
  for (let i = 0; i < 4; i++) void worker();
  return {
    /** Also kills running du processes (large folders can take minutes). */
    cancel: () => { cancelled = true; abort.abort(); },
    status: () => (done < targets.length ? t("services.scan.sizes", { done, total: targets.length }) : ""),
  };
}

/** Removes paths that already lie below another chosen path. */
export function dedupeNested(paths: string[]): string[] {
  const sorted = [...new Set(paths)].sort();
  return sorted.filter((p) => !sorted.some((o) => o !== p && p.startsWith(o.endsWith("/") ? o : o + "/")));
}

/** `p` itself or one of its parent folders is in `set`. */
export function covered(p: string, set: Set<string>): boolean {
  if (set.has(p)) return true;
  for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/", i - 1)) if (set.has(p.slice(0, i))) return true;
  return false;
}

/**
 * The selection as backup.sh needs it: the folders to back up (an item inside a per-resource
 * folder brings its parent folder) – deselected items below them become excludes.
 */
export function selectionToPaths(items: ScanItem[], isChecked: (it: ScanItem) => boolean): { paths: string[]; excluded: string[] } {
  const paths = new Set<string>();
  const excluded: string[] = [];
  for (const it of items) {
    if (isChecked(it)) paths.add(it.root ?? it.path);
    else excluded.push(it.path);
  }
  return { paths: [...paths], excluded };
}

/** Deselected paths that lie inside a backed-up folder – they become restic --exclude rules. */
export const pathExcludes = (paths: string[], excluded: string[]) =>
  [...new Set(excluded)].filter((e) => paths.some((p) => e.startsWith(p.endsWith("/") ? p : p + "/"))).sort();

/**
 * Reconciles a scan with the config (pure function, used by --rescan):
 * - new paths are added (if autoInclude and not deselected before); new folders inside a backed-up
 *   per-resource folder are backed up anyway – without autoInclude they are excluded instead
 * - vanished paths whose container/volume was deleted (`deleted`) are removed AND forgotten, so they
 *   are recognised again if they come back – no warning, the app is simply gone
 * - other vanished paths stay in the backup (`missing`): backup.sh skips them and only warns if
 *   they are still missing at the next backup
 */
export function planRescan(
  conf: { paths: string[]; known: string[]; excluded: string[] },
  items: ScanItem[],
  autoInclude: boolean,
  exists: (p: string) => boolean,
  deleted: (p: string) => boolean = () => false,
) {
  const known = new Set(conf.known);
  const excluded = new Set(conf.excluded);
  const fresh = items.filter((i) => !covered(i.path, known));
  const vanished = conf.paths.filter((p) => !exists(p));
  const gone = vanished.filter(deleted);
  const missing = vanished.filter((p) => !gone.includes(p));
  const paths = conf.paths.filter((p) => !gone.includes(p));
  const nextExcluded = [...conf.excluded];
  const added: ScanItem[] = [];
  const skipped: ScanItem[] = [];
  for (const f of fresh) {
    if (autoInclude && !excluded.has(f.path)) { paths.push(f.root ?? f.path); added.push(f); continue; }
    skipped.push(f);
    // inside a folder that is backed up as a whole: "only report" means it must be left out explicitly
    if (!autoInclude && f.root && paths.includes(f.root) && !excluded.has(f.path)) nextExcluded.push(f.path);
  }
  const nextKnown = new Set(conf.known.filter((p) => !gone.includes(p)));
  if (autoInclude) for (const f of fresh) nextKnown.add(f.path);
  const next = { paths: [...new Set(paths)], known: [...nextKnown], excluded: nextExcluded };
  const changed = JSON.stringify(next.paths) !== JSON.stringify(conf.paths) || JSON.stringify(next.known) !== JSON.stringify(conf.known) ||
    next.excluded.length !== conf.excluded.length;
  return { ...next, added, skipped, gone, missing, changed };
}
