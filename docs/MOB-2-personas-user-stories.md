---
title: Personas and User Stories, Disconnected Mode
status: draft
created: 2026-08-08
tags: [personas, user-stories, mobile, offline]
---

# Personas and User Stories

Four personas, mapped to CI's existing audience lenses (Indie, Entrepreneur,
Hobbyist, Tech Fam). Thirty-one stories, each with acceptance criteria and a
priority. Priorities are P0 (disconnected mode is a lie without it), P1 (needed
for a credible v1), P2 (makes it good), P3 (later).

---

## Personas

### P1. Dana, the Sovereign Commuter (primary, Indie lens)

Bought a Companion Core because she does not want her life in someone else's
datacenter. Commutes 50 minutes each way on transit with patchy signal. Uses
Companion to capture thoughts, look up what she told someone last month, and
prep for meetings.

- **Devices:** iPhone 16 Pro, 8 GB RAM, iOS 26. Appliance at home on a tailnet.
- **Connectivity reality:** appliance reachable maybe 60% of her waking hours.
- **What she actually wants:** to stop being punished for leaving the house.
- **Her failure today:** the app is a white screen with a server error on the
  subway. She stops trusting it and goes back to Apple Notes.
- **Quote:** "I paid for a computer that lives in my closet so I would not be
  dependent on anyone. Then the app is dependent on my closet."

### P2. Marcus, the Field Operator (Entrepreneur lens)

Runs a small construction and inspection business. On sites with no signal for
hours. Captures photos, voice notes, and measurements that must land in the
memory. Bills clients from what Companion remembers.

- **Devices:** Galaxy S25 Ultra, 12 GB RAM, plus a cheap Android tablet in the
  truck. Appliance in the office.
- **Connectivity reality:** zero for four to six hours at a stretch, then LTE.
- **What he actually wants:** capture that never drops, and confidence that
  nothing was lost.
- **His failure today:** he does not use the app on site at all because he
  cannot tell whether a capture saved.
- **Quote:** "If I cannot see the little checkmark, I write it on my hand."

### P3. Priya, the Tinkerer (Hobbyist lens)

Runs the appliance, reads the sync rules, has opinions about quantization. Will
be the first to notice if the local model is worse and the first to write about
it. Also the person who evangelizes CI in forums.

- **Devices:** Pixel 10 Pro plus an iPhone 17 Pro test device. Runs Ollama on a
  desktop too.
- **Connectivity reality:** deliberately tests airplane mode.
- **What she actually wants:** to choose the model, see the numbers, and
  understand exactly what is happening.
- **Her failure today:** nothing to tinker with, so she tinkers with OpenClaw
  instead.
- **Quote:** "Just tell me which model and how many tokens per second. I will
  decide if that is good enough."

### P4. The Reyes Household (Tech Fam lens)

Two adults, two teens, one appliance, four phones. Non-technical. They do not
know what a tailnet is and should never need to. Someone is always on a plane,
at a school event, or in a basement.

- **Devices:** mixed, including a 4 GB budget Android and an iPhone SE.
- **Connectivity reality:** unpredictable and per-person.
- **What they actually want:** it just works, and nothing embarrassing leaves
  the house.
- **Their failure today:** two of four devices cannot run any local model at
  all, and the app has no story for them.
- **Quote:** "Why does it say error?"

---

## Epic A. Never show a dead app (P0)

The whole plan fails if the app is unusable while disconnected. This epic is the
floor.

| # | Story | Acceptance criteria | Priority |
|---|---|---|---|
| A1 | As Dana, when the appliance is unreachable, I want the app to open to my recent memory instead of an error, so I still get value on the subway. | Cold launch with no network renders the last-synced Feed within 2 s. No error modal. A single non-blocking status chip reads "Offline, showing local copy." | **P0** |
| A2 | As Dana, I want to know at a glance which of the three tiers I am on (appliance, local, cached), so I can trust what I am reading. | A persistent, tappable mode indicator shows one of: Connected, Local, Cached. Tapping opens a plain-language explanation of what works in this mode. | **P0** |
| A3 | As the Reyes household, I want the app to reconnect silently when the appliance comes back, so nobody has to do anything. | On network change, the app races LAN and tailnet health checks with a 300 to 800 ms timeout, promotes to Connected automatically, and flushes the outbox without user action. | **P0** |
| A4 | As Marcus, I want every screen to tell me honestly whether the data is current, so I do not quote a client from a stale record. | Every list and detail view shows a relative "as of" timestamp when not Connected. Records edited locally and not yet confirmed are visually distinct. | **P0** |
| A5 | As Priya, I want a diagnostics screen that shows the real state, so I can debug my own setup. | Shows resolved apiBase, last successful sync, outbox depth, local DB size, model loaded, and the last three connection attempts with outcomes. | P1 |

## Epic B. Capture must never drop (P0)

The single highest-value offline behavior, and the one with the clearest business
consequence.

| # | Story | Acceptance criteria | Priority |
|---|---|---|---|
| B1 | As Marcus, I want to capture a note, photo, or voice memo with no signal and be certain it is safe. | Capture writes to local durable storage before the UI confirms. Confirmation appears within 200 ms. Survives force-quit and device reboot. | **P0** |
| B2 | As Marcus, I want to see how many captures are waiting to sync. | Outbox count is visible from the home surface. Tapping shows the queued items with timestamps and per-item state. | **P0** |
| B3 | As Marcus, I want captures to upload automatically and in order when signal returns, without me watching. | FIFO flush on reconnect. Large media uploads resume rather than restart. Android uses a foreground service with a visible notification; iOS uses a user-initiated `BGContinuedProcessingTask` plus opportunistic foreground flush. | **P0** |
| B4 | As Marcus, I want a clear, actionable error if something cannot sync, not a silent failure. | Failed items move to a Needs Attention state with a reason and a retry action. Nothing is discarded silently. Failures are counted in diagnostics. | **P0** |
| B5 | As Dana, I want offline captures to carry the right timestamp and location, not the time they synced. | Captured-at time and, where permitted, coarse location are recorded at capture time and preserved through sync. Server ingest respects client timestamps. | P1 |
| B6 | As Priya, I want to know the outbox has a bound and what happens when it fills. | Documented cap on outbox size and media bytes, a visible warning at 80%, and a defined policy at 100% that never silently drops user data. | P1 |

## Epic C. Read my memory offline (P1)

| # | Story | Acceptance criteria | Priority |
|---|---|---|---|
| C1 | As Dana, I want my recent notes, threads, people, and events available offline. | A defined working set syncs to the device: last 90 days of notes and threads, all people and places, last 30 days of events. Configurable window. | **P1** |
| C2 | As Dana, I want to search my local memory offline. | Full-text search over the local working set returns in under 300 ms on a mid-tier device. Search UI is identical to online. | **P1** |
| C3 | As Dana, I want semantic search offline, not just keyword. | Local vector search over embedded working-set chunks. Hybrid: keyword prefilter, then vector rerank. Same embedding model as the appliance, pinned by ID. | P2 |
| C4 | As Priya, I want to choose how much of my memory lives on the phone. | Settings expose the working-set window and an estimated size in MB before applying. Changing it triggers an incremental resync, not a full one. | P2 |
| C5 | As the Reyes household, I want the local copy to be protected if the phone is lost. | Local database is encrypted at rest with a key in the platform keystore. Optional biometric app-lock gates access. Remote revoke from the appliance invalidates the device's token and wipes local data on next launch. | **P1** |
| C6 | As Marcus, I want files and photos I captured to be viewable offline. | Locally captured media is readable offline unconditionally. Server-side media is thumbnail-cached, with full assets fetched on demand and an explicit "not available offline" state. | P2 |

## Epic D. Think offline (P1 to P2)

This is the local model epic. Note that it is deliberately ranked below capture
and read. A local model on top of no local memory is a worse PocketPal.

| # | Story | Acceptance criteria | Priority |
|---|---|---|---|
| D1 | As Dana, I want to ask a question about my own memory while offline and get a grounded answer. | Local model answers using local retrieval. Every answer cites the local records it used. Answer begins streaming within 2 s on an 8 GB device. | **P1** |
| D2 | As Dana, I want the app to be honest when the local model cannot do something. | Capability gating: intents the local tier cannot serve are visibly disabled with a reason, and offer "queue for the appliance" instead of failing. | **P1** |
| D3 | As the Reyes household, I want the app to work on our cheap phone even though it cannot run a model. | Device tiering: devices below the RAM threshold get Tier 0, capture plus read plus search, with no model download prompt and no degraded-feature nagging. | **P1** |
| D4 | As Priya, I want to pick the model and see real numbers. | Model picker lists tier-appropriate models with size, RAM requirement, and measured tokens per second on this device after first run. Shows a live tok/s readout during generation. | P2 |
| D5 | As Dana, I want a long local session not to cook my phone or drain my battery. | A thermal and energy governor caps sustained generation, surfaces a "cooling down" state rather than terminating, and warns before a session likely to cost more than 10% battery. See the 700 to 2,300 token thermal window in doc 01. | **P1** |
| D6 | As Priya, I want the local agent to call the same intents the appliance exposes. | The local tier consumes the same CI Intent Catalog, with a `localCapable` flag per intent. Tool schemas are identical, so a conversation started locally can be replayed against the appliance. | P2 |
| D7 | As Dana, I want a question the local model could not answer well to be escalated when I get home. | Unresolved questions queue as a "pending on appliance" item and produce a notification with the better answer when the appliance responds. | P2 |
| D8 | As Marcus, I want voice capture transcribed offline. | On-device speech to text produces a transcript locally, stored with the audio, re-transcribed server-side on sync if the appliance model is better. | P3 |

## Epic E. Reconcile without losing anything (P1)

| # | Story | Acceptance criteria | Priority |
|---|---|---|---|
| E1 | As Dana, when I edit a note offline and it also changed on the appliance, I want to not lose either version. | Per-entity merge policy is defined and enforced. Long-form text merges rather than overwrites. Anything unmergeable produces a visible conflict copy, in the Obsidian pattern, never a silent last-write-wins. | **P1** |
| E2 | As Priya, I want to be able to verify the phone and appliance actually agree. | A store-level checksum comparison, in the Logseq pattern, reports divergence with a per-table breakdown and a repair action. | P2 |
| E3 | As Dana, I want deletions to behave sanely across offline edits. | Delete is a tombstone, never a hard row removal, on the client. Server purge respects the existing soft-delete plus `purge_after` design already chosen for account deletion. | **P1** |
| E4 | As Priya, I want embeddings not to bloat my sync. | Embeddings are derived, not synced. Source text plus a content hash plus the embedding model ID sync; the phone recomputes locally when either changes. | P2 |
| E5 | As Marcus, I want a slow first sync not to block me from using the app. | Working-set sync is incremental and prioritized: most recent first, metadata before media. The app is usable during the initial sync, with visible progress. | P1 |

## Epic F. Setup a human can complete (P1)

Setup friction is the defining complaint of the entire gateway tier. This epic is
competitive differentiation, not polish.

| # | Story | Acceptance criteria | Priority |
|---|---|---|---|
| F1 | As the Reyes household, I want to pair the app to our appliance by scanning a code, not typing a URL. | QR pairing via a `companion://pair?origin=...&token=...` deep link rendered by CI-Server and CI-Hub. One scan, no typing. Builds on the deep-link router already on the roadmap. | **P1** |
| F2 | As the Reyes household, I want remote access to work without learning what a VPN is. | Onboarding detects whether the appliance is reachable off-LAN and, if not, walks the user through the CI-Hub Headscale or Tailscale flow in plain language with a single deep link into the Tailscale app. | P1 |
| F3 | As Dana, I want to try the app before I own an appliance. | Demo mode against a seeded, HTTPS-only hosted CI-Server, reachable in one tap. This is also the load-bearing unlock for App Store and Play review, per DELIVERY.md. | **P0 for launch** |
| F4 | As Priya, I want to point the app at a second appliance without wiping the first. | Multiple named server profiles, each with its own local store and outbox. Switching profiles does not destroy data. | P3 |

## Epic G. Prove the privacy claim (P2)

| # | Story | Acceptance criteria | Priority |
|---|---|---|---|
| G1 | As Dana, I want to see, in the app, that nothing left my device. | A Data Flow screen shows, for the current session, exactly which destinations received bytes: none, this appliance, or a named external provider. Backed by an actual egress accounting hook, not a marketing claim. | P2 |
| G2 | As Priya, I want a per-intent privacy label enforced, not just displayed. | The existing `access`, `sensitivity`, `destructive`, `external` labels are enforced by a dispatcher that gates execution, closing the gap flagged in `vsAppleIntelligence.md`. Applies identically in local and connected tiers. | P2 |
| G3 | As Dana, I want an airplane-mode assertion I can trust. | A user-facing Sovereign Mode toggle that hard-disables all non-loopback egress at the network layer, verifiable in the Data Flow screen. | P2 |

---

## Prioritized build order

The stories above collapse into four shippable increments:

1. **Increment 1, "Never dead."** A1 to A4, B1 to B4, F3. The app stops being a
   white screen and stops losing captures. No local model, no local search.
2. **Increment 2, "Remembers."** C1, C2, C5, E1, E3, E5, F1. Local read and
   keyword search with a real merge policy.
3. **Increment 3, "Thinks."** D1 to D3, D5, C3. Local model, grounded on local
   retrieval, with device tiering and a thermal governor.
4. **Increment 4, "Sovereign."** D6, D7, E2, E4, G1 to G3, D4, F2, F4.

Rationale for the order: increments 1 and 2 deliver most of the user value and
carry almost none of the battery, thermal, memory, or store-review risk that
increment 3 carries. If increment 3 slips a quarter, the product is still good.
If increment 1 slips, nothing else matters.
