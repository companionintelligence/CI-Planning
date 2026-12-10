---
title: Product Design, Disconnected Mode
status: draft
created: 2026-08-08
tags: [product-design, ux, offline, degradation]
---

# Product Design

## 1. The core design idea: a degradation ladder, not a switch

"Offline" is not a boolean. There are four rungs, and the app must know which one
it is on, tell the user in one glance, and never pretend to be on a higher rung
than it is.

| Rung | Name | Model | Memory | What the user can do |
|---|---|---|---|---|
| 3 | **Connected** | CI-Hub, full models | CI-Server, complete | Everything. Today's product. |
| 2 | **Local** | On-device 1B to 4B | Local working set, encrypted SQLite plus vectors | Capture, read, search, ask grounded questions, run `localCapable` intents |
| 1 | **Cached** | None | Local working set | Capture, read, search. No generation. |
| 0 | **Fresh** | None | Empty | Capture only, queued. Nothing to read yet. |

Rung 0 exists because a brand-new install on a plane must still be able to
capture. Rung 1 exists because roughly a third of the installed base cannot run a
model at all and must not be treated as broken.

The ladder is descended automatically and ascended automatically. The user never
chooses a rung except through Sovereign Mode, which pins to rung 2 or below by
force.

```mermaid
stateDiagram-v2
    [*] --> Fresh
    Fresh --> Cached: first sync completes
    Cached --> Local: model downloaded and device eligible
    Local --> Connected: appliance reachable
    Connected --> Local: appliance unreachable
    Local --> Cached: model unloaded, low memory or thermal
    Connected --> Cached: unreachable and no local model
    Connected --> Local: Sovereign Mode enabled
```

## 2. The mode indicator

One persistent element, top of the app chrome, always visible. Not a banner that
can be dismissed and not a modal.

- **Connected**: appliance name, small solid dot. No extra words.
- **Local**: "On this phone" plus the model name in small type.
- **Cached**: "Offline copy" plus relative age of last sync.
- **Fresh**: "Not synced yet" plus a count of queued captures.

Tapping opens a sheet with three sections: what works right now, what is waiting,
and what changed since the last sync. That sheet is the single place a user goes
to understand state, which means no other screen needs to explain itself.

**Anti-pattern to avoid:** the incumbents' error modals. From doc 01, the top
review complaint across the category is apps that stop responding or throw a
dialog instead of degrading. Degrade visibly and keep going.

## 3. Capability matrix

The app must know, per intent, which rung can serve it. This is an extension of
the CI Intent Catalog already shipped in CI-Server 1575: add a `localCapable`
field alongside the existing `access`, `sensitivity`, `destructive`, and
`external` labels.

| Capability | Fresh | Cached | Local | Connected |
|---|---|---|---|---|
| Capture note, photo, voice | Yes, queued | Yes, queued | Yes, queued | Yes |
| Read recent memory | No | Yes | Yes | Yes |
| Keyword search | No | Yes | Yes | Yes |
| Semantic search | No | No | Yes | Yes |
| Ask a grounded question | No | No | Yes, working set only | Yes, full corpus |
| Summarize a thread | No | No | Yes, short threads | Yes |
| Entity resolution, people and places | No | Read only | Read only | Yes |
| Ingest a connection (Gmail, calendar) | No | No | No | Yes |
| Graph and 3D knowledge view | No | Degraded 2D | Degraded 2D | Yes |
| HBPE forecasts and predictions | No | Last computed | Last computed | Yes |
| Destructive or external intents | No | No | **Queued for confirmation** | Yes, with dispatcher gate |

Two rules make this coherent:

1. **A disabled capability always offers a queue action.** Never a dead button.
   "Ask the appliance when it is back" is a valid answer and produces a
   notification later, per story D7.
2. **Destructive and external intents never execute on rung 2.** They queue.
   This is both a safety property and the natural home for the enforcing
   dispatcher that `vsAppleIntelligence.md` flags as the biggest remaining
   adoption gap.

## 4. Device tiering

From doc 01: Android needs roughly 4x the RAM of iOS for the same model, iOS
per-app limits are far below device RAM, and iOS 27's own on-device tier moves
the bar to 12 GB. Tiering must be measured at runtime, not guessed from a model
name.

| Tier | Device signal | Default model | Working set | Expected experience |
|---|---|---|---|---|
| **T0** | Under 4 GB RAM, or iOS jetsam budget under 1.2 GB | **None** | 30 days | Capture, read, keyword search. No model prompt ever. |
| **T1** | 4 to 8 GB | Qwen3-0.6B or LFM2-1.2B, 0.4 to 0.75 GB | 90 days | Short grounded answers, aggressive context trimming |
| **T2** | 8 GB+, A17 or Snapdragon 8 Gen 3 class and newer | Gemma 4 E2B (2.58 GB LiteRT) or Qwen3-4B-Instruct (2.5 GB) | 90 days plus media thumbnails | Full local Q and A with tool calling |
| **T3** | Tablet, 12 GB+ | Qwen3.5-4B | 365 days | Near-appliance quality on the working set |

T0 is a first-class tier, not a failure state. It covers the Reyes household's
budget Android and any iPhone SE. The design rule is that a T0 device shows no
model UI at all, so the user never experiences a locked feature.

Detect the tier by measuring, on first run: total RAM, a small allocation probe
against the actual jetsam budget on iOS, and a 30-second prefill benchmark. Store
the result. Re-run after OS upgrades.

## 5. The energy and thermal contract

This is a product decision, not an implementation detail, because it changes what
the app is allowed to promise.

From the measurements in doc 01:

- Roughly **0.5 to 1% battery per minute** of sustained decode on a flagship.
- **700 to 2,300 tokens** before a thermal wall on a phone.
- iPhone 16 Pro loses **44%** throughput in the Hot state, and the OS can
  terminate GPU inference outright.
- Galaxy S24 Ultra's governor floored the GPU at iteration 6 and killed the run.
- **NPU for prefill, CPU or GPU for decode.** NPU decode costs 2 to 4x more
  energy than CPU.

The product rules that follow:

1. **No background local generation, ever.** iOS forbids it in practice and
   Android makes it a battery liability. Local generation is always
   foreground and always user-initiated.
2. **Budget a session, not a token.** Before starting a generation that the
   governor predicts will exceed a threshold, show the cost: "This will take
   about 40 seconds and roughly 3% battery." Users tolerate cost they can see.
3. **Cool down visibly, never fail.** On approaching the thermal ceiling, the app
   finishes the current answer at reduced speed, then shows a Cooling state with
   a countdown, and offers to queue the rest for the appliance. It does not throw.
4. **Answer short by default locally.** Cap local responses and prefer extractive
   answers with citations over long generation. This is also better product: a
   memory assistant should quote your own records, not paraphrase them.
5. **Never generate below 20% battery** without an explicit confirm.

## 6. Trust surface

CI's whole thesis is sovereignty, so the app should make the data flow legible
rather than assert it. Doc 01 found that *knowing* whether a platform uses your
data predicts protective action roughly twice as strongly as concern alone, and
that "no human ever reads this" is worth 11.20 per month while "we do not train
on your data" is worth 2.97.

Three surfaces:

1. **Data Flow screen.** Per session and per day: bytes to none, bytes to your
   appliance by name, bytes to any named external provider. Real accounting from
   an egress hook, not copy.
2. **Sovereign Mode toggle.** Hard-disables all non-loopback egress. Visible in
   the mode indicator. The appliance itself counts as egress and is shown as
   such, honestly, because a tailnet hop is still a hop.
3. **Per-intent labels made visible at the point of use.** When an intent is
   `external`, the confirmation names the destination before it runs.

## 7. Onboarding

Setup friction is the defining complaint of the gateway tier. The design goal is
that a non-technical household member completes pairing in under 90 seconds
without typing anything.

1. **Open the app.** Immediately usable in Fresh mode. Capture works before any
   account exists. This is the most important onboarding decision in the plan.
2. **One tap: Try the demo.** Hits the seeded HTTPS CI-Server. Also the App
   Review unlock from DELIVERY.md.
3. **Scan to pair.** CI-Hub and CI-Server render a QR encoding
   `companion://pair?origin=...&token=...`. One scan replaces URL typing,
   health-checking, and API-key entry.
4. **Remote access check.** The app tests reachability off-LAN. If it fails, it
   offers the CI-Hub Headscale or Tailscale flow in plain language with a deep
   link into the Tailscale app. It does not use the word tailnet.
5. **Working set download.** Runs in the background with visible progress. The
   app is fully usable during it.
6. **Model offer, only on T1 and above.** Framed as "make it work without your
   appliance," with the download size and what it enables. Skippable, and
   re-offerable later. Never shown on T0.

## 8. What we deliberately are not building

Naming the non-goals is as important as the goals, because each of these is a
plausible-sounding trap identified in the research.

- **A general-purpose local chatbot.** That category is free, saturated, and
  owned by Google and Apple. Companion's local model exists to answer questions
  about *your memory*, and its prompt should make that scope explicit.
- **A phone-hosted gateway.** OpenClaw refuses this for good reasons: thermals,
  background limits, and battery. The appliance stays the brain.
- **Local ingestion of connections.** Gmail and calendar sync stay on the
  appliance. The phone is a capture and read surface, not an ETL host.
- **An always-on ambient agent.** Ruled out by iOS background policy and by the
  0.5 to 1% per minute battery figure. Anything ambient runs on the appliance and
  notifies the phone.
- **Apple Foundation Models as the primary local engine.** The 4,096-token total
  context is fatal for a memory-grounded, tool-calling agent. Use it
  opportunistically for classification, short summarization, and its 512-dim
  embeddings, never as the main path.
- **A second mobile UI codebase.** The Capacitor decision to ship one web bundle
  is correct and should survive this plan. See doc 04.
