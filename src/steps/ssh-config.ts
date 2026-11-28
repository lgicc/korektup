/** Step 4 – the `Host storagebox` entry in /root/.ssh/config. */
import { P, SSH_ALIAS } from "../constants.ts";
import { cfg } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { stamp } from "../lib/format.ts";
import { readSafe } from "../lib/fsutil.ts";
import { buildSshBlock, mergeSshConfig, SSH_ALIVE_MAX, sshBlock } from "../services/ssh.ts";
import { copyAct, secureDir, writeFileAct } from "../system/fs.ts";
import { record } from "../system/session.ts";
import { emit, log, previewBlock } from "../ui/page.ts";
import { defineStep } from "./types.ts";

export const sshConfig = defineStep({
  id: "sshconfig", deps: ["creds", "sshkey"], local: true, fixWarn: true,
  touches: () => [P.sshConfig],
  async check() {
    const b = sshBlock();
    if (!b) return { state: "ready", note: t("steps.sshconfig.missing", { alias: SSH_ALIAS }) };
    if (!cfg.host) return { state: "done", note: t("steps.sshconfig.present", { alias: SSH_ALIAS }) };
    const diff: string[] = [];
    if (b.hostname !== cfg.host) diff.push("HostName");
    if (b.user !== cfg.user) diff.push("User");
    if (String(b.port ?? 22) !== String(cfg.port)) diff.push("Port");
    if ((b.identityfile ?? "").replace(/^~/, "/root") !== P.sshKey) diff.push("IdentityFile");
    if ((b.stricthostkeychecking ?? "").toLowerCase() !== "yes") diff.push("StrictHostKeyChecking");
    if (Number(b.serveralivecountmax ?? 3) > SSH_ALIVE_MAX) diff.push("ServerAliveCountMax");
    return diff.length
      ? { state: "warn", note: t("steps.sshconfig.differs", { fields: diff.join(", ") }) }
      : { state: "done", note: `${SSH_ALIAS} → ${cfg.host}` };
  },
  async run() {
    const block = buildSshBlock();
    const old = readSafe(P.sshConfig);
    const next = mergeSshConfig(old, block);
    if (old === next) { log.ok(t("steps.sshconfig.upToDate")); return; }
    await secureDir(P.sshDir);
    if (old) {
      const bak = `${P.sshConfig}.bak-${stamp()}`;
      await copyAct(P.sshConfig, bak, 0o600);
      log.sub(c.gray(t("steps.sshconfig.backedUp", { file: bak })));
    }
    await writeFileAct(P.sshConfig, next, 0o600);
    emit(previewBlock(block));
    record(t("steps.sshconfig.record", { alias: SSH_ALIAS }));
  },
});
