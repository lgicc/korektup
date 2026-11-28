/** Never installs over a NEWER installed version: going back is a deliberate choice (Settings → Version). */
import { existsSync, lchownSync } from "node:fs";
import { DEV, P, VERSION } from "../constants.ts";
import { launcherContent } from "../generators/files.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { octal } from "../lib/format.ts";
import { readSafe, sha } from "../lib/fsutil.ts";
import { cmpVer, isPlainVersion } from "../lib/version.ts";
import { run as runCmd } from "../system/process.ts";
import { installable, installSelf, selfPath, selfSha } from "../services/self.ts";
import { chmodAct, writeFileAct } from "../system/fs.ts";
import { exposed, insecurePath, permProblems, SECRETS } from "../system/security.ts";
import { record } from "../system/session.ts";
import { CancelError, log } from "../ui/page.ts";
import { confirm } from "../ui/widgets/index.ts";
import { defineStep } from "./types.ts";

async function installedVersion(): Promise<string | null> {
  if (DEV || !existsSync(P.installExe)) return null;
  const r = await runCmd(P.installExe, ["--version"], { timeout: 15000 });
  const v = r.out.trim();
  return r.code === 0 && isPlainVersion(v) ? v : null;
}

async function installedIsNewer(): Promise<string | null> {
  if (!installable() || selfPath() === P.installExe || selfSha() === sha(P.installExe)) return null;
  const v = await installedVersion();
  return v && cmpVer(VERSION, v) < 0 ? v : null;
}

export const harden = defineStep({
  id: "harden", deps: [], local: true, fixWarn: true,
  touches: () => [P.installExe, P.launcher],
  async check() {
    if (process.platform !== "linux" && !DEV) return { state: "error", note: t("steps.harden.onlyLinux") };
    if (!existsSync(P.installExe) || !existsSync(P.launcher)) return { state: "ready", note: t("steps.harden.notInstalled") };
    if (readSafe(P.launcher) !== launcherContent()) return { state: "warn", note: t("steps.harden.launcherOld") };
    const newer = await installedIsNewer();
    if (!newer && installable() && selfPath() !== P.installExe && selfSha() !== sha(P.installExe)) {
      return { state: "warn", note: t("steps.harden.copyDiffers") };
    }
    const bad = permProblems();
    if (bad.length) return { state: "warn", note: t("steps.harden.unsafePerms", { files: bad.join(", ") }) };
    if (newer) return { state: "done", note: t("steps.harden.newerInstalled", { running: VERSION, installed: newer }) };
    return { state: "done", note: t("steps.harden.done", { dir: P.installDir }) };
  },
  async run(auto) {
    const self = selfPath();
    if (!installable()) {
      log.dev(t("steps.harden.devSourceMode", { file: P.installExe }));
    } else if (self !== P.installExe && (await installedIsNewer())) {
      log.warn(t("steps.harden.newerKept", { running: VERSION, installed: (await installedVersion()) ?? "?" }));
      log.sub(c.gray(t("steps.harden.newerKeptHint")));
    } else if (self !== P.installExe) {
      if (!auto && existsSync(P.installExe) && selfSha() !== sha(P.installExe)) {
        if (!(await confirm(t("steps.harden.replaceCopy"), true))) throw new CancelError();
      }
      await installSelf();
      log.ok(`${t("steps.harden.installed", { target: P.installExe })} ${c.gray("(root, 0700)")}`);
    }
    await writeFileAct(P.launcher, launcherContent(), 0o700);
    log.ok(`${t("steps.harden.commandCreated", { cmd: c.accent("korektup") })} ${c.gray(`(${P.launcher})`)}`);
    for (const [f, m] of SECRETS) {
      if (!existsSync(f) || !exposed(f)) continue;
      if (!DEV) { try { lchownSync(f, 0, 0); } catch { /* chmod follows anyway */ } }
      await chmodAct(f, m);
      log.ok(t("steps.harden.permFixed", { file: f, mode: octal(m) }));
    }
    if (installable() && self !== P.installExe && insecurePath(self)) {
      log.warn(t("steps.harden.startedFileInsecure", { file: self }));
      log.info(t("steps.harden.deleteStarted"));
    }
    record(t("steps.harden.record", { dir: P.installDir }));
  },
});
