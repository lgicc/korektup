/** Step 11 – write backup.sh (and restic.env). */
import { existsSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { retentionLabel } from "../config/labels.ts";
import { cfg, S } from "../config/store.ts";
import { generateScript } from "../generators/backup-script.ts";
import { envContent } from "../generators/files.ts";
import { ownScript } from "../generators/sync.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { stamp } from "../lib/format.ts";
import { readSafe } from "../lib/fsutil.ts";
import { lastLines } from "../lib/text.ts";
import { copyAct, secureDir, writeFileAct } from "../system/fs.ts";
import { run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { log, StepError } from "../ui/page.ts";
import { defineStep } from "./types.ts";

export const script = defineStep({
  id: "script", deps: ["repo", "paths"], local: true, fixWarn: true, free: true,
  touches: () => [P.script, P.envFile],
  async check() {
    if (!cfg.paths?.length || !existsSync(P.script)) return { state: "ready", note: t("steps.script.notGenerated") };
    if (!ownScript()) return { state: "warn", note: t("steps.script.foreign") };
    if (readSafe(P.script) !== generateScript(cfg.paths)) return { state: "warn", note: t("steps.script.outdated") };
    return { state: "done", note: t("steps.script.done", { file: P.script, n: cfg.paths.length }) };
  },
  async run() {
    if (!cfg.paths?.length) throw new StepError(t("steps.script.noPaths"));
    await secureDir(P.installDir);
    if (existsSync(P.script) && !ownScript()) {
      const bak = `${P.script}.bak-${stamp()}`;
      await copyAct(P.script, bak, 0o600);
      log.sub(c.gray(t("steps.script.backedUp", { file: bak })));
    }
    await writeFileAct(P.script, generateScript(cfg.paths), 0o700, { preview: DEV });
    await writeFileAct(P.envFile, envContent(), 0o600);
    if (!DEV) {
      const r = await run("bash", ["-n", P.script]);
      if (r.code !== 0) throw new StepError(t("steps.script.syntaxError", { error: lastLines(r.err, 2) }));
      for (const p of cfg.paths.slice(0, 8)) log.sub(c.gray(p));
      if (cfg.paths.length > 8) log.sub(c.gray(t("steps.script.andMore", { n: cfg.paths.length - 8 })));
    }
    log.ok(`${P.script} ${c.gray(`· ${t("steps.script.summary", { n: cfg.paths.length, retention: retentionLabel(S()) })}`)}`);
    record(t("steps.script.record", { n: cfg.paths.length }));
  },
});
