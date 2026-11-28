import { afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "../src/i18n/index.ts";
import { fmtBytes, fmtDuration, nextRun, relTime, shiftTime } from "../src/lib/format.ts";
import { bq, shq } from "../src/lib/shell.ts";
import { joinLR, truncate, vis, wrap } from "../src/lib/text.ts";
import { autoUpdateAllowed, cmpVer } from "../src/lib/version.ts";

afterEach(() => setLocale("en"));

describe("text", () => {
  test("vis ignores ANSI and counts wide characters twice", () => {
    expect(vis("\x1b[1mabc\x1b[22m")).toBe(3);
    expect(vis("日本")).toBe(4);
    expect(vis("ä→✔")).toBe(3);
  });

  test("truncate respects the visible width", () => {
    for (const s of ["short", "a rather long text with many words", "\x1b[38;5;173mcoloured and long enough to cut\x1b[39m", "日本語のテキストです"]) {
      for (const w of [1, 5, 10, 20]) expect(vis(truncate(s, w))).toBeLessThanOrEqual(w);
    }
    expect(truncate("abc", 3)).toBe("abc");
    expect(truncate("abc", 0)).toBe("");
  });

  test("wrap breaks lines and splits overlong words", () => {
    const lines = wrap("one two three four five /a/very/long/path/without/any/spaces/that/does/not/fit", 12);
    expect(lines.every((l) => vis(l) <= 12)).toBe(true);
    expect(lines.join("").replace(/\s/g, "")).toBe("onetwothreefourfive/a/very/long/path/without/any/spaces/that/does/not/fit");
  });

  test("joinLR fills exactly to the width", () => {
    expect(vis(joinLR("left", "right", 30))).toBe(30);
    expect(vis(joinLR("a very long text on the left", "right", 20))).toBe(20);
  });
});

describe("format", () => {
  test("cmpVer, shiftTime, fmtBytes, fmtDuration", () => {
    expect(cmpVer("0.17.3", "0.18.0")).toBeLessThan(0);
    expect(cmpVer("0.18.0", "0.18.0")).toBe(0);
    expect(cmpVer("0.18.10", "0.18.9")).toBeGreaterThan(0);
    expect(shiftTime("03:00", -15)).toBe("02:45");
    expect(shiftTime("00:05", -15)).toBe("23:50");
    expect(shiftTime("23:50", 15)).toBe("00:05");
    expect(fmtBytes(1536)).toBe("1.5 KB");
    expect(fmtDuration(59)).toBe("59 s");
    expect(fmtDuration(125)).toBe("2 min 05 s");
  });

  test("autoUpdateAllowed: off never, minor within the major version, all always", () => {
    expect(autoUpdateAllowed("off", "2.0.0", "2.0.1")).toBe(false);
    expect(autoUpdateAllowed("minor", "2.0.0", "2.0.1")).toBe(true);
    expect(autoUpdateAllowed("minor", "2.0.0", "2.5.0")).toBe(true);
    expect(autoUpdateAllowed("minor", "2.9.9", "3.0.0")).toBe(false);
    expect(autoUpdateAllowed("all", "2.9.9", "3.0.0")).toBe(true);
    // never a downgrade or a reinstall
    expect(autoUpdateAllowed("all", "2.1.0", "2.0.9")).toBe(false);
    expect(autoUpdateAllowed("all", "2.1.0", "2.1.0")).toBe(false);
  });

  const now = new Date(2026, 10, 27, 12, 0, 0);
  const ep = (d: Date) => Math.floor(d.getTime() / 1000);

  test("nextRun / relTime (en)", () => {
    expect(nextRun("03:00", now)).toBe("tomorrow 03:00");
    expect(nextRun("18:30", now)).toBe("today 18:30");
    expect(relTime(ep(new Date(2026, 10, 27, 11, 59, 30)), now)).toBe("just now");
    expect(relTime(ep(new Date(2026, 10, 27, 3, 0, 0)), now)).toBe("today 03:00");
    expect(relTime(ep(new Date(2026, 10, 26, 3, 0, 0)), now)).toBe("yesterday 03:00");
    expect(relTime(ep(new Date(2026, 10, 20, 3, 0, 0)), now)).toBe("11/20 03:00");
  });

  test("nextRun / relTime (de)", () => {
    setLocale("de");
    expect(nextRun("03:00", now)).toBe("morgen 03:00");
    expect(relTime(ep(new Date(2026, 10, 20, 3, 0, 0)), now)).toBe("20.11. 03:00");
  });
});

describe("shell quoting", () => {
  test("shq / bq", () => {
    expect(shq("simple")).toBe("simple");
    expect(shq("with space")).toBe("'with space'");
    expect(shq("it's")).toBe(`'it'\\''s'`);
    expect(bq('a"b$c`d\\e')).toBe('"a\\"b\\$c\\`d\\\\e"');
  });
});
