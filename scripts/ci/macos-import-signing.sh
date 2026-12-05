#!/usr/bin/env bash
# Installs the Developer ID Application certificate into a temporary keychain (macOS) and writes
# its fingerprint to $GITHUB_ENV as SIGNING_IDENTITY. The holder's name is masked before anything
# can print it. The certificate's issuer is printed, with a warning unless it is Apple's G2
# authority: the earlier Developer ID authority stops signing on 2027-02-01.
#
# Reads APPLE_CERTIFICATE (base64 .p12) and APPLE_CERTIFICATE_PASSWORD, and removes them from the
# environment. The keychain is $RUNNER_TEMP/planning-developer-id.keychain-db.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

for variable in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD; do
  [ -n "${!variable:-}" ] || die "$variable is empty"
done
umask 077
work="$(new_tempdir)"
trap 'rm -rf "$work"' EXIT
keychain="${RUNNER_TEMP:?RUNNER_TEMP is not set}/planning-developer-id.keychain-db"
printf '%s' "$APPLE_CERTIFICATE" | base64 --decode >"$work/developer-id.p12"
certificate_password="$APPLE_CERTIFICATE_PASSWORD"
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD

keychain_password="$(uuidgen)"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$work/developer-id.p12" -k "$keychain" -P "$certificate_password" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" login.keychain-db
mask_identities "$keychain"

security find-identity -v -p codesigning "$keychain" >"$work/identities.txt"
fingerprint="$(sed -n 's/^ *[0-9][0-9]*) \([0-9A-F]\{40\}\) "Developer ID Application: .*/\1/p' "$work/identities.txt" | sed -n 1p)"
[ -n "$fingerprint" ] || die "APPLE_CERTIFICATE holds no usable Developer ID Application identity. For a G2 certificate, export the .p12 together with the Developer ID G2 intermediate certificate."

security find-certificate -a -c 'Developer ID Application' -Z -p "$keychain" >"$work/certificates.txt"
awk -v want="$fingerprint" '
  /^SHA-1 hash:/ { keep = ($3 == want) }
  keep && /BEGIN CERTIFICATE/ { printing = 1 }
  printing { print }
  printing && /END CERTIFICATE/ { exit }
' "$work/certificates.txt" >"$work/certificate.pem"
[ -s "$work/certificate.pem" ] || die "Could not read the signing certificate back from the keychain"
issuer="$(openssl x509 -noout -issuer -nameopt RFC2253 -in "$work/certificate.pem")"
issuer="${issuer#issuer=}"
echo "Developer ID certificate issuer: ${issuer# }"
case "$issuer" in
  *OU=G2*) ;;
  *) echo "::warning::This certificate was not issued by the Developer ID G2 authority. The earlier authority stops signing on 2027-02-01; request a new Developer ID Application certificate." ;;
esac
echo "SIGNING_IDENTITY=$fingerprint" >>"${GITHUB_ENV:?GITHUB_ENV is not set}"
