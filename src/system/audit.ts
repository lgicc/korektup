import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { nowStr } from "../lib/format.ts";

export function audit(msg: string) {
  if (DEV || process.platform !== "linux") return;
  try {
    if (!existsSync(P.log)) writeFileSync(P.log, "", { mode: 0o600, flag: "wx" });
    appendFileSync(P.log, `[${nowStr()}] setup: ${msg}\n`);
  } catch { /* the log is not critical */ }
}
