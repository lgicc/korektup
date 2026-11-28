/** ANSI-aware text measuring, padding, truncation and wrapping. Pure functions. */
import { COLOR } from "./colors.ts";

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
export const strip = (s: string) => s.replace(ANSI, "");

/** Display width of a code point (0 combining, 2 wide/CJK/emoji, otherwise 1). */
function cw(cp: number): number {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 2;
  return 1;
}

/** Visible width of a string (ANSI codes ignored, wide characters count twice). */
export function vis(s: string): number {
  let w = 0;
  for (const ch of strip(s)) w += cw(ch.codePointAt(0)!);
  return w;
}

export const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - vis(s)));
export const padL = (s: string, w: number) => " ".repeat(Math.max(0, w - vis(s))) + s;

/** Removes control characters / escape sequences from untrusted text (Docker names, command output). */
export const clean = (s: string) => strip(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").trim();

/** Last n non-empty lines of command output, joined into one line. */
export const lastLines = (s: string, n: number) => s.trim().split("\n").slice(-n).map(clean).filter(Boolean).join(" · ");

/** Truncates to a visible width (ANSI-safe) and appends "…". */
export function truncate(s: string, max: number): string {
  if (max <= 0) return "";
  if (vis(s) <= max) return s;
  let res = "";
  let w = 0;
  let i = 0;
  while (i < s.length) {
    if (s[i] === "\x1b") {
      const m = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(s.slice(i, i + 24));
      if (m) { res += m[0]; i += m[0].length; continue; }
    }
    const cp = s.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const cwid = cw(cp);
    if (w + cwid > max - 1) break;
    res += ch;
    i += ch.length;
    w += cwid;
  }
  return res + "…" + (COLOR ? "\x1b[0m" : "");
}

/** Word wrap for plain text; words longer than the width (paths) are split hard. */
export function wrap(text: string, width: number): string[] {
  const res: string[] = [];
  const w = Math.max(8, width);
  for (const para of text.split("\n")) {
    let line = "";
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (vis(word) > w) {
        if (line) { res.push(line); line = ""; }
        const chars = [...word];
        res.push(chars.slice(0, w).join(""));
        word = chars.slice(w).join("");
      }
      if (!line) line = word;
      else if (vis(line) + 1 + vis(word) <= w) line += " " + word;
      else { res.push(line); line = word; }
    }
    res.push(line);
  }
  return res;
}

/** Puts left- and right-aligned text into one line of width w. */
export function joinLR(left: string, right: string, w: number): string {
  const rw = vis(right);
  if (rw + 4 > w) return truncate(left, w);
  const l = truncate(left, w - rw - 1);
  return l + " ".repeat(Math.max(1, w - vis(l) - rw)) + right;
}

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
