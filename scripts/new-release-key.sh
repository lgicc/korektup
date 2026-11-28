#!/usr/bin/env bash
# Creates a new Ed25519 release signing key and puts its public half into src/keys.ts and install.sh.
#
#   scripts/new-release-key.sh [path/for/the/private.key]
#
# Keep the private key offline (password manager / hardware-backed storage), never in the repo
# or in GitHub secrets. After changing the key, the NEXT release still has to be signed with the
# OLD key: installed servers only know the old public key until they have updated once.
set -euo pipefail

KEY="${1:-$HOME/.config/korektup/release-signing.key}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -e "$KEY" ] && { echo "$KEY already exists – not overwritten" >&2; exit 1; }
mkdir -p "$(dirname "$KEY")"
( umask 077 && openssl genpkey -algorithm ed25519 -out "$KEY" )
PUB="$(openssl pkey -in "$KEY" -pubout)"

python3 - "$ROOT/src/keys.ts" "$ROOT/install.sh" "$PUB" <<'PY'
import re, sys
keys, inst, pub = sys.argv[1], sys.argv[2], sys.argv[3].strip()
for path, pattern, repl in [
    (keys, r"export const RELEASE_PUBKEY = `[^`]*`;", "export const RELEASE_PUBKEY = `" + pub + "\n`;"),
    (inst, r"RELEASE_PUBKEY='[^']*'", "RELEASE_PUBKEY='" + pub + "'"),
]:
    s = open(path, encoding="utf8").read()
    s2 = re.sub(pattern, lambda m: repl, s, count=1)
    assert s2 != s or pub in s, "RELEASE_PUBKEY not found in " + path
    open(path, "w", encoding="utf8", newline="\n").write(s2)
PY
echo "✔ private key: $KEY (keep it safe and offline)"
echo "✔ public key written to src/keys.ts and install.sh"
