import { describe, expect, test } from "bun:test";
import { mockRestoreItems, restoreItems } from "../src/services/restore-tree.ts";

describe("restore tree", () => {
  const items = mockRestoreItems();
  const at = (p: string) => items.find((i) => i.path === p);

  test("snapshot contents are grouped like the backup selection, with the saved image under its app", () => {
    const app = ["shop", "production", "shop-frontend · App"];
    expect(at("/data/coolify/applications/k8s3j2wq")?.tree).toEqual(app);
    expect(at("/var/lib/docker/volumes/shop-uploads-k8s3j2wq/_data")?.tree).toEqual(app);
    expect(at("/srv/shop/media")?.tree).toEqual(app);
    const img = items.find((i) => i.image);
    expect(img).toMatchObject({ tree: app, badge: "IMG", hint: "k8s3j2wq:4f2a9c1e" });
    expect(items.filter((i) => i.image)).toHaveLength(1);
    expect(at("/data/coolify/backups/databases/my-team-0/shop-db-a1b2c3d4")?.tree).toEqual(["shop", "production", "shop-db · postgresql"]);
  });

  test("own folders get their own group; each group is drawn once (equal trees adjacent)", () => {
    expect(at("/home/notes")?.tree).toEqual(["Own folders"]);
    const keys = items.map((i) => i.tree.join("/"));
    const runs = keys.filter((k, n) => k !== keys[n - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });

  test("only what is in the snapshot; old snapshots without a container list still work", () => {
    const r = restoreItems({ paths: ["/srv/x", "/var/lib/docker/volumes/v1/_data"], records: [], dirs: new Map(), tars: new Set(), own: [] });
    expect(r.map((i) => i.path).sort()).toEqual(["/srv/x", "/var/lib/docker/volumes/v1/_data"]);
    expect(r.find((i) => i.path === "/srv/x")?.tree).toEqual(["Other paths"]);
  });
});
