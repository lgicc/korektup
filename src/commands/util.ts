import { writeSync } from "node:fs";
import { c } from "../lib/colors.ts";

/**
 * Writes to stderr synchronously. console.error is asynchronous on pipes, so a process.exit()
 * right after it can cut the message off (e.g. `korektup … | tee`, cron mails).
 */
const errLine = (s: string) => { try { writeSync(2, s + "\n"); } catch { /* stderr closed */ } };

/** Prints an error (with an optional hint) and exits with code 1. */
export function fatal(msg: string, hint?: string): never {
  errLine(`\n  ${c.red("✘")} ${msg}`);
  if (hint) errLine(`  ${c.gray("⎿  " + hint)}`);
  errLine("");
  process.exit(1);
}

/** Prints an error for a CLI command and returns exit code 1. */
export function fail(msg: string, hint?: string): number {
  errLine(`  ${c.red("✘")} ${msg}`);
  if (hint) errLine(`  ${c.gray("⎿  " + hint)}`);
  return 1;
}
