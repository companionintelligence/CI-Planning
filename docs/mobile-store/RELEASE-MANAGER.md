# Mobile release handoff

Companion Planning builds Android and iOS release artifacts in a manual GitHub Actions workflow, `mobile-release.yml`. By default a run is an unsigned dry run; with `sign` ticked it signs them. The release manager reviews and submits them in Play Console and App Store Connect. The workflow sends nothing to Google Play, and it sends an iOS build to App Store Connect (TestFlight) only when `upload_to_testflight` is ticked. It submits nothing for review.

## One-time setup

1. Confirm ownership of the Android application ID and Apple bundle ID `com.companionintelligence.planning` in the production developer accounts.
2. Create a protected GitHub Actions environment named `production`, restrict its deployment branches, and require the release manager's review.
3. Add these **environment secrets**. Keep the original keystore, certificate, provisioning profile and API key in the organization's credential vault; GitHub is only a build copy.

| Platform | Secret | Value |
|---|---|---|
| Android | `ANDROID_KEYSTORE_BASE64` | Base64 encoding of the Play **upload** keystore. Never the app signing key, which stays with Play. |
| Android | `ANDROID_KEYSTORE_PASSWORD` | Keystore password. |
| Android | `ANDROID_KEY_ALIAS` | Alias of the upload key. |
| Android | `ANDROID_KEY_PASSWORD` | Password of that key. |
| iOS | `IOS_DIST_CERT_P12_BASE64` | Base64 encoding of the Apple Distribution `.p12`. |
| iOS | `IOS_DIST_CERT_PASSWORD` | Password of the `.p12`. |
| iOS | `IOS_PROVISIONING_PROFILE_BASE64` | Base64 encoding of the App Store distribution `.mobileprovision` for the bundle ID. |
| iOS | `APPLE_TEAM_ID` | Apple Developer Team ID. |
| TestFlight | `APPSTORE_KEY_ID` | Key ID of an App Store Connect API key that may upload builds. Only for `upload_to_testflight`. |
| TestFlight | `APPSTORE_ISSUER_ID` | Issuer ID of that API key. |
| TestFlight | `APPSTORE_PRIVATE_KEY` | The `.p8` key: its text, or its base64 encoding. |

A signed run refuses a lane when any of its secrets is absent, and names them; the unsigned artifacts stay attached to the run. Signing material reaches only the step that uses it, and the temporary keychain and keystore are deleted on the runner. The private files are never committed.

## Prepare a release

1. Choose the exact commit for release. Run `mobile-build.yml` manually on that ref and wait for both lanes to pass. A signed `mobile-release.yml` run requires a successful run for the same commit.
2. Choose a marketing version in `major.minor.patch` form and a **new positive build number**. Check the highest number already uploaded to each store. A re-run with the same number cannot be uploaded again after either store has accepted it.
3. Dispatch `mobile-release.yml` on the same ref: choose `android`, `ios`, or `both`, supply the version and build number, and tick `sign`. Without `sign` the run only builds unsigned files, which is a good rehearsal. The protected `production` environment provides the signing credentials after its reviewer approves each signing job.
4. Download the signed artifacts (`companion-planning-android-signed-…` with the AAB, a signed APK and `SHA256SUMS`; `companion-planning-ios-signed-…` with the `.ipa` and `SHA256SUMS`) and verify the digests. Review the logs for the signing, version, target API and 16 KB page checks.
5. In the store consoles, upload the AAB to a Play internal-testing release. For iOS, either tick `upload_to_testflight` in step 3 or upload the `.ipa` yourself. Review store validation, privacy disclosures, screenshots, support URL, version, and release notes before any wider rollout.

`ios_runner` and `xcode_version` choose the Xcode. App Store uploads need the iOS 26 SDK now and the iOS 27 SDK from April 2027 (`ios_runner: xcode-27`).

The signed files are the only output; the manager makes the final distribution decision in the store consoles.

## Known preparation still required

- Create the first store listings and publish the privacy policy/support URLs; drafts live in this directory.
- Ensure the Apple provisioning profile and distribution certificate are valid for `com.companionintelligence.planning` and the chosen team.
- Verify Android's Play App Signing/upload-key enrollment and preserve the keystore. The workflow signs with the upload key; Play handles final app signing.
- Verify the Portal OIDC callback host and device membership, and manually exercise Portal, Google, and Companion Memory sign-in/connector returns on signed devices before release.
- Desktop releases are separate: `desktop-release.yml`, with the secrets listed in [desktop/README.md](../../desktop/README.md).
