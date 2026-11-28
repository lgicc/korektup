/** Runs the generated backup.sh for real (fake restic/curl). Linux only, skipped elsewhere. */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseProgress, parseState } from "../src/config/backup-state.ts";
import { setLocale } from "../src/i18n/index.ts";
import { parseImages, pinRef } from "../src/services/images.ts";
import { leftovers, mailBody, sandbox, type Sandbox } from "./helpers/sandbox.ts";

const boxes: Sandbox[] = [];
const make = (...a: Parameters<typeof sandbox>) => { const sb = sandbox(...a); boxes.push(sb); return sb; };
afterEach(() => {
  setLocale("en");
  for (const sb of boxes.splice(0)) rmSync(sb.dir, { recursive: true, force: true });
});

describe.skipIf(process.platform !== "linux")("backup.sh (real run with fake restic/curl)", () => {
  test("success: status ok, snapshot, retention, mail with the key facts", () => {
    const sb = make({ mailMode: "always" });
    const r = sb.run();
    expect(r.code).toBe(0);
    expect(r.out).toContain("does not exist, skipped");
    expect(parseState(sb.read("state"))).toMatchObject({ status: "ok", snapshot: "4f2a9c1e", snapshots: 2, message: "Backup successful" });
    const calls = sb.calls();
    const backup = calls.find((c) => c.startsWith("restic backup"))!;
    expect(backup).toContain(`${sb.dir}/data`);
    expect(backup).not.toContain("missing");
    expect(backup).toContain("--exclude node_modules");
    expect(backup).toContain("--tag coolify --host test-host");
    expect(calls.some((c) => c.startsWith("restic forget --tag coolify --host test-host --group-by host --keep-daily 7") && !c.includes("--prune"))).toBe(true);
    expect(calls).toContain("restic prune"); // first run: never pruned before
    const curl = calls.find((c) => c.startsWith("curl"))!;
    expect(curl).toContain(`-K ${sb.dir}/smtp.conf`);
    expect(curl).toContain("--mail-from b@example.com --mail-rcpt a@example.com --mail-rcpt c@example.com");
    const eml = sb.read("mail.eml");
    expect(eml).toMatch(/^Subject: \[korektup\] OK - test-host - \d{4}-\d\d-\d\d \d\d:\d\d$/m);
    expect(eml).toContain("To: a@example.com,c@example.com");
    const body = mailBody(sb);
    for (const s of ["Backup successful", "Added to the repository: 1.5 MiB", "u1 100G 10G 90G", "+ new in the backup: /data/coolify/services/abc"]) {
      expect(body).toContain(s);
    }
    expect(body).toMatch(/^Snapshot: +4f2a9c1e$/m);
    expect(body).toMatch(/^Snapshots: +2 in the repository$/m);
    expect(body).toMatch(/^Paths: +1 backed up$/m);
    expect(sb.read("notes")).toBe(""); // changes were reported
    expect(leftovers(sb)).toBe(""); // no temp files left
  });

  test("progress: restic status lines only go to the progress file, which is removed at the end", () => {
    const sb = make({ mailMode: "always" });
    const r = sb.run();
    expect(r.code).toBe(0);
    expect(sb.calls()).toContain("RESTIC_PROGRESS_FPS=1");
    // seen while restic was running: the latest status line and the file read before it
    const seen = parseProgress(sb.read("progress-seen"))!;
    expect(seen).toMatchObject({ phase: "backup", percent: 75, totalBytes: "3.000 MiB", file: "/data/coolify/source/app/file.txt" });
    expect(sb.read("progress-seen")).toContain("pid=");
    expect(existsSync(path.join(sb.dir, "progress"))).toBe(false);
    // neither the log output nor the mail contains progress lines or file names
    for (const s of ["[0:01]", "50.00%", "/data/coolify/source/app/file.txt"]) {
      expect(r.out).not.toContain(s);
      expect(mailBody(sb)).not.toContain(s);
    }
    expect(r.out).toContain("Added to the repository: 1.5 MiB");
    expect(leftovers(sb)).toBe("");
  });

  test("restic exit 3: warning, retention still runs, exit 0", () => {
    const sb = make({ mailMode: "problems" });
    expect(sb.run({ FAKE_BACKUP_RC: "3" }).code).toBe(0);
    expect(parseState(sb.read("state"))).toMatchObject({ status: "warn", snapshot: "4f2a9c1e" });
    expect(sb.calls().some((c) => c.startsWith("restic forget"))).toBe(true);
    expect(sb.read("mail.eml")).toMatch(/^Subject: \[korektup\] WARNING - /m);
    expect(mailBody(sb)).toContain("Warnings:");
  });

  test("restic error: retried, then status fail, NO forget/prune, error mail with log excerpt", () => {
    const sb = make({ mailMode: "problems" });
    expect(sb.run({ FAKE_BACKUP_RC: "1" }).code).toBe(1);
    expect(sb.calls().filter((c) => c.startsWith("restic backup"))).toHaveLength(3);
    expect(parseState(sb.read("state"))).toMatchObject({ status: "fail", message: "restic backup failed (exit code 1)" });
    expect(sb.calls().some((c) => c.startsWith("restic forget"))).toBe(false);
    expect(sb.read("mail.eml")).toMatch(/^Subject: \[korektup\] ERROR - /m);
    expect(mailBody(sb)).toContain("Last log lines:");
    expect(leftovers(sb)).toBe("");
  });

  test("a network error is retried, the second attempt succeeds", () => {
    const sb = make({ mailMode: "always" });
    const r = sb.run({ FAKE_BACKUP_FAILS: "1" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Attempt 1 failed (exit code 1), trying again in 0 s");
    expect(sb.calls().filter((c) => c.startsWith("restic backup"))).toHaveLength(2);
    expect(parseState(sb.read("state"))).toMatchObject({ status: "ok", snapshot: "4f2a9c1e" });
    expect(mailBody(sb)).toContain("Attempt 1 failed"); // listed under warnings, but the result is ok
  });

  test("wrong password / missing repository / incomplete are not retried", () => {
    for (const rc of ["12", "10", "3"]) {
      const sb = make({});
      sb.run({ FAKE_BACKUP_RC: rc });
      expect(sb.calls().filter((c) => c.startsWith("restic backup"))).toHaveLength(1);
    }
  });

  test("prune runs about once a week, forget every night", () => {
    const sb = make({});
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(path.join(sb.dir, "pruned"), `${now - 2 * 86400}\n`);
    expect(sb.run().code).toBe(0);
    expect(sb.calls().some((c) => c.startsWith("restic forget"))).toBe(true);
    expect(sb.calls()).not.toContain("restic prune");
    writeFileSync(path.join(sb.dir, "pruned"), `${now - 7 * 86400}\n`);
    expect(sb.run().code).toBe(0);
    expect(sb.calls()).toContain("restic prune");
    expect(Number(sb.read("pruned").trim())).toBeGreaterThanOrEqual(now);
  });

  test("a missing path: skipped quietly the first time, a warning if it is still missing at the next backup", () => {
    const sb = make({ mailMode: "problems" });
    const missing = path.join(sb.dir, "missing");
    const first = sb.run();
    expect(first.code).toBe(0);
    expect(first.out).toContain(`${missing} does not exist, skipped (a warning follows`);
    expect(first.out).not.toContain("WARNING: ");
    expect(parseState(sb.read("state"))!.status).toBe("ok");
    expect(existsSync(path.join(sb.dir, "mail.eml"))).toBe(false);
    const since = sb.read("missing-state").trim();
    expect(since.startsWith(String(parseInt(since, 10)) + " ")).toBe(true);
    expect(since.endsWith(" " + missing)).toBe(true);

    const second = sb.run();
    expect(second.code).toBe(0);
    expect(second.out).toContain(`WARNING: ${missing} is still missing (since `);
    expect(parseState(sb.read("state"))!.status).toBe("warn");
    expect(sb.read("mail.eml")).toMatch(/^Subject: \[korektup\] WARNING - /m);
    expect(sb.read("missing-state").trim()).toBe(since); // "since" stays the first time

    mkdirSync(missing); // back again
    expect(sb.run().code).toBe(0);
    expect(parseState(sb.read("state"))!.status).toBe("ok");
    expect(existsSync(path.join(sb.dir, "missing-state"))).toBe(false);
  });

  test("a backup that starts during an update waits for it, then runs the current backup.sh", () => {
    const sb = make({ mailMode: "off" });
    const d = sb.dir;
    const r = spawnSync("bash", ["-c", [
      `( exec 8>>"${d}/lock"; flock 8; echo $BASHPID > "${d}/updating"; sleep 2; rm -f "${d}/updating" ) &`,
      "sleep 0.5",
      `bash "${d}/backup.sh"`,
    ].join("\n")], { env: { ...process.env, TMPDIR: d }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("is being updated, the backup starts as soon as the update has finished");
    expect(r.stdout).toContain("Update finished, starting the backup");
    expect(parseState(sb.read("state"))!.status).toBe("ok");
    expect(sb.calls().filter((c) => c.startsWith("restic backup"))).toHaveLength(1);
  });

  test("an update that blocks for too long: the backup gives up and reports it", () => {
    const sb = make({ mailMode: "problems" });
    const d = sb.dir;
    writeFileSync(path.join(d, "state"), "status=ok\nstart=1\nend=2\n");
    const r = spawnSync("bash", ["-c", [
      `( exec 8>>"${d}/lock"; flock 8; echo $BASHPID > "${d}/updating"; sleep 4; rm -f "${d}/updating" ) &`,
      "sleep 0.5",
      `bash "${d}/backup.sh"; echo "rc=$?"`,
      "wait",
    ].join("\n")], { env: { ...process.env, TMPDIR: d, TEST_UPDATE_WAIT: "1" }, encoding: "utf8" });
    expect(r.stdout).toContain("rc=1");
    expect(mailBody(sb)).toContain("An update has been running for over an hour");
    expect(sb.read("state")).toBe("status=ok\nstart=1\nend=2\n");
    expect(existsSync(path.join(d, "progress"))).toBe(false);
  });

  test("after a server move the snapshots continue under the old name, the mail names this server", () => {
    const sb = make({ mailMode: "always", hostTag: "old-server" });
    expect(sb.run().code).toBe(0);
    expect(sb.calls().find((c) => c.startsWith("restic backup"))).toContain("--host old-server");
    expect(sb.calls().some((c) => c.startsWith("restic forget --tag coolify --host old-server"))).toBe(true);
    expect(sb.read("mail.eml")).toMatch(/^Subject: \[korektup\] OK - test-host - /m);
  });

  test("a forget/prune error is reported as failure, naming the phase", () => {
    const sb = make({ mailMode: "always" });
    expect(sb.run({ FAKE_FORGET_RC: "1" }).code).toBe(1);
    const st = parseState(sb.read("state"))!;
    expect(st.status).toBe("fail");
    expect(st.message).toContain("Retention");
  });

  test("mode \"only on problems\": no mail on success; mode \"off\": never", () => {
    const a = make({ mailMode: "problems" });
    expect(a.run().code).toBe(0);
    expect(a.calls().some((c) => c.startsWith("curl"))).toBe(false);
    expect(a.read("notes")).not.toBe(""); // kept for the next report
    const b = make({ mailMode: "off" });
    expect(b.run({ FAKE_BACKUP_RC: "1" }).code).toBe(1);
    expect(b.calls().some((c) => c.startsWith("curl"))).toBe(false);
    const c = make({});
    expect(c.run().code).toBe(0);
    expect(c.calls().some((x) => x.startsWith("curl"))).toBe(false);
  });

  test("a failed mail does not fail the backup", () => {
    const sb = make({ mailMode: "always" });
    const r = sb.run({ FAKE_CURL_RC: "67" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("E-mail report could not be sent");
    expect(parseState(sb.read("state"))!.status).toBe("ok");
    expect(sb.read("notes")).not.toBe("");
  });

  test("no path exists: abort before restic", () => {
    const sb = make({ mailMode: "always", paths: ["/does/not/exist-1", "/does/not/exist-2"] });
    expect(sb.run().code).toBe(1);
    expect(parseState(sb.read("state"))).toMatchObject({ status: "fail", message: "None of the backup paths exists" });
    expect(sb.calls().some((c) => c.startsWith("restic backup"))).toBe(false);
  });

  test("a parallel run is rejected and does not overwrite the status", () => {
    const sb = make({ mailMode: "always" });
    writeFileSync(path.join(sb.dir, "state"), "status=ok\nstart=1\nend=2\n");
    const r = spawnSync("bash", ["-c", `exec 8>>"${sb.dir}/lock"; flock -n 8 || exit 99; bash "${sb.dir}/backup.sh"`], { env: { ...process.env, TMPDIR: sb.dir }, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("Another backup is already running");
    expect(sb.read("state")).toBe("status=ok\nstart=1\nend=2\n");
    expect(existsSync(path.join(sb.dir, "calls"))).toBe(false);
  });

  test("a backup still running after 6 h is reported as stuck (mail), the status stays untouched", () => {
    const sb = make({ mailMode: "problems" });
    writeFileSync(path.join(sb.dir, "state"), "status=ok\nstart=1\nend=2\n");
    const since = Math.floor(Date.now() / 1000) - 7 * 3600;
    writeFileSync(path.join(sb.dir, "progress"), `pid=1\nstart=${since}\nphase=backup\n`);
    const r = spawnSync("bash", ["-c", `exec 8>>"${sb.dir}/lock"; flock -n 8 || exit 99; bash "${sb.dir}/backup.sh"`], { env: { ...process.env, TMPDIR: sb.dir }, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("seems to be stuck");
    expect(sb.read("mail.eml")).toMatch(/^Subject: \[korektup\] ERROR - /m);
    expect(mailBody(sb)).toContain("seems to be stuck");
    expect(sb.read("state")).toBe("status=ok\nstart=1\nend=2\n");
    expect(sb.read("notes")).not.toBe(""); // left for the report of the running backup
    expect(leftovers(sb)).toBe("");
  });

  test("a parallel run that only started recently is not reported", () => {
    const sb = make({ mailMode: "always" });
    writeFileSync(path.join(sb.dir, "progress"), `pid=1\nstart=${Math.floor(Date.now() / 1000) - 600}\nphase=backup\n`);
    const r = spawnSync("bash", ["-c", `exec 8>>"${sb.dir}/lock"; flock -n 8 || exit 99; bash "${sb.dir}/backup.sh"`], { env: { ...process.env, TMPDIR: sb.dir }, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(existsSync(path.join(sb.dir, "mail.eml"))).toBe(false);
  });

  test("heartbeat: pinged after a successful backup, never after a failed one", () => {
    const url = "https://hc-ping.com/abc-123?x=1&y=2";
    const ok = make({ mailMode: "off", settings: { monitorUrl: url } });
    expect(ok.run().code).toBe(0);
    expect(ok.calls()).toContain(`curl -fsS --max-time 15 --retry 2 -o /dev/null ${url}`);
    const bad = make({ mailMode: "off", settings: { monitorUrl: url } });
    expect(bad.run({ FAKE_BACKUP_RC: "1" }).code).toBe(1);
    expect(bad.calls().some((c) => c.includes("hc-ping.com"))).toBe(false);
  });

  test("notes: dropped without reports, capped at 50 lines while they wait for a report", () => {
    const off = make({});
    expect(off.run().code).toBe(0);
    expect(off.read("notes")).toBe("");
    const waiting = make({ mailMode: "problems" });
    writeFileSync(path.join(waiting.dir, "notes"), Array.from({ length: 80 }, (_, i) => `+ note ${i}`).join("\n") + "\n");
    expect(waiting.run().code).toBe(0);
    const kept = waiting.read("notes").trim().split("\n");
    expect(kept).toHaveLength(50);
    expect(kept.at(-1)).toBe("+ note 79");
  });

  const hook = (sb: Sandbox, name: string, body: string, mode = 0o700) => {
    mkdirSync(path.join(sb.dir, "hooks"), { recursive: true });
    writeFileSync(path.join(sb.dir, "hooks", name), `#!/usr/bin/env bash\n${body}\n`, { mode });
    chmodSync(path.join(sb.dir, "hooks", name), mode);
  };

  test("hooks: pre-backup before restic, post-backup at the end with the result", () => {
    const sb = make({ mailMode: "always" });
    hook(sb, "pre-backup", `echo "pre $KOREKTUP_HOOK" >> "${sb.dir}/calls"`);
    hook(sb, "post-backup", `echo "post $KOREKTUP_STATUS $KOREKTUP_SNAPSHOT" >> "${sb.dir}/calls"`);
    const r = sb.run();
    expect(r.code).toBe(0);
    const calls = sb.calls();
    const pre = calls.indexOf("pre pre-backup");
    expect(pre).toBeGreaterThanOrEqual(0);
    expect(pre).toBeLessThan(calls.findIndex((c) => c.startsWith("restic backup")));
    expect(calls).toContain("post ok 4f2a9c1e");
    expect(r.out).toContain("Running own script pre-backup");
  });

  test("a failing pre-backup hook cancels the backup; post-backup still runs", () => {
    const sb = make({ mailMode: "always" });
    hook(sb, "pre-backup", "exit 4");
    hook(sb, "post-backup", `echo "post $KOREKTUP_STATUS" >> "${sb.dir}/calls"`);
    const r = sb.run();
    expect(r.code).toBe(1);
    expect(sb.calls().some((c) => c.startsWith("restic backup"))).toBe(false);
    expect(sb.calls()).toContain("post fail");
    expect(parseState(sb.read("state"))).toMatchObject({ status: "fail", message: "The own script pre-backup failed, no backup was made" });
  });

  test("a hook others can write is refused, never run", () => {
    const sb = make({ mailMode: "off" });
    hook(sb, "pre-backup", `echo ran >> "${sb.dir}/calls"`, 0o777);
    const r = sb.run();
    expect(r.code).toBe(1);
    expect(sb.calls()).not.toContain("ran");
    expect(r.out).toContain("is not run: it must be a regular, executable file owned by root");

    const link = make({ mailMode: "off" });
    hook(link, "target", `echo ran >> "${link.dir}/calls"`);
    symlinkSync(path.join(link.dir, "hooks", "target"), path.join(link.dir, "hooks", "pre-backup"));
    expect(link.run().code).toBe(1);
    expect(link.calls()).not.toContain("ran");
  });

  test("containers to stop: stopped before restic reads, started right after, before retention", () => {
    const sb = make({ mailMode: "always", settings: { stopContainers: ["shop-db"] } });
    const r = sb.run();
    expect(r.code).toBe(0);
    const calls = sb.calls();
    const i = (p: string) => calls.findIndex((c) => c.startsWith(p));
    expect(i("docker stop -t 120 shop-db")).toBeGreaterThanOrEqual(0);
    expect(i("docker stop")).toBeLessThan(i("restic backup"));
    expect(i("docker start shop-db")).toBeGreaterThan(i("restic backup"));
    expect(i("docker start shop-db")).toBeLessThan(i("restic forget"));
    expect(calls.filter((c) => c.startsWith("docker start"))).toHaveLength(1);
    expect(existsSync(path.join(sb.dir, "stopped"))).toBe(false);
    expect(r.out).toContain("Stopped for the backup: shop-db");
    expect(r.out).toContain("Started again: shop-db");
  });

  test("the image of every container goes into the snapshot (an empty list when there are none)", () => {
    const sb = make({ mailMode: "off" });
    expect(sb.run({ FAKE_IDS: "abc123" }).code).toBe(0);
    const list = parseImages(sb.read("images.tsv"));
    expect(list).toHaveLength(1);
    expect(pinRef(list[0]!)).toBe(`rustfs/rustfs@sha256:${"d".repeat(64)}`);
    expect(sb.calls().find((c) => c.startsWith("restic backup"))).toContain(path.join(sb.dir, "images.tsv"));

    const empty = make({ mailMode: "off" });
    expect(empty.run().code).toBe(0);
    expect(empty.read("images.tsv")).toBe("korektup-images\t1\n");
  });

  test("self-built images: streamed into one snapshot each, nothing on disk, not again once backed up", () => {
    const hex = "a".repeat(64);
    const sb = make({ mailMode: "always", settings: { saveImages: true } });
    const env = { FAKE_IDS: "abc123", FAKE_LOCAL: "1" };
    expect(sb.run(env).code).toBe(0);
    const calls = sb.calls();
    const img = calls.findIndex((c) => c.includes("--stdin-from-command"));
    expect(calls[img]).toMatch(new RegExp(`^restic backup --stdin-from-command --stdin-filename ${hex}\\.tar --tag korektup-image --host test-host --tag m-[0-9a-f]+ -- timeout 3600 docker save app:abc$`));
    expect(sb.read("image-stream")).toBe("image save app:abc\n");
    const main = calls.findIndex((c) => c.startsWith("restic backup ") && c.includes(path.join(sb.dir, "data")));
    expect(img).toBeGreaterThan(main);
    expect(calls.findIndex((c) => c === "korektup --forget-images")).toBeLessThan(calls.findIndex((c) => c === "restic prune"));
    expect(mailBody(sb)).toContain("Files:          12 new");
    expect(mailBody(sb).match(/^ *Files:/gm)).toHaveLength(1);

    rmSync(path.join(sb.dir, "calls"));
    expect(sb.run({ ...env, FAKE_IMAGE_SNAPS: `{"id":"${"e".repeat(64)}","paths":["/${hex}.tar"],"tags":["korektup-image"]}` }).code).toBe(0);
    expect(sb.calls().some((c) => c.includes("--stdin-from-command") || c.startsWith("docker save"))).toBe(false);
  });

  test("self-built images: a failed save, an old restic or an unreadable list only warn", () => {
    const env = { FAKE_IDS: "abc123", FAKE_LOCAL: "1" };
    for (const [extra, text] of [
      [{ FAKE_SAVE_RC: "1" }, "Image app:abc could not be saved"],
      [{ FAKE_NO_STDIN_CMD: "1" }, "restic is older than 0.17"],
      [{ FAKE_SNAPSHOTS_RC: "1" }, "image backups in the repository could not be listed"],
    ] as const) {
      const sb = make({ mailMode: "off", settings: { saveImages: true } });
      const r = sb.run({ ...env, ...extra });
      expect(r.code).toBe(0);
      expect(r.out).toContain(text);
      expect(parseState(sb.read("state"))!.status).toBe("warn");
    }
  });

  test("self-built images: off = none saved", () => {
    const off = make({ mailMode: "off" });
    expect(off.run({ FAKE_IDS: "abc123", FAKE_LOCAL: "1" }).code).toBe(0);
    expect(off.calls().some((c) => c.includes("--stdin-from-command") || c.startsWith("docker save"))).toBe(false);
  });

  test("containers are started again also when restic fails", () => {
    const sb = make({ mailMode: "off", settings: { stopContainers: ["shop-db"] } });
    const r = sb.run({ FAKE_BACKUP_RC: "12" });
    expect(r.code).not.toBe(0);
    expect(sb.calls()).toContain("docker start shop-db");
    expect(existsSync(path.join(sb.dir, "stopped"))).toBe(false);
  });

  test("a container that does not start again fails the backup and stays listed", () => {
    const sb = make({ mailMode: "off", settings: { stopContainers: ["shop-db"] } });
    const r = sb.run({ FAKE_START_RC: "1" });
    expect(r.code).toBe(1);
    expect(parseState(sb.read("state"))!.message).toContain("could not be started again: shop-db");
    expect(sb.read("stopped")).toBe("shop-db\n");
    expect(sb.calls().some((c) => c.startsWith("restic forget"))).toBe(false);
  });

  test("not running containers are not touched; leftovers of an interrupted run are started first", () => {
    const sb = make({ mailMode: "off", settings: { stopContainers: ["shop-db"] } });
    writeFileSync(path.join(sb.dir, "stopped"), "old-app\n$(touch pwned)\n");
    const r = sb.run({ FAKE_RUNNING: "false" });
    expect(r.code).toBe(0);
    expect(sb.calls().some((c) => c.startsWith("docker stop"))).toBe(false);
    expect(sb.calls()).toContain("docker start old-app");
    expect(sb.calls().filter((c) => c.startsWith("docker start"))).toHaveLength(1); // the odd line is ignored
    expect(r.out).toContain("an interrupted run had left stopped: old-app");
    expect(existsSync(path.join(sb.dir, "stopped"))).toBe(false);
    expect(parseState(sb.read("state"))!.status).toBe("warn");
  });

  test("integrity check: about once a week, each time the next part of the data", () => {
    const sb = make({ mailMode: "off", settings: { checkPercent: 25 } });
    expect(sb.run().code).toBe(0);
    expect(sb.calls()).toContain("restic check --read-data-subset=1/4");
    expect(sb.read("checked")).toMatch(/^\d+ 2\n$/);
    expect(sb.run().code).toBe(0);
    expect(sb.calls().filter((c) => c.startsWith("restic check"))).toHaveLength(1); // not again the same week
    writeFileSync(path.join(sb.dir, "checked"), "1000 4\n");
    expect(sb.run().code).toBe(0);
    expect(sb.calls()).toContain("restic check --read-data-subset=4/4");
    expect(sb.read("checked")).toMatch(/^\d+ 1\n$/); // wraps around
  });

  test("a failed integrity check fails the backup and runs again next time", () => {
    const sb = make({ mailMode: "off", settings: { checkPercent: 5 } });
    const r = sb.run({ FAKE_CHECK_RC: "1" });
    expect(r.code).toBe(1);
    expect(parseState(sb.read("state"))!.message).toContain("integrity check found errors");
    expect(sb.read("checked")).toBe("");
  });

  test("retention guard: another server under the same name → no forget/prune, a warning", () => {
    const sb = make({ mailMode: "off" });
    const r = sb.run({ FAKE_GUARD: "2" });
    expect(r.code).toBe(0);
    expect(sb.calls()).toContain("korektup --retention-guard");
    expect(sb.calls().some((c) => c.startsWith("restic forget") || c === "restic prune")).toBe(false);
    expect(r.out).toContain("Another server made a backup under the name test-host");
    expect(parseState(sb.read("state"))!.status).toBe("warn");
  });

  test("the Storage Box space is stored for the menu", () => {
    const sb = make({ mailMode: "off" });
    expect(sb.run().code).toBe(0);
    expect(sb.read("space")).toMatch(/^\d+ 100G 10G 90G 10%\n$/);
  });

  test("a backup that starts during a restore says so while it waits", () => {
    const sb = make({ mailMode: "off" });
    const d = sb.dir;
    const r = spawnSync("bash", ["-c", [
      `( exec 8>>"${d}/lock"; flock 8; echo "$BASHPID restore" > "${d}/updating"; sleep 2; rm -f "${d}/updating" ) &`,
      "sleep 0.5",
      `bash "${d}/backup.sh"`,
    ].join("\n")], { env: { ...process.env, TMPDIR: d }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("A restore is running, the backup starts as soon as it has finished");
    expect(parseState(sb.read("state"))!.status).toBe("ok");
  });

  test("German: script texts, tags and mail subject are translated", () => {
    setLocale("de");
    const sb = make({ mailMode: "problems" });
    const r = sb.run({ FAKE_BACKUP_RC: "3" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("WARNUNG: ");
    expect(r.out).toContain("existiert nicht, übersprungen");
    expect(parseState(sb.read("state"))!.message).toBe("Backup mit Warnungen abgeschlossen");
    expect(sb.read("mail.eml")).toMatch(/^Subject: \[korektup\] WARNUNG - /m);
    const body = mailBody(sb);
    expect(body).toContain("Warnungen:");
    expect(body).toMatch(/^Pfade: +1 gesichert$/m);
  });
  test("dump run: silent and without restic when Coolify finished no new dump", () => {
    const sb = make({ mailMode: "always", dumps: true });
    writeFileSync(path.join(sb.dir, "dumps-seen"), "100\n");
    const r = sb.run({ FAKE_DUMP: "100" }, ["--dumps"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
    expect(sb.calls().some((c) => c.startsWith("restic"))).toBe(false);
  });

  test("dump run: a new dump backs up only the dump folder, with its own tag, retention and state", () => {
    const sb = make({ mailMode: "always", dumps: true, settings: { monitorUrl: "https://hc.example.com/x" } });
    writeFileSync(path.join(sb.dir, "dumps-seen"), "100\n");
    writeFileSync(path.join(sb.dir, "missing-state"), "1 /gone\n");
    const r = sb.run({ FAKE_DUMP: "200" }, ["--dumps"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Coolify finished a new database dump");
    const calls = sb.calls();
    const backup = calls.find((c) => c.startsWith("restic backup"))!;
    expect(backup).toContain(`${sb.dir}/dumps`);
    expect(backup).not.toContain(`${sb.dir}/data`);
    expect(backup).toContain("--tag coolify-dumps --host test-host");
    expect(calls.some((c) => c.startsWith("restic forget --tag coolify-dumps --host test-host --group-by host --keep-hourly 48 --keep-daily 14"))).toBe(true);
    expect(calls).not.toContain("restic prune");
    expect(calls.some((c) => c.startsWith("restic check") || c.startsWith("docker ps") || c.startsWith("curl"))).toBe(false);
    expect(parseState(sb.read("state-dumps"))!.status).toBe("ok");
    expect(sb.read("state")).toBe(""); // never hides the result of the full backup
    expect(sb.read("dumps-seen")).toBe("200\n");
    expect(sb.read("missing-state")).toBe("1 /gone\n");
    expect(sb.read("notes")).not.toBe(""); // left for the full backup's mail
  });

  test("dump run: unreadable backup times send one notice and leave the dumps to the full backup", () => {
    const sb = make({ mailMode: "problems", dumps: true });
    expect(sb.run({}, ["--dumps"]).code).toBe(0);
    expect(sb.calls().some((c) => c.startsWith("restic"))).toBe(false);
    const eml = sb.read("mail.eml");
    expect(eml).toMatch(/^Subject: \[korektup\] NOTICE - test-host - /m);
    expect(mailBody(sb)).toContain("Coolify's backup times could not be read");
    expect(mailBody(sb)).not.toContain("Paths:");
    expect(sb.read("state-dumps")).toBe("");
    rmSync(path.join(sb.dir, "mail.eml"));
    expect(sb.run({}, ["--dumps"]).out).toBe(""); // only once
    expect(sb.read("mail.eml")).toBe("");
    expect(sb.run({ FAKE_DUMP: "200" }, ["--dumps"]).code).toBe(0); // readable again
    expect(existsSync(path.join(sb.dir, "dumps-unreadable"))).toBe(false);
    expect(sb.read("dumps-seen")).toBe("200\n");
    expect(sb.run({}).code).toBe(0); // the full backup does not depend on it
    expect(parseState(sb.read("state"))!.status).toBe("ok");
  });

  test("dump run: skipped quietly while another backup runs, failure mails with dumps in the subject", () => {
    const sb = make({ mailMode: "always", dumps: true });
    const r = spawnSync("bash", ["-c", `exec 8>>"${sb.dir}/lock"; flock -n 8 || exit 99; FAKE_DUMP=200 bash "${sb.dir}/backup.sh" --dumps`], { env: { ...process.env, TMPDIR: sb.dir }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(sb.read("dumps-seen")).toBe(""); // tried again at the next check
    expect(sb.run({ FAKE_DUMP: "200", FAKE_BACKUP_RC: "1" }, ["--dumps"]).code).not.toBe(0);
    expect(sb.read("mail.eml")).toMatch(/^Subject: \[korektup\] ERROR - test-host \(dumps\) - /m);
    expect(sb.read("dumps-seen")).toBe("");
    expect(sb.run({}, ["--bogus"]).code).toBe(2);
  });

  test("full backup: remembers the newest dump it contains, so no dump run repeats it", () => {
    const sb = make({ mailMode: "off", dumps: true });
    expect(sb.run({ FAKE_DUMP: "300" }).code).toBe(0);
    expect(sb.read("dumps-seen")).toBe("300\n");
    expect(sb.calls().some((c) => c.startsWith("restic backup") && c.includes("--tag coolify "))).toBe(true);
  });
});
