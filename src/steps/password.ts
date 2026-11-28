/**
 * Step 7 – the restic repository password (random 256 bit, or an existing one).
 *
 * A password is never simply thrown away. If the repository already exists, the new password is
 * added as a key, tested and stored before the old key is removed (see rotateKey), so all
 * existing backups stay readable at every moment. Otherwise the old file is copied to
 * `storagebox.pass.bak-<time>` before it is replaced.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { DEV, P } from "../constants.ts";
import { cfg, repoUrl, resticEnv, resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { stamp } from "../lib/format.ts";
import { readSafe } from "../lib/fsutil.ts";
import { repoCheck, type RepoStatus } from "../services/restic.ts";
import { copyAct, removeAct, secureDir, writeFileAct } from "../system/fs.ts";
import { act, must, run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { ask, CancelError, log, StepError, task } from "../ui/page.ts";
import { confirm, input, secretWidget, select } from "../ui/widgets/index.ts";
import { preset } from "./state.ts";
import { defineStep } from "./types.ts";

export const storedPassword = () => (existsSync(P.passFile) ? readSafe(P.passFile).trim() : "");

/** Shows a password so it can be put into a password manager. */
export const revealPassword = (pw: string) =>
  ask(secretWidget(t("steps.password.secretTitle"), pw, [
    t("steps.password.infoRepo", { repo: repoUrl() }),
    t("steps.password.infoBox", { host: cfg.host ?? "?" }),
  ]));

/** Asks how to get a new password. `generated` tells the caller to show it to the user later. */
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

/** Copies the current password file next to it before it is replaced. Returns the copy's path. */
export async function backupPasswordFile(): Promise<string | null> {
  if (!storedPassword()) return null;
  const bak = `${P.passFile}.bak-${stamp()}`;
  await copyAct(P.passFile, bak, 0o600);
  log.sub(c.gray(t("steps.password.backedUp", { file: bak })));
  return bak;
}

/** The id of the repository key that `passFile` opens (restic key list), null if unknown. */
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
  // From here on the new password is the stored one – the old key still works until it is removed.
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
    // No copy of the old password is kept once it opens nothing any more.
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
    // From the wizard: already decided – store it, the wizard shows it at the end.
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
