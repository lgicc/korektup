/**
 * The setup wizard end to end: questions → review → run, driven by keystrokes. Each scenario runs
 * in its own process with DEV=1 (tests/helpers/wizard-driver.ts), so nothing is written and the
 * DEV switch cannot leak into the other tests.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

interface Outcome { result?: unknown; shown: string[]; actions: string[]; error?: string }

function scenario(name: string, extraEnv: Record<string, string> = {}): Outcome {
  const r = spawnSync(process.execPath, [path.join(import.meta.dir, "helpers", "wizard-driver.ts"), name], {
    env: { ...process.env, DEV: "1", KOREKTUP_LANG: "en", KOREKTUP_DEV_MENU: "", NO_COLOR: "1", ...extraEnv },
    encoding: "utf8",
    timeout: 120000,
  });
  const line = (r.stdout ?? "").trim().split("\n").pop() ?? "";
  let o: Outcome;
  try { o = JSON.parse(line); } catch { throw new Error(`driver output not JSON (exit ${r.status}): ${line.slice(0, 500)}\n${(r.stderr ?? "").slice(0, 2000)}`); }
  if (o.error) throw new Error(`${o.error}\n--- shown:\n${(o.shown ?? []).join("\n")}`);
  return { ...o, actions: o.actions ?? [] };
}

const text = (o: Outcome) => o.shown.join("\n");

describe("setup wizard", () => {
  test("happy path: every question once, review, then all steps run and the result is shown", () => {
    const o = scenario("happy");
    expect(o.result).toBe("done");
    const s = text(o);
    // the answers end up in the run
    expect(s).toContain("Storage Box hostname · 127.0.0.1");
    expect(o.actions).toContain("Access saved: 127@127.0.0.1:23, repository restic-test");
    expect(o.actions.some((a) => a.startsWith("Repository password saved"))).toBe(true);
    expect(o.actions.some((a) => a.startsWith("backup.sh written"))).toBe(true);
    expect(o.actions.some((a) => a.startsWith("Cron:"))).toBe(true);
    // no test backup was chosen
    expect(o.actions.some((a) => /test backup/i.test(a))).toBe(false);
    // the generated password is shown once, after it was written
    expect(s).toContain("Password shown");
    // the finish screen: result, e-mail hint and the exclude tip
    expect(s).toContain("All set!");
    expect(s).toContain("Settings → E-mail reports");
    expect(s).toContain("Settings → Exclude");
  }, 120000);

  test("esc on the first question + \"really cancel\": nothing runs", () => {
    const o = scenario("cancelEarly");
    expect(o.result).toBe("cancelled");
    expect(o.actions).toEqual([]);
  }, 120000);

  test("cancel in the review: all questions answered, but nothing is changed", () => {
    const o = scenario("cancelInReview");
    expect(o.result).toBe("cancelled");
    expect(o.actions).toEqual([]);
    expect(text(o)).not.toContain("All set!");
  }, 120000);

  test("own password repeated wrongly: error, the question comes again", () => {
    const o = scenario("passwordMismatch");
    expect(o.result).toBe("cancelled");
    expect(text(o)).toContain("The passwords do not match");
  }, 120000);

  test("the review can change a section", () => {
    const o = scenario("changeInReview");
    const r = o.result as { r: string };
    expect(r.r).toBe("cancelled");
    // the review is shown twice: first with "no", after the change with "right after the setup"
    const rows = o.shown.filter((l) => /^\s+Test backup\s/.test(l));
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatch(/Test backup\s+no$/);
    expect(rows[1]).toMatch(/Test backup\s+right after the setup$/);
    expect(o.actions).toEqual([]);
  }, 120000);
});

describe("recovery and versions (DEV)", () => {
  test("downgrade: only after a warning and an explicit yes (default no)", () => {
    const o = scenario("downgrade");
    const s = text(o);
    expect(s).toContain("Going back to v0.0.1");
    expect(s).toContain("v0.0.1 would now be installed");
    expect(o.result).toBe(false); // DEV: nothing installed, korektup keeps running
  }, 120000);

  test("recovery sheet: access, repository, password and the steps for a new server", () => {
    const lines = scenario("recovery").result as string[];
    const s = lines.join("\n");
    expect(s).toMatch(/Storage Box +u123456-sub1@u123456-sub1\.your-storagebox\.de, SSH port 23/);
    expect(s).toMatch(/Password +s3cret-PW/);
    expect(s).toContain("curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash");
    expect(s).toContain("restic -r sftp://u123456-sub1@u123456-sub1.your-storagebox.de:23/. snapshots");
    expect(s).toContain("Enter my own password");
  }, 120000);

  test("a replacement server continues the old server's backups (asked once, stored)", () => {
    const o = scenario("takeover");
    expect(o.result).toBe("coolify-old");
    expect(text(o)).toContain("This server continues the backups of coolify-old");
    expect(o.actions).toContain("Continues the backups of coolify-old");
  }, 120000);
});

describe("restore and uninstall (DEV)", () => {
  test("restore from the list: one app with its folder, volume, bind and saved image", () => {
    const o = scenario("restore");
    const s = text(o);
    expect(s).toContain("--target /root/korektup-restore/");
    expect(s).toContain("--include /data/coolify/applications/k8s3j2wq");
    expect(s).toContain("--include /var/lib/docker/volumes/shop-uploads-k8s3j2wq/_data");
    expect(s).toContain("--include /srv/shop/media");
    expect(s).toMatch(/Restored to \/root\/korektup-restore\/\S+ and verified/);
    expect(s).toContain("docker load -i /opt/korektup/tmp/");
    expect(s).toMatch(/Image of k8s3j2wq loaded/);
    expect(s).toContain("KT_COMMIT=4f2a9c1e coolify php");
    expect(s).toContain("k8s3j2wq runs commit 4f2a9c1 again");
    expect(o.actions.some((a) => a.startsWith("Restored shop-frontend · App › "))).toBe(true);
  }, 120000);

  test("restore by browsing: snapshot → folder → new target folder, verified", () => {
    const o = scenario("restoreBrowse");
    const s = text(o);
    expect(s).toContain("--include /data/coolify --verify");
    expect(o.actions.some((a) => a.startsWith("Restored /data/coolify from snapshot"))).toBe(true);
  }, 120000);

  test("restore exactly in place: limited to the backed-up paths, containers stopped and started again", () => {
    // no docker/restic on PATH: DEV mode uses its example containers and snapshots
    const o = scenario("restoreExact", process.platform === "linux" ? { PATH: mkdtempSync(path.join(os.tmpdir(), "korektup-nopath-")) } : {});
    const s = text(o);
    expect(s).toContain("--target / --include /data/coolify --include /var/lib/docker/volumes/coolify-db/_data");
    expect(s).toContain("--delete");
    expect(s).toContain("--dry-run -vv");
    expect(s).toMatch(/docker stop -t 120 \S+/);
    expect(s).toMatch(/docker start \S+/);
    expect(s).toMatch(/container\(s\) running again/);
    expect(s).toContain("Restored to the original place and verified");
  }, 120000);

  test("uninstall: needs the confirmation word, removes schedule, keys and files – not the backups", () => {
    const o = scenario("uninstall");
    expect(o.result).toBe(true);
    const s = text(o);
    expect(s).toContain("Your backups on the Storage Box stay where they are.");
    // the wrong word was rejected (the driver waited for "Please type exactly") – the right one accepted
    expect(s).toContain('Type "uninstall" to remove korektup · uninstall');
    for (const f of ["/etc/cron.d/korektup", "/root/.ssh/storagebox", "/root/.config/restic/storagebox.pass", "/opt/korektup"]) {
      expect(s).toContain(`rm -rf ${f}`);
    }
    // the schedule goes first, the install dir (with the running binary) last
    expect(s.indexOf("rm -rf /etc/cron.d/korektup")).toBeLessThan(s.indexOf("rm -rf /root/.ssh/storagebox"));
    expect(s.lastIndexOf("rm -rf")).toBe(s.indexOf("rm -rf /opt/korektup"));
    expect(o.actions).toContain("korektup uninstalled");
  }, 120000);
});
