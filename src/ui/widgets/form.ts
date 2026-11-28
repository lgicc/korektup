import { t } from "../../i18n/index.ts";
import { c, type Paint } from "../../lib/colors.ts";
import { pad, vis } from "../../lib/text.ts";
import type { Widget } from "../page.ts";
import { windowAround } from "../screen.ts";

export interface FormField {
  id: string;
  label: string;
  value: () => string;
  /** ←/→ changes the value directly. */
  adjust?: (dir: 1 | -1) => void;
  /** enter opens an input (returns the id) instead of calling adjust(1). */
  edit?: boolean;
  section?: string;
  paint?: Paint;
}

/** Form: ↑↓ pick a field, ←/→ change its value, enter edit/trigger. Resolves with the chosen field id. */
export function formWidget(fields: FormField[], st: { cursor: number }, footer: () => string[]): Widget<string> {
  const labelW = Math.max(...fields.map((f) => vis(f.label))) + 2;
  return {
    hints: t("ui.form.hints"),
    render(_w, maxH) {
      const lines: string[] = [];
      let focus = 0;
      fields.forEach((f, i) => {
        if (f.section !== undefined) { if (lines.length) lines.push(""); if (f.section) lines.push(` ${c.soft(f.section)}`); }
        const on = i === st.cursor;
        if (on) focus = lines.length;
        const label = pad(f.label, labelW);
        const paint = f.paint ?? ((s: string | number) => String(s));
        const val = f.value();
        const value = on && f.adjust ? `${c.accent("‹")} ${c.bold(val)} ${c.accent("›")}` : val ? (on ? c.bold(val) : c.gray(val)) : "";
        lines.push(` ${on ? c.accent("❯") : " "} ${on ? c.bold(c.accent(label)) : paint(label)} ${value}`);
      });
      const foot = footer();
      const room = Math.max(4, maxH - foot.length - 1);
      return [...windowAround(lines, focus, room, true), "", ...foot];
    },
    key(k, done, cancel) {
      const f = fields[st.cursor]!;
      if (k.name === "up" || k.name === "shift-tab") st.cursor = st.cursor > 0 ? st.cursor - 1 : fields.length - 1;
      else if (k.name === "down" || k.name === "tab") st.cursor = st.cursor < fields.length - 1 ? st.cursor + 1 : 0;
      else if (k.name === "home") st.cursor = 0;
      else if (k.name === "end") st.cursor = fields.length - 1;
      else if (k.name === "left" || k.name === "-") f.adjust?.(-1);
      else if (k.name === "right" || k.name === "+") f.adjust?.(1);
      else if (k.name === "enter" || k.name === "space") { if (f.adjust && !f.edit) f.adjust(1); else done(f.id); }
      else if (k.name === "escape") cancel();
    },
  };
}
