/**
 * Step 8 – create the encrypted restic repository (an existing one is reused).
 *
 * Recovery after a server loss: the new server finds the old server's repository on the Storage
 * Box. If it was created with another password, korektup asks for that password (instead of
 * failing), and offers to continue the old server's backups under its name – then retention keeps
 * thinning out the old snapshots too, instead of keeping them forever next to the new ones.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { DEV, HOST_SAFE, P } from "../constants.ts";
import { cfg, repoUrl, resticEnv, resticPath, saveConfig } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { repo as repoInfo, repoCheck, type RepoStatus } from "../services/restic.ts";
import { makeTmpDir } from "../system/fs.ts";
import { act, must } from "../system/process.ts";
import { record } from "../system/session.ts";
import { CancelError, log, StepError, task } from "../ui/page.ts";
import { confirm, input, select } from "../ui/widgets/index.ts";
import { storeNewPassword } from "./password.ts";
import { regenerate } from "./state.ts";
import { defineStep } from "./types.ts";

/** Does the repository open with `pw`? (written to a private temp file, never to the command line) */
async function opensWith(pw: string): Promise<RepoStatus> {
  const dir = await makeTmpDir();
  try {
    writeFileSync(`${dir}/try.pass`, pw, { mode: 0o600, flag: "wx" });
    return await repoCheck(`${dir}/try.pass`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The repository exists but was created with another password: ask for that one. */
async function askExistingPassword(st: RepoStatus) {
  log.warn(t("steps.repo.otherPassword"));
  log.sub(c.gray(t("steps.repo.otherPasswordHint")));
  for (;;) {
    const pw = await input({ message: t("steps.repo.existingPassword"), mask: true });
    const r = await task(t("steps.repo.checking"), () => opensWith(pw), { transient: true });
    if (r.state === "done") {
      await storeNewPassword(pw, st);
      log.ok(t("steps.repo.passwordAccepted"));
      record(t("steps.repo.recordPassword"));
      return;
    }
    log.err(r.wrongPassword ? t("steps.repo.stillWrong") : (r.note ?? t("common.error")));
  }
}

/**
 * The repository holds backups of other servers only (typically: this server replaces a lost
 * one). Ask whether to continue one of them – asked once, the answer is stored as hostTag.
 */
export async function offerTakeover(): Promise<void> {
  if (cfg.hostTag || !repoInfo.info) return;
  const now = Math.floor(Date.now() / 1000);
  const hosts = repoInfo.info.hosts;
  // An empty repository or this server's own backups: the name is fixed right away, so a later
  // hostname change does not start a new history next to the old one.
  if (!hosts.length || hosts.some((h) => h.name === HOST_SAFE)) {
    cfg.hostTag = HOST_SAFE;
    cfg.hostTagSince = now;
    await saveConfig();
    if (existsSync(P.script)) await regenerate(t("steps.repo.pinReason"));
    return;
  }
  const when = (s?: number) => (s ? new Date(s * 1000).toLocaleDateString() : "?");
  log.info(t("steps.repo.foreignBackups", { n: hosts.length }));
  const choice = await select(t("steps.repo.takeoverQuestion"), [
    ...hosts.slice(0, 5).map((h) => ({
      label: t("steps.repo.takeover", { host: h.name }), value: h.name,
      hint: t("steps.repo.takeoverHint", { n: h.count, last: when(h.lastTime) }),
    })),
    { label: t("steps.repo.separate"), value: "", hint: t("steps.repo.separateHint", { host: HOST_SAFE }) },
  ]);
  // Continuing a server that backed up less than 36 h ago: it probably still runs. Both would then
  // back up under one name (retention pauses until only one of them is left – see --retention-guard).
  const last = hosts.find((h) => h.name === choice)?.lastTime;
  if (choice && last && now - last < 36 * 3600) {
    log.warn(t("steps.repo.takeoverRecent", { host: choice, last: new Date(last * 1000).toLocaleString() }));
    log.sub(c.gray(t("steps.repo.takeoverRecentHint")));
    if (!(await confirm(t("steps.repo.takeoverRecentConfirm"), false))) throw new CancelError();
  }
  cfg.hostTag = choice || HOST_SAFE;
  cfg.hostTagSince = now;
  await saveConfig();
  if (choice) {
    log.ok(t("steps.repo.takenOver", { host: choice }));
    record(t("steps.repo.recordTakeover", { host: choice }));
  } else log.ok(t("steps.repo.keptSeparate", { host: HOST_SAFE }));
  if (existsSync(P.script)) await regenerate(t("steps.repo.takeoverReason"));
}

export const repo = defineStep({
  id: "repo", deps: ["sshconfig", "upload", "restic", "password"], net: true,
  touches: () => [t("steps.repo.touches")],
  check: repoCheck,
  async run() {
    if (!DEV) {
      const st = await task(t("steps.repo.checking"), () => repoCheck(), { transient: true });
      if (st.state === "error" && st.wrongPassword) {
        await askExistingPassword(st);
        await offerTakeover();
        return;
      }
      if (st.state === "done") { log.ok(t("steps.repo.exists", { repo: repoUrl() })); await offerTakeover(); return; }
      if (st.state === "error") throw new StepError(st.note ?? t("common.error"), [t("steps.repo.checkPassword")]);
    }
    const bin = resticPath() ?? "restic";
    await task(t("steps.repo.initializing", { repo: repoUrl() }), async (tc) =>
      must(await act(bin, ["init"], { env: resticEnv(), timeout: 180000, onLine: (l) => tc.detail(l) }), "restic init"));
    record(t("steps.repo.record", { repo: repoUrl() }));
  },
});
