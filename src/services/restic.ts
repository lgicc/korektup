/** restic: version detection, repository status, verified installation and updates. */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { DEV, P, TAG, UA } from "../constants.ts";
import { cfg, repoUrl, resticEnv, resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { RESTIC_GPG_FPR, RESTIC_GPG_KEY } from "../keys.ts";
import { fmtBytes, sleep } from "../lib/format.ts";
import { which } from "../lib/fsutil.ts";
import { lastLines } from "../lib/text.ts";
import { cmpVer } from "../lib/version.ts";
import { makeTmpDir } from "../system/fs.ts";
import { DownloadError, downloadVerified, latestRelease, type SumsVerifier } from "../system/net.ts";
import { act, must, run } from "../system/process.ts";
import { log, StepError } from "../ui/page.ts";
/** Subset of a step status – structurally compatible with steps/types.ts Status. */
export interface RepoStatus {
  state: "done" | "ready" | "error"; note?: string;
  /** the stored password does not open the repository */
  wrongPassword?: boolean;
}

/** Newest restic release, null on error. `maxAge` > 0 accepts a cached answer (checks, status). */
export const latestRestic = (maxAge = 0) => latestRelease("restic/restic", 6000, maxAge);

export async function resticVersion(bin: string): Promise<string | null> {
  const r = await run(bin, ["version"], { timeout: 10000 });
  return /restic (\d+\.\d+\.\d+)/.exec(r.out)?.[1] ?? null;
}

/** A server whose korektup backups are in the repository. */
export interface SnapshotHost { name: string; count: number; lastTime?: number }

/** Snapshot statistics from the last successful repository check. */
export const repo: { info: { count: number; lastTime?: number; lastId?: string; hosts: SnapshotHost[] } | null } = { info: null };

/** korektup's snapshots per host (from `restic snapshots --json`), newest backup first. */
export function snapshotHosts(arr: { hostname?: unknown; tags?: unknown; time?: unknown }[]): SnapshotHost[] {
  const m = new Map<string, SnapshotHost>();
  for (const s of arr) {
    if (typeof s.hostname !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(s.hostname)) continue;
    if (!Array.isArray(s.tags) || !s.tags.includes(TAG)) continue;
    const h = m.get(s.hostname) ?? { name: s.hostname, count: 0 };
    h.count++;
    const time = typeof s.time === "string" ? Math.floor(Date.parse(s.time) / 1000) : NaN;
    if (Number.isFinite(time) && time > (h.lastTime ?? 0)) h.lastTime = time;
    m.set(s.hostname, h);
  }
  return [...m.values()].sort((a, b) => (b.lastTime ?? 0) - (a.lastTime ?? 0));
}

/** Opens the repository read-only. `passFile` checks another password than the stored one. */
export async function repoCheck(passFile: string = P.passFile): Promise<RepoStatus> {
  repo.info = null;
  const bin = resticPath();
  if (!bin || !cfg.repoPath || !existsSync(passFile)) return { state: "ready", note: t("services.restic.notInitialized") };
  // --no-lock: read-only query without a lock file in the repository; in DEV mode also without local cache.
  const r = await run(bin, ["snapshots", "--json", "--no-lock", ...(DEV ? ["--no-cache"] : [])], { env: { ...resticEnv(), RESTIC_PASSWORD_FILE: passFile }, timeout: 60000 });
  if (r.code === 0) {
    try {
      const arr = JSON.parse(r.out) as { time?: string; short_id?: string; hostname?: string; tags?: string[] }[];
      const last = arr[arr.length - 1];
      const time = last?.time ? Date.parse(last.time) : NaN;
      repo.info = { count: arr.length, lastTime: Number.isFinite(time) ? Math.floor(time / 1000) : undefined, lastId: last?.short_id, hosts: snapshotHosts(arr) };
    } catch { repo.info = { count: 0, hosts: [] }; }
    return { state: "done", note: repoUrl() };
  }
  const e = r.err.toLowerCase();
  // Exit codes per restic docs: 10 = repository does not exist (≥ 0.17.0), 12 = wrong password (≥ 0.17.1).
  if (r.code === 12 || e.includes("wrong password")) return { state: "error", note: t("services.restic.wrongPassword"), wrongPassword: true };
  if (r.code === 10 || e.includes("does not exist") || e.includes("is there a repository")) return { state: "ready", note: t("services.restic.notInitialized") };
  return { state: "error", note: lastLines(r.err, 1) || t("services.restic.exitCode", { code: r.code }) };
}

// ── Installing / updating restic (setup step, `korektup upgrade`, nightly auto-update) ──────────

const ARCH: Record<string, string> = { x64: "amd64", arm64: "arm64", arm: "arm", ia32: "386" };

/**
 * true if gpg's status output (`--status-fd 1`) contains a valid signature whose primary key is
 * `fpr`. The VALIDSIG line ends with the fingerprint of the primary key.
 */
export function gpgValid(status: string, fpr: string): boolean {
  return status.split("\n").some((l) => {
    const f = l.trim().split(/\s+/);
    return f[0] === "[GNUPG:]" && f[1] === "VALIDSIG" && f[f.length - 1]?.toUpperCase() === fpr;
  });
}

/**
 * restic signs the SHA256SUMS of every release with its GPG key (SHA256SUMS.asc). The key is built
 * into korektup, so the check needs no keyserver – only gpgv (part of every Debian/Ubuntu,
 * since apt uses it) or gpg.
 */
export const verifyResticSignature: SumsVerifier = async (sums, base) => {
  if (DEV) return;
  const r = await fetch(`${base}/SHA256SUMS.asc`, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new DownloadError(t("services.restic.noSig", { status: r.status }));
  const asc = Buffer.from(await r.arrayBuffer());
  const gpgv = which("gpgv");
  const gpg = which("gpg");
  if (!gpgv && !gpg) throw new DownloadError(t("services.restic.noGpg"));
  const dir = await makeTmpDir();
  try {
    const keyring = `${dir}/restic.gpg`;
    writeFileSync(keyring, Buffer.from(RESTIC_GPG_KEY, "base64"), { mode: 0o600, flag: "wx" });
    writeFileSync(`${dir}/SHA256SUMS`, sums, { mode: 0o600, flag: "wx" });
    writeFileSync(`${dir}/SHA256SUMS.asc`, asc, { mode: 0o600, flag: "wx" });
    const args = gpgv
      ? ["--status-fd", "1", "--keyring", keyring, `${dir}/SHA256SUMS.asc`, `${dir}/SHA256SUMS`]
      : ["--homedir", dir, "--batch", "--no-default-keyring", "--keyring", keyring, "--status-fd", "1", "--verify", `${dir}/SHA256SUMS.asc`, `${dir}/SHA256SUMS`];
    const res = await run((gpgv ?? gpg)!, args, { timeout: 30000, env: { GNUPGHOME: dir } });
    if (res.code !== 0 || !gpgValid(res.out, RESTIC_GPG_FPR)) throw new DownloadError(t("services.restic.badSig"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * Downloads restic `version` (checksum + GPG signature verified) and installs it to
 * /usr/local/bin/restic. `say` gets short progress messages. Throws StepError/DownloadError.
 */
export async function installRestic(version: string, say: (m: string) => void = () => {}): Promise<void> {
  const arch = ARCH[process.arch];
  if (!arch) throw new StepError(t("steps.restic.unsupportedArch", { arch: process.arch }));
  if (!which("bunzip2")) {
    if (!which("apt-get") && !DEV) throw new StepError(t("steps.restic.noBunzip"), [t("steps.restic.noBunzipHint")]);
    say(t("steps.restic.installingBzip"));
    must(await act("apt-get", ["install", "-y", "bzip2"], { timeout: 300000, env: { DEBIAN_FRONTEND: "noninteractive" } }), "apt-get install bzip2");
  }
  const file = `restic_${version}_linux_${arch}.bz2`;
  const base = `https://github.com/restic/restic/releases/download/v${version}`;
  say(t("steps.restic.downloading", { file }));
  if (DEV) { log.dev(`GET ${base}/SHA256SUMS + SHA256SUMS.asc → ${t("steps.restic.devCompare")}`); log.dev(`GET ${base}/${file}`); await sleep(600); return; }
  // Temp dir inside the root-owned install dir – in /tmp another user could swap the file
  // between verification and installation.
  const dir = await makeTmpDir();
  const bz = `${dir}/${file}`;
  try {
    const buf = await downloadVerified(base, file, 180000, verifyResticSignature);
    say(t("steps.restic.downloaded", { size: fmtBytes(buf.length) }));
    writeFileSync(bz, buf, { mode: 0o600, flag: "wx" });
    say(t("steps.restic.installing", { file: P.resticBin }));
    must(await act("bunzip2", ["-f", bz]), "bunzip2");
    must(await act("install", ["-o", "root", "-g", "root", "-m", "0755", bz.replace(/\.bz2$/, ""), P.resticBin]), "install");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const v = await resticVersion(P.resticBin);
  if (!v) throw new StepError(t("steps.restic.cannotRun", { bin: P.resticBin }));
}

/**
 * Brings restic up to date if a newer release exists. Returns the versions if it updated,
 * null if nothing had to be done. Only touches the restic korektup manages (/usr/local/bin/restic
 * or none yet) – a restic from the package manager is left alone.
 */
export async function updateRestic(say: (m: string) => void = () => {}): Promise<{ from: string; to: string } | null> {
  const bin = resticPath();
  if (bin && bin !== P.resticBin) return null;
  const latest = await latestRestic();
  if (!latest) throw new StepError(t("steps.restic.noLatest"), [t("common.checkInternet")]);
  const cur = bin ? await resticVersion(bin) : null;
  if (cur && cmpVer(cur, latest) >= 0) return null;
  await installRestic(latest, say);
  return { from: cur ?? "–", to: latest };
}
