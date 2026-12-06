#!/usr/bin/env bash
# Fails when an APK or app bundle is not ready for devices with 16 KB memory pages, which Google
# Play requires of updates from 2027-02-01:
#   - every 64-bit native library has LOAD segments aligned to 0x4000 (check-android-16kb.mjs);
#   - an APK passes `zipalign -c -P 16 -v 4`;
#   - a bundle with native libraries asks for 16 KB alignment (bundletool dump config shows
#     PAGE_ALIGNMENT_16K). bundletool is downloaded, at a pinned version and checksum, only then.
#
#   scripts/ci/check-android-16kb.sh <file.apk|file.aab>...
#
# Needs ANDROID_HOME (build-tools 35+), node and java. Runs on Linux.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib.sh"

[ "$#" -gt 0 ] || die "usage: check-android-16kb.sh <file.apk|file.aab>..."
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT

for file in "$@"; do
  [ -s "$file" ] || die "Missing or empty: $file"
  if ! report="$(node "$here/check-android-16kb.mjs" "$file")"; then
    printf '%s\n' "$report"
    die "Not ready for 16 KB pages: $file"
  fi
  printf '%s\n' "$report"
  libraries="$(printf '%s\n' "$report" | sed -n 's/^native-libraries=//p')"

  case "$file" in
    *.apk)
      zipalign="$(android_build_tools)/zipalign"
      if ! "$zipalign" -c -P 16 -v 4 "$file" >"$work/zipalign.log" 2>&1; then
        tail -n 40 "$work/zipalign.log"
        die "zipalign -c -P 16 -v 4 failed: $file"
      fi
      echo "$file: zipalign -c -P 16 -v 4 passed"
      ;;
    *.aab)
      if [ "$libraries" -gt 0 ]; then
        bundletool dump config --bundle="$file" >"$work/config.json"
        grep -q 'PAGE_ALIGNMENT_16K' "$work/config.json" ||
          die "The bundle configuration does not ask for PAGE_ALIGNMENT_16K: $file"
        echo "$file: the bundle configuration asks for PAGE_ALIGNMENT_16K"
      else
        echo "$file: no 64-bit native libraries, so there is no page alignment to ask for"
      fi
      ;;
    *) die "Not an .apk or .aab: $file" ;;
  esac
done
