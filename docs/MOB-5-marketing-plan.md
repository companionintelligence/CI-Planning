---
title: Marketing Plan, Disconnected Mode
status: draft
created: 2026-08-08
tags: [marketing, positioning, pricing, launch, ci-computer]
---

# Marketing Plan

## 1. Positioning

### The claim

**Your memory does not need permission.**

Companion is the only personal AI whose memory keeps working, and keeps
recording, when the network does not.

### Why this claim and not the obvious one

The obvious claim is "the model runs on your phone." Do not make it. Three
reasons, all from the research in doc 01:

1. Apple and Google both give developers a free on-device model with tool
   calling. Samsung committed core Galaxy AI as free indefinitely. On-device
   inference is now an OS feature, not a product.
2. Two products in the entire category charge money for local inference, at 4.99
   and 19.99 one time. That is the ceiling on that claim.
3. Only 3% of US households pay for any AI service, and willingness to pay extra
   for AI features on a phone fell from 6% to 3% between 2024 and 2026.

What nobody else has is **a memory that predates the session**. Every product in
the local chat tier starts from scratch every time. Open Minis has the best mobile
agent in the category and ships no model and no memory of you. OpenClaw's docs
state plainly that chat never lands on the phone. That gap is CI's.

### The frame

Disconnected mode is not a new product. It is **Companion Memory keeping its
promise when the appliance is out of reach**. Marketed as a reliability property
of something you already own, it costs nothing to explain and it strengthens the
appliance rather than competing with it.

### Positioning statement

> For people who keep their own AI, Companion is the personal memory that stays
> with you. Unlike assistants that go blank the moment the network does,
> Companion keeps reading, keeps recording, and keeps answering from your own
> history, on your phone, with nothing leaving it.

### Three proof points, in priority order

1. **No human ever reads this.** The discrete-choice study found this is worth
   11.20 per month, versus 2.97 for "we do not train on your data." Nearly every
   privacy brand leads with the cheap claim. Lead with the expensive one.
2. **Show the data flow, do not assert it.** The same research found that
   *knowing* how your data is handled predicts protective action about twice as
   strongly as concern does. The Data Flow screen in doc 03 is the marketing
   asset, not a feature.
3. **It kept working.** A single demonstrable moment: airplane mode, ask a
   question about last month, get a cited answer from your own records.

### What we say about Apple

Apple's on-device model has a **4,096-token total context**, shared across system
instructions, history, and tool output. That is a fact from Apple's own docs and
it is the cleanest technical argument CI has: a memory-grounded assistant cannot
fit your life into four thousand tokens. Combine it with the WWDC 2026 finding
already in CI's competitive intel, that Siri is powered by Gemini, and the
sovereignty argument makes itself.

Say it as an architecture comparison, never as an attack.

## 2. Pricing

### Recommendation: do not price the app

| Component | Price | Rationale |
|---|---|---|
| **Companion Mobile app** | **Free** | Zero is the permanent floor. Charging invites comparison to PocketPal at free and Private LLM at 4.99. |
| **Disconnected mode** | **Included in Companion Memory** | It is a reliability property of the appliance, not an add-on. Charging for it says the base product is unreliable. |
| **Companion Core appliance** | Existing hardware price | Unchanged. |
| **Service Life agreement, 2027.1 LTS** | Existing annual SLA | **This is where disconnected mode is monetized.** Offline continuity is an uptime property. Put it in the SLA. |

### Why this is the right structure

The research is unambiguous that subscriptions in this category belong to vendors
absorbing per-use compute. Brave, Venice, DuckDuckGo, Proton, Omi, and Nabu Casa
all run servers. A pure on-device feature has no recurring cost, so a recurring
charge reads as rent.

But CI is not a pure on-device company. It sells an appliance with a service
life. **Disconnected mode belongs in the LTS story**, where it converts from a
feature into a guarantee, and where the existing SLA parameters already being
defined (uptime targets, gateway backup, failure rates) have a natural new line:

> **Continuity guarantee.** With the Companion mobile app paired, capture and
> recall remain available during any appliance outage, planned or unplanned, and
> no captured data is lost. Reconciliation on restore is verified by checksum.

That sentence is worth more than a 9.99 subscription, because it turns a
reliability anxiety into a contractual promise, and it is a promise no cloud
assistant can make at all.

### The free tier that unlocks the funnel

The one place a free app earns its keep is the **demo mode** already required for
App Store review. Reframe it: a hosted, seeded CI-Server that lets someone
experience Companion Memory before buying hardware. It is a review unlock and a
top-of-funnel asset in the same build.

Nabu Casa at 6.50 per month is the closest analogue and the right benchmark if
you ever do want a hosted tier.

## 3. Audience and message

Mapped to CI's four existing lenses.

| Segment | What they notice first | The line that lands | The objection to pre-empt |
|---|---|---|---|
| **Indie** (Dana) | That it did not break on the subway | "Your memory does not need permission." | "Is the local answer worse?" Answer with citations and an honest tier label. |
| **Entrepreneur** (Marcus) | That nothing was lost on site | "Capture that cannot drop. Verified on reconnect." | "What if it fails silently?" Answer with the outbox count and the checksum audit. |
| **Hobbyist** (Priya) | The model picker and tok/s readout | "Pick the model. See the numbers. Run the benchmark yourself." | "Is this just a llama.cpp wrapper?" Answer with the memory benchmark suite run against the local tier. |
| **Tech Fam** (Reyes) | That it worked without anyone helping | "It just keeps working." | "Will it work on our old phone?" Answer with T0 as a first-class tier, no locked features. |

### Language rules

- Say **appliance**, **your Companion**, or **home**. Never "server" in consumer
  copy.
- Say **offline copy** and **on this phone**. Never "cached" or "degraded."
- Never use the word **tailnet** in consumer copy.
- Never claim "runs entirely on your phone" while any bytes reach the appliance.
  Say what is true, per byte, and let the Data Flow screen prove it.

## 4. Launch sequence

Tied to the four engineering increments in doc 04. Each increment is a marketable
moment, which is a good reason to keep them separate.

### Moment 1: "It does not break" (end of Phase 1)

- **Audience:** existing Companion Core owners. Not public.
- **Channel:** release notes, CI-Docs, a short post on ci.computer.
- **Asset:** a 20-second screen recording, airplane mode toggled on mid-session,
  capture continues, reconnect, everything syncs.
- **Metric:** percentage of sessions that encounter an unreachable appliance and
  still complete a capture. Baseline is currently zero.

### Moment 2: "It remembers" (end of Phase 2)

- **Audience:** owners plus the self-hosted and local-first communities.
- **Channel:** ci.computer blog through the existing content pipeline, plus
  Hobbyist-facing forums. This is the first genuinely public moment.
- **Asset:** a technical post on the merge policy. The conflict-copy design, the
  derived-not-synced embeddings, and the checksum audit are the kind of detail
  that earns credibility with Priya and gets shared.
- **Metric:** conflict rate, and reconciliation failures per thousand syncs. Ship
  the number publicly.

### Moment 3: "It thinks" (end of Phase 3)

- **Audience:** public. App Store and Play launch.
- **Channel:** the full pipeline. Blog, social set, and a pitch to the outlets
  that covered Open Minis, since they have demonstrated appetite for exactly this
  story. MacStories covered Open Minis in July 2026.
- **Asset:** the head-to-head. Run the existing CI-Server memory benchmark suite
  against the local tier and publish the number alongside the appliance number.
  **Nobody in this category has a published memory benchmark.** That is the
  single most differentiating asset available, and the harness already exists.
- **Metric:** local answer acceptance rate, and escalation-to-appliance rate.

### Moment 4: "Sovereign" (Phase 4)

- **Audience:** the privacy and sovereignty conversation broadly.
- **Channel:** the Apple Intelligence architecture comparison, published.
- **Asset:** the Data Flow screen, demonstrated live. "Here is the app, here is
  the byte counter, here is zero."
- **Metric:** Sovereign Mode adoption among active users.

## 5. Content plan

Six posts, sequenced with the launch moments, all through the existing pipeline.

| # | Working title | Segment | Wedge | Moment |
|---|---|---|---|---|
| 1 | What happens to your AI assistant when the network goes down | Indie | Sovereignty | 1 |
| 2 | We measured what it actually costs to run an LLM on a phone | Hobbyist | Technical credibility | 2 |
| 3 | Why your assistant should quote you, not paraphrase you | Indie | Memory as the product | 2 |
| 4 | Four thousand tokens is not a memory | Entrepreneur | vs Apple Intelligence | 3 |
| 5 | We benchmarked our phone against our appliance, here are both numbers | Hobbyist | Proof | 3 |
| 6 | The continuity guarantee, what our SLA now promises | Entrepreneur | Service Life | 4 |

Post 2 is the highest-leverage piece. The measured battery, thermal, and NPU
findings in doc 01 are genuinely novel synthesis in this space, several of them
counter-intuitive, and the audience that shares them is exactly Priya. Publishing
real numbers, including the unflattering ones, is the fastest way to earn
technical credibility, and it costs nothing because the numbers are already
gathered.

## 6. Store listing

Both stores, drafted against the DELIVERY.md checklist.

- **Name:** "Companion" is extremely crowded on both stores. DELIVERY.md already
  flags this. Recommend **"Companion Memory"** as the display name: it is more
  likely to clear, it matches the CI-Server product name, and it says what the
  app does.
- **Subtitle:** "Your memory, on your terms."
- **First screenshot** carries the whole listing. Make it the offline moment: the
  mode indicator reading "On this phone" above a real answer with citations.
- **Description opening line:** "Companion Memory keeps your notes, moments, and
  history on hardware you own. When your network is gone, it keeps working."
- **Honest privacy answers.** Because data is transmitted to the user's appliance
  it counts as collected. Declare it, explain the self-hosted architecture in
  review notes, and once Phase 2 lands, re-file for on-device retention. The
  cleartext issue flagged in DELIVERY.md is resolved by moving to Tailscale Serve
  and MagicDNS, which lets the "encrypted in transit" answer be truthfully yes.
- **Age rating:** 17 plus, per DELIVERY.md, to avoid COPPA and Play Families
  restrictions on an open LLM surface.
- **Accessibility** is a differentiator here, not just compliance. PocketPal has
  unlabeled VoiceOver elements and Private LLM crashes with VoiceOver enabled.
  Ship a clean accessibility pass and say so in the listing. The European
  Accessibility Act makes it mandatory for EU sales anyway.

## 7. Metrics

| Metric | Definition | Target at Phase 3 |
|---|---|---|
| **Offline session completion** | Sessions starting while unreachable that produce a capture, read, or answer | Above 90% |
| **Capture loss rate** | Captures queued offline that never reach the appliance | **Zero.** Any nonzero value is a P0 incident. |
| **Reconciliation conflict rate** | Syncs producing a conflict copy per thousand | Under 5 |
| **Local answer acceptance** | Local answers not followed by an escalation or rephrase | Above 60% |
| **Time to first token, local** | Median on the oldest T1 device | Under 2 s |
| **Battery per session** | Median percentage per local generation session | Under 3% |
| **Thermal termination rate** | Local sessions ending in a Cooling state | Under 5% |
| **Pairing completion** | Users who start pairing and finish | Above 85% |
| **T0 satisfaction** | Retention of devices that cannot run a model | Within 10% of T2 |

The last one matters most and is the one a team would forget. If T0 users churn,
the design failed, because it means the app treats a third of the install base as
second class.

## 8. What we do not do

- **No comparison ads against PocketPal or Open Minis.** Different products, and
  Open Minis is open source and well liked. Cite it respectfully if asked.
- **No fear marketing.** The research shows awareness converts, concern does
  not, and CI's brand voice is hopeful rather than fear-framed.
- **No "AI on your phone" framing.** It puts CI in a free, commoditized
  category owned by Apple and Google.
- **No launch of Phase 3 before Phase 1 and 2 are stable.** A local model on top
  of an unreliable capture path is a worse product than no local model, and the
  review damage is hard to undo.
