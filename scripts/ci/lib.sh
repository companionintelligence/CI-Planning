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

# Runs bundletool at a pinned version. The jar is downloaded once per job, into
# $BUNDLETOOL_DIR (default: a folder under the runner's temporary directory), and its SHA-256 is
# checked before it is kept. Needs curl, sha256sum and java.
#   bundletool dump manifest --bundle=<file.aab> --xpath=<expression>
BUNDLETOOL_VERSION=1.18.3
BUNDLETOOL_SHA256=a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29
bundletool() {
  local dir jar
  dir="${BUNDLETOOL_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/bundletool-$BUNDLETOOL_VERSION}"
  jar="$dir/bundletool.jar"
  if [ ! -f "$jar" ]; then
    mkdir -p "$dir"
    curl -fsSL --retry 3 -o "$dir/download.jar" \
      "https://github.com/google/bundletool/releases/download/$BUNDLETOOL_VERSION/bundletool-all-$BUNDLETOOL_VERSION.jar"
    echo "$BUNDLETOOL_SHA256  $dir/download.jar" | sha256sum -c - >&2 || die "bundletool checksum mismatch"
    mv "$dir/download.jar" "$jar"
  fi
  java -jar "$jar" "$@"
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
