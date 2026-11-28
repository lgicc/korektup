/** Yes/no, single choice and "press enter" widgets. */
import { t } from "../../i18n/index.ts";
import { c } from "../../lib/colors.ts";
import { pad, strip, vis } from "../../lib/text.ts";
import type { Widget } from "../page.ts";
import { windowAround } from "../screen.ts";

export function confirmWidget(message: string, def = true): Widget<boolean> {
  let v = def;
  const yes = t("common.yes");
  const no = t("common.no");
  const yesKey = t("ui.confirm.yesKey").toLowerCase();
  const noKey = t("ui.confirm.noKey").toLowerCase();
  return {
    hints: t("ui.confirm.hints"),
    summary: (x) => `   ${c.green("✔")} ${message} ${c.gray("·")} ${c.accent(x ? yes : no)}`,
    render() {
      const y = v ? c.bold(c.accent(`❯ ${yes}`)) : c.gray(`  ${yes}`);
      const n = !v ? c.bold(c.accent(`❯ ${no}`)) : c.gray(`  ${no}`);
      return [`${c.accent("?")} ${c.bold(message)}`, `  ${y}     ${n}`];
    },
    key(k, done, cancel) {
      if (["left", "right", "tab", "up", "down", "shift-tab"].includes(k.name)) v = !v;
      else if (k.name === yesKey || k.name === "y") done(true);
      else if (k.name === noKey || k.name === "n") done(false);
      else if (k.name === "enter") done(v);
      else if (k.name === "escape") cancel();
    },
  };
}

export interface Opt<T> { label: string; value: T; hint?: string }

export function selectWidget<T>(message: string, opts: Opt<T>[], initial = 0): Widget<T> {
  let i = Math.max(0, Math.min(initial, opts.length - 1));
  const labelW = Math.min(44, Math.max(...opts.map((x) => vis(x.label))));
  return {
    hints: t("ui.select.hints"),
    summary: (v) => `   ${c.green("✔")} ${message} ${c.gray("·")} ${c.accent(strip(opts.find((x) => x.value === v)?.label ?? ""))}`,
    render(_w, maxH) {
      const lines = opts.map((x, n) => {
        const on = n === i;
        const label = pad(x.label, labelW);
        return ` ${on ? c.accent("❯") : " "} ${c.gray(`${n + 1}.`.padStart(3))} ${on ? c.bold(c.accent(strip(label))) : label}  ${c.gray(x.hint ?? "")}`;
      });
      return [`${c.accent("?")} ${c.bold(message)}`, ...windowAround(lines, i, Math.max(2, maxH - 1))];
    },
    key(k, done, cancel) {
      if (k.name === "up" || k.name === "shift-tab") i = i > 0 ? i - 1 : opts.length - 1;
      else if (k.name === "down" || k.name === "tab") i = i < opts.length - 1 ? i + 1 : 0;
      else if (k.name === "home") i = 0;
      else if (k.name === "end") i = opts.length - 1;
      else if (k.name === "enter" || k.name === "space") done(opts[i]!.value);
      else if (k.name === "escape") cancel();
      else if (/^[1-9]$/.test(k.name) && +k.name <= opts.length) done(opts[+k.name - 1]!.value);
    },
  };
}

export function pauseWidget(message: string): Widget<void> {
  return {
    hints: t("ui.pause.hints"),
    render: () => [`${c.accent("❯")} ${c.bold(message)} ${c.gray("– enter")}`],
    key(k, done) { if (["enter", "escape", "space", "q"].includes(k.name)) done(); },
  };
}
