#!/usr/bin/env bash
# Signs a macOS .app with the identity in $SIGNING_IDENTITY, with the hardened runtime and a secure
# timestamp, as notarization requires (macOS). Nested code is signed first.
#
#   scripts/ci/macos-sign-app.sh <App.app>
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -eq 1 ] || die "usage: macos-sign-app.sh <App.app>"
app="$1"
[ -f "$app/Contents/Info.plist" ] || die "Not an app bundle: $app"
[ -n "${SIGNING_IDENTITY:-}" ] || die "SIGNING_IDENTITY is empty"
main="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"

sign() {
  codesign --force --options runtime --timestamp --sign "$SIGNING_IDENTITY" "$1"
}

# Deepest first, so that every bundle seals code that is already signed.
find "$app/Contents" -depth \( -name '*.dylib' -o -name '*.framework' -o -name '*.xpc' -o -name '*.appex' -o -name '*.app' \) -print0 |
  while IFS= read -r -d '' item; do
    sign "$item"
  done
find "$app/Contents/MacOS" -type f -perm -u+x ! -name "$main" -print0 |
  while IFS= read -r -d '' item; do
    sign "$item"
  done
sign "$app"
codesign --verify --deep --strict "$app"
echo "Signed $(basename "$app")"
