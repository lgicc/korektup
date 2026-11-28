import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { S, setConfig } from "../src/config/store.ts";
import { DEFAULT_SETTINGS } from "../src/config/schema.ts";
import { P } from "../src/constants.ts";
import { generateScript } from "../src/generators/backup-script.ts";
import { launcherContent } from "../src/generators/files.ts";
import { cronContent, upgradeTime } from "../src/generators/cron.ts";
import { setLocale } from "../src/i18n/index.ts";
import { releaseAsset, sumFor } from "../src/lib/version.ts";

const pkg = JSON.parse(readFileSync(path.join(import.meta.dir, "..", "package.json"), "utf8"));

afterEach(() => setLocale("en"));

describe("cron", () => {
  test("scan 15 min before the backup, log readable for root only", () => {
    setConfig({ settings: { backupTime: "00:05", scan: "daily" } });
    const cron = cronContent();
    expect(cron).toContain("50 23 * * * root umask 077; /usr/local/sbin/korektup --rescan >> /var/log/korektup.log 2>&1");
    expect(cron).toContain("5 0 * * * root umask 077; /opt/korektup/backup.sh >> /var/log/korektup.log 2>&1");
    setConfig({ settings: { scan: "off" } });
    expect(cronContent()).not.toContain("--rescan");
    setConfig({ settings: { scan: "hourly" } });
    expect(cronContent()).toContain("7 * * * * root");
  });

  test("automatic update: only in cron when switched on, 40 min before the backup", () => {
    setConfig({ settings: { backupTime: "03:00", resticAutoUpdate: false } });
    expect(cronContent()).not.toContain("upgrade");
    // restic updates are on by default, they use the same nightly job
    setConfig({ settings: { backupTime: "03:00" } });
    expect(cronContent()).toContain("20 2 * * * root umask 077; /usr/local/sbin/korektup upgrade --auto");
    setConfig({ settings: { backupTime: "00:10", autoUpdate: "minor" } });
    expect(cronContent()).toContain("30 23 * * * root umask 077; /usr/local/sbin/korektup upgrade --auto >> /var/log/korektup.log 2>&1");
    // never in the same minute as the hourly scan
    setConfig({ settings: { backupTime: "03:47", scan: "hourly", autoUpdate: "all" } });
    expect(upgradeTime(S())).toBe("03:02");
    expect(cronContent()).toContain("2 3 * * * root umask 077; /usr/local/sbin/korektup upgrade --auto");
  });
});

describe("Coolify dumps", () => {
  test("checked every 5 minutes if the backup contains Coolify's dump folder", () => {
    setConfig({ paths: ["/data/coolify"] });
    expect(cronContent()).toContain("*/5 * * * * root umask 077; /opt/korektup/backup.sh --dumps >> /var/log/korektup.log 2>&1");
    expect(generateScript(["/data/coolify"])).toContain('DUMPS_DIR="/data/coolify/backups"');
    setConfig({ paths: ["/data/coolify/backups"] });
    expect(cronContent()).toContain("--dumps");
    setConfig({ paths: ["/data/coolify/source", "/data/coolify/backupsx"] });
    expect(cronContent()).not.toContain("--dumps");
    expect(generateScript(["/data/coolify/source"])).toContain('DUMPS_DIR=""');
  });

  test("own retention, never all of it switched off", () => {
    setConfig({ repoPath: "r", settings: { dumpKeepHourly: 0, dumpKeepDaily: 3 } });
    expect(generateScript(["/data/coolify"])).toContain("DUMP_FORGET_ARGS=(--keep-daily 3)\n");
    setConfig({ repoPath: "r", settings: { dumpKeepHourly: 0, dumpKeepDaily: 0 } });
    expect(generateScript(["/data/coolify"])).toContain("DUMP_FORGET_ARGS=(--keep-hourly 48)\n");
  });
});

describe("backup.sh", () => {
  test("contains no credentials and quotes paths", () => {
    setConfig({
      host: "u1.your-storagebox.de", user: "u1", port: 23, repoPath: "restic-coolify",
      settings: { excludes: ["node_modules", 'ev"il$(id)`x`'] },
      mail: { host: "smtp.example.com", port: 587, security: "starttls", user: "smtpuser", from: "b@example.com", to: ["a@example.com"], mode: "always" },
    });
    const sh = generateScript(["/data/coolify/source", "/path with space/and $dollar", "/data/coolify/source/subfolder"]);
    expect(sh).toContain('  "/path with space/and \\$dollar"');
    expect(sh).toContain('--exclude "ev\\"il\\$(id)\\`x\\`"');
    expect(sh).not.toContain("subfolder"); // already contained in /data/coolify/source
    expect(sh).not.toContain("smtpuser");
  });

  test("deselected folders inside a backed-up folder become exact excludes", () => {
    setConfig({ repoPath: "r", excluded: ["/data/coolify/applications/x7d1", "/data/coolify/backups/databases/t-0/db-[1]", "/var/lib/docker/volumes/v/_data"] });
    const sh = generateScript(["/data/coolify/applications", "/data/coolify/backups"]);
    expect(sh).toContain('  --exclude "/data/coolify/applications/x7d1"\n');
    expect(sh).toContain('  --exclude "/data/coolify/backups/databases/t-0/db-\\\\[1]"\n'); // bash turns \\ into \ → restic sees db-\[1]
    expect(sh).not.toContain("/var/lib/docker/volumes/v"); // not inside a backed-up folder → simply not backed up
    setConfig({ repoPath: "r" });
    expect(generateScript(["/a"])).not.toContain("deselected in korektup");
  });

  test("retention rules set to 0 are left out", () => {
    setConfig({ repoPath: "r", settings: { keepDaily: 3, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 } });
    expect(generateScript(["/a/b"])).toContain("FORGET_ARGS=(--keep-daily 3)\n");
  });

  test("the marker that identifies our own files is never translated", () => {
    setConfig({ repoPath: "r" });
    const en = generateScript(["/a"]);
    setLocale("de");
    const de = generateScript(["/a"]);
    expect(en).toContain("managed by korektup");
    expect(de).toContain("managed by korektup");
  });

  test("own folders are added, unless inside a backed-up folder", () => {
    setConfig({ repoPath: "r", settings: { ...DEFAULT_SETTINGS, extraPaths: ["/srv/extra", "/data/coolify/source/sub"] } });
    const s = generateScript(["/data/coolify/source", "/data/coolify/applications"]);
    expect(s).toContain('  "/srv/extra"');
    expect(s).not.toContain('  "/data/coolify/source/sub"');
  });
});

test("install.sh writes the same launcher as the binary", () => {
  const sh = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
  const fmt = /printf '(#!\/bin\/sh[^']*)' "\$INSTALLED"/.exec(sh)?.[1] ?? "";
  const installed = /^INSTALLED="([^"]+)"/m.exec(sh)?.[1] ?? "";
  expect(fmt.replaceAll("\\n", "\n").replace("%s", installed)).toBe(launcherContent());
  expect(/^LAUNCHER="([^"]+)"/m.exec(sh)?.[1]).toBe(P.launcher);
});

describe("release", () => {
  const a = "a".repeat(64);
  const b = "B".repeat(64);

  test("sumFor reads SHA256SUMS (text and binary mode, exact name)", () => {
    const sums = `${a}  korektup-linux-x64\n${b} *korektup-linux-arm64\n${"c".repeat(64)}  install.sh\n`;
    expect(sumFor(sums, "korektup-linux-x64")).toBe(a);
    expect(sumFor(sums, "korektup-linux-arm64")).toBe(b.toLowerCase());
    expect(sumFor(sums, "korektup-linux")).toBeNull();
    expect(sumFor(`${a}  korektup-linux-x64.evil`, "korektup-linux-x64")).toBeNull();
    expect(sumFor("deadbeef  korektup-linux-x64", "korektup-linux-x64")).toBeNull();
  });

  test("releaseAsset matches the build targets in package.json", () => {
    expect(releaseAsset("x64")).toBe("korektup-linux-x64");
    expect(releaseAsset("arm64")).toBe("korektup-linux-arm64");
    expect(releaseAsset("ia32")).toBeNull();
    expect(pkg.scripts["build:x64"]).toContain(`dist/${releaseAsset("x64")}`);
    expect(pkg.scripts["build:arm64"]).toContain(`dist/${releaseAsset("arm64")}`);
  });

});
