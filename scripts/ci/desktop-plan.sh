#!/usr/bin/env bash
# Writes the build matrix of the desktop workflow to $GITHUB_OUTPUT.
#
# Reads PLATFORMS (all, macos, windows or linux), LINUX_RUNNER (the runner that builds the Linux
# bundles; its glibc is the oldest they run on) and RUN_ATTEMPT, which goes into artifact names so
# that a re-run never picks up an artifact of an earlier full run.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

case "${PLATFORMS:-all}" in
  all) wanted="macos windows linux" ;;
  macos | windows | linux) wanted="$PLATFORMS" ;;
  *) die "platforms must be all, macos, windows or linux" ;;
esac

linux_runner="${LINUX_RUNNER:-ubuntu-24.04}"
case "$linux_runner" in
  ubuntu-24.04 | ubuntu-22.04) ;;
  *) die "linux_runner must be ubuntu-24.04 or ubuntu-22.04" ;;
esac

attempt="${RUN_ATTEMPT:-1}"
attempt_pattern='^[1-9][0-9]*$'
[[ "$attempt" =~ $attempt_pattern ]] || die "RUN_ATTEMPT must be a positive number"

include=""
linux=false
for platform in $wanted; do
  case "$platform" in
    macos) entry='{"platform":"macOS","os":"macos-26","label":"macOS (.app and .dmg)"}' ;;
    windows) entry='{"platform":"Windows","os":"windows-latest","label":"Windows (installer)"}' ;;
    linux)
      linux=true
      entry="{\"platform\":\"Linux\",\"os\":\"$linux_runner\",\"label\":\"Linux (AppImage and .deb)\"}"
      ;;
  esac
  include="${include:+$include,}$entry"
done

{
  echo "matrix={\"include\":[$include]}"
  echo "linux=$linux"
  echo "linux_runner=$linux_runner"
  echo "suffix=attempt$attempt"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"
