# Native wrapper and sidecar integration audit

**Reviewed:** 2026-11-29  
**Scope:** Companion Planning, CI-Portal callback policy, Companion Hub, Companion Memory, Companion Capture guidance in CI-Engineering.

## Domain and redirect bindings

The running self-hosted instance reports `PUBLIC_BASE_URL=https://fzzy.capybara-ulmer.ts.net:8447`. The machine's Tailscale DNS name is `fzzy.capybara-ulmer.ts.net`, so the callback host agrees with the machine name. The port is part of the redirect URI; Portal's tailnet policy matches the parsed hostname and fixed callback path.

The app derives these callbacks from `PUBLIC_BASE_URL` unless explicitly overridden:

| Flow | Client / provider | Redirect URI for this instance | Policy |
|---|---|---|---|
| Portal sign-in | `ci-planning` public PKCE client | `https://fzzy.capybara-ulmer.ts.net:8447/api/auth/ciportal/callback` | CI-Portal has the fixed Planning path. A `.ts.net` host is accepted only when it matches a paired device's registered `tailscale_dns` and the signing-in user belongs to that device's organization. |
| Companion Memory connection | `ci-planning` public PKCE client | `https://fzzy.capybara-ulmer.ts.net:8447/api/memory/ciportal/callback` | Separate callback, because the connector requests offline access and stores its own refresh token. It uses the same tailnet device and organization binding. |
| Google Calendar/Gmail OAuth | Google OAuth client | `https://fzzy.capybara-ulmer.ts.net:8447/api/oauth/google/callback` | Must be registered exactly in the Google OAuth client. It does not pass through the CI-Portal redirect filter. |

**Result:** Planning's configured hostname, Tailscale DNS name, callback paths, and `ci-planning` client are aligned. This confirms the application-side binding. It does **not** prove that CI-Portal currently has a paired device row for this hostname or that the signing-in Lex account belongs to that device's organization; those facts are held in Portal's live database and require an authenticated sign-in. If Portal refuses the callback, check the device's paired registration and organization membership before changing callback code. Do not add a blanket `*.ts.net` allow rule.

For a different self-hosted hostname or port, set `PUBLIC_BASE_URL` to the externally reachable HTTPS origin and register the resulting exact Google callback URI. Do not put credentials in callback URLs. The OAuth client secret and session credentials remain server-side.

## Wrapper and authentication coverage

| Surface | Wrapper/build state | Sign-in and integrations | Finding |
|---|---|---|---|
| Web | Existing Vite SPA served by the Planning server | Portal OIDC, local auth, Google OAuth, Companion Memory connector | Full redirect flow is supported. |
| iOS / Android | Capacitor 8 shells in `mobile/`; mobile web bundle is built then synced | Portal sign-in uses system browser plus a PKCE-bound, single-use native handoff. Google and Memory connector callbacks return through the registered app scheme. | The connector tokens remain server-side; the app receives only a result. Signed device/store builds are still required for distribution. |
| Desktop | Tauri 2 shell in `desktop/`, with local offline cache | External browser and registered deep links now return Portal, Google, and Memory flows to the app. | The desktop code uses the same fixed custom-scheme handoff as Capacitor. CI-Engineering ADR-0014 calls for a loopback `127.0.0.1` callback and OS secure store on desktop; those remain a production policy gap. |

The current Capacitor handoff keeps the PKCE verifier in the app and gives the external browser only a challenge. The server returns a short-lived ticket through the registered custom scheme; the app redeems it over its configured server connection. Do not replace this with an access token in a URL or persist tokens in WebView local storage.

## Hub and Memory integration inventory

| Integration | Current contract | Status / follow-up |
|---|---|---|
| Hub → Planning deployment | Planning reads environment configuration such as Portal issuer/client and its public base URL. CI-Hub's app installation supplies deployment settings; Hub owns device pairing and routes. | Keep route identity based on stable Portal device/app registration. A friendly display name must not rewrite callback hosts. |
| Planning → Portal identity | OIDC discovery, public PKCE client `ci-planning`, verified ID-token validation, owner provisioning, account/session handling. | Web, Capacitor and Tauri return paths exist. Current tailnet host authorization remains organization/device-bound. Tauri still needs the ADR's loopback/keychain implementation. |
| Planning → Companion Memory | Optional `CI_SERVER_URL` and server-side credential configuration for pull/push/brief/suggestions; separate Portal authorization-code connector is also available. | Web and native connector return paths exist. The callback stores tokens server-side and returns only status through the app scheme. |
| Planning → Companion Capture | No direct capture sidecar/API integration is present in the app. | CI-Engineering's Planning parity PRD calls for optional voice/photo ingestion, confidence-gated review, and no hard dependency on Capture. Add only through an explicit, opt-in endpoint contract; preserve manual task entry when Capture is absent. |
| Google Calendar/Gmail | Server-side OAuth connection and Google MCP connector; callback is derived from the public base URL. | Web and native connector return paths exist. Register the exact callback with Google for any public HTTPS deployment. |

## Build pipeline comparison

Planning already has separate manual, credential-free build workflows:

- `.github/workflows/mobile-build.yml`: Android debug APK and unsigned iOS Simulator app; verifies the web bundle is included.
- `.github/workflows/desktop-build.yml`: Tauri bundles for macOS, Windows, and Linux; verifies checksums and smoke-starts the Linux AppImage.
- `.github/workflows/ci.yml`: typecheck, build, unit and integration job, currently manual by repository policy.

This matches the Hub/Memory **build lane** model: manual dispatch, unsigned artifacts, and no store publication from the build workflow. Planning also has two separate manual release workflows. `mobile-release.yml` is an unsigned dry run unless `sign` is ticked; a signed run needs a successful `mobile-build.yml` run for the same commit and the signing secrets of the protected `production` environment, and produces a signed AAB, APK and/or IPA for the release manager. It sends a build to TestFlight only with `upload_to_testflight`, and it does not submit to either store. `desktop-release.yml` is the desktop lane: an unsigned dry run unless `sign` is ticked, and then it signs and notarizes the macOS bundles, signs the Windows installers and signs the Linux checksums. Both are still to be exercised with real signing secrets. Keep the unsigned build lane independent and cheap.

## Recommended implementation order

1. Verify the Portal device registration and account organization membership with an authenticated sign-in on the current tailnet host.
2. Replace Tauri's custom-scheme Portal handoff with the ADR's loopback `127.0.0.1` callback and OS keychain storage. Keep the external browser, PKCE/state, and single-use handoff.
3. Build and exercise signed native artifacts on macOS, Windows, iOS, and Android, including a cold-start deep link and a cancelled connector flow.
4. Configure and exercise the protected `production` signing environment with `mobile-release.yml` and `desktop-release.yml`, which run as unsigned dry runs until `sign` is ticked.
5. Integrate Companion Capture only via an optional, documented service contract, sharing the task review/ingestion pipeline and retaining task creation when the sidecar is offline.

## Sources reviewed

- CI-Engineering `adr/0014-native-app-wrappers.md` and `operations/runbooks/native-app-wrappers.md`.
- CI-Engineering `architecture/companion-memory-setup.md`, `projects/planning-parity/prds/capture-parity-voice-and-photo.md`, and Companion Capture authentication spec.
- CI-Portal `firstPartyRedirect.ts` and `oidcClients.ts` from the local `CI-Portal-main-codex` checkout.
- Planning `server/src/routes/auth.ts`, `server/src/routes/memory.ts`, `server/src/routes/oauth.ts`, `client/src/lib/native-portal-auth.ts`, `client/src/lib/server-config.ts`, wrapper manifests, and GitHub workflows.
