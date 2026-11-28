/**
 * File operations that change the system. All of them are atomic where it matters and only
 * print what they would do in DEV mode.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEV, P } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { octal } from "../lib/format.ts";
import { emit, log, previewBlock, StepError } from "../ui/page.ts";

/** Atomic write: randomly named temp file (O_EXCL) + rename, fixed permissions. */
export async function writeFileAct(file: string, content: string, mode: number, o: { preview?: boolean; quiet?: boolean } = {}) {
  if (DEV) {
    if (!o.quiet) log.dev(t("system.devWrite", { file, mode: octal(mode), lines: content.split("\n").length }));
    if (o.preview) emit(previewBlock(content));
    return;
  }
  mkdirSync(path.posix.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(tmp, content, { mode, flag: "wx" });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

/**
 * Creates a directory or checks an existing one: it must be a real directory owned by root.
 * A foreign or symlinked directory is NOT taken over silently – otherwise another user could
 * later swap files in it that root executes.
 */
export async function secureDir(dir: string, mode = 0o700) {
  if (DEV) { if (!existsSync(dir)) log.dev(`mkdir -p -m ${octal(mode)} ${dir}`); return; }
  let st: ReturnType<typeof lstatSync> | null = null;
  try { st = lstatSync(dir); } catch { /* does not exist */ }
  if (!st) { mkdirSync(dir, { recursive: true, mode }); st = lstatSync(dir); }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new StepError(t("system.notADirectory", { dir }), [t("system.notADirectoryHint")]);
  }
  if (st.uid !== 0) {
    throw new StepError(t("system.notRootOwned", { dir, uid: st.uid }), [t("system.notRootOwnedHint", { dir })]);
  }
  if ((st.mode & 0o7777) !== mode) chmodSync(dir, mode);
}

/** Atomic copy with fixed permissions (also works while the target is a running binary). */
export async function copyAct(from: string, to: string, mode: number) {
  if (DEV) { log.dev(`install -m ${octal(mode)} ${from} ${to}`); return; }
  const tmp = `${to}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    copyFileSync(from, tmp);
    chmodSync(tmp, mode);
    renameSync(tmp, to);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

export async function chmodAct(file: string, mode: number) {
  if (DEV) { log.dev(`chmod ${octal(mode)} ${file}`); return; }
  chmodSync(file, mode);
}

export async function removeAct(target: string) {
  if (DEV) { log.dev(`rm -rf ${target}`); return; }
  rmSync(target, { recursive: true, force: true });
}

/** Private temp directory (random name, 0700) inside the root-owned install dir – never /tmp. */
export async function makeTmpDir(): Promise<string> {
  if (DEV) return `${P.tmp}/dev-${randomBytes(4).toString("hex")}`;
  await secureDir(P.installDir);
  await secureDir(P.tmp);
  return mkdtempSync(`${P.tmp}/`);
}
