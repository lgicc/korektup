import { DEV, REPO, VERSION } from "../constants.ts";
import { installVersion, UpgradeError } from "../commands/upgrade.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { cmpVer } from "../lib/version.ts";
import { listReleases, type ReleaseInfo } from "../system/net.ts";
import { log, task } from "../ui/page.ts";
import { confirm, pressEnter, select } from "../ui/widgets/index.ts";

const [vMajor, vMinor] = VERSION.split(".").map(Number) as [number, number];
const DEV_NEWER = `${vMajor}.${vMinor + 1}.0`;
const DEV_OLDER = "0.0.1"; // tests/wizard.test.ts expects this one
const devReleases = (): ReleaseInfo[] => [
  { version: DEV_NEWER, date: "2026-12-01" }, { version: VERSION, date: "2026-11-27" }, { version: DEV_OLDER, date: "2026-10-14" },
];

/** true if another version was installed: then this old process should exit. */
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
