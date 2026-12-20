#!/bin/sh
# Makes the key the app is signed with, and stores it as two secrets on your GitHub repo for the Release workflow.
#   tools/make-key.sh [owner/repo]
# Needs keytool (comes with any Java) and the GitHub CLI (gh), logged in. Android only installs an update over an app
# signed with the same key, so keep the two files it makes (the key and its password) somewhere safe: if they're lost,
# phones have to reinstall the app once. MAPS_KEY_FILE picks where the key goes (default ~/maps-release.jks).
set -eu
REPO=${1:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}
OUT=${MAPS_KEY_FILE:-$HOME/maps-release.jks}
command -v keytool >/dev/null || { echo "keytool not found: install a Java JDK (17 or newer)" >&2; exit 1; }
command -v gh >/dev/null || { echo "gh not found: see https://cli.github.com" >&2; exit 1; }
if [ -e "$OUT" ]; then echo "$OUT is already there: using it (delete it first for a new key)"; PASS=$(cat "$OUT.pass")
else
  PASS=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)
  keytool -genkeypair -keystore "$OUT" -storetype PKCS12 -storepass "$PASS" -keypass "$PASS" -alias maps \
    -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=maps" >/dev/null
  (umask 077; printf '%s\n' "$PASS" > "$OUT.pass")
  echo "made $OUT, and its password in $OUT.pass"
fi
base64 < "$OUT" | tr -d '\n' | gh secret set MAPS_KEYSTORE_B64 --repo "$REPO"
printf '%s' "$PASS" | gh secret set MAPS_STORE_PASS --repo "$REPO"
echo "stored MAPS_KEYSTORE_B64 and MAPS_STORE_PASS on $REPO"
echo "keep both files safe, away from the repo (a password manager is a good place for them)"
