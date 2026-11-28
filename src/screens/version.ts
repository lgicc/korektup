/**
 * Settings → Version: install another published version of korektup – a newer one, or an older
 * one if a new version causes trouble. The only way korektup ever goes back to an older version on
 * purpose (an update that cannot be finished is rolled back on its own).
 *
 * Like every update it waits for a running backup, and backups wait for it.
 */
import { DEV, REPO, VERSION } from "../constants.ts";
import { installVersion, UpgradeError } from "../commands/upgrade.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { cmpVer } from "../lib/version.ts";
import { listReleases, type ReleaseInfo } from "../system/net.ts";
import { log, task } from "../ui/page.ts";
import { confirm, pressEnter, select } from "../ui/widgets/index.ts";

/** Example releases for DEV mode (the simulation never asks GitHub here). */
const devReleases = (): ReleaseInfo[] => [
  { version: "2.1.0", date: "2026-12-01" }, { version: VERSION, date: "2026-11-27" }, { version: "1.9.2", date: "2026-10-14" },
];

/**
 * Lets the user pick a version and installs it. Returns true if another version was installed –
 * then this (old) process should end, so the next start runs the installed one.
 */
export async function chooseVersion(): Promise<boolean> {
  const list = DEV ? devReleases() : await task(t("version.loading"), () => listReleases(REPO), { transient: true });
  if (!list?.length) { log.warn(t("version.noList")); return false; }

  const opts = list.slice(0, 15).map((r) => {
    const d = cmpVer(r.version, VERSION);
    const what = d === 0 ? t("version.installed") : d > 0 ? t("version.newer") : t("version.older");
    return { label: `v${r.version}`, value: r.version, hint: [what, r.date].filter(Boolean).join(" · ") };
  });
  const current = Math.max(0, opts.findIndex((o) => o.value === VERSION));
  const v = await select(t("version.question", { current: VERSION }), opts, current);
  if (v === VERSION) { log.info(t("version.same", { v })); return false; }

  const older = cmpVer(v, VERSION) < 0;
  if (older) {
    log.warn(t("version.downgradeWarning", { v }));
    if (!(await confirm(t("version.confirmDowngrade", { v }), false))) return false;
  } else if (!(await confirm(t("version.confirmUpgrade", { v }), true))) return false;

  try {
    await task(t("version.installing", { v }), (tc) => installVersion(v, {
      info: (m) => tc.detail(m), ok: (m) => tc.detail(m),
      wait: () => tc.detail(t("version.waitingForBackup")),
    }));
  } catch (e) {
    if (!(e instanceof UpgradeError)) throw e;
    log.err(e.message);
    if (e.hint) log.sub(c.gray(e.hint));
    return false;
  }
  if (DEV) { log.dev(t("version.devDone", { v })); return false; }
  log.ok(t("version.done", { v }));
  log.info(t("version.restart"));
  await pressEnter(t("version.exit"));
  return true;
}
