/**
 * `korektup upgrade` – self-update from the GitHub releases of REPO.
 *
 * Downloads the binary for this architecture, verifies it against the release's SHA256SUMS,
 * test-runs it (`--version`) and then atomically replaces the installed copy. Afterwards the NEW
 * version brings backup.sh and cron up to date itself (`--post-upgrade`).
 *
 * The release's SHA256SUMS must carry a valid signature of the release key built into this
 * binary (SHA256SUMS.sig), and the previous binary is kept as korektup.prev: if the new version
 * cannot bring backup.sh/cron up to date, the old one is put back automatically.
 *
 * restic is brought up to date in the same run (GPG-verified).
 *
 * `korektup upgrade --auto` is the same, unattended, for cron: korektup only when the automatic
 * update is switched on in the settings (off by default, respects the chosen scope), restic when
 * "update restic" is on (default). Never while the setup is open.
 *
 * Updates and backups never run at the same time: an update waits for a running backup to finish
 * (it takes backup.sh's lock), and a backup that starts during an update waits for the update.
 *
 * Another version – also an older one – is only installed on request (Settings → Version). Going
 * back automatically happens only as the rollback of an update that could not be finished.
 */
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { ARGS, DEV, HOST_SAFE, P, REPO, VERSION } from "../constants.ts";
import { readBackupState } from "../config/backup-state.ts";
import { cfg, S, saveConfig } from "../config/store.ts";
import { launcherContent } from "../generators/files.ts";
import { syncGenerated } from "../generators/sync.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { fmtBytes, nowStr } from "../lib/format.ts";
import { readSafe } from "../lib/fsutil.ts";
import { clean, lastLines } from "../lib/text.ts";
import { autoUpdateAllowed, cmpVer, releaseAsset } from "../lib/version.ts";
import { latestSelf } from "../services/self.ts";
import { audit } from "../system/audit.ts";
import { copyAct, makeTmpDir, secureDir, writeFileAct } from "../system/fs.ts";
import { acquireUpdateLock, releaseUpdateLock, setupLockHolder } from "../system/lock.ts";
import { DownloadError, downloadVerified, verifyReleaseSignature } from "../system/net.ts";
import { updateRestic } from "../services/restic.ts";
import { run } from "../system/process.ts";
import { fail } from "./util.ts";

const say = (m: string) => console.log(`  ${m}`);
const ok = (m: string) => say(`${c.green("✔")} ${m}`);

/** A failed upgrade step; `hint` says what to do next. */
class UpgradeError extends Error {
  constructor(message: string, readonly hint?: string) { super(message); }
}

export interface Out { info: (m: string) => void; ok: (m: string) => void }

/**
 * Downloads, verifies, test-runs and installs `latest`, then lets the new version update
 * backup.sh and cron. Throws UpgradeError; until the binary is replaced nothing is changed.
 */
async function install(latest: string, asset: string, out: Out, how: string): Promise<void> {
  const lines = (text: string) => { for (const l of text.split("\n")) if (l.trim()) out.info(clean(l.trim())); };
  const base = `https://github.com/${REPO}/releases/download/v${latest}`;
  if (DEV) {
    out.info(`[DEV] GET ${base}/${asset} + SHA256SUMS → ${t("upgrade.devPlan", { file: P.installExe })}`);
    return;
  }
  if (!existsSync(P.installExe)) throw new UpgradeError(t("upgrade.notInstalled", { file: P.installExe }), t("upgrade.notInstalledHint"));

  const dir = await makeTmpDir();
  const file = `${dir}/${asset}`;
  try {
    let buf: Buffer;
    try { buf = await downloadVerified(base, asset, 300000, verifyReleaseSignature); }
    catch (e) { throw new UpgradeError(e instanceof DownloadError ? e.message : String((e as Error).message), t("upgrade.nothingChanged")); }
    out.ok(t("upgrade.downloaded", { file: asset, size: fmtBytes(buf.length) }));
    writeFileSync(file, buf, { mode: 0o700, flag: "wx" });

    // Test run before the installed copy is touched.
    const probe = await run(file, ["--version"], { timeout: 20000 });
    if (probe.code !== 0 || probe.out.trim() !== latest) {
      throw new UpgradeError(t("upgrade.probeFailed", { got: clean(probe.out.trim() || probe.err.trim()).slice(0, 80), latest }));
    }

    await secureDir(P.installDir);
    await copyAct(P.installExe, PREV, 0o700); // kept for the rollback below (and by hand)
    await copyAct(file, P.installExe, 0o700); // copy + rename → atomic, even while the old binary runs
    if (readSafe(P.launcher) !== launcherContent()) await writeFileAct(P.launcher, launcherContent(), 0o700);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  audit(`${how}: v${VERSION} → v${latest}`);
  out.ok(t("upgrade.replaced", { file: P.installExe }));

  // The new version may generate backup.sh/cron differently – let it update them itself.
  const post = await run(P.installExe, ["--post-upgrade"], { timeout: 120000 });
  lines(post.out);
  if (post.code !== 0) {
    const detail = post.err.trim() ? ": " + lastLines(post.err, 3) : "";
    // Roll back: the previous version comes back and regenerates its own backup.sh/cron.
    await copyAct(PREV, P.installExe, 0o700);
    const back = await run(P.installExe, ["--post-upgrade"], { timeout: 120000 });
    audit(`${how}: v${latest} failed after install – rolled back to v${VERSION}`);
    throw new UpgradeError(
      t("upgrade.postFailed", { code: post.code }) + detail,
      back.code === 0 ? t("upgrade.rolledBack", { current: VERSION }) : t("upgrade.postFailedHint"),
    );
  }
}

/**
 * Installs exactly `version` (newer or older) – Settings → Version. Waits for a running backup.
 * Throws UpgradeError (message + hint).
 */
export async function installVersion(version: string, out: Out & { wait: () => void }): Promise<void> {
  const asset = releaseAsset(process.arch);
  if (!asset) throw new UpgradeError(t("upgrade.unsupportedArch", { arch: process.arch }));
  if (!(await acquireUpdateLock({ waitSec: null, onWait: out.wait }))) throw new UpgradeError(t("upgrade.waitTimeout"));
  try { await install(version, asset, out, cmpVer(version, VERSION) < 0 ? "downgrade" : "upgrade"); }
  finally { releaseUpdateLock(); }
}

export { UpgradeError };

/** The binary before the last upgrade. */
const PREV = `${P.installExe}.prev`;

/** restic part of an upgrade run. Returns false if it failed. */
async function resticPart(info: (m: string) => void, done: (m: string) => void, onFail: (msg: string) => void): Promise<boolean> {
  try {
    const r = await updateRestic(info);
    if (r) { done(t("upgrade.restic.updated", { from: r.from, to: r.to })); note(`↑ ${t("upgrade.restic.updated", { from: r.from, to: r.to })}`); }
    else info(t("upgrade.restic.upToDate"));
    return true;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    onFail(msg);
    note(`! ${t("upgrade.restic.failedNote", { error: clean(msg).slice(0, 200) })}`);
    return false;
  }
}

export async function upgradeCommand(): Promise<number> {
  if (ARGS.includes("--auto")) return autoUpgradeCommand();
  const force = ARGS.includes("--force");
  if (!DEV) {
    if (process.platform !== "linux") return fail(t("upgrade.linuxOnly"));
    if (process.getuid?.() !== 0) return fail(t("cli.needsRoot"), "sudo korektup upgrade");
    const holder = setupLockHolder();
    if (holder !== null) return fail(t("upgrade.setupOpen", { pid: holder }), t("upgrade.setupOpenHint"));
  }
  const asset = releaseAsset(process.arch);
  if (!asset) return fail(t("upgrade.unsupportedArch", { arch: process.arch }));

  say(t("upgrade.checking", { current: VERSION, repo: REPO }));
  const latest = await latestSelf();
  if (!latest) return fail(t("upgrade.noLatest"), t("common.checkInternet"));
  const diff = cmpVer(latest, VERSION);
  // Nothing may change while a backup runs: wait for it (Ctrl+C cancels, nothing is changed then).
  if (!(await acquireUpdateLock({ waitSec: null, onWait: () => say(t("upgrade.waitingForBackup")) }))) {
    return fail(t("upgrade.waitTimeout"));
  }
  try {
    if (diff <= 0 && !force) {
      ok(diff < 0 ? t("upgrade.upToDateNewer", { current: VERSION, latest }) : t("upgrade.upToDate", { current: VERSION }));
    } else {
      say(t(diff > 0 ? "upgrade.updating" : "upgrade.reinstalling", { current: VERSION, latest: c.accent("v" + latest) }));
      try { await install(latest, asset, { info: say, ok }, "upgrade"); }
      catch (e) {
        if (e instanceof UpgradeError) return fail(e.message, e.hint);
        throw e;
      }
      if (!DEV) ok(t("upgrade.done", { latest }));
    }
    // restic too – unless it comes from the package manager (then that one keeps it up to date).
    if (!(await resticPart(say, ok, (m) => fail(t("upgrade.restic.failed", { error: m }))))) return 1;
    return 0;
  } finally {
    releaseUpdateLock();
  }
}

/** An automatic update waits at most this long for a running backup, then tries again tomorrow. */
const AUTO_WAIT = 12 * 3600;

/** A line for the next e-mail report (backup.sh appends the notes file and clears it after sending). */
function note(line: string) {
  if (DEV) return;
  try { appendFileSync(P.notes, line + "\n", { mode: 0o600 }); } catch { /* not critical */ }
}

/** `korektup upgrade --auto` – run by cron when the automatic update is switched on. */
export async function autoUpgradeCommand(): Promise<number> {
  const log = (m: string) => console.log(`[${nowStr()}] upgrade: ${DEV ? "[DEV] " : ""}${m}`);
  const mode = S().autoUpdate;
  const resticAuto = S().resticAutoUpdate;
  if (mode === "off" && !resticAuto) { log(t("upgrade.auto.off")); return 0; }
  if (!DEV) {
    if (process.platform !== "linux" || process.getuid?.() !== 0) { log(`${t("script.tag.error")}: ${t("cli.mustBeRoot")}`); return 1; }
    const holder = setupLockHolder();
    if (holder !== null) { log(t("upgrade.auto.setupOpen", { pid: holder })); return 0; }
  }
  // A running backup is finished first; the update follows right after it.
  if (!(await acquireUpdateLock({ waitSec: AUTO_WAIT, onWait: () => log(t("upgrade.auto.waitingForBackup")) }))) {
    log(`${t("script.tag.warn")}: ${t("upgrade.auto.backupTooLong")}`);
    return 1;
  }
  try {
    let rc = 0;
    if (resticAuto && !(await resticPart(log, log, (m) => log(`${t("script.tag.error")}: ${t("upgrade.restic.failed", { error: m })}`)))) rc = 1;
    if (mode === "off") return rc;
    return Math.max(rc, await autoSelf(mode, log));
  } finally {
    releaseUpdateLock();
  }
}

/** The korektup part of `upgrade --auto`. */
async function autoSelf(mode: "minor" | "all", log: (m: string) => void): Promise<number> {
  const asset = releaseAsset(process.arch);
  if (!asset) { log(`${t("script.tag.error")}: ${t("upgrade.unsupportedArch", { arch: process.arch })}`); return 1; }

  const latest = await latestSelf();
  if (!latest) { log(`${t("script.tag.warn")}: ${t("upgrade.noLatest")}`); return 1; }
  if (cmpVer(latest, VERSION) <= 0) { log(t("upgrade.upToDate", { current: VERSION })); return 0; }
  if (!autoUpdateAllowed(mode, VERSION, latest)) { log(t("upgrade.auto.majorSkipped", { current: VERSION, latest })); return 0; }

  log(t("upgrade.updating", { current: VERSION, latest: "v" + latest }));
  try { await install(latest, asset, { info: log, ok: log }, "auto-upgrade"); }
  catch (e) {
    const msg = e instanceof UpgradeError ? e.message : String((e as Error)?.message ?? e);
    log(`${t("script.tag.error")}: ${msg}`);
    note(`! ${t("upgrade.auto.failedNote", { latest, error: clean(msg).slice(0, 200) })}`);
    return 1;
  }
  log(t("upgrade.done", { latest }));
  note(`↑ ${t("upgrade.auto.doneNote", { current: VERSION, latest })}`);
  return 0;
}

/** Called by the NEW version after an upgrade: rewrite our own backup.sh and cron file. */
export async function postUpgradeCommand(): Promise<number> {
  if (!DEV && process.getuid?.() !== 0) return fail(t("cli.mustBeRoot"));
  // Backups that already ran under this server's name keep it from now on, even if the hostname
  // changes later (otherwise the old snapshots would never be thinned out again).
  if (cfg.paths?.length && !cfg.hostTag && readBackupState()) {
    cfg.hostTag = HOST_SAFE;
    cfg.hostTagSince = Math.floor(Date.now() / 1000);
    await saveConfig();
  }
  const changed = await syncGenerated({ quiet: true });
  if (changed.includes("script")) ok(t("upgrade.post.script"));
  if (changed.includes("cron")) ok(t("upgrade.post.cron"));
  if (changed.includes("ssh")) ok(t("upgrade.post.ssh"));
  if (!changed.length) say(c.gray(t("upgrade.post.unchanged")));
  audit(`post-upgrade v${VERSION}: ${changed.length} file(s) updated`);
  return 0;
}
