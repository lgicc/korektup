/**
 * en.json defines every key (a typo in t("…") is a compile error); other locales must match it
 * (type below and tests/i18n.test.ts). Plurals: `one`/`other` children, used via tn(key, count).
 */
import de from "./de.json";
import en from "./en.json";

export type Messages = typeof en;

type Leaves<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Leaves<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type MessageKey = Leaves<Messages>;
export type PluralKey = {
  [K in MessageKey]: K extends `${infer B}.one` ? (`${B}.other` extends MessageKey ? B : never) : never;
}[MessageKey];

// The annotation makes the compiler reject a de.json that is missing keys.
const deChecked: Messages = de;

const CATALOGS = { en, de: deChecked } as const;
export type Locale = keyof typeof CATALOGS;
export const LOCALES = Object.keys(CATALOGS) as Locale[];
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", de: "Deutsch" };

let current: Locale = "en";

export const locale = (): Locale => current;
export const setLocale = (l: Locale) => { current = l; };
export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (LOCALES as string[]).includes(v);

export function detectLocale(env: Record<string, string | undefined> = process.env): Locale {
  const forced = (env.KOREKTUP_LANG ?? "").trim().toLowerCase();
  if (isLocale(forced)) return forced;
  for (const v of [env.LC_ALL, env.LC_MESSAGES, env.LANG, env.LANGUAGE]) {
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

export const template = (key: MessageKey, l: Locale = current): string =>
  lookup(CATALOGS[l], key) ?? lookup(CATALOGS.en, key) ?? key;

export const fill = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

export const t = (key: MessageKey, vars?: Vars): string => fill(template(key), vars);

export const tn = (key: PluralKey, count: number, vars: Vars = {}): string =>
  t(`${key}.${count === 1 ? "one" : "other"}` as MessageKey, { count, ...vars });

export const catalog = (l: Locale): Messages => CATALOGS[l];
