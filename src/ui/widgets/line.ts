/** Editable single line (cursor, paste, word delete, readline keys) – shared by input and list widgets. */
import { c } from "../../lib/colors.ts";
import { truncate } from "../../lib/text.ts";
import type { Key } from "../keys.ts";

export class LineEditor {
  chars: string[];
  pos: number;

  constructor(text = "", private mask = false) {
    this.chars = [...text];
    this.pos = this.chars.length;
  }

  get text() { return this.chars.join(""); }
  set text(v: string) { this.chars = [...v]; this.pos = this.chars.length; }

  /**
   * Inserts text at the cursor. Control characters never get in (newlines/tabs become a space,
   * everything else is dropped) – so a value can never break out of the line it is written to
   * (config files, curl's -K file). Spaces are kept, also in passwords.
   */
  insert(text: string) {
    const add = [...text.replace(/[\r\n\t]+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "")];
    this.chars.splice(this.pos, 0, ...add);
    this.pos += add.length;
  }

  private wordLeft() {
    let p = this.pos;
    while (p > 0 && this.chars[p - 1] === " ") p--;
    while (p > 0 && this.chars[p - 1] !== " ") p--;
    return p;
  }

  /** Handles editing keys. Returns true if the key was used. */
  key(k: Key): boolean {
    const ch = this.chars;
    switch (k.name) {
      case "left": this.pos = Math.max(0, this.pos - 1); return true;
      case "right": this.pos = Math.min(ch.length, this.pos + 1); return true;
      case "home": this.pos = 0; return true;
      case "end": this.pos = ch.length; return true;
      case "word-left": this.pos = this.wordLeft(); return true;
      case "word-right": while (this.pos < ch.length && ch[this.pos] === " ") this.pos++; while (this.pos < ch.length && ch[this.pos] !== " ") this.pos++; return true;
      case "backspace": if (this.pos > 0) { ch.splice(this.pos - 1, 1); this.pos--; } return true;
      case "delete": if (this.pos < ch.length) ch.splice(this.pos, 1); return true;
      case "word-delete": { const p = this.wordLeft(); ch.splice(p, this.pos - p); this.pos = p; return true; }
      // A pasted password often ends with the newline copied along with it – only that is removed.
      case "paste": this.insert(this.mask ? (k.ch ?? "").replace(/[\r\n]+$/, "") : (k.ch ?? "")); return true;
    }
    if (k.ctrl) {
      if (k.name === "a") this.pos = 0;
      else if (k.name === "e") this.pos = ch.length;
      else if (k.name === "u") { ch.splice(0, this.pos); this.pos = 0; }
      else if (k.name === "k") ch.splice(this.pos);
      else if (k.name === "w") { const p = this.wordLeft(); ch.splice(p, this.pos - p); this.pos = p; }
      else return false;
      return true;
    }
    if (k.ch && k.name !== "enter" && k.name !== "escape" && k.name !== "tab") { this.insert(k.ch); return true; }
    return false;
  }

  /** The visible text with an inverse cursor, at most `room` columns wide. */
  render(room: number, ghost = ""): string {
    if (!this.chars.length) {
      const g = [...ghost];
      return g.length ? c.inverse(g[0]!) + c.gray(truncate(g.slice(1).join(""), room - 1)) : c.inverse(" ");
    }
    const shown = this.mask ? this.chars.map(() => "•") : this.chars;
    const start = Math.max(0, this.pos - (room - 1));
    const win = shown.slice(start, start + room);
    const rel = this.pos - start;
    return win.slice(0, rel).join("") + c.inverse(win[rel] ?? " ") + win.slice(rel + 1).join("");
  }
}
