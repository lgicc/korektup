/** Terminal colours. Only active when a real terminal is attached (never in cron logs or pipes). */

export const COLOR = !process.env.NO_COLOR && !!process.stdout.isTTY && process.env.TERM !== "dumb";
// COLORTERM is usually not forwarded over SSH, so 256 colours are the safe default.
const TRUECOLOR = /truecolor|24bit/i.test(process.env.COLORTERM ?? "");

export type Paint = (s: string | number) => string;

const sgr = (open: string, close: string): Paint => (s) => (COLOR ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
const tone = (r: number, g: number, b: number, x256: number) => sgr(TRUECOLOR ? `38;2;${r};${g};${b}` : `38;5;${x256}`, "39");

export const c = {
  accent: tone(215, 119, 87, 173),
  soft: tone(235, 165, 135, 216),
  green: tone(78, 186, 101, 71),
  red: tone(255, 107, 128, 204),
  yellow: tone(255, 193, 7, 220),
  blue: tone(147, 165, 255, 111),
  gray: tone(140, 140, 140, 245),
  faint: tone(88, 88, 88, 240),
  bold: sgr("1", "22"),
  dim: sgr("2", "22"),
  inverse: sgr("7", "27"),
};

/** Identity paint, for "no colour". */
export const plain: Paint = (s) => String(s);
