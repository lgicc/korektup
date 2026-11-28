import { MARKER, P } from "../constants.ts";
import type { Settings } from "../config/schema.ts";
import { cfg, S } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { shiftTime } from "../lib/format.ts";
import { dumpsDir } from "./backup-script.ts";

/**
 * When the automatic update runs: 40 min before the backup, so the nightly backup already runs
 * with the new version and its report mentions the update. Never in the same minute as the
 * hourly scan (both rewrite backup.sh).
 */
export function upgradeTime(s: Settings): string {
  const at = shiftTime(s.backupTime, -40);
  return s.scan === "hourly" && at.endsWith(":07") ? shiftTime(s.backupTime, -45) : at;
}

export function cronContent(): string {
  const s = S();
  const [bh, bm] = s.backupTime.split(":").map(Number);
  const L = [
    `# korektup (restic → Hetzner Storage Box) – ${MARKER}`,
    `# ${t("cron.changeVia")}`,
    "SHELL=/bin/bash",
    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "",
  ];
  if (s.scan !== "off") {
    const [h, m] = shiftTime(s.backupTime, -15).split(":").map(Number);
    const when = s.scan === "hourly" ? "7 * * * *" : `${m} ${h} * * *`;
    L.push(`# ${t("cron.scan")}`, `${when} root umask 077; ${P.launcher} --rescan >> ${P.log} 2>&1`, "");
  }
  if (s.autoUpdate !== "off" || s.resticAutoUpdate) {
    const [h, m] = upgradeTime(s).split(":").map(Number);
    L.push(`# ${t("cron.upgrade")}`, `${m} ${h} * * * root umask 077; ${P.launcher} upgrade --auto >> ${P.log} 2>&1`, "");
  }
  L.push(`# ${t("cron.backup")}`, `${bm} ${bh} * * * root umask 077; ${P.script} >> ${P.log} 2>&1`, "");
  // Cheap when nothing is new: backup.sh --dumps exits at once unless Coolify finished a dump.
  if (dumpsDir(cfg.paths ?? [])) L.push(`# ${t("cron.dumps")}`, `*/5 * * * * root umask 077; ${P.script} --dumps >> ${P.log} 2>&1`, "");
  return L.join("\n");
}

export const LOGROTATE = `${P.log} {\n    weekly\n    rotate 8\n    compress\n    missingok\n    notifempty\n    create 0600 root root\n}\n`;
