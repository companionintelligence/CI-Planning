# Mobile release handoff

Companion Planning prepares signed Android and iOS artifacts in a manual GitHub Actions workflow. The release manager reviews and submits them in Play Console and App Store Connect. The workflow never publishes to either store.

## One-time setup

1. Confirm ownership of the Android application ID and Apple bundle ID `com.companionintelligence.planning` in the production developer accounts.
2. Create a protected GitHub Actions environment named `production`, restrict its deployment branches, and require the release manager's review.
3. Add these **environment secrets**. Keep the original keystore, certificate, and provisioning profile in the organization's credential vault; GitHub is only a build copy.

| Platform | Secret | Value |
|---|---|---|
| Android | `ANDROID_KEYSTORE_BASE64` | Base64 encoding of the Play upload `.jks` keystore. |
| Android | `ANDROID_KEYSTORE_PASSWORD` | Keystore password. |
| Android | `ANDROID_KEY_ALIAS` | Alias of the upload key. |
| Android | `ANDROID_KEY_PASSWORD` | Password of that key. |
| iOS | `IOS_DIST_CERT_P12_BASE64` | Base64 encoding of the Apple Distribution `.p12`. |
| iOS | `IOS_DIST_CERT_PASSWORD` | Password of the `.p12`. |
| iOS | `IOS_PROVISIONING_PROFILE_BASE64` | Base64 encoding of the App Store distribution `.mobileprovision` for the bundle ID. |
| iOS | `APPLE_TEAM_ID` | Apple Developer Team ID. |

The workflow refuses a selected lane when any of its four secrets is absent. It installs signing material only on the runner and uploads signed artifacts for seven days. The private signing files are never committed.

## Prepare a release

1. Choose the exact commit for release. Run `mobile-build.yml` manually on that ref and wait for both unsigned lanes to pass. `mobile-release.yml` requires a successful run for the same commit.
2. Choose a marketing version in `major.minor.patch` form and a **new positive build number**. Check the highest number already uploaded to each store. A workflow rerun with the same number cannot be uploaded again after either store has accepted it.
3. Dispatch `mobile-release.yml` on the same ref. Choose `android`, `ios`, or `both`; supply the version and build number. The protected `production` environment provides signing credentials after its reviewer approves the job.
4. Download the signed AAB/IPA and the matching SHA-256 artifact. Verify the digest after placing each checksum file beside its downloaded binary. Review the workflow logs for the signing verification and web-bundle check.
5. In the store consoles, upload the AAB to a Play internal-testing draft and the IPA to TestFlight. Review store validation, privacy disclosures, screenshots, support URL, version, and release notes before any wider rollout.

The unsigned `mobile-build.yml` remains the cheap build check. The signed workflow has no publish token and makes no store API call. The manager makes the final distribution decision in the store consoles.

## Known preparation still required

- Create the first store listings and publish the privacy policy/support URLs; drafts live in this directory.
- Ensure the Apple provisioning profile and distribution certificate are valid for `com.companionintelligence.planning` and the chosen team.
- Verify Android's Play App Signing/upload-key enrollment and preserve the keystore. The workflow signs with the upload key; Play handles final app signing.
- Verify the Portal OIDC callback host and device membership, and manually exercise Portal, Google, and Companion Memory sign-in/connector returns on signed devices before release.
- The desktop Tauri release lane is separate. `desktop-build.yml` still produces unsigned bundles; a signed/notarized desktop release workflow is not part of this mobile handoff.
