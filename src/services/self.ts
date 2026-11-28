/**
 * korektup installing and updating itself.
 *
 * korektup is always installed as the single compiled executable (`bun build --compile`):
 * /opt/korektup/korektup, started via the /usr/local/sbin/korektup launcher. Running the sources
 * with `bun src/main.ts` is for development only and is refused outside DEV mode (see main.ts).
 */
import { COMPILED, P, REPO } from "../constants.ts";
import { sha } from "../lib/fsutil.ts";
import { copyAct, secureDir } from "../system/fs.ts";
import { latestRelease } from "../system/net.ts";

/** The running executable. */
export const selfPath = () => process.execPath;

/** Hash of the running executable – compared against the installed copy. */
export const selfSha = () => sha(process.execPath);

/** Copies the running executable to /opt/korektup/korektup (root only, 0700). */
export async function installSelf() {
  await secureDir(P.installDir);
  await copyAct(process.execPath, P.installExe, 0o700);
}

/** true when running as the compiled executable (the only thing that can be installed). */
export const installable = () => COMPILED;

/** Newest published version of korektup, null on error. `maxAge` > 0 accepts a cached answer. */
export const latestSelf = (maxAge = 0) => latestRelease(REPO, 10000, maxAge);
