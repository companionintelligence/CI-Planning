#!/usr/bin/env bash
# Checks an Android release build before it is handed on: the web bundle is inside the APK and the
# app bundle, the APK targets API 36 or newer, and its version is the one that was asked for.
#
#   scripts/ci/verify-android-release.sh <app.apk> <app.aab>
#
# EXPECTED_VERSION_NAME and EXPECTED_VERSION_CODE, when set, must match the APK. Needs
# ANDROID_HOME (build-tools 35+).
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
if [ -z "$target" ] || [ "$target" -lt 36 ]; then
  die "Google Play needs target API 36 or newer; the APK targets ${target:-nothing readable}"
fi
name="$(sed -n "s/^package: .* versionName='\([^']*\)'.*/\1/p" "$work/badging.txt")"
code="$(sed -n "s/^package: .* versionCode='\([^']*\)'.*/\1/p" "$work/badging.txt")"
if [ -n "${EXPECTED_VERSION_NAME:-}" ] && [ "$name" != "$EXPECTED_VERSION_NAME" ]; then
  die "The APK is version $name, not $EXPECTED_VERSION_NAME"
fi
if [ -n "${EXPECTED_VERSION_CODE:-}" ] && [ "$code" != "$EXPECTED_VERSION_CODE" ]; then
  die "The APK has version code $code, not $EXPECTED_VERSION_CODE"
fi
echo "Android release: version $name ($code), target API $target, web bundle present"
