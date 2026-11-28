import { describe, expect, test } from "bun:test";
import { globEscape } from "../src/lib/shell.ts";
import { within } from "../src/lib/paths.ts";
import { dryRunDeletion, includeArgs, lsFileSize } from "../src/screens/restore.ts";
import { mockRestoreItems, restoreItems } from "../src/services/restore-tree.ts";

describe("restore tree", () => {
  const items = mockRestoreItems();
  const at = (p: string) => items.find((i) => i.path === p);

  test("snapshot contents are grouped like the backup selection, with the saved image under its app", () => {
    const app = ["shop", "production", "shop-frontend · App"];
    expect(at("/data/coolify/applications/k8s3j2wq")?.tree).toEqual(app);
    expect(at("/var/lib/docker/volumes/shop-uploads-k8s3j2wq/_data")?.tree).toEqual(app);
    expect(at("/srv/shop/media")?.tree).toEqual(app);
    const img = items.find((i) => i.image?.local);
    expect(img).toMatchObject({ tree: app, badge: "IMG", hint: "k8s3j2wq:4f2a9c1e" });
    expect(items.filter((i) => i.image?.local)).toHaveLength(1);
    // registry images of Coolify resources (not Coolify itself), one per service part
    const reg = items.filter((i) => i.image && !i.image.local);
    expect(reg.map((i) => `${i.tree.at(-1)} › ${i.label}`).sort()).toEqual([
      "plausible · Service › Image version clickhouse (registry)",
      "plausible · Service › Image version plausible (registry)",
      "plausible · Service › Image version postgresql (registry)",
      "shop-db · postgresql › Image version (registry)",
      "shop-frontend · App › Image version (registry)",
    ]);
    expect(reg.find((i) => i.tree.at(-1) === "shop-frontend · App")!.tree).toEqual(["shop", "staging", "shop-frontend · App"]);
    expect(reg.every((i) => i.hint === `postgres@sha256:${"c".repeat(64)}`)).toBe(true);
    expect(at("/data/coolify/backups/databases/my-team-0/shop-db-a1b2c3d4")?.tree).toEqual(["shop", "production", "shop-db · postgresql"]);
  });

  test("own folders get their own group; each group is drawn once (equal trees adjacent)", () => {
    expect(at("/home/notes")?.tree).toEqual(["Own folders"]);
    const keys = items.map((i) => i.tree.join("/"));
    const runs = keys.filter((k, n) => k !== keys[n - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });

  test("only what is in the snapshot; old snapshots without a container list still work", () => {
    const r = restoreItems({ paths: ["/srv/x", "/var/lib/docker/volumes/v1/_data"], records: [], dirs: new Map(), saved: new Set(), own: [] });
    expect(r.map((i) => i.path).sort()).toEqual(["/srv/x", "/var/lib/docker/volumes/v1/_data"]);
    expect(r.find((i) => i.path === "/srv/x")?.tree).toEqual(["Other paths"]);
  });
});

describe("restore helpers", () => {
  test("includes are literal paths", () => {
    expect(includeArgs(["/data/a[1]", "/srv/*x"])).toEqual(["--include", "/data/a\\[1]", "--include", "/srv/\\*x"]);
    expect(globEscape("/a?b\\c")).toBe("/a\\?b\\\\c");
  });
  test("within: the path itself or below, not a sibling with the same prefix", () => {
    expect(within("/data/app", ["/data/app"])).toBe(true);
    expect(within("/data/app/x", ["/data/app"])).toBe(true);
    expect(within("/data/apple", ["/data/app"])).toBe(false);
  });
  test("dry-run deletions are read from restic -vv", () => {
    const out = "restored  /data/app/a.txt with size 1 KiB\ndeleted   /data/app/new.log\nunchanged /data/app/b\ndeleted /data/app/dir with size 0 B\nSummary: ...";
    expect(out.split("\n").map(dryRunDeletion).filter(Boolean)).toEqual(["/data/app/new.log", "/data/app/dir"]);
  });
  test("the restore size counts the files below the roots", () => {
    const out = [
      '{"struct_type":"snapshot","id":"x"}',
      '{"name":"a","type":"file","path":"/data/app/a","size":100}',
      '{"name":"d","type":"dir","path":"/data/app/d"}',
      '{"name":"b","type":"file","path":"/data/app/d/b","size":50}',
      '{"name":"c","type":"file","path":"/data/other/c","size":999}',
    ];
    expect(out.reduce((sum, l) => sum + lsFileSize(l, ["/data/app"]), 0)).toBe(150);
  });
});
