import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { catalog, detectLocale, LOCALE_NAMES, LOCALES, setLocale, t, template, tn, type Locale, type MessageKey } from "../src/i18n/index.ts";
import { bt } from "../src/lib/shell.ts";

/** All leaf keys of a catalogue, e.g. "steps.harden.title". */
function leaves(node: unknown, prefix = ""): Map<string, string> {
  const res = new Map<string, string>();
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (typeof v === "string") res.set(prefix + k, v);
    else for (const [kk, vv] of leaves(v, `${prefix}${k}.`)) res.set(kk, vv);
  }
  return res;
}
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

const en = leaves(catalog("en"));

afterEach(() => setLocale("en"));

describe("catalogues", () => {
  for (const l of LOCALES) {
    test(`${l}: same keys as en, same placeholders, no empty strings`, () => {
      const cat = leaves(catalog(l));
      expect([...cat.keys()].sort()).toEqual([...en.keys()].sort());
      for (const [k, v] of cat) {
        expect({ k, empty: v.trim() === "" }).toEqual({ k, empty: false });
        expect({ k, p: placeholders(v) }).toEqual({ k, p: placeholders(en.get(k)!) });
      }
    });
  }

  test("every locale has a display name", () => {
    for (const l of LOCALES) expect(LOCALE_NAMES[l]).toBeTruthy();
  });

  test("the confirm keys of a locale are single, distinct letters", () => {
    for (const l of LOCALES) {
      setLocale(l);
      const y = t("ui.confirm.yesKey");
      const n = t("ui.confirm.noKey");
      expect(y).toMatch(/^[a-z]$/);
      expect(n).toMatch(/^[a-z]$/);
      expect(y).not.toBe(n);
    }
  });
});

describe("t / tn", () => {
  test("fills placeholders and switches locale", () => {
    expect(t("steps.harden.done", { dir: "/opt/korektup" })).toBe("installed in /opt/korektup");
    setLocale("de");
    expect(t("steps.harden.done", { dir: "/opt/korektup" })).toBe("installiert in /opt/korektup");
  });

  test("plurals", () => {
    expect(tn("status.snapshots", 1)).toBe("1 snapshot");
    expect(tn("status.snapshots", 3)).toBe("3 snapshots");
    setLocale("de");
    expect(tn("settings.reach.years", 2)).toBe("2 Jahre");
  });

  test("step titles follow the current locale", async () => {
    const { STEPS } = await import("../src/steps/index.ts");
    const harden = STEPS[0]!;
    expect(harden.title).toBe("Self-protection");
    setLocale("de");
    expect(harden.title).toBe("Selbstabsicherung");
  });
});

describe("detectLocale", () => {
  test("KOREKTUP_LANG beats the system locale", () => {
    expect(detectLocale({ KOREKTUP_LANG: "de", LANG: "en_US.UTF-8" })).toBe("de");
    expect(detectLocale({ KOREKTUP_LANG: "EN", LANG: "de_DE.UTF-8" })).toBe("en");
  });
  test("LC_ALL > LC_MESSAGES > LANG > LANGUAGE, unknown → en", () => {
    expect(detectLocale({ LANG: "de_DE.UTF-8" })).toBe("de");
    expect(detectLocale({ LC_ALL: "en_GB.UTF-8", LANG: "de_DE.UTF-8" })).toBe("en");
    expect(detectLocale({ LC_MESSAGES: "de_AT", LANG: "en_US" })).toBe("de");
    expect(detectLocale({ LANG: "fr_FR.UTF-8" })).toBe("en");
    expect(detectLocale({ LANG: "C.UTF-8", LANGUAGE: "de" })).toBe("de");
    expect(detectLocale({})).toBe("en");
  });
});

// A translation ends up inside the generated bash script – it must never be able to run code.
describe.skipIf(process.platform !== "linux")("bt (translations in bash)", () => {
  const scriptKeys = [...en.keys()].filter((k) => k.startsWith("script.")) as MessageKey[];
  for (const l of LOCALES as Locale[]) {
    test(`${l}: every script text comes out of bash literally`, () => {
      setLocale(l);
      const lines = scriptKeys.map((k) => `printf '%s\\n' ${bt(k)}`).join("\n");
      const r = spawnSync("bash", ["-c", lines], { encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n").slice(0, -1)).toEqual(scriptKeys.map((k) => template(k)));
    });
  }

  test("placeholders become bash expressions, everything else stays text", () => {
    const r = spawnSync("bash", ["-c", `p='/x'; printf '%s' ${bt("script.log.pathMissing", { path: "$p" }, "W: ")}`], { encoding: "utf8" });
    expect(r.stdout).toBe("W: /x does not exist – skipped (a warning follows if it is still missing at the next backup)");
  });
});
