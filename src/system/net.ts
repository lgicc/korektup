/** Network helpers: TCP reachability, GitHub releases, verified downloads. */
import { createHash, verify } from "node:crypto";
import net from "node:net";
import { existsSync, writeFileSync } from "node:fs";
import { DEV, P, UA } from "../constants.ts";
import { readSafe } from "../lib/fsutil.ts";
import { RELEASE_PUBKEY } from "../keys.ts";
import { t } from "../i18n/index.ts";
import { isPlainVersion, sumFor } from "../lib/version.ts";

export function tcpReachable(host: string, port: number, ms = 5000): Promise<boolean> {
  return new Promise((res) => {
    const s = net.connect({ host, port });
    const timer = setTimeout(() => { s.destroy(); res(false); }, ms);
    s.once("connect", () => { clearTimeout(timer); s.end(); res(true); });
    s.once("error", () => { clearTimeout(timer); res(false); });
  });
}

const latestCache = new Map<string, string | null>();

/** Lookups older than this are refreshed when a cached answer is acceptable (--status, checks). */
export const LATEST_MAX_AGE = 12 * 3600;

type DiskCache = Record<string, { v: string; at: number }>;
const readDiskCache = (): DiskCache => { try { return JSON.parse(readSafe(P.latestCache) || "{}") as DiskCache; } catch { return {}; } };

function writeDiskCache(repo: string, v: string) {
  if (DEV || process.platform !== "linux" || process.getuid?.() !== 0 || !existsSync(P.installDir)) return;
  try {
    const all = readDiskCache();
    all[repo] = { v, at: Math.floor(Date.now() / 1000) };
    writeFileSync(P.latestCache, JSON.stringify(all) + "\n", { mode: 0o600 });
  } catch { /* only a cache */ }
}

/**
 * Latest release version (without "v") of a GitHub repo; null on error. Cached per process, and
 * with `maxAge` (seconds) also on disk – so `korektup --status` in a monitoring loop does not run
 * into GitHub's rate limit. Updates themselves always ask GitHub (maxAge 0).
 */
export async function latestRelease(repo: string, timeout = 8000, maxAge = 0): Promise<string | null> {
  if (latestCache.has(repo)) return latestCache.get(repo)!;
  if (maxAge > 0) {
    const hit = readDiskCache()[repo];
    if (hit && isPlainVersion(String(hit.v)) && Date.now() / 1000 - hit.at < maxAge) return hit.v;
  }
  let v: string | null = null;
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: UA, signal: AbortSignal.timeout(timeout) });
    if (!r.ok) throw new Error(String(r.status));
    const tag = String(((await r.json()) as { tag_name?: unknown }).tag_name ?? "").replace(/^v/, "");
    v = isPlainVersion(tag) ? tag : null;
  } catch { v = null; }
  latestCache.set(repo, v);
  if (v) writeDiskCache(repo, v);
  return v;
}

export interface ReleaseInfo { version: string; date?: string }

/** Published releases of a repo (newest first, no drafts/pre-releases); null on error. */
export async function listReleases(repo: string, timeout = 10000): Promise<ReleaseInfo[] | null> {
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, { headers: UA, signal: AbortSignal.timeout(timeout) });
    if (!r.ok) return null;
    const arr = (await r.json()) as { tag_name?: unknown; draft?: unknown; prerelease?: unknown; published_at?: unknown }[];
    if (!Array.isArray(arr)) return null;
    const out: ReleaseInfo[] = [];
    for (const x of arr) {
      const v = String(x.tag_name ?? "").replace(/^v/, "");
      if (x.draft || x.prerelease || !isPlainVersion(v)) continue;
      out.push({ version: v, date: typeof x.published_at === "string" ? x.published_at.slice(0, 10) : undefined });
    }
    return out;
  } catch { return null; }
}

export class DownloadError extends Error {}

/** Checks the SHA256SUMS of a release before any checksum in it is trusted. Throws DownloadError. */
export type SumsVerifier = (sums: Buffer, base: string) => Promise<void>;

/**
 * Downloads `base/file` and verifies it against `base/SHA256SUMS` of the same release. The
 * checksums alone only protect against corrupted downloads – `verifySums` additionally checks
 * their signature, which protects against a tampered release.
 */
export async function downloadVerified(base: string, file: string, timeout = 300000, verifySums?: SumsVerifier): Promise<Buffer> {
  const sumsRes = await fetch(`${base}/SHA256SUMS`, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!sumsRes.ok) throw new DownloadError(t("system.download.noSums", { status: sumsRes.status }));
  const sums = Buffer.from(await sumsRes.arrayBuffer());
  if (verifySums) await verifySums(sums, base);
  const res = await fetch(`${base}/${file}`, { headers: UA, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new DownloadError(t("system.download.failed", { status: res.status }));
  const buf = Buffer.from(await res.arrayBuffer());
  const expected = sumFor(sums.toString("utf8"), file);
  const actual = createHash("sha256").update(buf).digest("hex");
  if (!expected || expected !== actual) throw new DownloadError(t("system.download.badSum"));
  return buf;
}

/** true if `sig` (base64) is a valid Ed25519 signature of `data` by `pubkey` (PEM). */
export function validSignature(data: Buffer, sigB64: string, pubkey = RELEASE_PUBKEY): boolean {
  try {
    const sig = Buffer.from(sigB64.trim(), "base64");
    return sig.length === 64 && verify(null, data, pubkey, sig);
  } catch { return false; }
}

/** korektup releases: SHA256SUMS.sig must be signed with the release key built into this binary. */
export const verifyReleaseSignature: SumsVerifier = async (sums, base) => {
  const r = await fetch(`${base}/SHA256SUMS.sig`, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new DownloadError(t("system.download.noSig", { status: r.status }));
  if (!validSignature(sums, await r.text())) throw new DownloadError(t("system.download.badSig"));
};
