import { describe, expect, test } from "bun:test";
import { KeyParser } from "../src/ui/keys.ts";
import { LineEditor } from "../src/ui/widgets/line.ts";

const names = (keys: { name: string }[]) => keys.map((k) => k.name);

describe("KeyParser", () => {
  test("arrow keys, enter, control characters", () => {
    const p = new KeyParser();
    expect(names(p.feed("\x1b[A\x1b[B\x1bOC\x1b[D"))).toEqual(["up", "down", "right", "left"]);
    expect(names(p.feed("\r\n"))).toEqual(["enter"]);
    expect(names(p.feed("\r\r"))).toEqual(["enter", "enter"]);
    expect(p.feed("\x03")[0]).toMatchObject({ name: "c", ctrl: true });
    expect(names(p.feed("\x7f\t \x1b"))).toEqual(["backspace", "tab", "space", "escape"]);
    expect(names(p.feed("\x1b[5~\x1b[6~\x1b[3~\x1b[Z"))).toEqual(["pageup", "pagedown", "delete", "shift-tab"]);
  });

  test("letters keep their case in ch, umlauts/emoji stay whole", () => {
    const p = new KeyParser();
    expect(p.feed("A")[0]).toEqual({ name: "a", ch: "A" });
    expect(p.feed("ä")[0]).toEqual({ name: "ä", ch: "ä" });
    expect(p.feed("😀").map((k) => k.ch)).toEqual(["😀"]);
  });

  test("unknown escape sequences are swallowed instead of inserted as text", () => {
    const p = new KeyParser();
    expect(names(p.feed("\x1b[1;2Rx"))).toEqual(["x"]);
    expect(names(p.feed("\x1b[15~y"))).toEqual(["y"]);
  });

  test("bracketed paste, in one piece and across chunks", () => {
    const p = new KeyParser();
    expect(p.feed("\x1b[200~secret\nword\x1b[201~x")).toEqual([{ name: "paste", ch: "secret\nword" }, { name: "x", ch: "x" }]);
    expect(p.feed("\x1b[200~part1 ")).toEqual([]);
    expect(p.feed("part2 ")).toEqual([]);
    expect(p.feed("part3\x1b[201~\r")).toEqual([{ name: "paste", ch: "part1 part2 part3" }, { name: "enter" }]);
  });

  test("pasted control characters do not trigger keys", () => {
    const p = new KeyParser();
    const keys = p.feed("\x1b[200~a\x03\x1b[Ab\x1b[201~");
    expect(keys).toHaveLength(1);
    expect(keys[0]!.name).toBe("paste");
  });
});

describe("masked input", () => {
  test("typed spaces stay, also at the end of a password", () => {
    const e = new LineEditor("", true);
    for (const ch of "my pass ") e.key({ name: ch === " " ? "space" : ch, ch });
    expect(e.text).toBe("my pass ");
  });
  test("a pasted password loses only the trailing newline", () => {
    const e = new LineEditor("", true);
    e.key({ name: "paste", ch: "  secret word \n" });
    expect(e.text).toBe("  secret word ");
  });
  test("control characters never get in, a newline in the middle becomes a space", () => {
    const e = new LineEditor("", true);
    e.key({ name: "paste", ch: "a\nb\x1b[31m\x00c\x7f" });
    expect(e.text).toBe("a b[31mc");
    expect(/[\x00-\x1f\x7f]/.test(e.text)).toBe(false);
  });
});
