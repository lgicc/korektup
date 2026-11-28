import { cfg } from "../config/store.ts";
import { t, type MessageKey } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { relTime } from "../lib/format.ts";
import { dumpsSeen, readCoolifyBackups, type DbBackup } from "../services/coolify-backups.ts";
import { covered, scanAll } from "../services/scan.ts";
import { emit, log, task, withPage } from "../ui/page.ts";
import { pressEnter } from "../ui/widgets/index.ts";

const WORDS = ["every_minute", "hourly", "daily", "weekly", "monthly", "yearly"];

export const frequencyLabel = (f: string) =>
  WORDS.includes(f) ? t(`databases.freq.${f}` as MessageKey) : t("databases.freq.cron", { cron: f });

export function korektupState(b: DbBackup, inBackup: boolean, seen: number): string {
  if (!inBackup) return c.gray(t("databases.korektup.notInBackup"));
  if (b.last?.status !== "success") return c.gray("-");
  return b.last.time <= seen ? c.green(t("databases.korektup.saved")) : t("databases.korektup.pending");
}

function lines(b: DbBackup, name: string, inBackup: boolean, seen: number): string[] {
  const mark = !b.enabled ? c.gray("○") : b.last?.status === "failed" ? c.red("✘") : b.last?.status === "success" ? c.green("✔") : c.gray("○");
  const last = b.last
    ? t("databases.last", { when: relTime(b.last.time), status: t(`databases.status.${b.last.status}` as const) })
    : t("databases.noDump");
  const plan = b.enabled ? frequencyLabel(b.frequency) : t("databases.disabled");
  return [
    `   ${mark} ${c.bold(name)}${b.type ? c.gray(` · ${b.type}`) : ""}`,
    `       ${c.gray(t("databases.coolify"))} ${plan} · ${b.last?.status === "failed" ? c.red(last) : last}`,
    `       ${c.gray(t("databases.korektupLabel"))} ${b.enabled ? korektupState(b, inBackup, seen) : c.gray("-")}`,
  ];
}

export const databasesView = () => withPage(t("databases.title"), async () => {
  // a fresh scan: it names the dump folders after their Coolify resource
  const [list, items] = await task(t("databases.loading"), () => Promise.all([readCoolifyBackups(), scanAll().then((r) => r.items)]), { transient: true });
  if (!list) {
    log.info(t("script.msg.dumpsUnreadable"));
  } else if (!list.length) {
    log.info(t("databases.none"));
  } else {
    const names = new Map(items.map((i) => [i.path, i.tree.length ? i.tree.join(" › ") : i.label]));
    const roots = new Set(cfg.paths ?? []);
    const out = new Set(cfg.excluded ?? []);
    const inBackup = (folder?: string) => !!folder && covered(folder, roots) && !covered(folder, out);
    const seen = dumpsSeen();
    log.info(t("databases.intro"));
    for (const b of list) {
      emit("");
      const name = (b.folder && names.get(b.folder)) || (b.folder ? b.folder.split("/").pop()! : t("databases.unknown"));
      for (const l of lines(b, name, inBackup(b.folder), seen)) emit(l);
    }
  }
  emit("");
  await pressEnter(t("common.backToSettings"));
});
