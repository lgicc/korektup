/** Step 5 – verify the host key, then upload the public key with install-ssh-key. */
import { spawnSync } from "node:child_process";
import { closeSync, openSync, rmSync, writeFileSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { cfg } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { sleep } from "../lib/format.ts";
import { readSafe } from "../lib/fsutil.ts";
import { lastLines } from "../lib/text.ts";
import { ensureHostKey, sshWorks } from "../services/ssh.ts";
import { makeTmpDir } from "../system/fs.ts";
import { run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { log, StepError, task } from "../ui/page.ts";
import { out, uiResume, uiSuspend } from "../ui/screen.ts";
import { pressEnter } from "../ui/widgets/index.ts";
import { preset } from "./state.ts";
import { defineStep } from "./types.ts";

const pub = () => P.sshKey + ".pub";
const target = () => `${cfg.user}@${cfg.host}`;
const sshArgs = (prompts: number) => [
  "-p", String(cfg.port), "-o", "StrictHostKeyChecking=yes", "-o", "PubkeyAuthentication=no",
  "-o", "PreferredAuthentications=keyboard-interactive,password", "-o", `NumberOfPasswordPrompts=${prompts}`,
  target(), "install-ssh-key",
];
const manualCmd = () => `cat ${pub()} | ssh -p ${cfg.port} ${target()} install-ssh-key`;

const failHints = () => [
  t("steps.upload.hintPassword"),
  t("steps.upload.hintSshSupport"),
  t("steps.upload.hintAlternative", { cmd: `ssh-copy-id -p ${cfg.port} -s -i ${pub()} ${target()}` }),
  t("steps.upload.hintManual", { cmd: manualCmd() }),
];

/**
 * Unattended: the password the wizard asked for is handed to ssh through a tiny SSH_ASKPASS helper
 * (root-only temp dir, password only in the helper's environment). ssh runs without a controlling
 * terminal, so it can never prompt on the screen.
 */
async function uploadWithPassword(pw: string) {
  await task(t("steps.upload.uploading", { target: target() }), async () => {
    if (DEV) { log.dev(`${manualCmd()}  (SSH_ASKPASS)`); await sleep(800); return; }
    const dir = await makeTmpDir();
    const helper = `${dir}/askpass`;
    try {
      writeFileSync(helper, `#!/bin/sh\nprintf '%s\\n' "$KOREKTUP_ASKPASS"\n`, { mode: 0o700, flag: "wx" });
      const r = await run("ssh", sshArgs(1), {
        input: readSafe(pub()), timeout: 90000, detached: true,
        env: { SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env.DISPLAY || ":0", KOREKTUP_ASKPASS: pw },
      });
      if (r.code === 0) return;
      if (/permission denied/i.test(r.err)) throw new StepError(t("steps.upload.wrongPassword"), failHints());
      throw new StepError(t("steps.upload.failed", { code: r.code }) + (r.err.trim() ? `: ${lastLines(r.err, 2)}` : ""), failHints());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/** Interactive: hand the terminal to ssh so the user types the password there. */
async function uploadInteractive() {
  log.info(t("steps.upload.intro", { target: target() }));
  await pressEnter(t("steps.upload.havePassword"));
  uiSuspend();
  let code: number | null = 0;
  try {
    out.write(`\n  ${c.accent("✻")} ${c.bold("korektup")} ${c.gray(`› ${t("steps.upload.title")}`)}\n\n`);
    out.write(`  ${c.gray(t("steps.upload.enterPassword", { target: target() }))}\n\n`);
    if (DEV) {
      out.write(`  ${c.yellow("⚑ DEV")} ${c.gray(`$ ${manualCmd()}`)}\n  ${c.yellow("⚑ DEV")} ${c.gray(t("steps.upload.devPrompt"))}\n`);
      await sleep(1400);
    } else {
      const fd = openSync(pub(), "r");
      try { code = spawnSync("ssh", sshArgs(3), { stdio: [fd, "inherit", "inherit"] }).status; }
      finally { closeSync(fd); }
    }
  } finally {
    uiResume();
  }
  if (code !== 0) throw new StepError(t("steps.upload.failed", { code: String(code) }), failHints());
}

export const upload = defineStep({
  id: "upload", deps: ["creds", "sshkey"], net: true,
  touches: () => [P.knownHosts, t("steps.upload.touchesRemote")],
  async check() {
    return (await sshWorks())
      ? { state: "done", note: t("steps.upload.works") }
      : { state: "ready", note: t("steps.upload.notYet") };
  },
  async run() {
    if (!DEV && (await sshWorks())) { log.ok(t("steps.upload.alreadyWorks")); return; }
    await ensureHostKey();
    // The key may already be on the Storage Box (e.g. added in the Hetzner panel) – only the host key was missing.
    if (!DEV && (await sshWorks())) { log.ok(t("steps.upload.wasPresent")); return; }
    if (preset.boxPassword) await uploadWithPassword(preset.boxPassword);
    else await uploadInteractive();
    if (!DEV) {
      await task(t("steps.upload.testing"), async () => {
        if (!(await sshWorks())) throw new StepError(t("steps.upload.testFailed"), [t("steps.upload.testHint", { cmd: `ssh -p ${cfg.port} -i ${P.sshKey} ${target()} pwd` })]);
      });
    }
    log.ok(DEV ? t("steps.upload.devDone") : t("steps.upload.done"));
    record(t("steps.upload.record", { host: cfg.host! }));
  },
});
