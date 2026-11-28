/**
 * Multi-field input form: every field is visible at once and edited in place.
 * tab / ↑↓ move between fields, ←→ change a choice, enter goes to the next field and – on the
 * last row – submits. Resolves with the final values (empty text fields resolved to their default).
 */
import { DEV } from "../../constants.ts";
import { t } from "../../i18n/index.ts";
import { c } from "../../lib/colors.ts";
import { pad, truncate, vis } from "../../lib/text.ts";
import type { Widget } from "../page.ts";
import { windowAround } from "../screen.ts";
import type { Opt } from "./choice.ts";
import { DEV_PASSWORD } from "./input.ts";
import { LineEditor } from "./line.ts";

/** Reads another field's value (empty text already replaced by its default). */
export type Get = (id: string) => string;

export interface Field {
  id: string;
  label: string;
  /** Makes it a choice field (←→ cycles); without, it is a text field. */
  options?: Opt<string>[];
  /** Initial text, or the initially chosen option value. */
  value?: string;
  /** Text fields: used when left empty, shown as gray ghost text. */
  default?: (get: Get) => string | undefined;
  /** Example shown in empty text fields (not used as value – except in DEV mode). */
  placeholder?: string;
  mask?: boolean;
  hint?: (get: Get) => string | undefined;
  /** Text fields: empty is allowed (after applying the default). */
  optional?: (get: Get) => boolean;
  hidden?: (get: Get) => boolean;
  validate?: (v: string, get: Get) => string | null | undefined;
  /** Called after a choice changed; `set` replaces another text field's content. */
  onChange?: (get: Get, set: (id: string, text: string) => void) => void;
}

export interface FieldsOpts {
  message: string;
  fields: Field[];
  submitLabel: string;
  summary?: (get: Get) => string | undefined;
}

export function fieldsWidget(o: FieldsOpts): Widget<Record<string, string>> {
  const fields = o.fields;
  const byId = new Map(fields.map((f) => [f.id, f]));
  const editors = new Map(fields.filter((f) => !f.options).map((f) => [f.id, new LineEditor(f.value ?? "", f.mask)]));
  const choice = new Map(fields.filter((f) => f.options).map((f) => [f.id, Math.max(0, f.options!.findIndex((x) => x.value === f.value))]));
  const errors = new Map<string, string>();
  let cursor = 0; // index into rows(); rows().length - 1 is the submit row

  const raw = (f: Field) => {
    if (f.options) return f.options[choice.get(f.id)!]!.value;
    const v = editors.get(f.id)!.text;
    return f.mask ? v : v.trim();
  };
  // DEV only: the example (or a dummy password) counts as default – a simulated run needs no typing.
  const fallback = (f: Field) => f.default?.(get) || (DEV ? f.placeholder ?? (f.mask && !f.optional?.(get) ? DEV_PASSWORD : undefined) : undefined) || "";
  const get: Get = (id) => {
    const f = byId.get(id)!;
    if (f.hidden?.(get)) return "";
    return raw(f) || (f.options ? "" : fallback(f));
  };
  const set = (id: string, text: string) => { editors.get(id)!.text = text; errors.delete(id); };
  const rows = () => fields.filter((f) => !f.hidden?.(get));
  const check = (f: Field): string | null => {
    if (f.options) return null;
    const v = get(f.id);
    if (!v && !f.optional?.(get)) return t("ui.input.required");
    return (v && f.validate?.(v, get)) || null;
  };
  const values = () => Object.fromEntries(fields.map((f) => [f.id, get(f.id)]));

  const labelW = Math.max(...fields.map((f) => vis(f.label)), vis(o.submitLabel)) + 2;

  return {
    hints: t("ui.fields.hints"),
    summary: o.summary ? () => o.summary!(get) : undefined,
    render(w, maxH) {
      const room = Math.max(16, Math.min(w - labelW - 8, 64));
      const lines: string[] = [];
      const indent = " ".repeat(labelW + 4);
      let focus = 0;
      const list = rows();
      cursor = Math.min(cursor, list.length);
      list.forEach((f, i) => {
        const on = i === cursor;
        if (on) focus = lines.length;
        const label = pad(f.label, labelW);
        let value: string;
        if (f.options) {
          const opt = f.options[choice.get(f.id)!]!;
          value = on ? `${c.accent("‹")} ${c.bold(opt.label)} ${c.accent("›")}  ${c.gray(opt.hint ?? "")}` : opt.label;
        } else {
          const ed = editors.get(f.id)!;
          const ghost = fallback(f);
          if (on) value = ed.render(room, ghost || f.placeholder || "");
          else if (ed.chars.length) value = f.mask ? "•".repeat(Math.min(ed.chars.length, 12)) : truncate(ed.text, room);
          else value = ghost ? c.gray(f.mask ? "••••••••" : truncate(ghost, room)) : c.faint(truncate(f.placeholder ?? "", room));
        }
        lines.push(` ${on ? c.accent("❯") : " "} ${on ? c.bold(c.accent(label)) : c.soft(label)} ${value}`);
        const err = errors.get(f.id);
        const hint = on && !f.options ? f.hint?.(get) : undefined;
        if (err) lines.push(`${indent}${c.red(`✘ ${err}`)}`);
        else if (hint) lines.push(`${indent}${c.gray(hint)}`);
      });
      lines.push("");
      const onSubmit = cursor === list.length;
      if (onSubmit) focus = lines.length;
      lines.push(` ${onSubmit ? c.accent("❯") : " "} ${onSubmit ? c.bold(c.green(o.submitLabel)) : c.green(o.submitLabel)}`);
      return [`${c.accent("?")} ${c.bold(o.message)}`, ...windowAround(lines, focus, Math.max(4, maxH - 1), true)];
    },
    key(k, done, cancel) {
      const list = rows();
      const n = list.length + 1;
      const f = list[cursor];
      const move = (d: number) => {
        if (f && !f.options && raw(f)) { const e = check(f); if (e) errors.set(f.id, e); else errors.delete(f.id); }
        cursor = (cursor + d + n) % n;
      };
      if (k.name === "escape") return cancel();
      if (k.name === "tab" || k.name === "down") return move(1);
      if (k.name === "shift-tab" || k.name === "up") return move(-1);
      if (k.name === "enter") {
        if (f) {
          const e = check(f);
          if (e) errors.set(f.id, e); else { errors.delete(f.id); cursor++; }
          return;
        }
        for (const [i, x] of list.entries()) {
          const e = check(x);
          if (e) { errors.set(x.id, e); cursor = i; return; }
        }
        return done(values());
      }
      if (!f) return;
      if (f.options) {
        const d = k.name === "left" || k.name === "-" ? -1 : k.name === "right" || k.name === "+" || k.name === "space" ? 1 : 0;
        if (!d) return;
        const len = f.options.length;
        choice.set(f.id, (choice.get(f.id)! + d + len) % len);
        f.onChange?.(get, set);
        return;
      }
      if (editors.get(f.id)!.key(k)) errors.delete(f.id);
    },
  };
}
