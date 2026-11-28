/** Read-only file system helpers without UI dependencies. */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

/** File content, or "" if it does not exist / cannot be read. */
export const readSafe = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };

/** SHA-256 of a file, or "" if it cannot be read. */
export const sha = (f: string) => { try { return createHash("sha256").update(readFileSync(f)).digest("hex"); } catch { return ""; } };

export const shaOf = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Looks up a program in PATH (like `command -v`). */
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
