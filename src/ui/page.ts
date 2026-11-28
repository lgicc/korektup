/**
 * A work page: scrollable history, an optional spinner and an optional active input widget.
 * Also home of the logging helpers (`log.ok`, `log.warn`, …), `task()` (spinner around async
 * work) and `ask()` (show a widget and await its result).
 */
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { clean, strip, wrap } from "../lib/text.ts";
import type { Key } from "./keys.ts";
import { animate, appHeader, cols, invalidate, popView, pushView, rows, spinFrame, TTY, ui, type View } from "./screen.ts";

export interface Widget<T> {
  /** Renders the widget with width w and at most maxH lines. */
  render(w: number, maxH: number): string[];
  key(k: Key, done: (v: T) => void, cancel: () => void): void;
  hints: string;
  /** Line that stays in the history after the widget is done. */
  summary?: (v: T) => string | undefined;
  /** true if the widget uses PgUp/PgDn itself. */
  paging?: boolean;
  /** Called once when the widget is shown – lets it finish by itself (e.g. when a backup ends). */
  attach?: (done: (v: T) => void, cancel: () => void) => void;
}

export interface Spinner { label: string; detail: string; start: number; /** e.g. a progress bar */ extra?: string[] }

export class Page implements View {
  lines: string[] = [];
  spinner: Spinner | null = null;
  widget: { w: Widget<any>; done: (v: any) => void; cancel: () => void } | null = null;
  scroll = 0;
  constructor(public title: string) {}

  push(text: string) {
    for (const l of text.split("\n")) this.lines.push(l);
    this.scroll = 0;
    invalidate();
  }

  render(w: number, h: number): string[] {
    const head = appHeader(w, this.title, false);
    const bodyH = Math.max(3, h - head.length - 2);
    const spin = this.spinner
      ? [
          ` ${c.accent(spinFrame())} ${this.spinner.label}${c.gray("…")} ${c.gray(`(${Math.floor((Date.now() - this.spinner.start) / 1000)}s)`)}`,
          ...(this.spinner.detail ? [`   ${c.gray("⎿  " + this.spinner.detail)}`] : []),
          ...(this.spinner.extra ?? []).map((l) => `   ${l}`),
        ]
      : [];
    const reserve = Math.min(this.lines.length, 3);
    const wl = this.widget ? this.widget.w.render(w - 2, Math.max(4, bodyH - spin.length - reserve - 1)).map((l) => " " + l) : [];
    const gap = (wl.length || spin.length) && this.lines.length ? 1 : 0;
    const logH = Math.max(0, bodyH - wl.length - spin.length - gap);
    const total = this.lines.length;
    this.scroll = Math.max(0, Math.min(this.scroll, total - logH));
    const end = total - this.scroll;
    const start = Math.max(0, end - logH);
    const view = this.lines.slice(start, end);
    if (start > 0 && view.length) view[0] = c.gray(`  ↑ ${t("ui.page.earlier", { n: start + 1 })}`);
    if (this.scroll > 0 && view.length > 1) view[view.length - 1] = c.gray(`  ↓ ${t("ui.page.later", { n: this.scroll + 1 })}`);
    const body = [...view, ...(gap ? [""] : []), ...spin, ...wl];
    while (body.length < bodyH) body.push("");
    const hints = this.widget ? this.widget.w.hints : this.spinner ? t("ui.page.wait") : "";
    return [...head, ...body.slice(0, bodyH), c.faint("─".repeat(w)), " " + c.gray(hints)];
  }

  key(k: Key) {
    const paging = k.name === "pageup" || k.name === "pagedown";
    if (paging && !this.widget?.w.paging) {
      const step = Math.max(3, rows() - 10);
      this.scroll = Math.max(0, this.scroll + (k.name === "pageup" ? step : -step));
      return;
    }
    const a = this.widget;
    if (a) a.w.key(k, a.done, a.cancel);
  }
}

let currentPage: Page | null = null;
/** Progress shown on the dashboard while no page is open. */
export const busy: { spinner: Spinner | null } = { spinner: null };

export const hasPageContent = () => !!currentPage?.lines.length;
/** The page on screen right now (the tests drive widgets through it). */
export const activePage = (): Page | null => currentPage;

export async function withPage<T>(title: string, fn: (page: Page) => Promise<T>): Promise<T> {
  const page = new Page(title);
  const prev = currentPage;
  currentPage = page;
  pushView(page);
  try { return await fn(page); }
  finally { popView(page); currentPage = prev; }
}

/** Prints a line: into the active page or – without the full-screen UI – to stdout. */
export function emit(text = "") {
  if (currentPage) currentPage.push(text);
  else if (!ui.active) console.log(TTY ? text : strip(text));
}

export const logWidth = () => Math.max(30, cols() - 8);
export const log = {
  sub: (s: string) => emit(`   ${c.gray("⎿")}  ${s}`),
  ok: (s: string) => emit(`   ${c.green("✔")} ${s}`),
  warn: (s: string) => wrap(s, logWidth()).forEach((l, i) => emit(`   ${i ? " " : c.yellow("▲")} ${c.yellow(l)}`)),
  err: (s: string) => wrap(s, logWidth()).forEach((l, i) => emit(`   ${i ? " " : c.red("✘")} ${c.red(l)}`)),
  info: (s: string) => wrap(s, logWidth()).forEach((l) => emit(`   ${c.gray(l)}`)),
  dev: (s: string) => emit(`   ${c.yellow("⚑ DEV")} ${c.gray(s)}`),
};

/** Shows the start of a generated file in the history. */
export function previewBlock(content: string, max = 60): string {
  const lines = content.replace(/\n$/, "").split("\n");
  const shown = lines.slice(0, max).map((l) => `   ${c.faint("│")} ${c.gray(l)}`);
  if (lines.length > max) shown.push(`   ${c.faint("│")} ${c.gray(t("ui.page.moreLines", { n: lines.length - max }))}`);
  return shown.join("\n");
}

export interface TaskCtl { detail(s: string): void; label(s: string): void; /** Lines below the spinner (progress bar …). */ extra(lines: string[]): void }

/** Runs fn with a spinner (on the page, else on the dashboard, else silently). */
export async function task<T>(label: string, fn: (t: TaskCtl) => Promise<T>, o: { transient?: boolean; doneLabel?: (r: T) => string } = {}): Promise<T> {
  const sp: Spinner = { label, detail: "", start: Date.now() };
  const ctl: TaskCtl = { detail: (d) => { sp.detail = clean(d); }, label: (l) => { sp.label = l; }, extra: (lines) => { sp.extra = lines; invalidate(); } };
  const page = currentPage;
  if (page) page.spinner = sp; else busy.spinner = sp;
  if (ui.active) animate(true);
  const finish = () => { if (page) page.spinner = null; else busy.spinner = null; if (ui.active) animate(false); invalidate(); };
  try {
    const r = await fn(ctl);
    finish();
    if (page && !o.transient) page.push(`   ${c.green("✔")} ${o.doneLabel ? o.doneLabel(r) : sp.label}`);
    return r;
  } catch (e) {
    finish();
    if (page) page.push(`   ${c.red("✘")} ${sp.label}`);
    throw e;
  }
}

/** The user pressed esc. */
export class CancelError extends Error { constructor() { super("cancelled"); } }

/** A step failed; `hints` are shown below the message. */
export class StepError extends Error {
  hints: string[];
  constructor(msg: string, hints: string[] = []) { super(msg); this.hints = hints; }
}

/** Shows a widget on the active page and waits for its result. */
export function ask<T>(w: Widget<T>): Promise<T> {
  const page = currentPage;
  if (!page || !ui.active) return Promise.reject(new Error(t("ui.noTerminal")));
  return new Promise<T>((resolve, reject) => {
    let open = true;
    const done = (v: T) => { if (!open) return; open = false; page.widget = null; const s = w.summary?.(v); if (s) page.push(s); invalidate(); resolve(v); };
    const cancel = () => { if (!open) return; open = false; page.widget = null; invalidate(); reject(new CancelError()); };
    page.widget = { w, done, cancel };
    w.attach?.(done, cancel);
    invalidate();
  });
}
