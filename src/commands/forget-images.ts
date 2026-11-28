/**
 * Called by backup.sh before prune (forget_images). An image snapshot stays as long as a backup of this
 * server lists the image in its images.tsv. Exit 1 when unsure: then nothing is forgotten.
 */
import { P, TAG } from "../constants.ts";
import { hostTag, resticEnv, resticPath } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { orphanImageSnaps, parseImages, parseImageSnaps } from "../services/images.ts";
import { lastLines } from "../lib/text.ts";
import { run } from "../system/process.ts";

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
  const used = new Set<string>();
  for (const id of listings) {
    const d = await run(bin, ["dump", "--no-lock", id, P.images], { env, timeout: 120000 });
    if (d.code !== 0) { console.log(lastLines(d.err, 1)); return 1; }
    for (const rec of parseImages(d.out)) used.add(rec.id.slice(7));
  }
  const drop = orphanImageSnaps(images, used);
  if (!drop.length) return 0;
  const f = await run(bin, ["forget", ...drop.map((s) => s.id)], { env, timeout: 600000 });
  if (f.code !== 0) { console.log(lastLines(f.err, 1)); return 1; }
  console.log(t("forgetImages.done", { n: drop.length }));
  return 0;
}
