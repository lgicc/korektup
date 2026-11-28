/** Turns raw terminal input into key events. */

export interface Key { name: string; ch?: string; ctrl?: boolean }

const SEQ: [string, string][] = [
  ["\x1b[A", "up"], ["\x1b[B", "down"], ["\x1b[C", "right"], ["\x1b[D", "left"],
  ["\x1bOA", "up"], ["\x1bOB", "down"], ["\x1bOC", "right"], ["\x1bOD", "left"],
  ["\x1b[H", "home"], ["\x1b[F", "end"], ["\x1bOH", "home"], ["\x1bOF", "end"],
  ["\x1b[1~", "home"], ["\x1b[4~", "end"], ["\x1b[7~", "home"], ["\x1b[8~", "end"],
  ["\x1b[5~", "pageup"], ["\x1b[6~", "pagedown"], ["\x1b[3~", "delete"], ["\x1b[Z", "shift-tab"],
  ["\x1b[1;5C", "word-right"], ["\x1b[1;5D", "word-left"], ["\x1b\x7f", "word-delete"],
];
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** Splits terminal input into keys; understands bracketed paste (also across chunks). */
export class KeyParser {
  private paste: string | null = null;

  feed(data: string): Key[] {
    const keys: Key[] = [];
    let s = data;
    if (this.paste !== null) {
      const end = s.indexOf(PASTE_END);
      if (end === -1) { this.paste += s; return keys; }
      keys.push({ name: "paste", ch: this.paste + s.slice(0, end) });
      this.paste = null;
      s = s.slice(end + PASTE_END.length);
    }
    let i = 0;
    while (i < s.length) {
      if (s.startsWith(PASTE_START, i)) {
        const end = s.indexOf(PASTE_END, i);
        if (end === -1) { this.paste = s.slice(i + PASTE_START.length); break; }
        keys.push({ name: "paste", ch: s.slice(i + PASTE_START.length, end) });
        i = end + PASTE_END.length;
        continue;
      }
      const m = SEQ.find(([q]) => s.startsWith(q, i));
      if (m) { keys.push({ name: m[1] }); i += m[0].length; continue; }
      const ch = String.fromCodePoint(s.codePointAt(i)!);
      i += ch.length;
      const code = ch.charCodeAt(0);
      if (ch === "\x1b") {
        if (s[i] === "[") { // skip unknown CSI sequences
          let j = i + 1;
          while (j < s.length && !/[@-~]/.test(s[j]!)) j++;
          i = j + 1;
          continue;
        }
        if (s[i] === "O") { i += 2; continue; }
        keys.push({ name: "escape" });
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && s[i] === "\n") i++;
        keys.push({ name: "enter" });
      } else if (ch === "\t") keys.push({ name: "tab" });
      else if (ch === "\x7f" || ch === "\b") keys.push({ name: "backspace" });
      else if (code < 27) keys.push({ name: String.fromCharCode(code + 96), ctrl: true });
      else if (ch === " ") keys.push({ name: "space", ch: " " });
      else if (code >= 32) keys.push({ name: ch.toLowerCase(), ch });
    }
    return keys;
  }
}
