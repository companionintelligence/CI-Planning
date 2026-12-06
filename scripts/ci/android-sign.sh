#!/usr/bin/env bash
# Signs an unsigned release APK and app bundle with the Play upload key. The APK is aligned for
# 16 KB pages and signed with apksigner (v2 and later signature schemes); the bundle is signed
# with jarsigner. The app signing key stays with Play.
#
#   scripts/ci/android-sign.sh <unsigned.apk> <unsigned.aab> <output dir> <file name stem>
#
# Reads KEYSTORE_B64, STORE_PASSWORD, KEY_ALIAS and KEY_PASSWORD, and removes them from the
# environment before running any tool that does not need them.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -eq 4 ] || die "usage: android-sign.sh <unsigned.apk> <unsigned.aab> <output dir> <name>"
apk="$1"
aab="$2"
out="$3"
stem="$4"
[ -s "$apk" ] || die "No unsigned APK: $apk"
[ -s "$aab" ] || die "No unsigned app bundle: $aab"
for variable in KEYSTORE_B64 STORE_PASSWORD KEY_ALIAS KEY_PASSWORD; do
  [ -n "${!variable:-}" ] || die "$variable is empty"
done

umask 077
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT
printf '%s' "$KEYSTORE_B64" | base64 --decode >"$work/upload.keystore"
# shellcheck disable=SC2153 # set by the caller
store_password="$STORE_PASSWORD"
# shellcheck disable=SC2153
key_alias="$KEY_ALIAS"
# shellcheck disable=SC2153
key_password="$KEY_PASSWORD"
unset KEYSTORE_B64 STORE_PASSWORD KEY_ALIAS KEY_PASSWORD

tools="$(android_build_tools)"
mkdir -p "$out"
signed_apk="$out/$stem-signed.apk"
signed_aab="$out/$stem-signed.aab"

"$tools/zipalign" -P 16 -f 4 "$apk" "$work/aligned.apk"
KS_PASS="$store_password" KEY_PASS="$key_password" "$tools/apksigner" sign \
  --ks "$work/upload.keystore" --ks-key-alias "$key_alias" \
  --ks-pass env:KS_PASS --key-pass env:KEY_PASS \
  --v4-signing-enabled false \
  --out "$signed_apk" "$work/aligned.apk"
# No --print-certs: the certificate names the holder of the key.
"$tools/apksigner" verify --verbose --min-sdk-version 24 "$signed_apk" >"$work/apksigner.log" ||
  die "apksigner could not verify the signed APK"
grep -Eq 'Verified using v(2|3|3\.1) scheme.*: true' "$work/apksigner.log" ||
  die "The signed APK has no v2 or later signature"

if ! KS_PASS="$store_password" KEY_PASS="$key_password" jarsigner \
  -keystore "$work/upload.keystore" -storepass:env KS_PASS -keypass:env KEY_PASS \
  -signedjar "$signed_aab" "$aab" "$key_alias" >"$work/jarsigner.log" 2>&1; then
  grep -v 'CN=' "$work/jarsigner.log" || true
  die "jarsigner could not sign the app bundle"
fi
# `jarsigner -verify` exits 0 for an unsigned file too, so look for its verdict.
jarsigner -verify "$signed_aab" >"$work/verify.log" 2>&1 || die "jarsigner could not verify the app bundle"
grep -q '^jar verified\.' "$work/verify.log" || die "The signed app bundle does not verify"

(cd "$out" && sha256sum "$stem-signed.apk" "$stem-signed.aab" >SHA256SUMS)
echo "Signed with the upload key: $stem-signed.apk and $stem-signed.aab"
