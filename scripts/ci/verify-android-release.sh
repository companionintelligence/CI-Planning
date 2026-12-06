#!/usr/bin/env bash
# Checks an Android release build before it is handed on: the web bundle is inside the APK and the
# app bundle, both target API 36 or newer, and both carry the version that was asked for.
#
#   scripts/ci/verify-android-release.sh <app.apk> <app.aab>
#
# The APK is read with aapt2. The app bundle, which is the file Google Play takes, is read from its
# own manifest with the pinned bundletool (see lib.sh). EXPECTED_VERSION_NAME and
# EXPECTED_VERSION_CODE, when set, must match both files, and the two files must agree with each
# other. Needs ANDROID_HOME (build-tools 35+), java, curl and sha256sum.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -eq 2 ] || die "usage: verify-android-release.sh <app.apk> <app.aab>"
apk="$1"
aab="$2"
[ -s "$apk" ] || die "No APK: $apk"
[ -s "$aab" ] || die "No app bundle: $aab"
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT

# An app without the web bundle opens on a blank screen, and the build still succeeds.
unzip -l "$apk" >"$work/apk.txt"
grep -q ' assets/public/index.html$' "$work/apk.txt" ||
  die "The APK has no assets/public/index.html: the web bundle was not synced"
unzip -l "$aab" >"$work/aab.txt"
grep -q ' base/assets/public/index.html$' "$work/aab.txt" ||
  die "The app bundle has no base/assets/public/index.html: the web bundle was not synced"

"$(android_build_tools)/aapt2" dump badging "$apk" >"$work/badging.txt"
target="$(sed -n "s/^targetSdkVersion:'\([0-9]*\)'.*/\1/p" "$work/badging.txt")"
name="$(sed -n "s/^package: .* versionName='\([^']*\)'.*/\1/p" "$work/badging.txt")"
code="$(sed -n "s/^package: .* versionCode='\([^']*\)'.*/\1/p" "$work/badging.txt")"

# One value from the app bundle's manifest (base module), as bundletool prints it.
bundle_value() {
  local value
  value="$(bundletool dump manifest --bundle="$aab" --xpath="$1")" ||
    die "bundletool could not read $1 from the app bundle"
  printf '%s\n' "$value" | tail -n 1 | tr -d '\r'
}
aab_target="$(bundle_value /manifest/uses-sdk/@android:targetSdkVersion)"
aab_name="$(bundle_value /manifest/@android:versionName)"
aab_code="$(bundle_value /manifest/@android:versionCode)"

# check_release <file kind> <target API> <version name> <version code>
check_release() {
  local kind="$1" api="$2" version="$3" number="$4"
  case "$api" in
    '' | *[!0-9]*) die "Google Play needs target API 36 or newer; the $kind targets ${api:-nothing readable}" ;;
  esac
  [ "$api" -ge 36 ] || die "Google Play needs target API 36 or newer; the $kind targets $api"
  if [ -n "${EXPECTED_VERSION_NAME:-}" ] && [ "$version" != "$EXPECTED_VERSION_NAME" ]; then
    die "The $kind is version $version, not $EXPECTED_VERSION_NAME"
  fi
  if [ -n "${EXPECTED_VERSION_CODE:-}" ] && [ "$number" != "$EXPECTED_VERSION_CODE" ]; then
    die "The $kind has version code $number, not $EXPECTED_VERSION_CODE"
  fi
}
check_release "APK" "$target" "$name" "$code"
check_release "app bundle" "$aab_target" "$aab_name" "$aab_code"
if [ "$aab_name" != "$name" ] || [ "$aab_code" != "$code" ]; then
  die "The APK is version $name ($code) but the app bundle is version $aab_name ($aab_code)"
fi
echo "Android release: version $name ($code), target API $target; the APK and the app bundle agree, and both carry the web bundle"
