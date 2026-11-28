import { describe, expect, test } from "bun:test";
import { ackedBytes, parseProgress, parseState } from "../src/config/backup-state.ts";
import { setLocale } from "../src/i18n/index.ts";
import { strip } from "../src/lib/text.ts";
import { progressLines } from "../src/steps/test-backup.ts";
import { repoPathLabel } from "../src/config/labels.ts";
import { DEFAULT_SETTINGS, REPO_HOME, sanitizeConfig } from "../src/config/schema.ts";
import { extraPathProblem } from "../src/screens/settings.ts";

describe("sanitizeConfig", () => {
  test("keeps valid values", () => {
    const c = sanitizeConfig({
      host: "U123-sub1.your-storagebox.de", user: "u123-sub1", port: 23, repoPath: "restic/coolify",
      paths: ["/data/coolify/source"], settings: { backupTime: "04:30", keepDaily: 14, scan: "hourly", language: "de" },
    });
    expect(c.host).toBe("u123-sub1.your-storagebox.de");
    expect(c.user).toBe("u123-sub1");
    expect(c.port).toBe(23);
    expect(c.repoPath).toBe("restic/coolify");
    expect(c.paths).toEqual(["/data/coolify/source"]);
    expect(c.settings).toMatchObject({ backupTime: "04:30", keepDaily: 14, keepWeekly: 4, scan: "hourly", language: "de" });
  });

  test("drops dangerous or broken values", () => {
    const c = sanitizeConfig({
      host: "evil.de; rm -rf /", user: "root$(id)", port: 99999, repoPath: "../../etc",
      paths: ["relative", "/", "/ok/path", "/with/../trick", "/line\nbreak", 42, "/ok/path"],
      settings: { backupTime: "25:99", keepDaily: -1, keepWeekly: "4", scan: "always", excludes: ["ok", "", 3, "a\nb"], checkPercent: 500, language: "xx" },
    });
    expect(c.host).toBeUndefined();
    expect(c.user).toBeUndefined();
    expect(c.port).toBeUndefined();
    expect(c.repoPath).toBeUndefined();
    expect(c.paths).toEqual(["/ok/path"]);
    expect(c.settings).toMatchObject({ backupTime: "03:00", keepDaily: 7, keepWeekly: 4, scan: "daily", excludes: ["ok"], checkPercent: 5 });
    expect(c.settings!.language).toBeUndefined();
  });

  test('repository directly in the home is kept as "."', async () => {
    expect(sanitizeConfig({ repoPath: REPO_HOME }).repoPath).toBe(".");
    const { cfg, repoUrl } = await import("../src/config/store.ts");
    const before = cfg.repoPath;
    cfg.repoPath = REPO_HOME;
    try { expect(repoUrl()).toBe("sftp:storagebox:."); } finally { cfg.repoPath = before; }
    expect(repoPathLabel(REPO_HOME)).not.toBe(".");
    expect(repoPathLabel("restic-coolify")).toBe("restic-coolify");
  });

  test("at least one retention rule stays active", () => {
    const c = sanitizeConfig({ settings: { keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 } });
    expect(c.settings!.keepDaily).toBe(7);
  });

  test("mail config: header injection is rejected", () => {
    const ok = { host: "smtp.example.com", port: 587, security: "starttls", user: "u@example.com", from: "backup@example.com", to: ["me@example.com"], mode: "problems" };
    expect(sanitizeConfig({ mail: ok }).mail).toEqual(ok as never);
    expect(sanitizeConfig({ mail: { ...ok, from: "a@example.com\nBcc: x@evil.de" } }).mail).toBeUndefined();
    expect(sanitizeConfig({ mail: { ...ok, to: ["x@evil.de\r\nSubject: hi", "good@example.com"] } }).mail!.to).toEqual(["good@example.com"]);
    expect(sanitizeConfig({ mail: { ...ok, to: ["broken"] } }).mail).toBeUndefined();
    expect(sanitizeConfig({ mail: { ...ok, user: 'u" \nurl = "smtp://evil' } }).mail!.user).toBe("");
    expect(sanitizeConfig({ mail: { ...ok, security: "none" } }).mail!.security).toBe("starttls");
  });

  test("broken input never throws", () => {
    for (const raw of [null, undefined, 42, "text", [], { paths: "not an array", settings: 7, mail: [] }]) {
      expect(() => sanitizeConfig(raw)).not.toThrow();
    }
  });
});

describe("parseState", () => {
  test("reads the status file written by backup.sh", () => {
    expect(parseState("status=ok\nstart=100\nend=160\nexit=0\nsnapshot=4f2a9c1e\nsnapshots=12\nmessage=Backup successful\n"))
      .toEqual({ status: "ok", start: 100, end: 160, snapshot: "4f2a9c1e", snapshots: 12, message: "Backup successful" });
    expect(parseState("")).toBeNull();
    expect(parseState("status=broken\nend=5")).toBeNull();
    expect(parseState("status=fail\nend=abc")).toBeNull();
    // control characters from the file must never reach the terminal
    expect(parseState("status=fail\nend=5\nmessage=\x1b[2Jevil\x07")!.message).toBe("evil");
  });
});

describe("backup progress", () => {
  const file = (status: string) => `pid=123\nstart=1000\nphase=backup\nstatus=${status}\nfile=/data/x.txt\nupdated=1065\n`;

  test("reads restic's status line with and without the total", () => {
    expect(parseProgress(file("[1:05] 12.34%  10 files 1.200 MiB, total 100 files 10.000 MiB, 0 errors ETA 0:35"))).toEqual({
      pid: 123, start: 1000, phase: "backup", percent: 12.34, files: 10, bytes: "1.200 MiB",
      totalFiles: 100, totalBytes: "10.000 MiB", errors: 0, eta: "0:35", file: "/data/x.txt",
    });
    const early = parseProgress(file("[0:02] 5 files, 0 B, 1 errors"))!;
    expect(early).toMatchObject({ files: 5, bytes: "0 B", errors: 1 });
    expect(early.percent).toBeUndefined();
    expect(early.totalBytes).toBeUndefined();
    // real restic 0.20 output: total known, but no percentage/ETA yet → computed from the sizes
    const noEta = parseProgress(file("[0:00] 300 files 306.517 MiB, total 301 files 605.859 MiB, 0 errors"))!;
    expect(noEta.percent).toBeCloseTo(50.59, 1);
    expect(noEta.eta).toBeUndefined();
    expect(parseProgress(file("[0:00] 1 files 512 KiB, total 2 files 1.000 MiB, 0 errors"))!.percent).toBe(50);
  });

  test("other phases, unknown status text and broken files", () => {
    expect(parseProgress("pid=9\nstart=1\nphase=retention\nstatus=\nfile=\n")).toEqual({ pid: 9, start: 1, phase: "retention" });
    expect(parseProgress(file("something restic prints in a future version"))).toMatchObject({ phase: "backup", file: "/data/x.txt" });
    expect(parseProgress("pid=abc\nphase=backup")).toBeNull();
    expect(parseProgress("pid=5\nphase=rm -rf")).toBeNull();
    expect(parseProgress("")).toBeNull();
  });

  test("progressLines: phase, percent, ETA, bar and amounts", () => {
    setLocale("en");
    const p = parseProgress(file("[1:05] 42.00%  420 files 4.200 GiB, total 1000 files 10.000 GiB, 2 errors ETA 1:30"))!;
    const lines = progressLines(p, 100, 1065_000).map(strip);
    expect(lines[0]).toBe("Backing up  ·  42.0 %  ·  about 1:30 left  ·  for 1 min 05 s");
    expect(lines[1]).toContain("4.200 GiB of 10.000 GiB · 420 of 1000 files");
    expect(lines[2]).toBe("2 files could not be read");
    expect(lines[3]).toBe("/data/x.txt");
    expect(progressLines({ pid: 1, start: 0, phase: "retention" }, 100).map(strip)).toEqual(["Applying retention (forget/prune)"]);
  });

  test("progressLines: upload amount, and the upload tail once everything is read", () => {
    setLocale("en");
    const p = parseProgress(file("[1:05] 42.00%  420 files 4.200 GiB, total 1000 files 10.000 GiB, 0 errors ETA 1:30"))!;
    p.upload = { bytes: 3 * 1024 ** 3, rate: 14.5 * 1024 ** 2 };
    expect(progressLines(p, 100, 1065_000).map(strip).slice(2)).toEqual(["↑ 3.0 GB uploaded  ·  15 MB/s", "/data/x.txt"]);
    const tail = parseProgress(file("[1:20] 1000 files 10.000 GiB, total 1000 files 10.000 GiB, 0 errors"))!;
    tail.upload = { bytes: 9 * 1024 ** 3 };
    expect(progressLines(tail, 100, 1080_000).map(strip).slice(2)).toEqual(["↑ 9.0 GB uploaded", "Everything read, restic is still uploading the rest …"]);
  });

  test("ackedBytes: sums the sockets with the given inodes", () => {
    const ss = [
      "0      0      10.0.0.2:51234 1.2.3.4:23 ino:4711 sk:1 cgroup:/ <->",
      "\t cubic wscale:7,7 rto:204 bytes_sent:5000 bytes_acked:4001 bytes_received:900 segs_out:10",
      "0      0      10.0.0.2:44321 5.6.7.8:443 ino:99 sk:2 cgroup:/ <->",
      "\t cubic bytes_sent:777 bytes_acked:777",
    ].join("\n");
    expect(ackedBytes(ss, new Set(["4711"]))).toBe(4001);
    expect(ackedBytes(ss, new Set(["4711", "99"]))).toBe(4778);
    expect(ackedBytes(ss, new Set(["1"]))).toBeNull();
  });
});

describe("own folders", () => {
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
});
