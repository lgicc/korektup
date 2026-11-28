/**
 * Called by backup.sh before forget. If another machine (machine tag m-<hash>) recently backed up
 * under this host name, forget would delete its snapshots too: exit 2 skips retention. Otherwise 0,
 * also when unsure: the guard must never stop the backup.
 */
import { TAG } from "../constants.ts";
import { cfg, hostTag, machineTag, resticEnv, resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { readSafe } from "../lib/fsutil.ts";
import { run } from "../system/process.ts";

export const GUARD_WINDOW = 7 * 86400;

/** Snapshots without a machine tag (older korektup versions) never count. */
export function foreignActivity(json: string, own: string, since: number, now = Math.floor(Date.now() / 1000)): { tag: string; time: number } | null {
  let arr: unknown;
  try { arr = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  let best: { tag: string; time: number } | null = null;
  for (const x of arr as Record<string, unknown>[]) {
    const tags = Array.isArray(x.tags) ? (x.tags as unknown[]).filter((v): v is string => typeof v === "string") : [];
    if (!tags.includes(TAG)) continue;
    const tag = tags.find((v) => /^m-[0-9a-f]{6,64}$/.test(v));
    const ms = Date.parse(String(x.time ?? ""));
    if (!tag || tag === own || !Number.isFinite(ms)) continue;
    const time = Math.floor(ms / 1000);
    if (time <= since || time < now - GUARD_WINDOW) continue;
    if (!best || time > best.time) best = { tag, time };
  }
  return best;
}

export async function guardCommand(): Promise<number> {
  const bin = resticPath();
  if (!bin) return 0;
  // backup.sh lists this host's snapshots once after the backup and shares the file
  const file = process.env.KOREKTUP_SNAPSHOTS_FILE;
  let json = file ? readSafe(file) : "";
  if (!json) {
    const r = await run(bin, ["snapshots", "--json", "--no-lock", "--host", hostTag(), "--tag", TAG], { env: resticEnv(), timeout: 120000 });
    if (r.code !== 0) return 0;
    json = r.out;
  }
  const hit = foreignActivity(json, machineTag(), cfg.hostTagSince ?? 0);
  if (!hit) return 0;
  const when = new Date(hit.time * 1000).toISOString().slice(0, 16).replace("T", " ");
  console.log(t("guard.conflict", { host: hostTag(), when }));
  return 2;
}
