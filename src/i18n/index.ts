/**
 * Tiny, type-safe i18n.
 *
 * - `en.json` is the source of truth. Its structure defines every valid key, so a typo in
 *   `t("…")` is a compile error.
 * - Every other locale must have exactly the same structure (enforced by the type below and by
 *   tests/i18n.test.ts, which also checks that placeholders match).
 * - Placeholders are written as `{name}` and filled from the `vars` object.
 * - Plurals: a key with `one` / `other` children is used via `tn(key, count)`.
 *
 * Adding a language: copy en.json to xx.json, translate, register it in CATALOGS and NAMES.
 */
import de from "./de.json";
import en from "./en.json";

export type Messages = typeof en;

type Leaves<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Leaves<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

/** Every valid translation key, e.g. "steps.harden.title". */
export type MessageKey = Leaves<Messages>;
/** Keys that have `.one` and `.other` variants. */
export type PluralKey = {
  [K in MessageKey]: K extends `${infer B}.one` ? (`${B}.other` extends MessageKey ? B : never) : never;
}[MessageKey];

// The annotation makes the compiler reject a de.json that is missing keys.
const deChecked: Messages = de;

const CATALOGS = { en, de: deChecked } as const;
export type Locale = keyof typeof CATALOGS;
export const LOCALES = Object.keys(CATALOGS) as Locale[];
/** Native language names, shown in the settings. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", de: "Deutsch" };

let current: Locale = "en";

export const locale = (): Locale => current;
export const setLocale = (l: Locale) => { current = l; };
export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (LOCALES as string[]).includes(v);

/** Locale from KOREKTUP_LANG, then LC_ALL / LC_MESSAGES / LANG / LANGUAGE, else English. */
export function detectLocale(env: Record<string, string | undefined> = process.env): Locale {
  const forced = (env.KOREKTUP_LANG ?? "").trim().toLowerCase();
  if (isLocale(forced)) return forced;
  for (const v of [env.LC_ALL, env.LC_MESSAGES, env.LANG, env.LANGUAGE]) {
    // "de_DE.UTF-8" → "de"; "C", "C.UTF-8" and "POSIX" mean "no language chosen".
    const code = (v ?? "").trim().toLowerCase().split(/[_.@-]/)[0] ?? "";
    if (code && code !== "c" && code !== "posix") return isLocale(code) ? code : "en";
  }
  return "en";
}

function lookup(catalog: unknown, key: string): string | undefined {
  let node = catalog;
  for (const part of key.split(".")) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : undefined;
}

export type Vars = Record<string, string | number>;

/** Raw template without placeholders filled in (falls back to English, then to the key). */
export const template = (key: MessageKey, l: Locale = current): string =>
  lookup(CATALOGS[l], key) ?? lookup(CATALOGS.en, key) ?? key;

export const fill = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

/** Translate `key` into the current locale. */
export const t = (key: MessageKey, vars?: Vars): string => fill(template(key), vars);

/** Pluralised translation; `{count}` is available in the text. */
export const tn = (key: PluralKey, count: number, vars: Vars = {}): string =>
  t(`${key}.${count === 1 ? "one" : "other"}` as MessageKey, { count, ...vars });

/** For tests: the catalogue of a locale. */
export const catalog = (l: Locale): Messages => CATALOGS[l];
