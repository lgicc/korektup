/** Quoting for sh/bash and curl config files. Every value that ends up in a generated file goes through here. */
import { template, type MessageKey } from "../i18n/index.ts";

/** restic patterns (--exclude/--include) use * ? [ \\ – a literal path must escape them. */
export const globEscape = (p: string) => p.replace(/[*?[\\]/g, "\\$&");

/** Single-quoted shell word (only when needed). */
export const shq = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** Escapes text for use inside a bash double-quoted string (", \, $, ` are escaped). */
export const bqInner = (s: string) => s.replace(/(["\\$`])/g, "\\$1");

/** Bash string in double quotes. */
export const bq = (s: string) => `"${bqInner(s)}"`;

/**
 * Translated text as a bash double-quoted string. The translation itself is always escaped, so a
 * translator can never inject shell code. Placeholders are replaced by raw bash expressions,
 * e.g. `bt("script.log.pathMissing", { path: "$p" })` → `"WARNING: $p does not exist – skipped"`.
 */
export function bt(key: MessageKey, vars: Record<string, string> = {}, prefix = ""): string {
  const parts = template(key).split(/(\{\w+\})/);
  const body = parts.map((p) => {
    const m = /^\{(\w+)\}$/.exec(p);
    return m && m[1]! in vars ? vars[m[1]!]! : bqInner(p);
  }).join("");
  return `"${prefix}${body}"`;
}

/**
 * Value inside a curl config file (`-K`). Control characters are dropped, so a value (e.g. an SMTP
 * password) can never end the line and start another curl option.
 */
export const curlQuote = (s: string) =>
  `"${s.replace(/[\x00-\x1f\x7f]/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
