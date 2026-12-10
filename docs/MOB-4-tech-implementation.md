---
title: Technical Implementation, Disconnected Mode
status: draft
created: 2026-08-08
tags: [architecture, capacitor, powersync, llama-cpp, sqlite-vec, tailscale]
---

# Technical Implementation

## 0. The constraint that determines everything

**The mobile app is Capacitor, not React Native.** `@ci/fe-mobile` is a native
shell whose `webDir` points at the `@ci/fe-web` Vite build. There is no separate
mobile UI codebase, and the README is explicit that this is deliberate.

Almost every mature 2026 local-first and on-device-inference library targets
React Native: `llama.rn`, `op-sqlite`, `@powersync/react-native`,
`react-native-executorch`, `@react-native-ai/*`. None of them work in a WebView.

There are three ways out. Only one is right.

| Option | What it means | Verdict |
|---|---|---|
| **Rewrite in Expo / React Native** | Second UI codebase, or port `@ci/fe-web` wholesale | **No.** XL cost, throws away the one-bundle property that makes the current app maintainable, and delays every increment by two quarters. |
| **Do it all in the WebView** | `@powersync/web` on wa-sqlite over IndexedDB or OPFS, WebLLM over WebGPU | **Partial.** PowerSync web works, and the repo already has `@powersync/web` in its Yarn cache. WebGPU inference in WKWebView is not a load-bearing bet: memory ceilings are tighter inside the WebView and WebGPU availability there is inconsistent. |
| **Loopback sidecar** | A native Capacitor plugin runs llama.cpp and exposes an **OpenAI-compatible HTTP endpoint on 127.0.0.1**; the web bundle just changes `apiBase` | **Yes.** |

### Why the sidecar is the right answer

The web app already resolves every call through `buildApiUrl()` against a
configurable origin stored in `localStorage`. That is exactly the seam needed.
Offline mode becomes a **change of base URL**, not a second client.

```
Connected:   buildApiUrl() -> https://appliance.tailnet.ts.net/api/...
Local:       buildApiUrl() -> http://127.0.0.1:8422/api/...
```

The consequences are large and good:

- **One code path.** Every existing page, hook, and query works unchanged in
  local mode against whatever subset the sidecar implements.
- **Token streaming avoids the Capacitor bridge.** Streaming tokens over the
  JSON bridge is slow and awkward. Over loopback HTTP with SSE it is the same
  code the web app already uses for CI-Hub.
- **Contract fidelity is testable.** The sidecar implements a documented subset of
  the CI-Server REST contract, so you can run the same integration tests against
  the appliance and the sidecar.
- **It is incremental.** Ship the sidecar with zero endpoints and grow it. Rung 1
  (Cached) needs read endpoints only. Rung 2 (Local) adds chat completions.

## 1. Target architecture

```mermaid
flowchart TB
    subgraph Phone["Companion Mobile (Capacitor 7)"]
        WV["WKWebView / Android WebView<br/>@ci/fe-web bundle, unchanged"]
        subgraph Native["Native shell"]
            SC["Local Hub sidecar<br/>loopback HTTP on 127.0.0.1"]
            LL["llama.cpp<br/>GGUF, Metal / OpenCL / Hexagon"]
            DB["SQLite + SQLCipher<br/>+ FTS5 + sqlite-vec"]
            OB["Outbox<br/>durable FIFO"]
            EM["Embedding model<br/>EmbeddingGemma 300m"]
        end
    end
    APP["CI-Server appliance<br/>NestJS, Postgres, TimescaleDB"]
    HUB["CI-Hub<br/>Ollama, full models"]

    WV -->|"buildApiUrl()"| SC
    WV -->|"buildApiUrl()"| APP
    SC --> LL
    SC --> DB
    SC --> OB
    SC --> EM
    OB -->|"flush on reconnect"| APP
    DB <-->|"PowerSync working set"| APP
    APP --> HUB
```

The web bundle never knows which backend it is talking to. A single resolver
decides, and everything downstream is unchanged.

## 2. Component decisions

### 2a. The sidecar

A Capacitor plugin, Swift on iOS and Kotlin on Android, that starts an embedded
HTTP server bound to `127.0.0.1` on a random high port, with a per-launch bearer
token injected into the WebView so nothing else on the device can call it.

Endpoints, in build order:

| Phase | Endpoints | Serves |
|---|---|---|
| 1 | `GET /api/health`, outbox management | Rung 0, capture |
| 2 | `GET /api/memory/search`, `/api/memory/context`, `/api/memory/data`, `/api/notes`, `/api/events`, `/api/files` metadata | Rung 1, Cached |
| 3 | `POST /v1/chat/completions` (OpenAI-compatible, SSE), `POST /v1/embeddings` | Rung 2, Local |
| 4 | `POST /tools/invoke` for `localCapable` intents | Rung 2 agent |

Note that CI-Server's memory domain already exposes `GET context`, `GET data`,
`GET node`, `GET search`, `GET stats`. The sidecar reimplements that shape over
local SQLite. Keeping the paths identical is what buys the one-code-path
property, so treat the contract as frozen and version it.

**Server library:** GCDWebServer or a small SwiftNIO server on iOS; NanoHTTPD or
Ktor on Android. Both are boring and well understood. Avoid anything that wants
its own process.

**iOS caveat:** a loopback listener inside your own app is permitted; it is not
a background server and it dies with the app, which is correct behavior here.

### 2b. Inference: llama.cpp

Pick llama.cpp over MLX and LiteRT despite being slower. Measured on iPhone
17 Pro, llama.cpp is about 35% behind MLX-Swift and uses roughly double the
memory on Gemma. That is the price of one engine on both platforms, one model
format (GGUF), and shipped tool calling.

The deciding factor is tool calling. llama.cpp has Jinja chat templates, GBNF
grammars, and JSON-schema constrained decoding. Those are the mechanism by which
a 1B model reliably emits a valid intent call. MLX has no equivalent and is
Apple-only; ExecuTorch's tool-calling issue has been open and unanswered since
April 2025.

**Acceleration policy**, from the NPU measurements in doc 01:

- **Prefill** on the fastest available accelerator: Metal on iOS, OpenCL on
  Adreno 700+, experimental Hexagon HTP where it proves stable on SM8450+.
- **Decode** on CPU or GPU. Never route decode through the NPU: measured decode
  energy on Genie is 2 to 4x CPU.
- Expose the choice in Priya's diagnostics screen, default it, and log the
  measured result.

**iOS entitlements:** enable both `com.apple.developer.kernel.increased-memory-limit`
and `com.apple.developer.kernel.extended-virtual-addressing`. llama.cpp bindings
do not run in the Simulator, so CI must build for device and the existing
Simulator-only iOS CI lane in `mobile-build.yml` needs a companion device lane.

### 2c. Local store: SQLite plus SQLCipher plus FTS5 plus sqlite-vec

One engine for relational memory, keyword search, vector search, and encryption
at rest. On the native side this is a straightforward SQLite build with the
`vec0` extension compiled in; the sidecar owns it, so no JavaScript SQLite
binding is needed at all. That neatly sidesteps the whole
`op-sqlite` versus `expo-sqlite` conflict that plagues the React Native path,
including the open Expo regression where `vec.xcframework` is missing from the
SDK 55 package.

Two things to know about sqlite-vec:

- It is still **v0.1.x alpha**, and its stable path is **brute-force KNN** with
  no ANN index. Query cost is linear in row count.
- Mitigation: FTS5 keyword prefilter, then vector rerank on the candidate set;
  int8 or binary quantization of vectors; and EmbeddingGemma's Matryoshka
  truncation to 128 or 256 dimensions. At 384 dims fp32 a vector is 1,536 bytes,
  so a million chunks is 1.54 GB raw, which is not a phone-scale number without
  quantization.
- Benchmark on the **oldest** supported device before committing to a working-set
  size. Keep libSQL's native ANN index as the documented escape hatch.

### 2d. Sync: PowerSync, with a documented fallback

PowerSync is the right choice and you have already scaffolded it. The backend
`PowerSyncModule`, `PowerSyncTokenService`, `PowerSyncController`, and
`infrastructure/powersync/sync-rules.yaml` exist in worktrees. Finish that work
rather than starting over.

Why PowerSync specifically: it is the only candidate that simultaneously
self-hosts (Open Edition, Docker, no dashboard), has a crash-safe durable
on-device write queue (`ps_crud`, blocking FIFO), and is at a stable 2.x. Zero
explicitly does not support offline writes. ElectricSQL is read-path only.
Turso's offline sync beta states conflict resolution is not yet implemented.

**Three cautions that must be resolved before committing:**

1. **License.** `powersync-service` is **FSL-1.1-ALv2**, which is not OSI open
   source. It forbids offering a competing paid service and converts to
   Apache 2.0 two years per release. CI ships a commercial appliance, so get a
   legal read before this is load-bearing. Note CI-Hub is AGPL, so a mixed
   licensing story already exists and needs to stay coherent.
2. **Source database coupling.** PowerSync Service replicates from Postgres via
   CDC, which requires logical replication enabled. CI-Server is Postgres with
   TimescaleDB hypertables. **Verify hypertable replication behavior explicitly**;
   this is the most likely place the existing scaffold stalled.
3. **Client on Capacitor.** Use `@powersync/web` inside the WebView, which is
   already in the repo's Yarn cache, or drive sync from the native sidecar and
   let the WebView read through the loopback API. **Prefer the sidecar path**: it
   keeps one storage engine, keeps encryption in the keystore, and avoids
   IndexedDB and OPFS quirks in WKWebView.

**MIT-only fallback**, if the FSL read comes back badly: hand-rolled
`pullChanges` and `pushChanges` against CI-Server with a cursor per table, in the
WatermelonDB pattern. More work, no license exposure, and CI-Server already has
the domain structure to expose it cleanly.

### 2e. Merge policy, decided up front

Row-level last-write-wins will silently destroy long-form edits. Define the
policy before choosing the engine, per entity class:

| Entity class | Policy |
|---|---|
| Captures, events, activity, browser-activity | **Append-only.** Never conflict. Client-generated ULID as the primary key so offline inserts never collide. |
| Note and thread bodies | **Yjs CRDT** stored as an opaque update BLOB. PowerSync documents carrying Yjs this way. Yjs is pure JS, runs on Hermes and in a WebView with zero native code. |
| Scalars: titles, tags, flags, people and place attributes | **Field-level last-write-wins** with a per-field `updated_at`. |
| Anything else | **Conflict copy**, in the Obsidian pattern: timestamped and device-labelled, visible to the user. Never a silent overwrite. |
| Deletions | **Tombstones**, matching the soft-delete plus `purge_after` design already chosen for account deletion. |
| Embeddings | **Derived, not synced.** Sync source text plus content hash plus embedding model ID; recompute on device when either changes. |

Do not adopt a whole-database CRDT. You pay merge overhead on rows that will
never conflict, and a memory store is overwhelmingly append-only.

### 2f. Transport: require Tailscale, embed nothing

There is no official Tailscale mobile SDK. `tsnet` is Go-only. `libtailscale` has
Swift bindings, no published releases, and no documented Android bindings. And
the hard blocker: **iOS and Android both allow only one VPN at a time**, so an
embedded WireGuard tunnel would fight the user's own Tailscale app.

CI-Hub already ships Headscale and Tailscale support. Use it:

- Require the Tailscale app, address the appliance by **MagicDNS name**.
- Use Tailscale **Serve** for in-tailnet TLS. Funnel only as an opt-in escape
  hatch. Serve also fixes the Android cleartext problem flagged in DELIVERY.md,
  since a MagicDNS HTTPS origin removes the need for app-wide
  `usesCleartextTraffic`.
- **LAN fast path** via mDNS discovery, with the raced health check below.

**Reachability resolution, the pattern that works:** race, do not detect. On
every network change, fire a 300 to 800 ms health probe simultaneously at the
LAN address and the MagicDNS name, take the first responder, and cache the winner
keyed by network identity. Never branch on SSID, which is permission-gated and
non-unique. This is story A3.

### 2g. Models to ship

| Tier | Model | Size | Why |
|---|---|---|---|
| T1 | **LFM2-1.2B** Q4 | 0.73 GB | Top-tier agent score in Local Agent Bench, 59.7 tok/s on iPhone 17 Pro |
| T1 alt | **Qwen3-0.6B** Q4 | 0.40 GB | Smallest credible tool caller, 62.2 tok/s |
| T2 | **Qwen3-4B-Instruct-2507** Q4 | 2.50 GB | BFCL v3 61.9, 262K context |
| T2 alt | **Gemma 4 E2B** | 2.58 GB LiteRT | Apache 2.0, best first-party mobile numbers, but note over 5B params load at execution |
| T3 | **Qwen3.5-4B** | ~3.4 GB | 97.5% on an independent 40-case tool suite, BFCL v4 50.3 |
| Embeddings | **EmbeddingGemma-300m** Q4 | 278 MB | Under 15 ms for 256 tokens, under 200 MB RAM, Matryoshka truncation to 128 dims |

Do **not** ship Hammer, xLAM, or ToolACE. In an independent deterministic suite
they scored 20% and 15% against Qwen3.5-4B's 97.5%, attributed to chat template
fragility outside their native serving stack.

**Pin one embedding model across phone and appliance.** Mismatched embedding
models produce an incoherent vector space and silently bad retrieval, which is
the worst possible failure mode for a memory product because it looks like the
memory is wrong rather than the plumbing.

**Distribution:** models download in-app behind a progress UI, never bundled.
Play's base module caps at 200 MB and store size penalizes conversion about 1%
per 6 MB under 100 MB.

## 3. Phased delivery

Mapped to the four increments in doc 02.

### Phase 1: Never dead (6 to 8 weeks)

- Sidecar plugin skeleton, loopback server, per-launch bearer token, both
  platforms.
- Durable outbox in SQLite with SQLCipher. Capture writes local first.
- Reachability resolver with the raced probe. Mode indicator in `@ci/fe-web`.
- Flush on reconnect. Android foreground service; iOS
  `BGContinuedProcessingTask` plus foreground opportunistic flush.
- Demo-mode target for App Review, per DELIVERY.md.
- **Exit criteria:** airplane mode for 4 hours with 50 captures, force-quit and
  reboot, then reconnect and reconcile with zero loss. Automated in CI.

### Phase 2: Remembers (8 to 10 weeks)

- Finish PowerSync: token endpoint, sync rules for the working set, native client
  in the sidecar. Resolve the FSL license question and the TimescaleDB
  replication question **before** the sprint starts.
- Read endpoints in the sidecar over local SQLite, matching CI-Server paths.
- FTS5 keyword search offline.
- Merge policy implemented per the table in 2e, including Yjs for note bodies and
  conflict copies.
- Encryption at rest, biometric app-lock, remote revoke and wipe.
- QR pairing deep link, building on the deep-link router already on the roadmap.
- **Exit criteria:** edit the same note on phone and appliance while
  disconnected, reconcile with both versions preserved and a visible conflict
  copy. Store checksum audit reports zero divergence.

### Phase 3: Thinks (10 to 12 weeks)

- llama.cpp integrated into the sidecar, `POST /v1/chat/completions` with SSE.
- Device tiering probe and model picker with measured tok/s.
- EmbeddingGemma plus sqlite-vec, hybrid FTS5 prefilter and vector rerank.
- Grounded local Q and A with citations to local records.
- Thermal and energy governor with the Cooling state and session cost preview.
- Capability gating driven by a `localCapable` flag on the Intent Catalog.
- **Exit criteria:** on the oldest T1 device, a grounded answer streams in under
  2 seconds and a 10-minute session does not thermally terminate. Measured
  battery cost matches the predicted number within 30%.

### Phase 4: Sovereign (ongoing)

- Local intent invocation and queue-for-appliance escalation.
- The **enforcing dispatcher** for destructive and external intents, closing the
  gap named in `vsAppleIntelligence.md` and applying identically in both tiers.
- Data Flow screen with real egress accounting. Sovereign Mode.
- Store checksum audit and repair. Multiple server profiles.
- Offline speech to text.

## 4. What this changes in the existing repos

| Repo | Change |
|---|---|
| **CI-Server** | Freeze and version the memory read contract as the sidecar's target. Add `localCapable` to the Intent Catalog. Finish the PowerSync domain and sync rules. Add client-timestamp-respecting ingest for offline captures. Add device token revoke. Build the account purge job that already blocks submission. |
| **`@ci/fe-web`** | Extend the `apiBase` resolver into a full mode resolver with the raced probe. Add the mode indicator and the mode sheet. Add capability gating driven by intent metadata. Add offline empty and stale states to every list view. This is the largest web-side change and it is mostly UI honesty. |
| **`@ci/fe-mobile`** | New Capacitor plugin: sidecar, SQLite, outbox, llama.cpp, model manager. Device build lane in CI alongside the existing Simulator lane. Both memory entitlements on iOS. |
| **CI-Hub** | Render the pairing QR. Surface tailnet reachability status the app can read. Optionally publish model artifacts through the marketplace so the appliance can seed a phone over LAN, which avoids a multi-gigabyte cellular download. |
| **CI-Portal** | Device registry entries gain a local-data flag and a revoke action. |

## 5. Risk register

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| R1 | **PowerSync FSL license is incompatible with shipping a commercial appliance** | High | Legal read before Phase 2 starts. Keep the WatermelonDB-pattern MIT fallback specified and estimated so the swap is a decision, not a crisis. |
| R2 | **TimescaleDB hypertables do not replicate cleanly into PowerSync CDC** | High | Spike this in week 1 of Phase 2. Likely the reason `powersync-rescue` exists. Fallback: exclude hypertables from the working set entirely; the phone almost certainly does not need raw event streams. |
| R3 | **sqlite-vec brute-force search degrades as memory grows** | Medium | FTS5 prefilter, quantized vectors, dimension truncation, working-set cap. Benchmark on oldest device. libSQL ANN as escape hatch. |
| R4 | **iOS jetsams the app under model plus DB plus embedder** | High | Hold exactly one model resident. Unload on background. Never co-resident LLM and embedder. Both entitlements. Test on real oldest hardware, never Simulator. |
| R5 | **Thermal termination makes local mode feel broken** | High | Governor, Cooling state, short-answer default, session cost preview. Treat 700 to 2,300 tokens as the design budget, not an edge case. |
| R6 | **Store review rejects an app whose backend the reviewer cannot reach** | High | Demo server is already identified in DELIVERY.md as the load-bearing unlock. Build it in Phase 1, not later. |
| R7 | **On-device retention changes the privacy answers on both stores** | Medium | DELIVERY.md already flags this. Re-file the nutrition label and Data Safety form when Phase 2 lands, not when Phase 3 does. |
| R8 | **Capacitor bridge or WebView limits bite in an unanticipated place** | Medium | The sidecar keeps almost everything native and out of the bridge. The remaining bridge traffic is control plane only, which is small and infrequent. |
| R9 | **Small-model answer quality damages trust in the memory itself** | High | Ground every local answer in citations to local records. Prefer extractive over generative. Label the tier on every answer. Offer escalation. A wrong answer attributed to a small local model is recoverable; a wrong answer that looks like the appliance is not. |
| R10 | **Scope creep into a general local chatbot** | Medium | Doc 03 non-goals. The local system prompt is explicitly scoped to the user's memory. |

## 6. Open technical questions

1. **Is the phone a write origin of record offline?** This decides whether E1's
   merge policy is CRDT-heavy or outbox-only, and it is the largest fork in the
   design.
2. **Does `sync-rules.yaml` in the existing worktrees already define the working
   set?** The files are empty on the current branch. Recover the intent from the
   worktree history before rewriting.
3. **Can CI-Hub seed models over LAN?** A 2.5 GB download over cellular is a
   real adoption barrier and the appliance is right there.
4. **Does the memory benchmark suite (CI-Server 1587) run against the sidecar?**
   If the contract is truly identical, the same personas and scorer should
   measure local-tier quality, which would be a genuinely differentiating public
   number and nobody else in the category has one.
