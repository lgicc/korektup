/**
 * `korektup --retention-guard` – called by backup.sh before forget/prune (not for people).
 *
 * restic's retention thins out all snapshots of one host name together. If two servers back up
 * under the same name – a new server continued the old one's backups (recovery) while the old one
 * still runs, or two servers share a hostname – forget would treat both as one history and delete
 * one server's backups. Every snapshot therefore carries a machine tag (m-<hash of machine-id>);
 * if another machine has recently backed up under this server's name, retention is skipped.
 *
 * Exit code 2 + a message on stdout: skip retention. 0: go ahead (also when it cannot tell –
 * the guard must never stop the backup itself).
 */
import { TAG } from "../constants.ts";
import { cfg, hostTag, machineTag, resticEnv, resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { run } from "../system/process.ts";

/** Activity of another machine only counts if it is this recent (an old server that ran once more and is gone for good no longer blocks retention). */
export const GUARD_WINDOW = 7 * 86400;

/**
 * The newest snapshot of another machine under this host name, made after `since` and within the
 * window – or null. Snapshots without a machine tag (made by older korektup versions) never count.
 */
export function foreignActivity(json: string, own: string, since: number, now = Math.floor(Date.now() / 1000)): { tag: string; time: number } | null {
  let arr: unknown;
  try { arr = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  let best: { tag: string; time: number } | null = null;
  for (const x of arr as Record<string, unknown>[]) {
    const tags = Array.isArray(x.tags) ? (x.tags as unknown[]).filter((v): v is string => typeof v === "string") : [];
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
  const r = await run(bin, ["snapshots", "--json", "--no-lock", "--host", hostTag(), "--tag", TAG], { env: resticEnv(), timeout: 120000 });
  if (r.code !== 0) return 0;
  const hit = foreignActivity(r.out, machineTag(), cfg.hostTagSince ?? 0);
  if (!hit) return 0;
  const when = new Date(hit.time * 1000).toISOString().slice(0, 16).replace("T", " ");
  console.log(t("guard.conflict", { host: hostTag(), when }));
  return 2;
}
