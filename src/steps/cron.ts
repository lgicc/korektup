/** Step 12 – nightly backup + regular scan in /etc/cron.d, weekly log rotation. */
import { existsSync, writeFileSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { scanLabel } from "../config/labels.ts";
import { cfg, S, saveConfig } from "../config/store.ts";
import { cronContent, LOGROTATE } from "../generators/cron.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { timeZone } from "../lib/format.ts";
import { readSafe } from "../lib/fsutil.ts";
import { writeFileAct } from "../system/fs.ts";
import { run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { log } from "../ui/page.ts";
import { defineStep } from "./types.ts";

export const cron = defineStep({
  id: "cron", deps: ["script", "harden"], local: true, fixWarn: true, free: true,
  touches: () => [P.cron, P.logrotate, P.log],
  async check() {
    if (existsSync(P.cron)) {
      if (readSafe(P.cron) !== cronContent()) return { state: "warn", note: t("steps.cron.differs") };
      return { state: "done", note: t("steps.cron.done", { time: S().backupTime, scan: scanLabel(S()) }) };
    }
    const ct = await run("crontab", ["-l"], { timeout: 5000 });
    if (ct.code === 0 && /backup\.sh/.test(ct.out)) return { state: "ready", note: t("steps.cron.onlyCrontab") };
    return { state: "ready", note: t("steps.cron.none") };
  },
  async run() {
    await writeFileAct(P.cron, cronContent(), 0o644, { preview: true });
    await writeFileAct(P.logrotate, LOGROTATE, 0o644);
    if (!DEV && !existsSync(P.log)) writeFileSync(P.log, "", { mode: 0o600 });
    const ct = DEV ? { code: 1, out: "" } : await run("crontab", ["-l"], { timeout: 5000 });
    if (ct.code === 0 && /backup\.sh/.test(ct.out)) log.warn(t("steps.cron.duplicate"));
    if (!DEV) {
      const active = (await run("pgrep", ["-x", "cron"], { timeout: 5000 })).code === 0 || (await run("pgrep", ["-x", "crond"], { timeout: 5000 })).code === 0;
      if (!active) log.warn(t("steps.cron.notRunning"));
    }
    // From now on a missing backup counts as overdue (--status, menu) – also if none ever ran.
    if (!cfg.scheduledAt) { cfg.scheduledAt = Math.floor(Date.now() / 1000); await saveConfig(); }
    log.ok(t("steps.cron.scheduled", { time: c.accent(S().backupTime), tz: c.gray(`(${timeZone()})`), scan: c.accent(scanLabel(S())) }));
    record(t("steps.cron.record", { time: S().backupTime, scan: scanLabel(S()) }));
  },
});
