import { t } from "../../i18n/index.ts";
import { c } from "../../lib/colors.ts";
import { fmtBytes } from "../../lib/format.ts";
import { pad, padL, strip, truncate, vis } from "../../lib/text.ts";
import type { Widget } from "../page.ts";
import { box } from "../screen.ts";

export interface CItem<T> {
  label: string; value: T; hint?: string; badge?: string; checked: boolean; size?: number;
  /** One group level (flat list) … */
  group?: string;
  /** … or nested groups from the outside in, e.g. ["shop", "production", "api · App"]. */
  tree?: string[];
}

type Row<T> =
  | { kind: "group"; key: string; depth: number; label: string }
  | { kind: "item"; it: CItem<T>; depth: number };

const pathOf = <T,>(it: CItem<T>) => it.tree ?? (it.group ? [it.group] : []);
const keyOf = (path: string[], depth: number) => path.slice(0, depth + 1).join("\u0000");

/**
 * Checkbox list with nested groups, search, scrolling and sizes (filled in in the background).
 * A group row toggles everything in it (◉ all · ◐ some · ○ none) and folds with ← →.
 * Groups at depth ≥ `collapseDepth` start folded.
 */
export function checkboxWidget<T>(message: string, items: CItem<T>[], o: { status?: () => string; collapseDepth?: number } = {}): Widget<T[]> {
  let query = "";
  let cur = 0;
  let note = "";
  const matches = (it: CItem<T>) =>
    !query || `${it.label} ${it.hint ?? ""} ${pathOf(it).join(" ")} ${String(it.value)}`.toLowerCase().includes(query.toLowerCase());
  const labelW = Math.min(44, Math.max(12, ...items.map((i) => vis(i.label) + pathOf(i).length * 2)));

  // everything below each group key, and the initially folded groups
  const members = new Map<string, CItem<T>[]>();
  const collapsed = new Set<string>();
  for (const it of items) {
    const p = pathOf(it);
    p.forEach((_, d) => {
      const k = keyOf(p, d);
      members.set(k, [...(members.get(k) ?? []), it]);
      if (o.collapseDepth !== undefined && d >= o.collapseDepth) collapsed.add(k);
    });
  }

  const rows = (): Row<T>[] => {
    const out: Row<T>[] = [];
    let prev: string[] = [];
    for (const it of items.filter(matches)) {
      const p = pathOf(it);
      let same = 0;
      while (same < p.length && same < prev.length && p[same] === prev[same]) same++;
      let hidden = false;
      for (let d = 0; d < p.length; d++) {
        const k = keyOf(p, d);
        if (d >= same && !hidden) out.push({ kind: "group", key: k, depth: d, label: p[d]! });
        if (!query && collapsed.has(k)) hidden = true;
      }
      if (!hidden) out.push({ kind: "item", it, depth: p.length });
      prev = p;
    }
    return out;
  };
  const targets = (r: Row<T>) => (r.kind === "item" ? [r.it] : members.get(r.key) ?? []);
  const toggle = (list: CItem<T>[]) => { const all = list.every((x) => x.checked); list.forEach((x) => { x.checked = !all; }); };

  return {
    paging: true,
    hints: t("ui.checkbox.hints"),
    summary: (v) => `   ${c.green("✔")} ${message} ${c.gray("·")} ${c.accent(t("ui.checkbox.summary", { n: v.length, total: items.length }))}`,
    render(w, maxH) {
      const list = rows();
      cur = Math.max(0, Math.min(cur, list.length - 1));
      const lines = list.map((r, idx) => {
        const on = idx === cur;
        const ind = "  ".repeat(r.depth);
        const pointer = on ? c.accent("❯") : " ";
        if (r.kind === "group") {
          const m = members.get(r.key) ?? [];
          const n = m.filter((x) => x.checked).length;
          const mark = n === m.length ? c.green("◉") : n ? c.yellow("◐") : c.gray("○");
          const size = m.reduce((a, x) => a + (x.size ?? 0), 0);
          const fold = !query && collapsed.has(r.key) ? "▸" : "▾";
          const lbl = pad(truncate(`${fold} ${r.label}`, labelW - r.depth * 2), labelW - r.depth * 2);
          const label = on ? c.bold(c.accent(strip(lbl))) : c.soft(lbl);
          return `  ${pointer} ${ind}${mark} ${label} ${c.gray(padL(size ? fmtBytes(size) : "", 8))}  ${c.gray(`${n}/${m.length}`)}`;
        }
        const it = r.it;
        const mark = it.checked ? c.green("◉") : c.gray("○");
        const lbl = pad(truncate(it.label, labelW - r.depth * 2), labelW - r.depth * 2);
        const label = on ? c.bold(c.accent(strip(lbl))) : it.checked ? lbl : c.gray(strip(lbl));
        const size = padL(it.size !== undefined ? fmtBytes(it.size) : "", 8);
        return `  ${pointer} ${ind}${mark} ${label} ${c.gray(size)}  ${it.badge ? c.yellow(it.badge) + " " : ""}${c.gray(it.hint ?? "")}`;
      });
      if (!list.length) lines.push(c.gray(`    ${t("ui.checkbox.noMatches", { query })}`));
      const listH = Math.max(3, maxH - 7);
      const top = Math.max(0, Math.min(cur - Math.floor(listH / 2), lines.length - listH));
      const win = lines.slice(top, top + listH);
      const below = Math.max(0, lines.length - top - win.length);
      if (top > 0) win[0] = c.gray(`    ↑ ${t("ui.checkbox.more", { n: top + 1 })}`);
      if (below > 0) win[win.length - 1] = c.gray(`    ↓ ${t("ui.checkbox.more", { n: below + 1 })}`);

      const q = query ? query + c.inverse(" ") : c.inverse(" ") + c.gray(t("ui.checkbox.searchPlaceholder"));
      const sel = items.filter((i) => i.checked);
      const total = sel.reduce((a, i) => a + (i.size ?? 0), 0);
      const here = list[cur];
      const info = !here ? "" : here.kind === "item" ? String(here.it.value) : t("ui.checkbox.groupInfo", { n: targets(here).length });
      return [
        `${c.accent("?")} ${c.bold(message)}`,
        ...box([`${c.gray("/")} ${q}`], { width: Math.max(20, Math.min(w - 4, 76)), color: query ? c.accent : c.gray }).split("\n"),
        ...win,
        c.gray(`    ${truncate(info, w - 6)}`),
        `  ${c.accent(sel.length)}${c.gray(`/${items.length} ${t("ui.checkbox.selected")}`)}` + (total ? c.gray(" · ") + c.accent(fmtBytes(total)) : "") +
          (o.status?.() ? c.gray("  ·  " + o.status()) : "") + (note ? "   " + c.yellow(note) : ""),
      ];
    },
    key(k, done, cancel) {
      const list = rows();
      note = "";
      const r = list[cur];
      switch (k.name) {
        case "up": cur = cur > 0 ? cur - 1 : list.length - 1; return;
        case "down": cur = cur < list.length - 1 ? cur + 1 : 0; return;
        case "pageup": cur = Math.max(0, cur - 10); return;
        case "pagedown": cur = Math.min(list.length - 1, cur + 10); return;
        case "home": cur = 0; return;
        case "end": cur = list.length - 1; return;
        case "space": if (r) toggle(targets(r)); return;
        case "right":
          if (r?.kind === "group") { if (collapsed.has(r.key)) collapsed.delete(r.key); else targets(r).forEach((x) => { x.checked = true; }); }
          else if (r) r.it.checked = true;
          return;
        case "left":
          if (r?.kind === "group") {
            if (!collapsed.has(r.key)) collapsed.add(r.key);
            else if (r.depth > 0) { const parent = r.key.split("\u0000").slice(0, -1).join("\u0000"); cur = Math.max(0, list.findIndex((x) => x.kind === "group" && x.key === parent)); }
          } else if (r) r.it.checked = false;
          return;
        case "tab": {
          if (!r) return;
          if (r.kind === "group") { toggle(targets(r)); return; }
          const p = pathOf(r.it);
          toggle(p.length ? members.get(keyOf(p, p.length - 1)) ?? [r.it] : [r.it]);
          return;
        }
        case "enter": {
          const sel = items.filter((i) => i.checked);
          if (!sel.length) { note = t("ui.checkbox.selectOne"); return; }
          done(sel.map((i) => i.value));
          return;
        }
        case "escape": if (query) { query = ""; cur = 0; } else cancel(); return;
        case "backspace": query = [...query].slice(0, -1).join(""); cur = 0; return;
        case "paste": query += (k.ch ?? "").replace(/\s+/g, " ").trim(); cur = 0; return;
      }
      if (k.ctrl) {
        if (k.name === "a") toggle(items.filter(matches));
        else if (k.name === "u") { query = ""; cur = 0; }
        return;
      }
      if (k.ch) { query += k.ch; cur = 0; }
    },
  };
}
