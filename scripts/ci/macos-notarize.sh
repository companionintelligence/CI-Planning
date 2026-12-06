#!/usr/bin/env bash
# Sends a signed .app or .dmg to Apple's notary service, waits for the verdict, staples the ticket
# and asks Gatekeeper about the result (macOS).
#
#   scripts/ci/macos-notarize.sh <App.app|image.dmg>
#
# Reads APPLE_ID, APPLE_PASSWORD (an app-specific password) and APPLE_TEAM_ID, and removes them from
# the environment.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -eq 1 ] || die "usage: macos-notarize.sh <App.app|image.dmg>"
item="$1"
[ -e "$item" ] || die "Nothing to notarize at $item"
for variable in APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
  [ -n "${!variable:-}" ] || die "$variable is empty"
done
# shellcheck disable=SC2153 # set by the caller
apple_id="$APPLE_ID"
app_password="$APPLE_PASSWORD"
team_id="$APPLE_TEAM_ID"
unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT

case "$item" in
  *.app)
    upload="$work/submission.zip"
    ditto -c -k --keepParent "$item" "$upload"
    ;;
  *.dmg) upload="$item" ;;
  *) die "Only a .app or .dmg can be notarized here: $item" ;;
esac

notary() {
  xcrun notarytool "$@" --apple-id "$apple_id" --password "$app_password" --team-id "$team_id"
}

notary submit "$upload" --wait --output-format json >"$work/result.json" || true
status="$(plutil -extract status raw -o - "$work/result.json" 2>/dev/null || true)"
submission="$(plutil -extract id raw -o - "$work/result.json" 2>/dev/null || true)"
if [ "$status" != Accepted ]; then
  cat "$work/result.json" || true
  if [ -n "$submission" ]; then
    notary log "$submission" || true
  fi
  die "Notarization did not succeed (status: ${status:-none})"
fi
xcrun stapler staple "$item"
xcrun stapler validate "$item"
case "$item" in
  *.app) spctl --assess --type execute "$item" ;;
  *.dmg) spctl --assess --type open --context context:primary-signature "$item" ;;
esac
echo "Notarized and stapled $(basename "$item")"
