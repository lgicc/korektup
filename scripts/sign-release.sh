#!/usr/bin/env bash
# Signs a draft release created by the release workflow and publishes it.
#
#   scripts/sign-release.sh v2.1.0 [path/to/release-signing.key]
#
# Downloads SHA256SUMS of the draft, checks the binaries against it, signs it with the offline
# Ed25519 key (default: $KOREKTUP_SIGNING_KEY or ~/.config/korektup/release-signing.key),
# verifies the signature against the public key in src/keys.ts, uploads SHA256SUMS.sig and
# publishes the release. Needs: gh (logged in), openssl, sha256sum.
set -euo pipefail

TAG="${1:?usage: scripts/sign-release.sh vX.Y.Z [key file]}"
KEY="${2:-${KOREKTUP_SIGNING_KEY:-$HOME/.config/korektup/release-signing.key}}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "tag must look like v1.2.3" >&2; exit 1; }
[ -r "$KEY" ] || { echo "signing key not found: $KEY" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"

gh release download "$TAG" --repo lgicc/korektup --pattern SHA256SUMS --pattern 'korektup-linux-*' --pattern install.sh
sha256sum -c SHA256SUMS
echo "binaries match SHA256SUMS"

openssl pkeyutl -sign -inkey "$KEY" -rawin -in SHA256SUMS -out sig.bin
base64 -w0 sig.bin > SHA256SUMS.sig

# Must verify with the key that is built into korektup – otherwise no server would accept it.
sed -n '/BEGIN PUBLIC KEY/,/END PUBLIC KEY/p' "$ROOT/src/keys.ts" | sed 's/^.*\(-----BEGIN\)/\1/; s/\(-----END PUBLIC KEY-----\).*/\1/' > pub.pem
openssl pkeyutl -verify -pubin -inkey pub.pem -rawin -in SHA256SUMS -sigfile sig.bin \
  || { echo "signature does not match the public key in src/keys.ts – wrong key?" >&2; exit 1; }

gh release upload "$TAG" SHA256SUMS.sig --repo lgicc/korektup --clobber
gh release edit "$TAG" --repo lgicc/korektup --draft=false --latest
echo "✔ $TAG signed and published"
