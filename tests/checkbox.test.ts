import { describe, expect, test } from "bun:test";
import { strip } from "../src/lib/text.ts";
import type { Key } from "../src/ui/keys.ts";
import { checkboxWidget, type CItem } from "../src/ui/widgets/checkbox.ts";

const tree = (): CItem<string>[] => [
  { label: "source", value: "/data/coolify/source", tree: ["Coolify"], checked: true },
  { label: "Configuration", value: "/apps/a", tree: ["shop", "production", "api"], checked: true },
  { label: "Volume data", value: "/vol/a", tree: ["shop", "production", "api"], checked: true },
  { label: "Configuration", value: "/apps/b", tree: ["shop", "staging", "api"], checked: true },
  { label: "Configuration", value: "/apps/c", tree: ["blog", "production", "ghost"], checked: true },
];

function drive(items: CItem<string>[], keys: string[], o: { collapseDepth?: number } = {}) {
  const w = checkboxWidget("Paths", items, o);
  let result: string[] | undefined;
  for (const k of keys) {
    const key: Key = k.length === 1 ? { name: k === " " ? "space" : k, ch: k === " " ? undefined : k } : { name: k };
    w.key(key, (v) => { result = v; }, () => { throw new Error("cancelled"); });
  }
  return { result, screen: w.render(100, 30).map(strip) };
}

describe("checkboxWidget tree", () => {
  test("everything starts selected; groups are shown nested", () => {
    const { screen } = drive(tree(), []);
    const rows = screen.filter((l) => /[◉◐○]/.test(l)).map((l) => l.trim());
    expect(rows[0]).toMatch(/^❯ ◉ ▾ Coolify/);
    expect(rows.some((r) => /◉ ▾ shop .* 3\/3$/.test(r))).toBe(true);
    expect(rows.some((r) => /◉ ▾ production/.test(r))).toBe(true);
  });

  test("space on a group toggles everything in it – the project, then a single environment", () => {
    // rows: Coolify, source, shop, production, api, Configuration, Volume, staging, api, Configuration, blog …
    const off = drive(tree(), ["down", "down", "space", "enter"]);
    expect(off.result).toEqual(["/data/coolify/source", "/apps/c"]);
    const env = drive(tree(), ["down", "down", "down", "down", "down", "down", "down", "space", "enter"]);
    expect(env.result).toEqual(["/data/coolify/source", "/apps/a", "/vol/a", "/apps/c"]);
  });

  test("a partly selected group shows ◐", () => {
    const { screen } = drive(tree(), ["down", "down", "down", "down", "down", "space"]); // first "Configuration"
    expect(screen.some((l) => /◐ ▾ shop .* 2\/3/.test(l))).toBe(true);
    expect(screen.some((l) => /◐ ▾ production .* 1\/2/.test(l))).toBe(true);
  });

  test("folded groups hide their entries; → unfolds, search shows everything", () => {
    const folded = drive(tree(), [], { collapseDepth: 2 });
    expect(folded.screen.some((l) => l.includes("Volume data"))).toBe(false);
    expect(folded.screen.some((l) => /▸ api/.test(l))).toBe(true);
    // rows folded: Coolify, source, shop, production, api ▸ → unfold api
    const open = drive(tree(), ["down", "down", "down", "down", "right"], { collapseDepth: 2 });
    expect(open.screen.some((l) => l.includes("Volume data"))).toBe(true);
    const search = drive(tree(), [..."volume"], { collapseDepth: 2 });
    expect(search.screen.some((l) => l.includes("Volume data"))).toBe(true);
    // a folded group still toggles everything inside
    const off = drive(tree(), ["down", "down", "down", "down", "space", "enter"], { collapseDepth: 2 });
    expect(off.result).toEqual(["/data/coolify/source", "/apps/b", "/apps/c"]);
  });

  test("flat lists with one group level keep working", () => {
    const flat: CItem<string>[] = [
      { label: "a", value: "a", group: "G1", checked: true },
      { label: "b", value: "b", group: "G1", checked: false },
      { label: "c", value: "c", checked: true },
    ];
    expect(drive(flat, ["enter"]).result).toEqual(["a", "c"]);
    expect(drive(flat, ["down", "tab", "enter"]).result).toEqual(["a", "b", "c"]);
  });
});
