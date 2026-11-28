import { DEV } from "../../constants.ts";
import { t } from "../../i18n/index.ts";
import { c } from "../../lib/colors.ts";
import type { Widget } from "../page.ts";
import { box } from "../screen.ts";
import { LineEditor } from "./line.ts";

export interface InputOpts {
  message: string;
  default?: string;
  placeholder?: string;
  mask?: boolean;
  hint?: string;
  allowEmpty?: boolean;
  /** Returns an error message, or null/undefined if the value is valid. */
  validate?: (v: string) => string | null | undefined;
}

/** Dummy password that tab fills into masked fields in DEV mode. */
export const DEV_PASSWORD = "dev-password";

/** Single-line input with cursor, paste, word delete and a suggested default value. */
export function inputWidget(o: InputOpts): Widget<string> {
  const line = new LineEditor("", o.mask);
  let error = "";
  const ghost = o.default ?? o.placeholder ?? "";
  // DEV only: tab also fills in the example (placeholder), masked fields get a dummy password –
  // so a simulated run needs no typing at all.
  const devFill = DEV ? o.placeholder ?? (o.mask && !o.allowEmpty ? DEV_PASSWORD : undefined) : undefined;
  const fill = o.default || devFill;
  return {
    hints: devFill && !o.default ? t("ui.input.hintsDev") : o.default ? t("ui.input.hintsDefault") : t("ui.input.hints"),
    summary: (v) => `   ${c.green("✔")} ${o.message} ${c.gray("·")} ${o.mask ? c.gray(v ? "••••••••" : "—") : c.accent(v || "—")}`,
    render(w) {
      const inner = Math.max(20, Math.min(w - 4, 76));
      const below = error ? c.red(`  ✘ ${error}`) : o.hint ? c.gray(`  ${o.hint}`) : "";
      return [
        `${c.accent("?")} ${c.bold(o.message)}`,
        ...box([`${c.accent(">")} ${line.render(inner - 2, ghost)}`], { width: inner, color: error ? c.red : c.accent }).split("\n"),
        below,
      ];
    },
    key(k, done, cancel) {
      if (k.name === "enter") {
        let v = line.chars.length ? line.text : o.default ?? "";
        if (!o.mask) v = v.trim();
        if (!v && !o.allowEmpty) { error = t("ui.input.required"); return; }
        const e = o.validate?.(v);
        if (e) { error = e; return; }
        done(v);
        return;
      }
      if (k.name === "escape") { cancel(); return; }
      if (k.name === "tab") { if (!line.chars.length && fill) { line.text = fill; error = ""; } return; }
      if (line.key(k)) error = "";
    },
  };
}
