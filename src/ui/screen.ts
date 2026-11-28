/**
 * Full-screen rendering: a stack of views, flicker-free redraws (only changed lines), raw input,
 * resize handling, and the building blocks every screen uses (box, header, windowing).
 */
import { DEV, HOSTNAME, USERNAME, VERSION } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { c, type Paint } from "../lib/colors.ts";
import { joinLR, truncate, vis } from "../lib/text.ts";
import { KeyParser, type Key } from "./keys.ts";

export const out = process.stdout;
export const TTY = !!out.isTTY && !!process.stdin.isTTY;
/** Usable width (one column margin on the right so a line never wraps). */
export const cols = () => Math.max(40, (out.columns || 100) - 1);
export const rows = () => Math.max(8, out.rows || 30);

export interface View { render(w: number, h: number): string[]; key(k: Key): void }

export const ui = { active: false, suspended: false };
let prevFrame: string[] = [];
let drawQueued = false;
let animCount = 0;
let animTimer: ReturnType<typeof setInterval> | null = null;
const viewStack: View[] = [];
const keyParser = new KeyParser();

const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
export const spinFrame = () => FRAMES[Math.floor(Date.now() / 90) % FRAMES.length]!;

/** Redraws only changed lines (absolute positioning, synchronized output). */
function draw() {
  if (!ui.active || ui.suspended) return;
  const view = viewStack[viewStack.length - 1];
  if (!view) return;
  const w = cols();
  const h = rows();
  let lines: string[];
  try { lines = view.render(w, h); } catch (e) { lines = ["", c.red(` ${t("ui.renderError", { message: (e as Error).message })}`)]; }
  let buf = "";
  const next: string[] = [];
  for (let y = 0; y < h; y++) {
    const line = truncate(lines[y] ?? "", w);
    next.push(line);
    if (line !== prevFrame[y]) buf += `\x1b[${y + 1};1H\x1b[2K${line}\x1b[0m`;
  }
  prevFrame = next;
  if (buf) out.write(`\x1b[?2026h${buf}\x1b[?2026l`);
}

/** Schedules a redraw on the next tick (coalesces many updates into one frame). */
export function invalidate() {
  if (!ui.active || drawQueued) return;
  drawQueued = true;
  setImmediate(() => { drawQueued = false; draw(); });
}

/** Registers/unregisters an animation (spinner); while one is registered the screen redraws regularly. */
export function animate(on: boolean) {
  animCount = Math.max(0, animCount + (on ? 1 : -1));
  if (animCount > 0 && !animTimer) animTimer = setInterval(draw, 90);
  if (animCount === 0 && animTimer) { clearInterval(animTimer); animTimer = null; }
}

export function pushView(v: View) { viewStack.push(v); invalidate(); }
export function popView(v: View) { const i = viewStack.lastIndexOf(v); if (i >= 0) viewStack.splice(i, 1); invalidate(); }

function onStdin(d: Buffer | string) {
  for (const k of keyParser.feed(d.toString())) {
    if (k.ctrl && k.name === "c") abortExit();
    viewStack[viewStack.length - 1]?.key(k);
  }
  invalidate();
}
function onResize() { prevFrame = []; if (ui.active && !ui.suspended) { out.write("\x1b[2J"); draw(); } }

const TERM_ENTER = "\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[2J";
const TERM_LEAVE = "\x1b[?2004l\x1b[?25h\x1b[?1049l";

export function uiStart() {
  if (ui.active) return;
  ui.active = true;
  out.write(TERM_ENTER);
  try { process.stdin.setRawMode(true); } catch { /* no TTY */ }
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", onStdin);
  process.stdin.resume();
  out.on("resize", onResize);
}

export function uiStop() {
  if (!ui.active) return;
  ui.active = false;
  if (animTimer) { clearInterval(animTimer); animTimer = null; }
  process.stdin.off("data", onStdin);
  out.off("resize", onResize);
  try { process.stdin.setRawMode(false); } catch { /* ignore */ }
  process.stdin.pause();
  out.write(TERM_LEAVE);
}

/** Leaves full screen so an external program (ssh password prompt) can use the terminal. */
export function uiSuspend() {
  if (!ui.active || ui.suspended) return;
  ui.suspended = true;
  try { process.stdin.setRawMode(false); } catch { /* ignore */ }
  process.stdin.pause();
  out.write(TERM_LEAVE);
}

export function uiResume() {
  if (!ui.active || !ui.suspended) return;
  try { process.stdin.setRawMode(true); } catch { /* ignore */ }
  process.stdin.resume();
  out.write(TERM_ENTER);
  ui.suspended = false;
  prevFrame = [];
  draw();
}

const exitHooks: (() => void)[] = [];
/**
 * Registers cleanup that must run on every way out (normal exit, ctrl+c, crash) – e.g. killing
 * child processes or releasing the setup lock. Hooks must be idempotent.
 */
export const onExit = (fn: () => void) => { exitHooks.push(fn); };

/** Restores the terminal no matter what state the UI is in, then runs the exit hooks. */
export function uiReset() {
  ui.suspended = false;
  uiStop();
  for (const fn of exitHooks) { try { fn(); } catch { /* keep cleaning up */ } }
}

let exiting = false;
export function abortExit(): never {
  if (!exiting) {
    exiting = true;
    uiReset();
    out.write(`\n  ${c.gray(t("ui.aborted"))}\n\n`);
  }
  process.exit(130);
}

export function box(lines: string[], o: { title?: string; color?: Paint; width?: number } = {}): string {
  const col = o.color ?? c.gray;
  const titleW = o.title ? vis(o.title) + 2 : 0;
  const inner = Math.max(4, Math.min(cols() - 4, Math.max(o.width ?? 0, titleW, ...lines.map(vis))));
  const top = o.title
    ? col("╭─ ") + o.title + " " + col("─".repeat(Math.max(0, inner - vis(o.title) - 1)) + "╮")
    : col("╭" + "─".repeat(inner + 2) + "╮");
  const body = lines.map((l) => {
    const tr = truncate(l, inner);
    return col("│") + " " + tr + " ".repeat(Math.max(0, inner - vis(tr))) + " " + col("│");
  });
  return [top, ...body, col("╰" + "─".repeat(inner + 2) + "╯")].join("\n");
}

export function progressBar(done: number, total: number, width = 24): string {
  const f = total ? Math.round((done / total) * width) : 0;
  return c.accent("━".repeat(f)) + c.faint("━".repeat(width - f));
}

/** Cuts a too-long list of lines so that the focused line stays visible. */
export function windowAround(lines: string[], focus: number, maxH: number, marks = false): string[] {
  if (lines.length <= maxH) return lines;
  const top = Math.max(0, Math.min(focus - Math.floor(maxH / 2), lines.length - maxH));
  const win = lines.slice(top, top + maxH);
  if (marks && maxH >= 4) { // hint that there is more above/below (never covering the focused line)
    if (top > 0 && focus !== top) win[0] = c.gray(`   ↑ ${t("ui.more")}`);
    if (top + maxH < lines.length && focus !== top + maxH - 1) win[maxH - 1] = c.gray(`   ↓ ${t("ui.more")}`);
  }
  return win;
}

export function appHeader(w: number, crumb: string | null, boxed: boolean): string[] {
  const left = `${c.accent("✻")} ${c.bold("korektup")}` +
    (crumb ? ` ${c.gray("›")} ${c.bold(crumb)}` : c.gray(` v${VERSION} · restic → Hetzner Storage Box`));
  const right = c.gray(`${HOSTNAME} · ${USERNAME}`) + (DEV ? "  " + c.yellow(`⚑ ${t("ui.devBadge")}`) : "");
  if (boxed) return box([joinLR(left, right, w - 4)], { width: w - 4, color: DEV ? c.yellow : c.accent }).split("\n");
  return [joinLR(" " + left, right + " ", w), c.faint("─".repeat(w))];
}
