import { chmodSync, existsSync } from "node:fs";
import { DEV, HOST_SAFE, P } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { readSafe } from "../lib/fsutil.ts";
import { clean } from "../lib/text.ts";
import { findExistingKey } from "../services/ssh.ts";
import { removeAct, secureDir, writeFileAct } from "../system/fs.ts";
import { act, must, run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { CancelError, log, task } from "../ui/page.ts";
import { confirm } from "../ui/widgets/index.ts";
import { defineStep } from "./types.ts";

const pub = P.sshKey + ".pub";

export const sshKey = defineStep({
  id: "sshkey", deps: [], local: true, fixWarn: true,
  touches: () => [P.sshKey, pub],
  async check() {
    if (existsSync(P.sshKey) && existsSync(pub)) {
      const type = clean(readSafe(pub).split(" ")[0] ?? "").replace("ssh-", "") || "?";
      return { state: "done", note: `${P.sshKey} (${type})` };
    }
    if (existsSync(P.sshKey)) return { state: "warn", note: t("steps.sshkey.pubMissing") };
    return { state: "ready", note: t("steps.sshkey.missing") };
  },
  async run() {
    await secureDir(P.sshDir);
    if (existsSync(P.sshKey) && !existsSync(pub)) {
      const r = DEV ? await act("ssh-keygen", ["-y", "-f", P.sshKey]) : await run("ssh-keygen", ["-y", "-f", P.sshKey]);
      must(r, t("steps.sshkey.derive"));
      await writeFileAct(pub, r.out, 0o644);
      log.ok(t("steps.sshkey.pubRestored", { file: pub }));
      record(t("steps.sshkey.recordDerived"));
      return;
    }
    if (!existsSync(P.sshKey)) {
      const existing = await task(t("steps.sshkey.searching"), () => findExistingKey(), { transient: true });
      if (existing) {
        const derived = must(await run("ssh-keygen", ["-y", "-f", existing]), t("steps.sshkey.derive"));
        await writeFileAct(P.sshKey, readSafe(existing), 0o600);
        await writeFileAct(pub, derived.out, 0o644);
        log.ok(t("steps.sshkey.reused", { file: existing }));
        record(t("steps.sshkey.recordReused", { file: existing, target: P.sshKey }));
        return;
      }
    }
    if (existsSync(P.sshKey)) {
      log.warn(t("steps.sshkey.existsWarning"));
      if (!(await confirm(t("steps.sshkey.overwrite"), false))) throw new CancelError();
      await removeAct(P.sshKey);
      await removeAct(pub);
    }
    await task(t("steps.sshkey.generating"), async () => must(await act("ssh-keygen", [
      "-t", "ed25519", "-a", "100", "-N", "", "-q", "-C", `korektup@${HOST_SAFE}`, "-f", P.sshKey,
    ]), "ssh-keygen"));
    if (!DEV) {
      chmodSync(P.sshKey, 0o600);
      const fp = await run("ssh-keygen", ["-lf", pub]);
      if (fp.code === 0) log.sub(c.gray(clean(fp.out)));
    }
    record(t("steps.sshkey.record", { file: P.sshKey }));
  },
});
