import { afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "../src/i18n/index.ts";
import { strip } from "../src/lib/text.ts";
import { frequencyLabel, korektupState } from "../src/screens/databases.ts";
import { parseBackups } from "../src/services/coolify-backups.ts";
import { withDumps, type ScanItem } from "../src/services/scan.ts";

afterEach(() => setLocale("en"));

describe("Coolify's database backups", () => {
  test("parses psql's tab output, keeps only folders inside Coolify's dump folder", () => {
    const out = [
      "t\thourly\tApp\\Models\\StandalonePostgresql\tsuccess\t1767225600\t/data/coolify/backups/databases/team-0/shop-db-a1b2/pg-dump-app-1767225600-x.dmp",
      "f\t0 3 * * *\tApp\\Models\\ServiceDatabase\t\t0\t",
      "t\tdaily\tApp\\Models\\StandaloneMysql\tfailed\t1767225000\t/etc/evil/x.sql",
      "broken",
    ].join("\n");
    const list = parseBackups(out);
    expect(list).toHaveLength(3);
    expect(list[0]).toEqual({ enabled: true, frequency: "hourly", type: "Postgresql", folder: "/data/coolify/backups/databases/team-0/shop-db-a1b2", last: { status: "success", time: 1767225600 } });
    expect(list[1]).toEqual({ enabled: false, frequency: "0 3 * * *", type: "Service" });
    expect(list[2]!.folder).toBeUndefined();
    expect(list[2]!.last!.status).toBe("failed");
  });

  test("labels: Coolify's words translated, cron shown as is; korektup's state from the last backed-up dump", () => {
    expect(frequencyLabel("hourly")).toBe("hourly");
    expect(frequencyLabel("*/30 * * * *")).toBe("cron */30 * * * *");
    setLocale("de");
    expect(frequencyLabel("daily")).toBe("täglich");
    setLocale("en");
    const b = { enabled: true, frequency: "hourly", type: "", last: { status: "success" as const, time: 100 } };
    expect(strip(korektupState(b, true, 100))).toBe("backed up");
    expect(strip(korektupState(b, true, 99))).toContain("next check");
    expect(strip(korektupState(b, false, 100))).toContain("not in the backup");
    expect(strip(korektupState({ ...b, last: undefined }, true, 100))).toBe("–");
  });

  test("dumps follow their instance, never chosen by hand", () => {
    const D = "/data/coolify/backups";
    const item = (path: string, tree: string[], root?: string): ScanItem => ({ path, label: path, tree, hint: "", root });
    const shop = ["shop", "production", "shop-db · postgresql"];
    const blog = ["blog", "production", "blog-db · mysql"];
    const items = [
      item("/var/lib/docker/volumes/shop-db/_data", shop),
      item(`${D}/databases/t/shop-db-a1`, shop, D),
      item("/var/lib/docker/volumes/blog-db/_data", blog),
      item(`${D}/databases/t/blog-db-b2`, blog, D),
    ];
    // only the shop database is chosen: its dumps come along, the blog's stay out
    expect(withDumps(items, { paths: ["/var/lib/docker/volumes/shop-db/_data"], excluded: [`${D}/databases/t/shop-db-a1`] }))
      .toEqual({ paths: ["/var/lib/docker/volumes/shop-db/_data", D], excluded: [`${D}/databases/t/blog-db-b2`] });
    // nothing of a database chosen: no dump folder at all, even if it was in the paths before
    expect(withDumps(items, { paths: ["/srv/x", D], excluded: [] })).toEqual({ paths: ["/srv/x"], excluded: [] });
    expect(withDumps([items[0]!], { paths: ["/a"], excluded: [] })).toEqual({ paths: ["/a"], excluded: [] });
  });
});
