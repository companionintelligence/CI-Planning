#!/usr/bin/env bash
# Checks the .app inside an iOS archive before it is handed on (macOS): the web bundle, the privacy
# manifest, the version and build number asked for, a minimum of iOS 15 or newer and the launch
# screen and scene manifest (both needed for App Store uploads from April 2027), and an iOS 26 or
# newer SDK.
#
#   scripts/ci/verify-ios-app.sh <App.app> <version> <build number>
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -eq 3 ] || die "usage: verify-ios-app.sh <App.app> <version> <build number>"
app="$1"
version="$2"
number="$3"
plist="$app/Info.plist"
[ -d "$app" ] || die "No app: $app"
[ -s "$app/public/index.html" ] || die "The app has no public/index.html: the web bundle was not synced"
[ -f "$app/PrivacyInfo.xcprivacy" ] || die "The app has no PrivacyInfo.xcprivacy"
plutil -lint "$app/PrivacyInfo.xcprivacy" >/dev/null || die "PrivacyInfo.xcprivacy does not parse"

value() {
  plutil -extract "$1" raw -o - "$plist" 2>/dev/null || true
}

declares() {
  plutil -extract "$1" raw -o - "$plist" >/dev/null 2>&1
}

[ "$(value CFBundleShortVersionString)" = "$version" ] ||
  die "The app is version $(value CFBundleShortVersionString), not $version"
[ "$(value CFBundleVersion)" = "$number" ] || die "The app is build $(value CFBundleVersion), not $number"
minimum="$(value MinimumOSVersion)"
[ -n "$minimum" ] && [ "${minimum%%.*}" -ge 15 ] || die "MinimumOSVersion must be 15 or newer, not ${minimum:-missing}"
declares UILaunchStoryboardName || declares UILaunchScreen || die "The app declares no launch screen"
declares UIApplicationSceneManifest || die "The app declares no scene manifest"
sdk="$(value DTSDKName)"
sdk_major="${sdk#iphoneos}"
sdk_major="${sdk_major%%.*}"
case "$sdk_major" in
  '' | *[!0-9]*) die "Cannot read the SDK the app was built with (DTSDKName: ${sdk:-missing})" ;;
esac
[ "$sdk_major" -ge 26 ] || die "Built with $sdk; App Store uploads need the iOS 26 SDK or newer"
echo "$(value CFBundleIdentifier) $version ($number): $sdk, minimum iOS $minimum, privacy manifest and web bundle present"
