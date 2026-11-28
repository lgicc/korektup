import { describe, expect, test } from "bun:test";
import {
  bindCandidate, classify, containersUsing, dedupeNested, mockInput, parseInspect, pathExcludes, planRescan, removedWithApp, resourceOf, selectionToPaths,
  type ContainerInfo, type ScanItem,
} from "../src/services/scan.ts";

const item = (p: string, root?: string): ScanItem => ({ path: p, label: p, tree: ["G"], hint: "", root });

describe("scan", () => {
  test("bindCandidate filters system and overly broad paths", () => {
    for (const p of ["/srv/uploads", "/home/app/data", "/opt/stack/files"]) expect(bindCandidate(p)).toBe(true);
    for (const p of ["/", "/home", "/var", "/etc/nginx", "/var/run/docker.sock", "/var/lib/docker/volumes/x", "/var/log/app", "/proc/1", "/data/coolify/proxy", "/opt/korektup/x", "/root/.ssh/id", "/srv/../etc/x", "relative"]) {
      expect(bindCandidate(p)).toBe(false);
    }
  });

  test("dedupeNested removes contained subfolders", () => {
    expect(dedupeNested(["/a/b", "/a", "/ab", "/c/d", "/a/b/c", "/c/d"])).toEqual(["/a", "/ab", "/c/d"]);
  });

  test("new paths are added, deselected ones are not", () => {
    const r = planRescan({ paths: ["/a"], known: ["/a", "/x"], excluded: ["/x", "/new-but-deselected"] }, [item("/a"), item("/x"), item("/b"), item("/new-but-deselected")], true, () => true);
    expect(r.paths).toEqual(["/a", "/b"]);
    expect(r.added.map((i) => i.path)).toEqual(["/b"]);
    expect(r.skipped.map((i) => i.path)).toEqual(["/new-but-deselected"]);
    expect(r.changed).toBe(true);
  });

  test("without autoInclude new paths are only reported, again on the next run", () => {
    const r = planRescan({ paths: ["/a"], known: ["/a"], excluded: [] }, [item("/a"), item("/b")], false, () => true);
    expect(r.paths).toEqual(["/a"]);
    expect(r.known).toEqual(["/a"]);
    expect(r.skipped.map((i) => i.path)).toEqual(["/b"]);
    expect(r.changed).toBe(false);
  });

  test("a path that is only missing stays in the backup (backup.sh warns if it stays missing)", () => {
    const start = { paths: ["/a", "/vol"], known: ["/a", "/vol"], excluded: [] };
    const r = planRescan(start, [item("/a")], true, (p) => p !== "/vol", () => false);
    expect(r.paths).toEqual(["/a", "/vol"]);
    expect(r.known).toEqual(["/a", "/vol"]);
    expect(r.missing).toEqual(["/vol"]);
    expect(r.gone).toEqual([]);
    expect(r.changed).toBe(false);
    // without the "deleted" check nothing is ever dropped
    expect(planRescan(start, [item("/a")], true, (p) => p !== "/vol").paths).toEqual(["/a", "/vol"]);
  });

  test("deleted with its app: only if Docker answered and nothing refers to the path any more", () => {
    const docker = { ok: true, refs: new Set(["/var/lib/docker/volumes/db/_data", "/srv/still-mounted"]) };
    expect(removedWithApp("/var/lib/docker/volumes/gone/_data", docker)).toBe(true);   // volume deleted
    expect(removedWithApp("/srv/old-app-files", docker)).toBe(true);                   // no container mounts it
    expect(removedWithApp("/var/lib/docker/volumes/db/_data", docker)).toBe(false);    // volume exists, folder missing
    expect(removedWithApp("/srv/still-mounted", docker)).toBe(false);                  // container still wants it
    expect(removedWithApp("/data/coolify/backups", docker)).toBe(false);               // Coolify's own folders
    expect(removedWithApp("/srv/old-app-files", { ok: false, refs: new Set() })).toBe(false); // Docker down
    expect(removedWithApp("/srv/old-app-files", null)).toBe(false);                    // no Docker
  });

  test("a path deleted with its app is dropped and added again when it returns", () => {
    const start = { paths: ["/a", "/vol"], known: ["/a", "/vol"], excluded: [] };
    const gone = planRescan(start, [item("/a")], true, (p) => p !== "/vol", (p) => p === "/vol");
    expect(gone.paths).toEqual(["/a"]);
    expect(gone.known).toEqual(["/a"]);
    expect(gone.gone).toEqual(["/vol"]);
    const back = planRescan({ paths: gone.paths, known: gone.known, excluded: gone.excluded }, [item("/a"), item("/vol")], true, () => true);
    expect(back.paths).toEqual(["/a", "/vol"]);
    expect(back.added.map((i) => i.path)).toEqual(["/vol"]);
  });

  test("new folders inside a backed-up Coolify folder: included anyway, excluded when only reported", () => {
    const apps = "/data/coolify/applications";
    const start = { paths: [apps], known: [`${apps}/a`], excluded: [] };
    const items = [item(`${apps}/a`, apps), item(`${apps}/b`, apps)];
    const auto = planRescan(start, items, true, () => true);
    expect(auto.paths).toEqual([apps]);
    expect(auto.added.map((i) => i.path)).toEqual([`${apps}/b`]);
    expect(auto.excluded).toEqual([]);
    const report = planRescan(start, items, false, () => true);
    expect(report.excluded).toEqual([`${apps}/b`]);
    expect(report.changed).toBe(true);
    // an old config that knew the whole folder does not see its subfolders as new
    expect(planRescan({ paths: [apps], known: [apps], excluded: [] }, items, false, () => true).skipped).toEqual([]);
  });
});

describe("Coolify tree", () => {
  const items = classify(mockInput());
  const at = (p: string) => items.find((i) => i.path === p)!;

  test("labels: project, environment, resource, only real Coolify resources", () => {
    const r = resourceOf({ "coolify.type": "database", "coolify.databaseUuid": "a1b2", "coolify.projectName": "shop", "coolify.environmentName": "production", "coolify.resourceName": "shop-db", "coolify.database.subType": "standalone-postgresql" });
    expect(r).toMatchObject({ kind: "database", uuid: "a1b2", project: "shop", env: "production", name: "shop-db", dbType: "postgresql" });
    expect(resourceOf({})).toBeNull();
    expect(resourceOf({ "coolify.type": "application", "coolify.applicationUuid": "$(id)", "coolify.projectName": "x" })).toBeNull();
    expect(resourceOf({ "coolify.type": "proxy", "coolify.projectName": "x" })).toBeNull();
  });

  test("Coolify 4.3 labels (numeric id, uuid in coolify.name)", () => {
    const labels = {
      "coolify.applicationId": "14", "coolify.name": "roeody3ewwqlidu8em9llnwn", "coolify.type": "application",
      "coolify.projectName": "jomawo-app", "coolify.environmentName": "production", "coolify.resourceName": "s3-storage",
    };
    const name = "roeody3ewwqlidu8em9llnwn-195048302257";
    expect(resourceOf(labels, name)).toMatchObject({ kind: "application", uuid: "roeody3ewwqlidu8em9llnwn", name: "s3-storage" });
    expect(resourceOf({ ...labels, "coolify.name": undefined! }, name)?.uuid).toBe("roeody3ewwqlidu8em9llnwn");
    const svc = { "coolify.type": "service", "coolify.serviceId": "3", "coolify.name": "minio-xkxgfxevxsimydpfht6xgxzi", "coolify.projectName": "p" };
    expect(resourceOf(svc)?.uuid).toBe("xkxgfxevxsimydpfht6xgxzi");
    const db = { "coolify.type": "database", "coolify.projectName": "p", "coolify.database.subType": "standalone-postgresql" };
    expect(resourceOf(db, "a1b2c3d4")?.uuid).toBe("a1b2c3d4");

    const tree = classify({
      coolifyDirs: [{ name: "applications", subdirs: ["roeody3ewwqlidu8em9llnwn"] }], dumpDirs: [], coolifyDumpDirs: [],
      volumes: [{ name: "roeody3ewwqlidu8em9llnwn-rustfs-data", mountpoint: "/var/lib/docker/volumes/roeody3ewwqlidu8em9llnwn-rustfs-data/_data" }],
      containers: [{ name, labels, volumes: ["roeody3ewwqlidu8em9llnwn-rustfs-data"], binds: [] }],
    });
    expect(tree.map((i) => i.tree)).toEqual([["jomawo-app", "production", "s3-storage · App"], ["jomawo-app", "production", "s3-storage · App"]]);
  });

  test("folders are grouped under the resource that uses them", () => {
    expect(at("/data/coolify/applications/k8s3j2wq").tree).toEqual(["shop", "production", "shop-frontend · App"]);
    expect(at("/data/coolify/applications/k8s3j2wq").root).toBe("/data/coolify/applications");
    expect(at("/var/lib/docker/volumes/shop-uploads-k8s3j2wq/_data").tree).toEqual(["shop", "production", "shop-frontend · App"]);
    expect(at("/srv/shop/media").tree).toEqual(["shop", "production", "shop-frontend · App"]);
    expect(at("/data/coolify/applications/x7d1m0pa").tree).toEqual(["shop", "staging", "shop-frontend · App"]);
    // standalone database: dump folder "<name>-<uuid>", volume, config
    const db = ["shop", "production", "shop-db · postgresql"];
    expect(at("/data/coolify/backups/databases/my-team-0/shop-db-a1b2c3d4").tree).toEqual(db);
    expect(at("/data/coolify/backups/databases/my-team-0/shop-db-a1b2c3d4").root).toBe("/data/coolify/backups");
    expect(at("/data/coolify/databases/a1b2c3d4").tree).toEqual(db);
    // service: every part ends up at the service, the dump folder via "<db>-<serviceUuid>"
    const svc = ["analytics", "production", "plausible · Service"];
    expect(at("/data/coolify/services/zz9q1w2e").tree).toEqual(svc);
    expect(at("/var/lib/docker/volumes/plausible-events-zz9q1w2e/_data").tree).toEqual(svc);
    expect(at("/data/coolify/backups/databases/my-team-0/plausible-postgresql-zz9q1w2e").tree).toEqual(svc);
  });

  test("Coolify itself, deleted resources, other containers, unused volumes", () => {
    expect(at("/data/coolify/source").tree).toEqual(["Coolify itself"]);
    expect(at("/var/lib/docker/volumes/coolify-db/_data").tree).toEqual(["Coolify itself"]);
    expect(at("/data/coolify/backups/coolify/coolify-db-203-0-113-10").tree).toEqual(["Coolify itself"]);
    expect(at("/data/coolify/applications/gone4711").tree[0]).toMatch(/^Not assigned/);
    expect(at("/srv/nextcloud").tree).toEqual(["Not deployed by Coolify"]);
    expect(at("/var/lib/docker/volumes/old-test-volume/_data").tree).toEqual(["Unused volumes"]);
    // per-resource folders are never offered as a whole
    expect(items.some((i) => i.path === "/data/coolify/applications" || i.path === "/data/coolify/backups")).toBe(false);
    // Coolify first, unassigned at the end
    expect(items[0]!.tree[0]).toBe("Coolify itself");
    expect(items.at(-1)!.tree[0]).toBe("Unused volumes");
  });

  test("selection → backed-up folders plus excludes below them", () => {
    const off = new Set(["/data/coolify/applications/x7d1m0pa", "/data/coolify/backups/databases/my-team-0/shop-db-a1b2c3d4", "/var/lib/docker/volumes/old-test-volume/_data"]);
    const sel = selectionToPaths(items, (i) => !off.has(i.path));
    expect(sel.paths).toContain("/data/coolify/applications");
    expect(sel.paths).toContain("/data/coolify/backups");
    expect(sel.paths).not.toContain("/data/coolify/applications/k8s3j2wq");
    expect(sel.paths).not.toContain("/var/lib/docker/volumes/old-test-volume/_data");
    expect(pathExcludes(sel.paths, sel.excluded)).toEqual([
      "/data/coolify/applications/x7d1m0pa", "/data/coolify/backups/databases/my-team-0/shop-db-a1b2c3d4",
    ]);
    // all of one folder deselected → the folder is not backed up at all
    const noApps = selectionToPaths(items, (i) => !i.path.startsWith("/data/coolify/applications/"));
    expect(noApps.paths).not.toContain("/data/coolify/applications");
  });
});

describe("containers", () => {
  test("docker inspect lines: running state and all mount sources", () => {
    const out = '/shop\tvolume::shop-data::/var/lib/docker/volumes/shop-data/_data;;bind::::/srv/media;;\t{"coolify.type":"application"}\ttrue\n/old\t\tnull\tfalse\n';
    const [a, b] = parseInspect(out);
    expect(a).toMatchObject({ name: "shop", running: true, volumes: ["shop-data"], binds: ["/srv/media"], sources: ["/var/lib/docker/volumes/shop-data/_data", "/srv/media"] });
    expect(b).toMatchObject({ name: "old", running: false, sources: [] });
  });
  const C = (name: string, sources: string[], labels: Record<string, string> = {}, running = true): ContainerInfo =>
    ({ name, labels, volumes: [], binds: [], sources, running });
  const app = (uuid: string) => ({ "coolify.type": "application", "coolify.applicationUuid": uuid, "coolify.projectName": "shop", "coolify.resourceName": "x" });
  const list = [
    C("shop", ["/var/lib/docker/volumes/shop/_data"], app("k8s3j2wq")),
    C("blog", ["/var/lib/docker/volumes/blog/_data"], app("x7d1m0pa")),
    C("nc", ["/srv/nextcloud"]),
    C("stopped", ["/srv/nextcloud"], {}, false),
  ];
  test("a mount inside or above a restored path; stopped containers and unrelated paths hit nothing", () => {
    expect(containersUsing(list, ["/var/lib/docker/volumes/shop/_data"])).toEqual(["shop"]);
    expect(containersUsing(list, ["/srv/nextcloud/data"])).toEqual(["nc"]);
    expect(containersUsing(list, ["/var/lib/docker/volumes"])).toEqual(["blog", "shop"]);
    expect(containersUsing(list, ["/etc/nginx"])).toEqual([]);
  });
  test("Coolify's per-resource folder belongs to the resource's containers", () => {
    expect(containersUsing(list, ["/data/coolify/applications/k8s3j2wq"])).toEqual(["shop"]);
    expect(containersUsing(list, ["/data/coolify/applications"])).toEqual(["blog", "shop"]);
    expect(containersUsing(list, ["/data/coolify/databases"])).toEqual([]);
  });
});
