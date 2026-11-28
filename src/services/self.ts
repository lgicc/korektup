import { COMPILED, P, REPO } from "../constants.ts";
import { sha } from "../lib/fsutil.ts";
import { copyAct, secureDir } from "../system/fs.ts";
import { latestRelease } from "../system/net.ts";

export const selfPath = () => process.execPath;

export const selfSha = () => sha(process.execPath);

export async function installSelf() {
  await secureDir(P.installDir);
  await copyAct(process.execPath, P.installExe, 0o700);
}

export const installable = () => COMPILED;

export const latestSelf = (maxAge = 0) => latestRelease(REPO, 10000, maxAge);
