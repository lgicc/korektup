// npm run generate:release-key [private key path]
// Writes a new Ed25519 key (default: release-signing.key in the repo root, gitignored) and puts
// its public half into src/keys.ts and install.sh. Sign the NEXT release with the OLD key:
// servers only know the new public key after they have updated once.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const keyPath = process.argv[2] ?? join(root, "release-signing.key");
if (existsSync(keyPath)) {
  console.error(`✘ ${keyPath} already exists, not overwritten`);
  process.exit(1);
}

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pub = publicKey.export({ type: "spki", format: "pem" }).toString().trim();

for (const [file, re, repl] of [
  ["src/keys.ts", /export const RELEASE_PUBKEY = `[^`]*`;/, `export const RELEASE_PUBKEY = \`${pub}\n\`;`],
  ["install.sh", /RELEASE_PUBKEY='[^']*'/, `RELEASE_PUBKEY='${pub}'`],
] as const) {
  const path = join(root, file);
  const src = readFileSync(path, "utf8");
  if (!re.test(src)) throw new Error(`RELEASE_PUBKEY not found in ${file}`);
  writeFileSync(path, src.replace(re, () => repl));
}

writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
console.log(`✔ private key: ${keyPath} (keep it safe, never commit it)`);
console.log("✔ public key written to src/keys.ts and install.sh");
