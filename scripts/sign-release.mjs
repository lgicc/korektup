#!/usr/bin/env bun
// Signs the draft release from the release workflow with the offline key and publishes it.
//   bun scripts/sign-release.mjs v2.1.0 [key file]
// Called by scripts/release.mjs; run it alone to retry only the signing. Needs a logged-in gh.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = "lgicc/korektup";
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Key lookup: $KOREKTUP_SIGNING_KEY, then release-signing.key in the repo root (gitignored),
// then ~/.config/korektup/release-signing.key.
export const defaultKeyPath = () => {
  if (process.env.KOREKTUP_SIGNING_KEY) return process.env.KOREKTUP_SIGNING_KEY;
  const inRepo = join(ROOT, "release-signing.key");
  return existsSync(inRepo) ? inRepo : join(homedir(), ".config", "korektup", "release-signing.key");
};

const gh = (...args) => execFileSync("gh", args, { stdio: ["ignore", "inherit", "inherit"] });

export function signRelease(tag, keyPath = defaultKeyPath()) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("tag must look like v1.2.3");
  let privateKey;
  try {
    privateKey = createPrivateKey(readFileSync(keyPath));
  } catch (e) {
    throw new Error(`cannot read signing key ${keyPath}: ${e.message}`);
  }
  const pem = readFileSync(join(ROOT, "src", "keys.ts"), "utf8").match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/);
  if (!pem) throw new Error("no public key found in src/keys.ts");

  const tmp = mkdtempSync(join(tmpdir(), "korektup-sign-"));
  try {
    gh("release", "download", tag, "--repo", REPO, "--dir", tmp,
      "--pattern", "SHA256SUMS", "--pattern", "korektup-linux-*", "--pattern", "install.sh");

    const sums = readFileSync(join(tmp, "SHA256SUMS"));
    const lines = sums.toString("utf8").split("\n").filter(Boolean);
    if (!lines.length) throw new Error("SHA256SUMS is empty");
    for (const line of lines) {
      const m = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
      if (!m) throw new Error(`bad SHA256SUMS line: ${line}`);
      if (createHash("sha256").update(readFileSync(join(tmp, m[2]))).digest("hex") !== m[1]) {
        throw new Error(`${m[2]} does not match SHA256SUMS`);
      }
    }
    console.log(`✔ ${lines.length} files match SHA256SUMS`);

    // Raw Ed25519 signature, same format as `openssl pkeyutl -rawin`. It must verify against the
    // key built into korektup, otherwise no server accepts the release.
    const sig = sign(null, sums, privateKey);
    if (!verify(null, sums, createPublicKey(pem[0]), sig)) {
      throw new Error("signature does not match the public key in src/keys.ts. Wrong key?");
    }
    writeFileSync(join(tmp, "SHA256SUMS.sig"), sig.toString("base64"));
    console.log("✔ signed, signature matches src/keys.ts");

    gh("release", "upload", tag, join(tmp, "SHA256SUMS.sig"), "--repo", REPO, "--clobber");
    gh("release", "edit", tag, "--repo", REPO, "--draft=false", "--latest");
    console.log(`✔ ${tag} signed and published: https://github.com/${REPO}/releases/tag/${tag}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [tag, key] = process.argv.slice(2);
  try {
    if (!tag) throw new Error("usage: bun scripts/sign-release.mjs vX.Y.Z [key file]");
    signRelease(tag, key);
  } catch (e) {
    console.error(`✘ ${e.message}`);
    process.exit(1);
  }
}
