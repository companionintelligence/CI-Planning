#!/usr/bin/env bash
# Sends the signed archive from ios-archive-export.sh to App Store Connect with an API key, where
# it appears in TestFlight once processed (macOS). Nothing is submitted for review.
#
# Reads APPSTORE_KEY_ID, APPSTORE_ISSUER_ID, APPSTORE_PRIVATE_KEY (the .p8 text, or its base64),
# TEAM_ID, PROFILE_UUID and RUNNER_TEMP. The key file is deleted when the script ends.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

for variable in APPSTORE_KEY_ID APPSTORE_ISSUER_ID APPSTORE_PRIVATE_KEY TEAM_ID PROFILE_UUID RUNNER_TEMP; do
  [ -n "${!variable:-}" ] || die "$variable is empty"
done
archive="$RUNNER_TEMP/Planning.xcarchive"
[ -d "$archive" ] || die "No signed archive at $archive"
umask 077
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT

key_id="$APPSTORE_KEY_ID"
issuer_id="$APPSTORE_ISSUER_ID"
# shellcheck disable=SC2153 # set by the caller
team_id="$TEAM_ID"
key="$work/AuthKey_$key_id.p8"
case "$APPSTORE_PRIVATE_KEY" in
  *'BEGIN PRIVATE KEY'*) printf '%s\n' "$APPSTORE_PRIVATE_KEY" >"$key" ;;
  *) printf '%s' "$APPSTORE_PRIVATE_KEY" | base64 --decode >"$key" ;;
esac
unset APPSTORE_KEY_ID APPSTORE_ISSUER_ID APPSTORE_PRIVATE_KEY TEAM_ID
grep -q 'BEGIN PRIVATE KEY' "$key" || die "APPSTORE_PRIVATE_KEY is neither a .p8 key nor its base64"

export_options upload "$team_id" "$PROFILE_UUID" >"$work/UploadOptions.plist"
xcodebuild -exportArchive -archivePath "$archive" \
  -exportOptionsPlist "$work/UploadOptions.plist" -exportPath "$work/upload" \
  -authenticationKeyPath "$key" -authenticationKeyID "$key_id" -authenticationKeyIssuerID "$issuer_id"
echo "Uploaded to App Store Connect."
