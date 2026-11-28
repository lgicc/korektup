/**
 * Called by backup.sh before prune (forget_images). An image snapshot stays as long as a backup of this
 * server lists the image in its images.tsv. Exit 1 when unsure: then nothing is forgotten.
 */
import { writeFileSync } from "node:fs";
import { P, TAG } from "../constants.ts";
import { hostTag, resticEnv, resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { readSafe } from "../lib/fsutil.ts";
import { orphanImageSnaps, parseImages, parseImageSnaps } from "../services/images.ts";
import { lastLines } from "../lib/text.ts";
import { run } from "../system/process.ts";

/** Snapshots never change, so the image ids a listing names are read from the repository only once. */
function readCache(): Record<string, string[]> {
  try {
    const o = JSON.parse(readSafe(P.imagesUsed)) as unknown;
    if (!o || typeof o !== "object" || Array.isArray(o)) return {};
    return Object.fromEntries(Object.entries(o as Record<string, unknown>)
      .filter((e): e is [string, string[]] => /^[0-9a-f]{64}$/.test(e[0]) && Array.isArray(e[1]) && e[1].every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h))));
  } catch { return {}; }
}

export function listingSnaps(json: string): string[] {
  let arr: unknown;
  try { arr = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  return (arr as Record<string, unknown>[])
    .filter((x) => Array.isArray(x.tags) && x.tags.includes(TAG) && Array.isArray(x.paths) && x.paths.includes(P.images))
    .flatMap((x) => (typeof x.id === "string" && /^[0-9a-f]{64}$/.test(x.id) ? [x.id] : []));
}

export async function forgetImagesCommand(): Promise<number> {
  const bin = resticPath();
  if (!bin) return 0;
  const env = resticEnv();
  const r = await run(bin, ["snapshots", "--json", "--no-lock", "--host", hostTag()], { env, timeout: 120000 });
  if (r.code !== 0) { console.log(lastLines(r.err, 1)); return 1; }
  const images = parseImageSnaps(r.out);
  const listings = listingSnaps(r.out);
  if (!images.length || !listings.length) return 0;
  const cache = readCache();
  const fresh: Record<string, string[]> = {};
  for (const id of listings) {
    if (!cache[id]) {
      const d = await run(bin, ["dump", "--no-lock", id, P.images], { env, timeout: 120000 });
      if (d.code !== 0) { console.log(lastLines(d.err, 1)); return 1; }
      cache[id] = [...new Set(parseImages(d.out).map((rec) => rec.id.slice(7)))];
    }
    fresh[id] = cache[id];
  }
  try { writeFileSync(P.imagesUsed, JSON.stringify(fresh), { mode: 0o600 }); } catch { /* only a cache */ }
  const used = new Set(Object.values(fresh).flat());
  const drop = orphanImageSnaps(images, used);
  if (!drop.length) return 0;
  const f = await run(bin, ["forget", ...drop.map((s) => s.id)], { env, timeout: 600000 });
  if (f.code !== 0) { console.log(lastLines(f.err, 1)); return 1; }
  console.log(t("forgetImages.done", { n: drop.length }));
  return 0;
}
