#!/usr/bin/env bash
# Signs the Linux bundles' SHA256SUMS with a detached, armored OpenPGP signature (SHA256SUMS.asc),
# after checking that the sums still match the files.
#
#   scripts/ci/linux-sign.sh <bundle directory holding SHA256SUMS>
#
# Reads LINUX_GPG_PRIVATE_KEY (the armored export, or its base64) and LINUX_GPG_PASSPHRASE, and
# removes them from the environment. The keyring is temporary and deleted when the script ends.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -eq 1 ] || die "usage: linux-sign.sh <bundle directory>"
bundle="$1"
[ -s "$bundle/SHA256SUMS" ] || die "No SHA256SUMS in $bundle"
for variable in LINUX_GPG_PRIVATE_KEY LINUX_GPG_PASSPHRASE; do
  [ -n "${!variable:-}" ] || die "$variable is empty"
done
(cd "$bundle" && sha256sum -c SHA256SUMS) || die "SHA256SUMS does not match the bundles"

umask 077
# gpg-agent puts its sockets here, and socket paths are short: keep the directory name short.
GNUPGHOME="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/gpg.XXXXXX")"
export GNUPGHOME
trap 'gpgconf --kill all >/dev/null 2>&1 || true; rm -rf "$GNUPGHOME"' EXIT
case "$LINUX_GPG_PRIVATE_KEY" in
  *'BEGIN PGP PRIVATE KEY BLOCK'*) printf '%s\n' "$LINUX_GPG_PRIVATE_KEY" >"$GNUPGHOME/import" ;;
  *) printf '%s' "$LINUX_GPG_PRIVATE_KEY" | base64 --decode >"$GNUPGHOME/import" ;;
esac
printf '%s' "$LINUX_GPG_PASSPHRASE" >"$GNUPGHOME/passphrase"
unset LINUX_GPG_PRIVATE_KEY LINUX_GPG_PASSPHRASE

# gpg's messages name the key's owner, so they are not shown.
gpg --batch --quiet --import "$GNUPGHOME/import" >/dev/null 2>&1 || die "LINUX_GPG_PRIVATE_KEY could not be imported"
rm -f "$GNUPGHOME/import"
owners="$(gpg --batch --with-colons --list-secret-keys 2>/dev/null | awk -F: '$1 == "uid" { print $10 }')"
while IFS= read -r owner; do
  [ -n "$owner" ] || continue
  mask "$owner"
  mask "${owner% <*}"
  email="${owner##*<}"
  if [ "$email" != "$owner" ]; then
    mask "${email%>}"
  fi
done <<EOF
$owners
EOF

gpg --batch --yes --pinentry-mode loopback --passphrase-file "$GNUPGHOME/passphrase" \
  --armor --detach-sign --output "$bundle/SHA256SUMS.asc" "$bundle/SHA256SUMS" >/dev/null 2>&1 ||
  die "Could not sign SHA256SUMS; check LINUX_GPG_PASSPHRASE"
gpg --batch --verify "$bundle/SHA256SUMS.asc" "$bundle/SHA256SUMS" >/dev/null 2>&1 ||
  die "The signature does not verify"
echo "Signed SHA256SUMS: SHA256SUMS.asc"
