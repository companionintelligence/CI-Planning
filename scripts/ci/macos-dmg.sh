#!/usr/bin/env bash
# Builds a compressed disk image holding a signed app and a link to /Applications, and signs the
# image with $SIGNING_IDENTITY (macOS).
#
#   scripts/ci/macos-dmg.sh <App.app> <output.dmg>
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -eq 2 ] || die "usage: macos-dmg.sh <App.app> <output.dmg>"
app="$1"
image="$2"
[ -d "$app" ] || die "No app: $app"
[ -n "${SIGNING_IDENTITY:-}" ] || die "SIGNING_IDENTITY is empty"
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/image" "$(dirname "$image")"
ditto "$app" "$work/image/$(basename "$app")"
ln -s /Applications "$work/image/Applications"
hdiutil create -volname "$(basename "$app" .app)" -srcfolder "$work/image" -ov -format UDZO "$image"
codesign --force --timestamp --sign "$SIGNING_IDENTITY" "$image"
codesign --verify "$image"
