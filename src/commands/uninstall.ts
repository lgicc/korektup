/**
 * `korektup uninstall` (also: Settings → Uninstall) – removes everything korektup put on this
 * server. The backups on the Storage Box are never touched.
 *
 * Order matters: first the schedule (no new backup starts), then the key on the Storage Box
 * (needs the local key), then the local files.
 */
import { existsSync, readdirSync, rmdirSync } from "node:fs";
import path from "node:path";
import { DEV, P, SSH_ALIAS } from "../constants.ts";
import { runningBackup } from "../config/backup-state.ts";
import { cfg } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { readSafe, which } from "../lib/fsutil.ts";
import { removeRemoteKey, sshWorks, withoutSshBlock } from "../services/ssh.ts";
import { revealPassword, storedPassword } from "../steps/password.ts";
import { audit } from "../system/audit.ts";
import { removeAct, writeFileAct } from "../system/fs.ts";
import { releaseSetupLock } from "../system/lock.ts";
import { act } from "../system/process.ts";
import { record } from "../system/session.ts";
import { CancelError, emit, log, task, withPage } from "../ui/page.ts";
import { confirm, input, pressEnter } from "../ui/widgets/index.ts";

/** Files next to `file` named `<name>.bak-…` (korektup's own backup copies, e.g. of the password). */
function backupCopies(file: string): string[] {
  const dir = path.posix.dirname(file);
  const base = path.posix.basename(file) + ".bak-";
  try { return readdirSync(dir).filter((f) => f.startsWith(base)).map((f) => `${dir}/${f}`); } catch { return []; }
}

/** Rotated logs: korektup.log.1, korektup.log.2.gz, … */
function rotatedLogs(): string[] {
  const dir = path.posix.dirname(P.log);
  const base = path.posix.basename(P.log) + ".";
  try { return readdirSync(dir).filter((f) => f.startsWith(base)).map((f) => `${dir}/${f}`); } catch { return []; }
}

const RESTIC_CACHE = "/root/.cache/restic";

/** Everything that is removed, in this order (only what exists). */
export function uninstallTargets(o: { restic: boolean }): string[] {
  const list = [
    P.cron, P.logrotate, P.launcher,
    P.sshKey, `${P.sshKey}.pub`,
    P.passFile, ...backupCopies(P.passFile),
    RESTIC_CACHE,
    P.backupLock, P.progress,
    P.log, ...rotatedLogs(),
    ...(o.restic ? [P.resticBin] : []),
    P.installDir, // last: the running binary lives here
  ];
  return DEV ? list : list.filter((f) => existsSync(f));
}

/** Removes the Host storagebox block from /root/.ssh/config (everything else stays). */
async function cleanSshConfig() {
  const old = readSafe(P.sshConfig);
  if (!old) return;
  const next = withoutSshBlock(old);
  if (next === old) return;
  if (next.trim()) await writeFileAct(P.sshConfig, next, 0o600, { quiet: true });
  else await removeAct(P.sshConfig);
  log.ok(t("uninstall.sshConfig", { alias: SSH_ALIAS, file: P.sshConfig }));
}

/** Removes the Storage Box host key from known_hosts. */
async function cleanKnownHosts() {
  if (!cfg.host || !existsSync(P.knownHosts) || !which("ssh-keygen")) return;
  const target = cfg.port === 22 ? cfg.host : `[${cfg.host}]:${cfg.port}`;
  const r = await act("ssh-keygen", ["-R", target, "-f", P.knownHosts], { timeout: 10000 });
  if (r.code === 0) {
    await removeAct(`${P.knownHosts}.old`); // ssh-keygen's copy from just now
    log.ok(t("uninstall.knownHosts", { host: cfg.host }));
  }
}

/**
 * The interactive uninstall on its own page. Returns true if korektup was removed (the caller
 * then exits), false if the user cancelled.
 */
export async function uninstallScreen(): Promise<boolean> {
  return withPage(t("uninstall.title"), async () => {
    if (runningBackup()) {
      log.warn(t("uninstall.backupRunning"));
      await pressEnter(t("common.backToMenu"));
      return false;
    }
    try {
      log.info(t("uninstall.intro"));
      emit("");
      const hasRestic = existsSync(P.resticBin);
      for (const f of uninstallTargets({ restic: hasRestic })) emit(`   ${c.red("−")} ${c.gray(f)}`);
      emit(`   ${c.red("−")} ${c.gray(t("uninstall.sshBlock", { alias: SSH_ALIAS, file: P.sshConfig }))}`);
      if (cfg.host) emit(`   ${c.red("−")} ${c.gray(t("uninstall.hostKey", { host: cfg.host }))}`);
      emit("");
      log.ok(t("uninstall.backupsStay"));
      emit("");

      // Without the password the backups on the Storage Box cannot be read any more – by anyone.
      const pw = storedPassword();
      if (pw) {
        log.warn(t("uninstall.passwordWarning"));
        await revealPassword(pw);
        if (!(await confirm(t("uninstall.passwordSaved"), false))) throw new CancelError();
      }
      const remote = cfg.host && (DEV || (await sshWorks()))
        ? await confirm(t("uninstall.removeRemoteKey", { host: cfg.host }), true)
        : false;
      const restic = hasRestic && (await confirm(t("uninstall.removeRestic", { bin: P.resticBin }), true));
      const word = t("uninstall.confirmWord");
      await input({
        message: t("uninstall.typeToConfirm", { word }),
        validate: (v) => (v.trim().toLowerCase() === word ? null : t("uninstall.typeExactly", { word })),
      });

      emit("");
      audit("uninstall started");
      // 1. no new backup, scan or update starts
      for (const f of [P.cron, P.logrotate]) if (DEV || existsSync(f)) await removeAct(f);
      log.ok(t("uninstall.scheduleRemoved"));
      // 2. the key on the Storage Box – needs the local key, so before it is deleted
      if (remote) {
        try {
          const r = await task(t("uninstall.removingRemoteKey", { host: cfg.host! }), () => removeRemoteKey(readSafe(`${P.sshKey}.pub`) || "x dev"));
          log.ok(t(r === "removed" ? "uninstall.remoteKeyRemoved" : "uninstall.remoteKeyAbsent"));
        } catch (e) {
          log.warn(t("uninstall.remoteKeyFailed", { error: (e as Error).message }));
        }
      }
      // 3. SSH config entry and host key
      await cleanSshConfig();
      await cleanKnownHosts();
      // 4. all local files (the setup lock is released first, its file lives in /run)
      releaseSetupLock();
      for (const f of uninstallTargets({ restic })) {
        if (f === P.cron || f === P.logrotate) continue;
        await removeAct(f);
      }
      if (!DEV) {
        for (const d of [path.posix.dirname(P.passFile)]) {
          try { if (readdirSync(d).length === 0) rmdirSync(d); } catch { /* not empty or gone */ }
        }
        await removeAct(P.setupLock);
      }
      log.ok(t("uninstall.filesRemoved"));
      record(t("uninstall.record"));
      emit("");
      emit(` ${c.accent("✻")} ${c.bold(t("uninstall.done"))}`);
      if (cfg.host) log.info(t("uninstall.doneHint", { host: cfg.host }));
      emit("");
      await pressEnter(t("uninstall.exit"));
      return true;
    } catch (e) {
      if (!(e instanceof CancelError)) throw e;
      log.info(`↩ ${t("uninstall.cancelled")}`);
      await pressEnter(t("common.backToMenu")).catch(() => undefined);
      return false;
    }
  });
}
