---
title: Companion Mobile, Disconnected Mode
status: draft
owner: Liam Broza
created: 2026-08-08
pillar: CI Product
horizon: 2026.2 through 2027.1 LTS
tags: [mobile, offline, local-first, ci-server, ci-hub, strategy]
---

# Companion Mobile, Disconnected Mode

Strategic product plan for making the Companion mobile app work when neither
**CI-Hub** (LLM hosting) nor **CI-Server** (memory and database API) is reachable.

## The one-sentence finding

The on-device LLM chat app category is saturated, free, and permanently
commoditized by Apple and Google, so CI should not ship an offline mobile app as
a product; it should ship **disconnected mode as a reliability property of
Companion Memory**, where the differentiator is not that a model runs on the
phone but that *a memory that already exists stays available and keeps
accumulating* while the appliance is out of reach.

## What is actually true today

| Fact | Source |
|---|---|
| The mobile app is a **Capacitor 7 thin shell** wrapping the `@ci/fe-web` Vite build, not React Native | `frontend/apps/mobile/README.md` |
| It resolves its API origin from `localStorage` and routes everything through `buildApiUrl()` in `@ci/common` | `capacitor.config.ts`, `@ci/common` |
| Both iOS and Android build green; neither has shipped to a store | `DELIVERY.md` |
| **Nothing works offline.** There is no read cache, no local model, no local database | `DELIVERY.md` roadmap, "Offline read cache" is unstarted |
| PowerSync is **half-scaffolded**: `GET /api/powersync/token`, `PowerSyncModule`, and `sync-rules.yaml` exist in worktrees; the client is unwired | `backend/apps/api/src/domains/powersync/`, `infrastructure/powersync/` |
| CI-Server exposes 33 backend domains over GraphQL, REST, and MCP, backed by Postgres and TimescaleDB hypertables | `backend/apps/api/src/domains/` |
| Inference already goes through an `llm` domain with `OllamaService` and `OllamaController` | `backend/apps/api/src/domains/llm/` |
| The model-tier router (on-device versus cloud) was **removed and is marked for redesign** | `vsAppleIntelligence.md`, P1 row |
| A `powersync-rescue` worktree exists, implying a prior attempt that stalled | `~/devel/ci-mobile-worktrees/` |

The Capacitor detail matters more than anything else in this plan. Nearly every
mature on-device inference and local-first library in 2026 targets React Native,
not a WebView shell. Section 04 resolves that with a loopback sidecar rather than
a rewrite.

## The plan in five documents

| Doc | Covers |
|---|---|
| [01-competitive-landscape.md](./MOB-1-competitive-landscape.md) | Every product in the category: architecture, models, device support, features, pricing, measured battery and thermal data |
| [02-personas-and-user-stories.md](./MOB-2-personas-user-stories.md) | Four personas, thirty-one user stories with acceptance criteria, prioritized |
| [03-product-design.md](./MOB-3-product-design.md) | The four-rung degradation ladder, mode UX, trust surface, capability matrix |
| [04-tech-implementation.md](./MOB-4-tech-implementation.md) | Loopback sidecar architecture, stack decisions, model tiers, four phases, risk register |
| [05-marketing-plan.md](./MOB-5-marketing-plan.md) | Positioning, pricing, launch sequence, messaging, channel plan |

## Three decisions this plan asks you to make

1. **Do not monetize the app.** Disconnected mode ships free inside Companion
   Memory and is priced into the appliance and the LTS service agreement. The
   evidence is in 01: nobody has ever sold a subscription for compute that
   happens on the user's own device, and the two products that charge for local
   inference charge 4.99 and 19.99 once.

2. **Build the sidecar, not the rewrite.** Keep Capacitor. Add a native plugin
   that runs llama.cpp behind a loopback OpenAI-compatible endpoint on
   `127.0.0.1`, so the web bundle keeps exactly one code path and offline mode
   becomes a change of `apiBase`, not a second client. Details in 04.

3. **Lead with continuity, not with local inference.** The claim that survives
   contact with Apple and Google is "your memory is still there and still
   recording," not "the model runs on your phone." Positioning in 05.

## Open questions for you

- Is the phone allowed to be a **write origin of record** while offline, or must
  every write be provisional until the appliance confirms? This decides whether
  the sync design is CRDT-shaped or outbox-shaped, and it is the single largest
  fork in section 04.
- Does disconnected mode need to work for a user who has **never** paired an
  appliance (a demo and trial path), or only for a paired user who is
  temporarily away? The first doubles the scope and unlocks App Store review.
- Is Tailscale a **hard prerequisite** you are willing to state in onboarding?
  CI-Hub already ships Headscale and Tailscale, so this is nearly free, and it
  removes an entire class of NAT and discovery work.
