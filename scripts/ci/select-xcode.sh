#!/usr/bin/env bash
# Selects the Xcode for an iOS job (macOS). With XCODE_VERSION set, uses
# /Applications/Xcode_<version>.app; otherwise the runner's default. Either way the iOS SDK must
# be 26 or newer, which App Store uploads need.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

apps="${XCODE_APPS_DIR:-/Applications}"
if [ -n "${XCODE_VERSION:-}" ]; then
  pattern='^[0-9]+(\.[0-9]+){0,2}$'
  [[ "$XCODE_VERSION" =~ $pattern ]] || die "xcode_version must look like 26.6"
  developer_dir="$apps/Xcode_$XCODE_VERSION.app/Contents/Developer"
  if [ ! -d "$developer_dir" ]; then
    echo "Xcode versions on this runner:"
    ls -d "$apps"/Xcode*.app 2>/dev/null || true
    die "Xcode $XCODE_VERSION is not installed on this runner"
  fi
  export DEVELOPER_DIR="$developer_dir"
  echo "DEVELOPER_DIR=$developer_dir" >>"${GITHUB_ENV:?GITHUB_ENV is not set}"
fi

xcodebuild -version
sdk="$(xcrun --sdk iphoneos --show-sdk-version)"
[ "${sdk%%.*}" -ge 26 ] || die "App Store uploads need the iOS 26 SDK or newer; this Xcode has $sdk"
echo "iOS SDK $sdk"
# A selection, not a build: the steps that archive and sign report their own outcome.
echo "Selected $(xcodebuild -version | head -n 1), iOS SDK $sdk." >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
