import { existsSync, rmSync, writeFileSync } from "node:fs";
import { DEV, HOST_SAFE, P, SSH_ALIAS } from "../constants.ts";
import { REPO_HOME } from "../config/schema.ts";
import { cfg, repoUrl, resticEnv, resticPath, saveConfig } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { sleep } from "../lib/format.ts";
import { repo as repoInfo, repoCheck, type RepoStatus } from "../services/restic.ts";
import { makeTmpDir } from "../system/fs.ts";
import { act, must, run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { CancelError, log, StepError, task } from "../ui/page.ts";
import { confirm, input, select } from "../ui/widgets/index.ts";
import { storeNewPassword } from "./password.ts";
import { regenerate } from "./state.ts";
import { defineStep } from "./types.ts";

/** The password goes to a private temp file, never onto the command line. */
async function opensWith(pw: string): Promise<RepoStatus> {
  const dir = await makeTmpDir();
  try {
    writeFileSync(`${dir}/try.pass`, pw, { mode: 0o600, flag: "wx" });
    return await repoCheck(`${dir}/try.pass`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RESTIC_ENTRIES = ["config", "keys", "snapshots", "index", "data", "locks"];

/** Removes only restic's own entries, so a repo in the box home keeps .ssh/authorized_keys. */
async function wipeRepo() {
  const base = !cfg.repoPath || cfg.repoPath === REPO_HOME ? "" : `${cfg.repoPath.replace(/\/+$/, "")}/`;
  const targets = RESTIC_ENTRIES.map((e) => base + e);
  if (DEV) { log.dev(`ssh ${SSH_ALIAS} rm -rf ${targets.join(" ")}`); await sleep(400); return; }
  await task(t("steps.repo.wiping"), async () => {
    must(await run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", SSH_ALIAS, "rm", "-rf", ...targets], { timeout: 600000 }), "rm -rf");
    const after = await repoCheck();
    if (after.state !== "ready") throw new StepError(t("steps.repo.wipeFailed"), [after.note ?? ""]);
  });
  log.ok(t("steps.repo.wiped"));
  record(t("steps.repo.recordWiped", { repo: repoUrl() }));
}

/** "kept": the old backups open with the entered password; "wiped": they were deleted, init follows. */
async function resolveOtherPassword(st: RepoStatus): Promise<"kept" | "wiped"> {
  log.warn(t("steps.repo.otherPassword"));
  log.sub(c.gray(t("steps.repo.otherPasswordHint")));
  for (;;) {
    const how = await select(t("steps.repo.otherPasswordQuestion"), [
      { label: t("steps.repo.enterOld"), value: "enter" as const, hint: t("steps.repo.enterOldHint") },
      { label: t("steps.repo.wipe"), value: "wipe" as const, hint: t("steps.repo.wipeHint") },
    ]);
    if (how === "wipe") {
      log.warn(t("steps.repo.wipeWarn", { repo: repoUrl() }));
      if (!(await confirm(t("steps.repo.wipeConfirm"), false))) continue;
      await wipeRepo();
      return "wiped";
    }
    const pw = await input({ message: t("steps.repo.existingPassword"), mask: true });
    const r = await task(t("steps.repo.checking"), () => opensWith(pw), { transient: true });
    if (r.state === "done") {
      await storeNewPassword(pw, st);
      log.ok(t("steps.repo.passwordAccepted"));
      record(t("steps.repo.recordPassword"));
      return "kept";
    }
    log.err(r.wrongPassword ? t("steps.repo.stillWrong") : (r.note ?? t("common.error")));
  }
}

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
        if ((await resolveOtherPassword(st)) === "kept") { await offerTakeover(); return; }
      } else {
        if (st.state === "done") { log.ok(t("steps.repo.exists", { repo: repoUrl() })); await offerTakeover(); return; }
        if (st.state === "error") throw new StepError(st.note ?? t("common.error"), [t("steps.repo.checkPassword")]);
      }
    }
    const bin = resticPath() ?? "restic";
    await task(t("steps.repo.initializing", { repo: repoUrl() }), async (tc) =>
      must(await act(bin, ["init"], { env: resticEnv(), timeout: 180000, onLine: (l) => tc.detail(l) }), "restic init"));
    record(t("steps.repo.record", { repo: repoUrl() }));
  },
});
