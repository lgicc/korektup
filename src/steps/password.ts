/**
 * A password is never simply thrown away: an existing repository gets the new one as an extra
 * key before the old key is removed (rotateKey), otherwise the old file is kept as
 * storagebox.pass.bak-<time>.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEV, P } from "../constants.ts";
import { cfg, repoUrl, resticEnv, resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { stamp } from "../lib/format.ts";
import { readSafe } from "../lib/fsutil.ts";
import { repo, repoCheck, type RepoStatus } from "../services/restic.ts";
import { copyAct, makeTmpDir, removeAct, secureDir, writeFileAct } from "../system/fs.ts";
import { act, must, run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { ask, CancelError, log, StepError, task } from "../ui/page.ts";
import { confirm, input, secretWidget, select } from "../ui/widgets/index.ts";
import { preset } from "./state.ts";
import { defineStep } from "./types.ts";

export const storedPassword = () => (existsSync(P.passFile) ? readSafe(P.passFile).trim() : "");

export const revealPassword = (pw: string) =>
  ask(secretWidget(t("steps.password.secretTitle"), pw, [
    t("steps.password.infoRepo", { repo: repoUrl() }),
    t("steps.password.infoBox", { host: cfg.host ?? "?" }),
  ]));

export async function askNewPassword(): Promise<{ value: string; generated: boolean }> {
  const mode = await select(t("steps.password.title"), [
    { label: t("steps.password.generate"), value: "gen", hint: t("steps.password.generateHint") },
    { label: t("steps.password.enter"), value: "own", hint: t("steps.password.enterHint") },
  ]);
  if (mode === "gen") return { value: randomBytes(32).toString("base64url"), generated: true };
  const pw = await input({ message: t("steps.password.title"), mask: true, validate: (v) => (v.length >= 8 ? null : t("validate.minChars", { n: 8 })) });
  const pw2 = await input({ message: t("steps.password.repeat"), mask: true });
  if (pw !== pw2) throw new StepError(t("steps.password.mismatch"));
  return { value: pw, generated: false };
}

const samePassword = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function opensRepo(pw: string): Promise<RepoStatus> {
  if (DEV) return { state: "error", wrongPassword: true };
  const dir = await makeTmpDir();
  // repoCheck() replaces repo.info; a failed test must not blank the dashboard's snapshot info.
  const info = repo.info;
  try {
    writeFileSync(`${dir}/pass`, pw, { mode: 0o600, flag: "wx" });
    return await repoCheck(`${dir}/pass`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (!repo.info) repo.info = info;
  }
}

/** Tells whether a typed password is the stored one and whether it opens the repository. */
export async function verifyPassword(): Promise<void> {
  const stored = storedPassword();
  if (!stored) { log.warn(t("steps.password.missing")); return; }
  const pw = (await input({ message: t("steps.password.verifyInput"), mask: true })).trim();
  if (!pw) throw new CancelError();
  const same = samePassword(pw, stored);
  const st = await task(t("steps.repo.checking"), () => (same ? repoCheck() : opensRepo(pw)), { transient: true });
  if (same) {
    if (st.state === "done") log.ok(t("steps.password.verifyOk"));
    else if (st.state === "ready") log.ok(t("steps.password.verifyStoredOnly"));
    else if (st.wrongPassword) log.err(t("steps.password.verifyStoredWrong"));
    else log.ok(t("steps.password.verifyStoredUnchecked", { note: st.note ?? "" }));
  } else if (st.state === "done") log.warn(t("steps.password.verifyOtherKey"));
  else if (st.state === "error" && !st.wrongPassword) log.err(t("steps.password.verifyDiffersUnchecked", { note: st.note ?? "" }));
  else log.err(t("steps.password.verifyWrong"));
}

export async function backupPasswordFile(): Promise<string | null> {
  if (!storedPassword()) return null;
  const bak = `${P.passFile}.bak-${stamp()}`;
  await copyAct(P.passFile, bak, 0o600);
  log.sub(c.gray(t("steps.password.backedUp", { file: bak })));
  return bak;
}

export function currentKeyId(json: string): string | null {
  try {
    const arr = JSON.parse(json) as { current?: unknown; id?: unknown }[];
    const k = Array.isArray(arr) ? arr.find((x) => x?.current === true) : undefined;
    return typeof k?.id === "string" && /^[0-9a-f]{4,64}$/.test(k.id) ? k.id : null;
  } catch { return null; }
}

/**
 * Changes the password inside the repository without a moment in which only an unsaved password
 * opens it: the new password is written to disk first, added as a second key and tested; only
 * once it is the stored password is the old key removed. Any failure leaves the old password
 * working. Returns true if the old key is gone (the old password opens nothing any more).
 */
async function rotateKey(pw: string, oldPw: string): Promise<boolean> {
  const bin = resticPath() ?? "restic";
  const staged = `${P.passFile}.new`;
  const env = resticEnv();
  const listed = DEV ? null : await run(bin, ["key", "list", "--json", "--no-lock"], { env, timeout: 120000 });
  const oldId = listed && listed.code === 0 ? currentKeyId(listed.out) : null;
  await writeFileAct(staged, pw, 0o600, { quiet: true });
  await task(t("steps.password.changingInRepo"), async () => {
    must(await act(bin, ["key", "add", "--new-password-file", staged], { env, timeout: 180000 }), "restic key add");
    if (!DEV && (await repoCheck(staged)).state !== "done") throw new StepError(t("steps.password.newKeyFailed"));
  });
  await writeFileAct(P.passFile, pw, 0o600);
  await removeAct(staged);
  const removed = oldId || DEV
    ? (await act(bin, ["key", "remove", oldId ?? "<old-key>"], { env, timeout: 180000 })).code === 0
    : false;
  if (!removed) {
    // The old password still opens the repository: keep it, so the user knows what it is.
    const bak = `${P.passFile}.bak-${stamp()}`;
    await writeFileAct(bak, oldPw, 0o600, { quiet: true });
    log.warn(t("steps.password.oldKeyKept", { file: bak }));
  }
  return removed;
}

/**
 * Stores a new password safely. Depending on the repository:
 * - exists and opens with the stored password → changed in the repository too (backups stay readable)
 * - does not exist yet, or the stored password is wrong anyway → the file is replaced
 * - cannot be checked (network, …) → refused, so a working password is never lost by accident
 * The old file is always kept as a backup copy.
 */
export async function storeNewPassword(pw: string, repoState?: RepoStatus) {
  const st = repoState ?? (await task(t("steps.repo.checking"), () => repoCheck(), { transient: true }));
  const old = storedPassword();
  if (old && old === pw) { log.ok(t("steps.password.unchanged")); return; }
  if (old && st.state === "error" && !st.wrongPassword) {
    throw new StepError(t("steps.password.cannotCheck", { note: st.note ?? "" }), [t("steps.password.cannotCheckHint")]);
  }
  await secureDir(path.posix.dirname(P.passFile));
  if (old && st.state === "done") {
    if (await rotateKey(pw, old)) log.sub(c.gray(t("steps.password.oldKeyRemoved")));
    return;
  }
  // Repository not created yet, or the stored password does not open it (e.g. it belongs to
  // another repository): the old one is kept as a copy, it may still be needed elsewhere.
  await backupPasswordFile();
  await writeFileAct(P.passFile, pw, 0o600);
}

export const password = defineStep({
  id: "password", deps: [], local: true, invalidates: ["repo"],
  touches: () => [P.passFile],
  async check() {
    if (!existsSync(P.passFile)) return { state: "ready", note: t("steps.password.missing") };
    if (!readSafe(P.passFile).trim()) return { state: "error", note: t("steps.password.empty") };
    return { state: "done", note: P.passFile };
  },
  async run() {
    if (preset.repoPassword) {
      await storeNewPassword(preset.repoPassword);
      log.ok(t("steps.password.saved", { file: P.passFile }));
      record(t("steps.password.recordSaved", { file: P.passFile }));
      return;
    }
    let st: RepoStatus | undefined;
    if (storedPassword()) {
      const choice = await select(t("steps.password.existsQuestion"), [
        { label: t("steps.password.show"), value: "show", hint: t("steps.password.showHint") },
        { label: t("steps.password.setNew"), value: "new", hint: t("steps.password.setNewHint") },
      ]);
      if (choice === "show") { await revealPassword(storedPassword()); return; }
      st = await task(t("steps.repo.checking"), () => repoCheck(), { transient: true });
      if (st.state === "error" && !st.wrongPassword) throw new StepError(t("steps.password.cannotCheck", { note: st.note ?? "" }), [t("steps.password.cannotCheckHint")]);
      if (st.state === "done") {
        log.info(t("steps.password.repoChange"));
        if (!(await confirm(t("steps.password.reallyChange"), true))) throw new CancelError();
      }
    }
    const pw = await askNewPassword();
    await storeNewPassword(pw.value, st);
    if (pw.generated) await revealPassword(pw.value);
    else log.ok(t("steps.password.saved", { file: P.passFile }));
    record(t(pw.generated ? "steps.password.recordGenerated" : "steps.password.recordSaved", { file: P.passFile }));
  },
});
