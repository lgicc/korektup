import { describe, expect, test } from "bun:test";
import { strip } from "../src/lib/text.ts";
import type { Key } from "../src/ui/keys.ts";
import { listWidget, type ListOpts } from "../src/ui/widgets/list.ts";

/** Drives a widget with keys; returns the result (once esc finished it) and the last rendering. */
function drive(o: Partial<ListOpts>, keys: (Key | string)[]) {
  const w = listWidget({ message: "Exclude", items: [], addLabel: "add", ...o });
  let result: string[] | undefined;
  for (const k of keys) {
    const key: Key = typeof k === "string" ? (k.length === 1 ? { name: k.toLowerCase(), ch: k } : { name: k }) : k;
    w.key(key, (v) => { result = v; }, () => { throw new Error("cancelled"); });
  }
  return { result, screen: w.render(80, 20).map(strip) };
}
const type = (s: string) => [...s];

describe("listWidget", () => {
  test("typing adds entries, esc returns the list", () => {
    const { result } = drive({}, [...type("*.log"), "enter", ...type("node_modules"), "enter", "escape"]);
    expect(result).toEqual(["*.log", "node_modules"]);
  });

  test("delete removes the selected entry", () => {
    const { result } = drive({ items: ["a", "b", "c"] }, ["up", "up", "delete", "escape"]);
    expect(result).toEqual(["a", "c"]);
  });

  test("enter edits in place, emptying an entry removes it", () => {
    const edited = drive({ items: ["a", "b"] }, ["up", "enter", ...type("x"), "enter", "escape"]);
    expect(edited.result).toEqual(["a", "bx"]);
    const removed = drive({ items: ["a", "b"] }, ["home", "enter", "backspace", "enter", "escape"]);
    expect(removed.result).toEqual(["b"]);
  });

  test("esc while editing only aborts the edit", () => {
    const { result } = drive({ items: ["a"] }, ["up", "enter", ...type("zzz"), "escape", "escape"]);
    expect(result).toEqual(["a"]);
  });

  test("duplicates and invalid entries are refused with a message", () => {
    const dup = drive({ items: ["a"] }, [...type("a"), "enter"]);
    expect(dup.result).toBeUndefined();
    expect(dup.screen.join("\n")).toContain("✘");
    const bad = drive({ validate: (v) => (v.includes("!") ? "no bangs" : null) }, [...type("x!"), "enter"]);
    expect(bad.screen.join("\n")).toContain("no bangs");
    // after fixing the input the entry is accepted
    const fixed = drive({ validate: (v) => (v.includes("!") ? "no bangs" : null) }, [...type("x!"), "enter", "backspace", "enter", "escape"]);
    expect(fixed.result).toEqual(["x"]);
  });

  test("paste starts a new entry", () => {
    const { result } = drive({ items: ["a"] }, [{ name: "paste", ch: " /data/logs " }, "enter", "escape"]);
    expect(result).toEqual(["a", "/data/logs"]);
  });

  test("renders all entries plus the add row", () => {
    const { screen } = drive({ items: ["one", "two"] }, []);
    expect(screen.some((l) => l.includes("one"))).toBe(true);
    expect(screen.some((l) => l.includes("two"))).toBe(true);
    expect(screen.some((l) => l.includes("+ add"))).toBe(true);
  });
});
