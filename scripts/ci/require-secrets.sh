#!/usr/bin/env bash
# Checks that every secret a signing or upload step needs is set, without handing the secrets to
# this step: the caller passes HAVE_<NAME>=true or false, computed in the workflow as
# `secrets.<NAME> != ''`.
#
#   scripts/ci/require-secrets.sh <lane> <NAME>...
#
# Writes complete=true to $GITHUB_OUTPUT, or fails and names the secrets that are missing.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

[ "$#" -ge 2 ] || die "usage: require-secrets.sh <lane> <NAME>..."
lane="$1"
shift

missing=""
for name in "$@"; do
  flag="HAVE_$name"
  if [ "${!flag:-false}" != true ]; then
    missing="$missing $name"
  fi
done

if [ -n "$missing" ]; then
  echo "**$lane was not run.** These secrets are not set:$missing" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
  die "$lane was requested, but these secrets are not set:$missing"
fi
echo "complete=true" >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"
