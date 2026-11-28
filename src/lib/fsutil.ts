import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export const readSafe = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };

export const sha = (f: string) => { try { return createHash("sha256").update(readFileSync(f)).digest("hex"); } catch { return ""; } };

export const shaOf = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

export function which(bin: string): string | null {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const e of exts) {
      const p = path.join(dir, bin + e);
      try { if (statSync(p).isFile()) return p; } catch { /* keep looking */ }
    }
  }
  return null;
}
