#!/usr/bin/env bash
# Archives the iOS app with manual App Store signing and exports the .ipa (macOS). Run it in
# mobile/ios/ios/App after ios-import-signing.sh.
#
# Reads TEAM_ID, PROFILE_UUID, VERSION_NAME, BUILD_NUMBER and RUNNER_TEMP. Leaves the archive at
# $RUNNER_TEMP/Planning.xcarchive and the .ipa with its checksum in $RUNNER_TEMP/export.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib.sh"

for variable in TEAM_ID PROFILE_UUID VERSION_NAME BUILD_NUMBER RUNNER_TEMP; do
  [ -n "${!variable:-}" ] || die "$variable is empty"
done
# shellcheck disable=SC2153 # set by the caller
team_id="$TEAM_ID"
unset TEAM_ID
archive="$RUNNER_TEMP/Planning.xcarchive"
export_dir="$RUNNER_TEMP/export"

# A build setting on the command line applies to every target, Swift packages included, which take
# no profile. Through an xcconfig, only the target named App gets one.
cat >"$RUNNER_TEMP/signing.xcconfig" <<XCCONFIG
PROFILE_App = $PROFILE_UUID
PROVISIONING_PROFILE_SPECIFIER = \$(PROFILE_\$(TARGET_NAME))
XCCONFIG

xcodebuild archive -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$archive" \
  -derivedDataPath "$RUNNER_TEMP/ios-derived-data" \
  -xcconfig "$RUNNER_TEMP/signing.xcconfig" \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY='Apple Distribution' DEVELOPMENT_TEAM="$team_id" \
  MARKETING_VERSION="$VERSION_NAME" CURRENT_PROJECT_VERSION="$BUILD_NUMBER"
bash "$here/verify-ios-app.sh" "$archive/Products/Applications/App.app" "$VERSION_NAME" "$BUILD_NUMBER"

export_options export "$team_id" "$PROFILE_UUID" >"$RUNNER_TEMP/ExportOptions.plist"
xcodebuild -exportArchive -archivePath "$archive" \
  -exportOptionsPlist "$RUNNER_TEMP/ExportOptions.plist" -exportPath "$export_dir"
set -- "$export_dir"/*.ipa
[ "$#" -eq 1 ] && [ -s "$1" ] || die "Expected one .ipa in the export"
name="companion-planning-$VERSION_NAME-$BUILD_NUMBER.ipa"
if [ "$1" != "$export_dir/$name" ]; then
  mv "$1" "$export_dir/$name"
fi
(cd "$export_dir" && shasum -a 256 "$name" >SHA256SUMS)
echo "Exported $name"
