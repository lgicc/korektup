/** Step 6 – install the latest restic release from GitHub (checksum and GPG signature verified). */
import { DEV, P } from "../constants.ts";
import { resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { cmpVer } from "../lib/version.ts";
import { installRestic, latestRestic, resticVersion } from "../services/restic.ts";
import { DownloadError, LATEST_MAX_AGE } from "../system/net.ts";
import { record } from "../system/session.ts";
import { log, StepError, task } from "../ui/page.ts";
import { defineStep } from "./types.ts";

export const restic = defineStep({
  id: "restic", deps: [], local: true, fixWarn: true,
  touches: () => [P.resticBin],
  async check() {
    const bin = resticPath();
    if (!bin) return { state: "ready", note: t("steps.restic.notInstalled") };
    const v = await resticVersion(bin);
    if (!v) return { state: "error", note: t("steps.restic.notExecutable", { bin }) };
    const latest = await latestRestic(LATEST_MAX_AGE);
    if (latest && cmpVer(v, latest) < 0) return { state: "warn", note: t("steps.restic.updateAvailable", { v, latest }) };
    return { state: "done", note: `v${v}${latest ? ` (${t("steps.restic.current")})` : ""}` };
  },
  async run() {
    const latest = await task(t("steps.restic.findingLatest"), async () => {
      const v = await latestRestic();
      if (!v) throw new StepError(t("steps.restic.noLatest"), [t("common.checkInternet")]);
      return v;
    }, { doneLabel: (v) => t("steps.restic.latestIs", { v: c.accent("v" + v) }) });
    const bin = resticPath();
    const cur = bin ? await resticVersion(bin) : null;
    if (cur && cmpVer(cur, latest) >= 0) { log.ok(t("steps.restic.alreadyCurrent", { v: cur })); return; }

    await task(t("steps.restic.installing", { file: P.resticBin }), async (tc) => {
      try { await installRestic(latest, (m) => tc.detail(m)); }
      catch (e) { throw e instanceof DownloadError ? new StepError(e.message) : e; }
    }, { doneLabel: () => `restic v${latest} ${c.gray(`· ${DEV ? t("steps.restic.devSimulated") : t("steps.restic.shaOk")}`)}` });
    if (!DEV) log.ok(t("steps.restic.installed", { v: c.accent("v" + latest) }));
    record(t("steps.restic.record", { v: latest, bin: P.resticBin }));
  },
});
