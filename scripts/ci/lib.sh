# shellcheck shell=bash
# Helpers shared by the release scripts in scripts/ci/. Sourced, not run.
# Everything here works with macOS's /bin/bash 3.2 as well as Linux bash.

die() {
  echo "::error::$*" >&2
  exit 1
}

# A new directory under the runner's temporary directory.
new_tempdir() {
  mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/planning.XXXXXXXX"
}

# Hides a value in all later log output. An empty value is skipped.
mask() {
  if [ -n "${1:-}" ]; then
    echo "::add-mask::$1"
  fi
}

# Hides the names of every code-signing identity in a keychain: the full name, the holder's
# name and the team identifier. Call it before any other tool can print them.
mask_identities() {
  local names name holder team
  names="$(security find-identity -v -p codesigning "$1" | sed -n 's/^[^"]*"\(.*\)".*$/\1/p')"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    mask "$name"
    holder="${name#*: }"
    mask "${holder% (*}"
    team="${name##*\(}"
    if [ "$team" != "$name" ]; then
      mask "${team%\)}"
    fi
  done <<EOF
$names
EOF
}

# The newest installed Android build-tools directory. `zipalign -P` (16 KB pages) needs 35+.
android_build_tools() {
  local root newest
  root="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  if [ -z "$root" ] || [ ! -d "$root/build-tools" ]; then
    die "No Android build-tools found; set ANDROID_HOME"
  fi
  # shellcheck disable=SC2012 # version directory names
  newest="$(ls "$root/build-tools" | sort -V | tail -n 1)"
  if [ -z "$newest" ] || [ "${newest%%.*}" -lt 35 ]; then
    die "Android build-tools 35 or newer are needed; found ${newest:-none}"
  fi
  echo "$root/build-tools/$newest"
}

# The options file for `xcodebuild -exportArchive` with manual App Store signing.
#   export_options <export|upload> <team id> <provisioning profile UUID>
export_options() {
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$1</string>
  <key>teamID</key><string>$2</string>
  <key>signingStyle</key><string>manual</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><true/>
  <key>provisioningProfiles</key>
  <dict>
    <key>com.companionintelligence.planning</key><string>$3</string>
  </dict>
</dict>
</plist>
PLIST
}
