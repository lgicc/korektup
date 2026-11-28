/**
 * Editable list of short strings (e.g. exclude patterns).
 *
 *   ↑↓ select · enter edit · type to add · del remove · esc done
 *
 * Editing happens in place: the selected row turns into an input line. Emptying an entry and
 * pressing enter removes it. esc while browsing finishes and returns the (changed) list.
 */
import { DEV } from "../../constants.ts";
import { t } from "../../i18n/index.ts";
import { c } from "../../lib/colors.ts";
import { truncate } from "../../lib/text.ts";
import type { Widget } from "../page.ts";
import { windowAround } from "../screen.ts";
import { LineEditor } from "./line.ts";

export interface ListOpts {
  message: string;
  items: string[];
  /** Label of the last row that adds an entry. */
  addLabel: string;
  placeholder?: string;
  hint?: string;
  /** Error message for an invalid entry, or null. */
  validate?: (v: string) => string | null | undefined;
}

export function listWidget(o: ListOpts): Widget<string[]> {
  const items = [...o.items];
  let cursor = items.length; // start on "add"
  let editing: { index: number; line: LineEditor } | null = null; // index === items.length → new entry
  let error = "";

  const startEdit = (index: number, initial?: string) => {
    editing = { index, line: new LineEditor(initial ?? items[index] ?? "") };
    error = "";
  };
  const commit = (): boolean => {
    if (!editing) return true;
    const v = editing.line.text.trim();
    const { index } = editing;
    if (!v) {
      if (index < items.length) items.splice(index, 1);
      editing = null;
      cursor = Math.min(cursor, items.length);
      return true;
    }
    if (items.some((x, i) => x === v && i !== index)) { error = t("ui.list.duplicate"); return false; }
    const e = o.validate?.(v);
    if (e) { error = e; return false; }
    if (index < items.length) items[index] = v;
    else { items.push(v); cursor = items.length; } // stay on "add" for the next entry
    editing = null;
    return true;
  };

  return {
    hints: t("ui.list.hints"),
    summary: (v) => `   ${c.green("✔")} ${o.message} ${c.gray("·")} ${c.accent(v.join(", ") || t("common.none"))}`,
    render(w, maxH) {
      const room = Math.max(10, Math.min(w - 8, 70));
      const lines: string[] = [];
      const rowFor = (i: number) => {
        const on = i === cursor;
        const isAdd = i === items.length;
        if (editing && editing.index === i) {
          return ` ${c.accent("❯")} ${c.accent(">")} ${editing.line.render(room, isAdd ? o.placeholder ?? "" : "")}`;
        }
        if (isAdd) return ` ${on ? c.accent("❯") : " "} ${on ? c.accent(`+ ${o.addLabel}`) : c.gray(`+ ${o.addLabel}`)}`;
        const text = truncate(items[i]!, room);
        return ` ${on ? c.accent("❯") : " "} ${c.gray("•")} ${on ? c.bold(text) : text}`;
      };
      for (let i = 0; i <= items.length; i++) lines.push(rowFor(i));
      const below = error ? c.red(`  ✘ ${error}`) : o.hint ? c.gray(`  ${o.hint}`) : "";
      return [`${c.accent("?")} ${c.bold(o.message)}`, ...windowAround(lines, cursor, Math.max(3, maxH - 3)), below];
    },
    key(k, done) {
      if (editing) {
        if (k.name === "enter") { commit(); return; }
        if (k.name === "escape") { editing = null; error = ""; return; }
        // DEV only: tab fills in the example.
        if (k.name === "tab") { if (DEV && o.placeholder && !editing.line.chars.length) editing.line.text = o.placeholder; return; }
        if (editing.line.key(k)) error = "";
        return;
      }
      error = "";
      switch (k.name) {
        case "up": case "shift-tab": cursor = cursor > 0 ? cursor - 1 : items.length; return;
        case "down": case "tab": cursor = cursor < items.length ? cursor + 1 : 0; return;
        case "home": cursor = 0; return;
        case "end": cursor = items.length; return;
        case "enter": startEdit(cursor); return;
        case "delete": case "backspace":
          if (cursor < items.length) { items.splice(cursor, 1); cursor = Math.min(cursor, items.length); }
          return;
        case "escape": done(items); return;
        case "paste": startEdit(items.length, (k.ch ?? "").trim()); cursor = items.length; return;
      }
      // Typing starts a new entry right away.
      if (k.ch && !k.ctrl && k.name !== "space") { cursor = items.length; startEdit(items.length, k.ch); }
    },
  };
}
