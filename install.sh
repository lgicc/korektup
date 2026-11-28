#!/usr/bin/env bash
# korektup – installer
#
#   curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash
#
# Downloads the matching binary of the latest release, checks the release signature (SHA256SUMS.sig,
# Ed25519, the same key korektup itself uses for updates), verifies the binary against SHA256SUMS
# and starts the interactive setup. If korektup is already installed, "korektup upgrade" runs instead.
#
# Options (environment variables):
#   KOREKTUP_VERSION=2.0.0   a specific version instead of the latest
#   KOREKTUP_NO_START=1      only download & install/update, do not open the setup
#
# Note: this script itself comes from GitHub. The signature check protects against a tampered
# binary or checksum file; whoever can change this script could also remove the check. To be sure,
# compare this file with the one in the repository before running it.
set -euo pipefail

REPO="lgicc/korektup"
INSTALLED="/opt/korektup/korektup"
# Release signing key – must match RELEASE_PUBKEY in src/keys.ts (checked by the tests,
# updated by scripts/new-release-key.sh).
RELEASE_PUBKEY='-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAvK3HTZUSIuMPewG6itECu8Tp8s3srWZhTKryXEkFaQY=
-----END PUBLIC KEY-----'

say()  { printf '  %s\n' "$*"; }
die()  { printf '  \033[31m✘\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Linux" ] || die "Linux servers only."
[ "$(id -u)" -eq 0 ] || die "Please run as root (… | sudo bash)."
command -v curl >/dev/null || die "curl is missing (apt install curl)."
command -v sha256sum >/dev/null || die "sha256sum is missing (package coreutils)."
command -v base64 >/dev/null || die "base64 is missing (package coreutils)."
command -v openssl >/dev/null || die "openssl is missing – it checks the release signature (apt install openssl)."

case "$(uname -m)" in
  x86_64|amd64)  ASSET="korektup-linux-x64" ;;
  aarch64|arm64) ASSET="korektup-linux-arm64" ;;
  *) die "Architecture $(uname -m) is not supported (x86_64 and arm64 only)." ;;
esac

if [ -n "${KOREKTUP_VERSION:-}" ]; then
  [[ "$KOREKTUP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "KOREKTUP_VERSION must look like 1.2.3."
  BASE="https://github.com/$REPO/releases/download/v$KOREKTUP_VERSION"
else
  BASE="https://github.com/$REPO/releases/latest/download"
fi

# Already installed → the self-update takes over (checks version and checksum, updates backup.sh/cron).
if [ -x "$INSTALLED" ] && [ -z "${KOREKTUP_VERSION:-}" ] && "$INSTALLED" --help 2>/dev/null | grep -q upgrade; then
  say "korektup is already installed – running upgrade."
  "$INSTALLED" upgrade
  [ -n "${KOREKTUP_NO_START:-}" ] && exit 0
  [ -e /dev/tty ] || exit 0
  exec "$INSTALLED" </dev/tty >/dev/tty 2>&1
fi

# mktemp -d creates the directory with 0700 for root – nobody else can swap the file.
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

say "Downloading $ASSET …"
curl -fsSL --proto '=https' --tlsv1.2 -o "$TMP/$ASSET" "$BASE/$ASSET"
curl -fsSL --proto '=https' --tlsv1.2 -o "$TMP/SHA256SUMS" "$BASE/SHA256SUMS"
curl -fsSL --proto '=https' --tlsv1.2 -o "$TMP/SHA256SUMS.sig" "$BASE/SHA256SUMS.sig" \
  || die "The release has no signature (SHA256SUMS.sig) – aborted, nothing was installed."

# The checksums are only trusted once their signature is valid.
printf '%s\n' "$RELEASE_PUBKEY" >"$TMP/release.pem"
base64 -d "$TMP/SHA256SUMS.sig" >"$TMP/sig.bin" 2>/dev/null || die "The release signature is unreadable – aborted, nothing was installed."
if ! openssl pkeyutl -verify -pubin -inkey "$TMP/release.pem" -rawin -in "$TMP/SHA256SUMS" -sigfile "$TMP/sig.bin" >/dev/null 2>&1; then
  if ! openssl pkeyutl -help 2>&1 | grep -q -- '-rawin'; then
    die "openssl $(openssl version 2>/dev/null | cut -d' ' -f2) is too old to check the signature (needs OpenSSL 3) – aborted, nothing was installed."
  fi
  die "The release signature is NOT valid – aborted, nothing was installed. Please report this: https://github.com/$REPO/security"
fi
say "✔ Signature ok"

( cd "$TMP" && grep -E "^[0-9a-f]{64}  \*?$ASSET\$" SHA256SUMS | sha256sum -c --status - ) \
  || die "SHA256 checksum does not match – aborted, nothing was installed."
say "✔ SHA256 ok"
chmod 700 "$TMP/$ASSET"

if [ -n "${KOREKTUP_NO_START:-}" ]; then
  mkdir -p -m 700 /opt/korektup
  install -o root -g root -m 0700 "$TMP/$ASSET" "$INSTALLED"
  say "✔ installed to $INSTALLED – start the setup with: $INSTALLED"
  exit 0
fi

# The setup is a full-screen TUI and needs the keyboard – with "curl | bash" stdin is the pipe.
[ -e /dev/tty ] || die "No terminal found. Please run it interactively via SSH."
say "Starting setup – on first start the program installs itself to /opt/korektup."
# Not via exec: the trap cleans up the download afterwards.
"$TMP/$ASSET" </dev/tty >/dev/tty 2>&1
