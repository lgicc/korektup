import { t } from "../../i18n/index.ts";
import { c } from "../../lib/colors.ts";
import type { Widget } from "../page.ts";
import { box, out } from "../screen.ts";

/** Shows a secret only while the widget is open; copying happens only on key press (OSC 52). */
export function secretWidget(title: string, secret: string, info: string[]): Widget<void> {
  let copied = false;
  return {
    hints: t("ui.secret.hints"),
    summary: () => `   ${c.green("✔")} ${t("ui.secret.summary")}`,
    render(w) {
      return [
        ...box([
          c.gray(t("ui.secret.label")),
          "",
          c.bold(c.accent(secret)),
          "",
          c.yellow(t("ui.secret.warning")),
          ...info.map((l) => c.gray(l)),
        ], { title: c.bold(title), color: c.yellow, width: Math.min(w - 4, 72) }).split("\n"),
        copied ? c.green(`  ✔ ${t("ui.secret.copied")}`) : c.gray(`  ${t("ui.secret.disappears")}`),
      ];
    },
    key(k, done) {
      if (k.name === "c") { out.write(`\x1b]52;c;${Buffer.from(secret).toString("base64")}\x07`); copied = true; }
      else if (k.name === "enter") done();
    },
  };
}
