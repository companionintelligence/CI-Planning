#!/usr/bin/env bash
# Installs the Apple Distribution certificate into a temporary keychain and the App Store
# provisioning profile where Xcode looks for it (macOS). Names from both are masked before anything
# can print them.
#
# Reads CERT_B64, CERT_PASSWORD and PROFILE_B64, and removes them from the environment. Writes
# PROFILE_UUID to $GITHUB_ENV. The keychain is $RUNNER_TEMP/planning-signing.keychain-db.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

for variable in CERT_B64 CERT_PASSWORD PROFILE_B64; do
  [ -n "${!variable:-}" ] || die "$variable is empty"
done
umask 077
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT
keychain="${RUNNER_TEMP:?RUNNER_TEMP is not set}/planning-signing.keychain-db"
printf '%s' "$CERT_B64" | base64 --decode >"$work/distribution.p12"
printf '%s' "$PROFILE_B64" | base64 --decode >"$work/profile.mobileprovision"
certificate_password="$CERT_PASSWORD"
unset CERT_B64 CERT_PASSWORD PROFILE_B64

security cms -D -i "$work/profile.mobileprovision" >"$work/profile.plist"
for key in Name TeamName TeamIdentifier.0; do
  mask "$(plutil -extract "$key" raw -o - "$work/profile.plist" 2>/dev/null || true)"
done
uuid="$(plutil -extract UUID raw -o - "$work/profile.plist")"

keychain_password="$(uuidgen)"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$work/distribution.p12" -k "$keychain" -P "$certificate_password" \
  -T /usr/bin/codesign -T /usr/bin/security >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" login.keychain-db
mask_identities "$keychain"

for directory in "$HOME/Library/MobileDevice/Provisioning Profiles" \
  "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"; do
  mkdir -p "$directory"
  cp "$work/profile.mobileprovision" "$directory/planning.mobileprovision"
done
echo "PROFILE_UUID=$uuid" >>"${GITHUB_ENV:?GITHUB_ENV is not set}"
echo "Signing certificate and provisioning profile installed."
