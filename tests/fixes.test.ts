/**
 * The review fixes: masked input, curl config quoting, rescan, password rotation, Storage Box
 * space, retention guard, containers around backup/restore, restore helpers, own folders.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { foreignActivity, GUARD_WINDOW } from "../src/commands/guard.ts";
import { DEFAULT_SETTINGS, sanitizeConfig } from "../src/config/schema.ts";
import { cfg, setConfig } from "../src/config/store.ts";
import { checkParts, excludePatterns, generateScript } from "../src/generators/backup-script.ts";
import { RELEASE_PUBKEY } from "../src/keys.ts";
import { curlQuote, globEscape } from "../src/lib/shell.ts";
import { dryRunDeletions, includeArgs, lsTotal, within } from "../src/screens/restore.ts";
import { extraPathProblem } from "../src/screens/settings.ts";
import { containersUsing, parseInspect, type ContainerInfo } from "../src/services/scan.ts";
import { parseDf, readBoxSpace } from "../src/services/ssh.ts";
import { currentKeyId } from "../src/steps/password.ts";
import { LineEditor } from "../src/ui/widgets/line.ts";

describe("masked input", () => {
  test("typed spaces stay, also at the end of a password", () => {
    const e = new LineEditor("", true);
    for (const ch of "my pass ") e.key({ name: ch === " " ? "space" : ch, ch });
    expect(e.text).toBe("my pass ");
  });
  test("a pasted password loses only the trailing newline", () => {
    const e = new LineEditor("", true);
    e.key({ name: "paste", ch: "  secret word \n" });
    expect(e.text).toBe("  secret word ");
  });
  test("control characters never get in – a newline in the middle becomes a space", () => {
    const e = new LineEditor("", true);
    e.key({ name: "paste", ch: "a\nb\x1b[31m\x00c\x7f" });
    expect(e.text).toBe("a b[31mc");
    expect(/[\x00-\x1f\x7f]/.test(e.text)).toBe(false);
  });
});

describe("curl config quoting", () => {
  test("a value cannot end the line and add a curl option", () => {
    const q = curlQuote('pw"\nupload-file = "/etc/shadow');
    expect(q.split("\n")).toHaveLength(1);
    expect(q).toBe('"pw\\"upload-file = \\"/etc/shadow"');
  });
  test("backslashes and quotes are escaped, spaces stay", () => {
    expect(curlQuote('a b\\c"d ')).toBe('"a b\\\\c\\"d "');
  });
});

describe("restic key rotation", () => {
  test("currentKeyId finds the key in use", () => {
    const json = JSON.stringify([{ current: false, id: "aaaa1111" }, { current: true, id: "bbbb2222cccc" }]);
    expect(currentKeyId(json)).toBe("bbbb2222cccc");
  });
  test("odd or missing ids are refused", () => {
    expect(currentKeyId(JSON.stringify([{ current: true, id: "--all" }]))).toBeNull();
    expect(currentKeyId("not json")).toBeNull();
    expect(currentKeyId("[]")).toBeNull();
  });
});

describe("Storage Box space", () => {
  test("parseDf reads the last df -h line", () => {
    expect(parseDf("Filesystem Size Used Avail Use% Mounted on\nu123 1.0T 184G 840G 18% /home\n"))
      .toEqual({ size: "1.0T", used: "184G", avail: "840G", percent: 18 });
  });
  test("garbage is refused", () => {
    expect(parseDf("")).toBeNull();
    expect(parseDf("Permission denied")).toBeNull();
    expect(parseDf("u1 1T 2G $(rm) 5% /")).toBeNull();
  });
  test("readBoxSpace reads what backup.sh stores", () => {
    expect(readBoxSpace("1700000000 1.0T 184G 840G 18%\n")).toEqual({ at: 1700000000, size: "1.0T", used: "184G", avail: "840G", percent: 18 });
    expect(readBoxSpace("")).toBeNull();
    expect(readBoxSpace("x 1T 1G 1G 1%")).toBeNull();
  });
});

describe("retention guard", () => {
  const now = 1_800_000_000;
  const iso = (s: number) => new Date(s * 1000).toISOString();
  const snaps = (...xs: [string[], number][]) => JSON.stringify(xs.map(([tags, time]) => ({ tags, time: iso(time) })));
  test("another machine backing up under the same name right now blocks retention", () => {
    const hit = foreignActivity(snaps([["coolify", "m-aaaaaaaaaaaa"], now - 3600], [["coolify", "m-bbbbbbbbbbbb"], now - 7200]), "m-aaaaaaaaaaaa", now - 86400, now);
    expect(hit?.tag).toBe("m-bbbbbbbbbbbb");
  });
  test("snapshots of the old server from before the takeover do not count", () => {
    expect(foreignActivity(snaps([["coolify", "m-bbbbbbbbbbbb"], now - 90000]), "m-aaaaaaaaaaaa", now - 86400, now)).toBeNull();
  });
  test("activity older than the window or without a machine tag does not count", () => {
    expect(foreignActivity(snaps([["coolify", "m-bbbbbbbbbbbb"], now - GUARD_WINDOW - 10]), "m-aaaaaaaaaaaa", 0, now)).toBeNull();
    expect(foreignActivity(snaps([["coolify"], now - 60]), "m-aaaaaaaaaaaa", 0, now)).toBeNull();
    expect(foreignActivity("oops", "m-a", 0, now)).toBeNull();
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
  test("a mount inside or above a restored path", () => {
    expect(containersUsing(list, ["/var/lib/docker/volumes/shop/_data"])).toEqual(["shop"]);
    expect(containersUsing(list, ["/srv/nextcloud/data"])).toEqual(["nc"]);
    expect(containersUsing(list, ["/var/lib/docker/volumes"])).toEqual(["blog", "shop"]);
  });
  test("Coolify's per-resource folder belongs to the resource's containers", () => {
    expect(containersUsing(list, ["/data/coolify/applications/k8s3j2wq"])).toEqual(["shop"]);
    expect(containersUsing(list, ["/data/coolify/applications"])).toEqual(["blog", "shop"]);
    expect(containersUsing(list, ["/data/coolify/databases"])).toEqual([]);
  });
  test("stopped containers are left alone, unrelated paths hit nothing", () => {
    expect(containersUsing(list, ["/etc/nginx"])).toEqual([]);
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
    expect(dryRunDeletions(out)).toEqual(["/data/app/new.log", "/data/app/dir"]);
  });
  test("lsTotal sums the files below the roots", () => {
    const out = [
      '{"struct_type":"snapshot","id":"x"}',
      '{"name":"a","type":"file","path":"/data/app/a","size":100}',
      '{"name":"d","type":"dir","path":"/data/app/d"}',
      '{"name":"b","type":"file","path":"/data/app/d/b","size":50}',
      '{"name":"c","type":"file","path":"/data/other/c","size":999}',
    ].join("\n");
    expect(lsTotal(out, ["/data/app"])).toBe(150);
  });
});

describe("own folders and new settings", () => {
  test("only absolute, existing data folders", () => {
    const yes = () => true;
    expect(extraPathProblem("/srv/data/", yes)).toBeNull();
    for (const bad of ["/", "relative", "/proc", "/proc/1", "/sys", "/dev/sda", "/run", "/tmp", "/a/../etc"]) {
      expect(extraPathProblem(bad, yes)).not.toBeNull();
    }
    expect(extraPathProblem("/srv/missing", () => false)).not.toBeNull();
  });
  test("sanitize keeps valid own folders, container names and the epochs", () => {
    const c = sanitizeConfig({
      hostTag: "web1", hostTagSince: 1700000000, scheduledAt: 1700000001,
      settings: { ...DEFAULT_SETTINGS, extraPaths: ["/srv/a", "/srv/a", "rel", "/x\n/y"], stopContainers: ["db-1", "bad name", "-x", "ok.2"] },
    });
    expect(c.settings?.extraPaths).toEqual(["/srv/a"]);
    expect(c.settings?.stopContainers).toEqual(["db-1", "ok.2"]);
    expect(c.hostTagSince).toBe(1700000000);
    expect(c.scheduledAt).toBe(1700000001);
    expect(sanitizeConfig({ hostTagSince: 5 }).hostTagSince).toBeUndefined(); // without a hostTag
    expect(sanitizeConfig({ scheduledAt: "soon" }).scheduledAt).toBeUndefined();
  });
  test("integrity check parts", () => {
    expect(checkParts(0)).toBe(0);
    expect(checkParts(5)).toBe(20);
    expect(checkParts(25)).toBe(4);
    expect(checkParts(100)).toBe(1);
  });
});

describe("backup.sh with the new features", () => {
  test("own folders, containers to stop, hooks, machine tag, rotating check, retention guard", () => {
    const before = JSON.parse(JSON.stringify(cfg));
    try {
      setConfig({
        ...before, host: "u1.your-storagebox.de", user: "u1", port: 23, paths: ["/data/coolify/source", "/data/coolify/applications"],
        excluded: ["/data/coolify/applications/old*1"],
        settings: { ...DEFAULT_SETTINGS, extraPaths: ["/srv/extra", "/data/coolify/source/sub"], stopContainers: ["shop-db"], checkPercent: 10 },
      });
      const s = generateScript(cfg.paths!);
      expect(s).toContain('  "/srv/extra"');
      expect(s).not.toContain('  "/data/coolify/source/sub"'); // inside a backed-up folder
      expect(s).toContain('STOP_CONTAINERS=("shop-db")');
      expect(s).toContain("CHECK_PARTS=10");
      expect(s).toContain('--read-data-subset="${NEXT_PART}/${CHECK_PARTS}"');
      expect(s).not.toContain('date +%u');
      expect(s).toContain('--tag "$TAG" --host "$HOST_TAG" --tag "$MACHINE_TAG"');
      expect(s).toContain('--group-by host "${FORGET_ARGS[@]}"');
      expect(s).toMatch(/MACHINE_TAG="m-[0-9a-f]{12}"/);
      expect(s).toContain("if retention_allowed; then");
      expect(s).toContain("run_hook pre-backup");
      expect(s).toContain("run_hook post-backup");
      // the deselected folder: escaped, so the * is no pattern
      expect(excludePatterns(cfg.paths!).deselected).toEqual(["/data/coolify/applications/old\\*1"]);
      expect(s).toContain('--exclude "/data/coolify/applications/old\\\\*1"');
    } finally {
      setConfig(before);
    }
  });
});

test("install.sh verifies with the same release key as the binary", () => {
  const sh = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
  const m = /RELEASE_PUBKEY='([^']*)'/.exec(sh);
  expect(m?.[1]?.trim()).toBe(RELEASE_PUBKEY.trim());
  expect(sh).toContain("openssl pkeyutl -verify -pubin");
});
