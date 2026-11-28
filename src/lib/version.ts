/** Version comparison and release-asset helpers. */

/** Compares two x.y.z versions: < 0, 0 or > 0. */
export function cmpVer(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * May the automatic update install `latest` over `current`?
 * "minor" stays within the same major version (a new major version may need manual steps).
 */
export function autoUpdateAllowed(mode: "off" | "minor" | "all", current: string, latest: string): boolean {
  if (mode === "off" || cmpVer(latest, current) <= 0) return false;
  return mode === "all" || latest.split(".")[0] === current.split(".")[0];
}

/** Strict x.y.z check – versions end up in URLs and file names. */
export const isPlainVersion = (v: string) => /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v);

/** Checksum of `file` from a SHA256SUMS file (`<hex>  <name>` or `<hex> *<name>`). */
export function sumFor(sums: string, file: string): string | null {
  for (const line of sums.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m && m[2] === file) return m[1]!.toLowerCase();
  }
  return null;
}

/** File name of the release binary for a Node architecture (null = unsupported). */
export const releaseAsset = (arch: string): string | null =>
  ({ x64: "korektup-linux-x64", arm64: "korektup-linux-arm64" } as Record<string, string>)[arch] ?? null;
