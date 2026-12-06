#!/usr/bin/env bash
# Validates the inputs of the mobile release workflow and writes the plan to $GITHUB_OUTPUT:
# version, number, android, ios, sign and testflight.
#
# Reads PLATFORM (android, ios or both), VERSION_NAME, BUILD_NUMBER, SIGN and UPLOAD_TESTFLIGHT
# (true or false). A signed run also needs a successful mobile-build run for GITHUB_SHA, which it
# looks up with gh (GH_TOKEN, GH_REPO).
set -euo pipefail
. "$(dirname "$0")/lib.sh"

case "${PLATFORM:-}" in
  android) android=true ios=false ;;
  ios) android=false ios=true ;;
  both) android=true ios=true ;;
  *) die "platform must be android, ios or both" ;;
esac

# Three plain integers: what the App Store takes as a marketing version, and Android takes too.
version_pattern='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
version="${VERSION_NAME:-}"
if ! [[ "$version" =~ $version_pattern ]] || [ "${#version}" -gt 18 ]; then
  die "version_name must be major.minor.patch, without leading zeros, for example 4.3.0"
fi

# Android's versionCode tops out at 2100000000; iOS takes the same number as its build number.
number_pattern='^[1-9][0-9]{0,9}$'
number="${BUILD_NUMBER:-}"
if ! [[ "$number" =~ $number_pattern ]] || [ "$number" -gt 2100000000 ]; then
  die "build_number must be a whole number from 1 to 2100000000"
fi

sign=false
if [ "${SIGN:-false}" = true ]; then
  sign=true
fi

testflight=false
if [ "${UPLOAD_TESTFLIGHT:-false}" = true ]; then
  [ "$sign" = true ] || die "upload_to_testflight needs sign"
  [ "$ios" = true ] || die "upload_to_testflight needs the ios or both platform"
  testflight=true
fi

if [ "$sign" = true ]; then
  count="$(gh run list --workflow mobile-build.yml --commit "$GITHUB_SHA" --status success --limit 1 --json databaseId --jq length)"
  [ "$count" != 0 ] || die "Run mobile-build.yml successfully for $GITHUB_SHA before a signed release"
fi

{
  echo "version=$version"
  echo "number=$number"
  echo "android=$android"
  echo "ios=$ios"
  echo "sign=$sign"
  echo "testflight=$testflight"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"

if [ "$sign" = true ]; then
  # Only a plan: the signing jobs report what they signed, and may be refused or fail.
  mode="signing requested; the signing jobs report what was signed"
else
  mode="dry run: unsigned artifacts only, which no store accepts"
fi
{
  echo "### Mobile release $version ($number)"
  echo "Android: $android. iOS: $ios. Mode: $mode. TestFlight upload requested: $testflight."
} >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
