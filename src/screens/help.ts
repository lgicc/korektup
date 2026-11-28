import { P } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { pad, wrap } from "../lib/text.ts";
import { emit, logWidth, withPage } from "../ui/page.ts";
import { pressEnter } from "../ui/widgets/index.ts";

export async function helpScreen() {
  await withPage(t("help.title"), async () => {
    const k = (key: string, text: string) => emit(`   ${c.accent(pad(key, 16))} ${text}`);
    emit(` ${c.bold(t("help.keys"))}`);
    k("↑ ↓", t("help.key.select"));
    k("enter", t("help.key.enter"));
    k("b", t("help.key.backup"));
    k("a", t("help.key.all"));
    k("s", t("help.key.settings"));
    k("r", t("help.key.refresh"));
    k("esc", t("help.key.esc"));
    k("ctrl+c", t("help.key.quit"));
    emit(`\n ${c.bold(t("help.symbols"))}`);
    emit(`   ${c.green("✔")} ${t("labels.state.done")}   ${c.accent("◆")} ${t("labels.state.ready")}   ${c.yellow("▲")} ${t("labels.state.warn")}   ${c.red("✘")} ${t("labels.state.error")}   ${c.gray("○")} ${t("labels.state.locked")}`);
    emit(`\n ${c.bold(t("help.goodToKnow"))}`);
    for (const l of [
      t("help.tips.idempotent"),
      t("help.tips.dev"),
      t("help.tips.files", { dir: P.installDir, log: P.log }),
      t("help.tips.restore", { env: P.envFile }),
    ]) wrap(l, logWidth()).forEach((x, i) => emit(`   ${i ? " " : c.gray("·")} ${x}`));
    emit("");
    await pressEnter(t("common.backToMenu"));
  });
}
