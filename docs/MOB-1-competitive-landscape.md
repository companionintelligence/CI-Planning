---
title: Competitive Landscape, Offline and Local Mobile AI
status: draft
created: 2026-08-08
tags: [competitive-intel, mobile, offline, pricing, benchmarks]
---

# Competitive Landscape

Every product that could plausibly be called "an AI assistant on a phone that
works without the cloud," verified August 2026. Figures marked *unverified* could
not be confirmed on a primary source; do not put them in a deck.

## 1. The category splits into five architectures

The word "offline" hides five genuinely different products. Getting this taxonomy
right is most of the strategy work.

| Tier | Where the model runs | Where the agent loop runs | Where the data lives | Example |
|---|---|---|---|---|
| **A. Local chat UI** | Phone | No loop | Phone | PocketPal AI, ChatterUI, fullmoon |
| **B. Local agent** | Phone | Phone | Phone | Google AI Edge Gallery (Agent Skills), PokeClaw |
| **C. Remote-model agent** | Cloud API | Phone | Phone | Open Minis, Cherry Studio App |
| **D. Gateway node** | Home server | Home server | Home server | OpenClaw iOS/Android, Home Assistant, **Companion Mobile today** |
| **E. Private cloud** | Vendor server | Vendor server | Vendor server | Proton Lumo, Venice, Brave Leo, DuckDuckGo |

Companion Mobile is squarely a **Tier D** product today. The ask in this plan is
to make it degrade gracefully into **Tier A, then B**, without losing D.

Critically, **nobody currently ships A plus B plus D in one app**. Open Minis has
the best agent and no local model. PocketPal has a local model and no agent.
OpenClaw has the best gateway and refuses to host it on the phone. That
intersection is the opening.

## 2. Master comparison

### 2a. Open source, inference genuinely on the phone

| Product | License | Platforms | Agent loop | Models | Price | Scale | Last update |
|---|---|---|---|---|---|---|---|
| **PocketPal AI** | MIT | iOS, Android | None | Any GGUF from HF | Free | 1M+ Play installs, 7.2k stars | 2026-07-14 |
| **Google AI Edge Gallery** | Apache 2.0 | Android 12+, iOS 17+, macOS | **Yes**, FunctionGemma 270M, no MCP | Gemma 4, LiteRT-LM | Free | 1M+ Play installs, 23.9k stars | 2026-08-03 |
| **ChatterUI** | AGPL 3.0 | Android (iOS in dev) | None | GGUF plus remote APIs | Free | 2.5k stars, GitHub APK only | 2026-04 |
| **fullmoon** | MIT | iOS, iPadOS, macOS | None | Llama 3.2, DeepSeek distills (MLX) | Free | 2.3k stars | **2025-01-28, dormant 18 months** |
| **LLMFarm** | MIT | iOS 16+, macOS | None | Very broad GGML set | Free | 2.0k stars | **Delisted from App Store** |
| **SmolChat** | Apache 2.0 | Android | None | Any GGUF | Free | 845 stars | 2026-04-17 |
| **Maid** | MIT | Android | None | GGUF plus remote | Free | 2.5k stars, on F-Droid | 2026-03-10 |
| **MyDeviceAI** | unverified | iOS 18+ | SearXNG search only | Bundled Qwen 3.5 | Free | 18 ratings | 2026-03-19 |

Two of the best-known iOS entries, fullmoon and LLMFarm, are dormant or delisted.
There is a real vacancy on iOS for a maintained, open, on-device app.

### 2b. Closed, paid, on-device (the only paid evidence in the category)

| Product | Vendor | Platforms | Price | Agent | Scale |
|---|---|---|---|---|---|
| **Private LLM** | Numen Technologies | iOS, iPadOS, macOS, visionOS | **4.99 one time** | Siri and Shortcuts intents only, no MCP | **699 ratings at 4.15**, largest paid base in the category |
| **Layla** | Layla Network (AU) | Android 9+, iOS 17.6+ | **19.99 one time** | Yes, in-app agents and tool calling | 10k+ installs, 3.3 to 3.8 stars, needs 8GB+ RAM |
| **Liquid Apollo** | Liquid AI | iOS, Android | Free | Not documented | 599 iOS ratings at 4.52 |
| **Locally AI** | LM Studio (acquired Apr 2026) | iOS, iPadOS, macOS | Free | Not documented | **1,210 to 1,400 ratings at 4.7**, highest rated |

Consolidation is the 2026 story here. Apollo went to Liquid AI, Locally went to
LM Studio, Nexa went to Qualcomm. All three survivors are now **free apps acting
as funnels for a developer platform**. CI cannot match that structure with a
standalone app, and should not try.

### 2c. The direct competitors to what CI would build

| Product | What it is | Why it matters to CI |
|---|---|---|
| **Open Minis** (GPLv3, 3.3k stars, iOS App Store plus Android APK) | Ships a sandboxed Alpine Linux userland inside the app (iSH arm64 fork on iOS, PRoot on Android). Real shell, skills as `SKILL.md` folders, full MCP over HTTP and stdio, imports Claude Desktop MCP configs, HealthKit, HomeKit, Calendar, Reminders, Photos, Vision OCR, browser automation, persistent memory. MacStories reviewed it favorably in July 2026. | **The single most direct competitor.** It has everything CI wants except a model. The developer states plainly that there is no built-in model and you must bring an API key. That is exactly the seam CI can occupy. |
| **OpenClaw** (MIT, ~385k stars) | Gateway daemon on a host machine, official iOS and Android **node** apps on the stores. Docs state plainly: *"Android does not host the Gateway"* and *"chat messages always land on the Gateway, never on a phone."* Memory is Markdown in a workspace with SQLite, QMD, Honcho, or LanceDB engines. | Architecturally identical to Companion Mobile today. It validates the pattern **and** proves the demand for breaking it: two community Termux projects that put the gateway on the phone have ~3,400 combined stars. |
| **elizaOS/os** | AOSP ROM plus Debian live ISO where elizaOS replaces the launcher. 1 star, 10 commits, zero releases, created 2026-08-02. | Not a competitor yet. It is the same thesis as Companion Core but from the OS layer instead of the appliance layer. Worth watching, not worth reacting to. |
| **Apple Intelligence / Foundation Models** | ~3B on-device model, tool calling, guided generation, free. WWDC 2026 added image input, Dynamic Profiles for multi-agent workflows, free Private Cloud Compute for developers under 2M downloads, and a commitment to open source the framework. | Sets the price of on-device inference at zero, permanently. **But its context window is 4,096 tokens total**, shared across system prompt, history, and tool output. That is fatal for a memory-grounded agent and is CI's technical counter-argument. |

### 2d. Private cloud, where the money actually is

| Product | Price | Note |
|---|---|---|
| Brave Leo | 14.99/mo or 149.99/yr | Sold à la carte next to VPN, Search, Talk |
| Venice AI | Pro 18/mo, Pro Plus 68/mo, Max 200/mo | History stored locally, TEE options |
| DuckDuckGo | 9.99/mo or 99/yr | Proxies to OpenAI and Anthropic |
| Proton Lumo | Plus price not confirmable on Proton's own page | Swiss, zero-access encryption |
| Omi | 19/mo or 199/yr, free tier 1,200 listening min | Flutter app, Python backend does the work |
| Nabu Casa (Home Assistant) | 6.50/mo or 65/yr | Closest analogue to a CI appliance subscription |

Every recurring price in the category belongs to a vendor absorbing per-use
compute. The band clusters at **6.50 to 20 per month**.

## 3. Models that can actually run on a phone

Exact quantized sizes from Hugging Face LFS metadata, Q4_K_M GGUF unless noted.

| Model | Params | Q4 size | Context | License | Tool calling |
|---|---|---|---|---|---|
| Qwen3-0.6B | 0.6B | **0.40 GB** | 32K | Apache 2.0 | Yes, top tier in Local Agent Bench |
| LFM2-1.2B | 1.2B | **0.73 GB** | 32K | LFM Open | Yes, top tier |
| Llama 3.2 1B | 1.24B | 0.81 GB | 128K | Llama Community | Weak restraint, always calls a tool |
| Granite 4.0-H 1B | ~1.5B | 0.90 GB | 32K | Apache 2.0 | BFCL v3 50.21 |
| Qwen3-1.7B | 1.7B | 1.11 GB | 32K | Apache 2.0 | Yes |
| **Gemma 4 E2B** | 2.3B effective | **2.58 GB** LiteRT, 3.11 GB GGUF | 128K | **Apache 2.0** | Yes |
| Qwen3-4B-Instruct-2507 | 4.0B | **2.50 GB** | 262K | Apache 2.0 | **BFCL v3 61.9** |
| Qwen3.5-4B | 4B | ~3.4 GB | - | Apache 2.0 | **BFCL v4 50.3**, 97.5% on an independent 40-case tool suite |
| Phi-4-mini | 3.8B | 2.49 GB | 128K | MIT | **0 of 8 multi-tool cases passed** independently |
| FunctionGemma-270m | 270M | **288 MB** | - | Gemma | 61% synthetic, **20 to 36% on live queries** |
| Needle (Cactus) | **26M** | **16.2 MB** | - | MIT | Single-shot only, requires fixed function set |

Three findings worth carrying into the build:

1. **Gemma 4 supersedes Gemma 3n for edge work.** It is Apache 2.0 instead of the
   Gemma license, and smaller on disk (2.58 GB versus 3.66 GB for 3n E2B).
2. **"E2B" is not a 2B model on disk.** Google's own docs state over 5 billion
   parameters are loaded at execution. Effective parameters describe compute, not
   footprint.
3. **Tool-calling specialists underperform generalists.** In an independent
   40-case deterministic suite, Hammer 2.1 7B scored **20%** and xLAM-2 8B scored
   **15%**, versus Qwen3.5 4B at **97.5%**. The author attributes this to chat
   template incompatibility, not model quality. Do not ship a specialist FC model
   unless you control the serving template end to end.

Embedding models, for the on-device vector store:

| Model | Size | Dims | Max tokens | License |
|---|---|---|---|---|
| all-MiniLM-L6-v2 | 90.9 MB | 384 | 256 hard cap | Apache 2.0 |
| bge-small-en-v1.5 | 133 MB | 384 | 512 | MIT |
| **EmbeddingGemma-300m** | **278 MB** Q4 | 768 truncatable to 128 | 2,048 | Gemma |
| nomic-embed-text-v1.5 | 547 MB | 768 truncatable to 64 | 8,192 | Apache 2.0 |

EmbeddingGemma is the only one with a published on-device latency figure: under
15 ms for 256 input tokens on EdgeTPU, running in under 200 MB of RAM quantized.

## 4. Device support and measured performance

### Gemma 4 E2B, Google first-party LiteRT figures

| Device | Backend | Prefill tok/s | Decode tok/s | Time to first token |
|---|---|---|---|---|
| Galaxy S26 Ultra | CPU | 557 | 47 | 1.8 s |
| Galaxy S26 Ultra | **GPU** | **3,808** | 52 | **0.3 s** |
| iPhone 17 Pro | CPU | 532 | 25 | 1.9 s |
| iPhone 17 Pro | **GPU** | **2,878** | 56 | **0.3 s** |
| Raspberry Pi 5 | CPU | 133 | 8 | 7.8 s |

GPU buys 5x to 7x prefill and drops time to first token from ~2 s to 0.3 s, but
decode improves only 10 to 120%. Decode is memory bandwidth bound. **For a
memory-grounded agent stuffing retrieved context into the prompt, prefill speed is
what you are buying.**

### Runtime shootout, iPhone 17 Pro, A19 Pro, iOS 26.4.2

| Runtime | Model | Decode tok/s | Peak memory |
|---|---|---|---|
| MLX-Swift | Qwen 3.5 2B 4-bit | **61.2** | 1,279 MB |
| LiteRT-LM | Gemma 4 E2B INT4-QAT | 55.4 | **641 MB** |
| llama.cpp | Qwen 3.5 2B Q4_K_M | 39.1 | 1,479 MB |
| CoreML on ANE | Qwen 3.5 2B INT8 | 27.9 | **241 MB** |

llama.cpp is the portability floor: roughly 35% slower than MLX and using about
double the memory on Gemma. That is the price of one codebase across both
platforms, and for CI it is worth paying.

### Small models, sub 1 GB

| Model | Size | iPhone 17 Pro decode | iPad Pro M5 decode |
|---|---|---|---|
| Qwen3 0.6B 4-bit | 351 MB | 62.2 | 86.1 |
| LFM2.5 1.2B 4-bit | 663 MB | 59.7 | **124.1** |
| Llama 3.2 1B 4-bit | 713 MB | 58.1 | 117.9 |

Note the iPhone degrades badly with context length: Qwen3 0.6B fell from 69.7 to
43.4 tok/s, a 38% loss, going from a short to a long prompt. The iPad held near
constant. **Long retrieved context is more expensive on phone than the raw
benchmark suggests.**

### Android RAM penalty

Cactus measured LFM 2.5 350M INT8 across devices:

| Device | Prefill | Decode | RAM |
|---|---|---|---|
| iPhone 17 Pro | 797 | 140 | **75 MB** |
| iPhone 13 Mini | 496 | 88 | 56 MB |
| Galaxy S25 Ultra | 660 | 100 | **322 MB** |
| Pixel 6a | 208 | 42 | 328 MB |
| Galaxy A56 | 110 | 24 | 330 MB |

Attributed to different OS handling of memory-mapped files. **Budget roughly 4x
the RAM on Android for the same model.**

## 5. Battery and thermals, the part that decides the product

This is the most important section in this document, because it invalidates the
obvious product design (an always-on local agent) before any code is written.

### Measured energy

From *LLM Inference at the Edge* (arXiv 2603.23640, March 2026), Qwen 2.5 1.5B
4-bit, 258-token prompt, 20 iterations:

| Platform | Throughput | Power | Energy per token | Battery |
|---|---|---|---|---|
| **iPhone 16 Pro** (MLX, Metal) | 36.8 falling to 23.7 tok/s | not measurable on iOS | not measurable | **10% over 20 iterations** |
| **Galaxy S24 Ultra** (MLC, Adreno) | 9.93 tok/s, **only 5 of 20 iterations completed** | **1,590 mW** | **146.4 mJ** | 1% over 5 iterations |
| RTX 4050 laptop | 131.7 tok/s | 34.12 W | 297.3 mJ | n/a |

iOS exposes no per-component power API, so watts on iPhone are simply
unobtainable. Derived from the battery figures (arithmetic, order of magnitude
only):

- iPhone 16 Pro: roughly **0.57% battery per 1,000 tokens**, or about **0.8% per
  minute** of sustained generation.
- Galaxy S24 Ultra: roughly **0.21 to 0.33% per 1,000 tokens** depending on
  method.

**Plan against 0.5 to 1% battery per minute of continuous decode on a flagship.**
A 30-minute agent session is a 15 to 30% battery event. That is not a background
daemon; that is a deliberate, user-initiated activity.

### Thermal throttling, the actual ceiling

Same paper, verbatim finding: *"thermal management supersedes peak compute as the
primary constraint."*

- **iPhone 16 Pro** loses nearly half its throughput within two iterations and
  hits a hard OS-enforced GPU frequency floor that **terminates inference
  entirely**. Measured 44.1% throughput reduction in the Hot thermal state.
- **Galaxy S24 Ultra**: the Android thermal governor floored the GPU to 231 MHz at
  iteration 6, at 78.3 C, and the benchmark **terminated**.
- EnerInfer (arXiv 2606.23001) quantifies the budget directly: a default phone
  configuration sustained **690 tokens** before hitting a 42 C shell threshold;
  their thermal-aware scheduler reached 2,282.

**Design budget: 700 to 2,300 tokens per thermal window.** Bursty, not
continuous.

### The NPU counter-intuition

From *Is Your NPU Ready for LLMs?* (arXiv 2607.05475, July 2026), measured on
Xiaomi 17, OnePlus 15, Xiaomi 15, Xiaomi 14:

| Phase | NPU (Qualcomm Genie) | CPU |
|---|---|---|
| Prefill throughput | up to **1,463.7 tok/s**, 15x llama.cpp's 115.1 | - |
| Decode throughput | 23.0 tok/s | **55.7 tok/s** |
| Prefill energy | 5.6 to 6.8 x 10^3 uJ/token | 1.5 to 3.3 x 10^4 uJ/token |
| Decode energy | **3.2 x 10^5 uJ/token** | **9.7 x 10^4 uJ/token** |

Their conclusion verbatim: *"Despite the NPU's reputation for energy efficiency,
its end-to-end decode energy can be roughly 2 to 4x higher than CPU/GPU
alternatives."* Cause is scheduling overhead, not silicon.

**Actionable rule: NPU for prefill, CPU or GPU for decode.** Anyone treating NPU
as a single mode ships a battery bug.

Also relevant on Apple: neither MLX nor llama.cpp uses the Neural Engine at all;
both run on Metal. Reaching ANE requires CoreML, which trades roughly 3 to 4x
throughput for roughly 10x lower power (measured on M4: 2 W versus 20 W). And
Argmax measured the iPhone 17's **GPU** at 2.5 to 3.1x the iPhone 16 Pro on large
transformers while the **Neural Engine** gained only 1 to 1.15x. Apple is
investing in GPU for this workload, not ANE.

## 6. Platform constraints that shape the design

### iOS cannot run an unattended agent loop

| API | Budget | Trigger |
|---|---|---|
| `beginBackgroundTask` | seconds to under a minute | app backgrounding |
| `BGAppRefreshTask` | ~30 s | system scheduled, timing not guaranteed |
| `BGProcessingTask` | several minutes | system scheduled, system weighs battery |
| `BGContinuedProcessingTask` (iOS 26) | long running, **background GPU access** | **must be user initiated**, mandatory visible progress UI |

`BGContinuedProcessingTask` is the closest thing to what a local agent wants, and
it is explicitly gated on an explicit user gesture with a system progress UI.
**Design for foreground with progress, or user-triggered jobs. Never a daemon.**

Android by contrast allows foreground services indefinitely for most types, but
`dataSync` and `mediaProcessing` cap at **6 hours per 24-hour period** on apps
targeting Android 15+, with the timer resetting when the user foregrounds the app.
Android is the lead platform for anything long-running.

### iOS memory limits

| Device | RAM | Default limit | With entitlements |
|---|---|---|---|
| iPhone 12 | 4 GB | 1,889 MB | 2,139 MB (+250) |
| iPhone 16 Pro | 8 GB | ~4,000 MB | - |
| iPad Pro 3rd gen | 16 GB | 4,864 MB | **7,927 MB (+3,063)** |
| iPhone SE 2/3 | 3 GB | ~900 MB | - |

The `increased-memory-limit` entitlement scales with device RAM: plus 250 MB on a
4 GB phone, plus 3 GB on a 16 GB iPad. **It does not rescue low-RAM devices.** Use
both `increased-memory-limit` and `extended-virtual-addressing`; either one alone
was enough to load a 3.65 GB model on an iPhone 17 Pro, and llama.rn's docs
recommend both.

Forward risk: iOS 27's most capable on-device model reportedly requires an
iPhone 17 Pro or iPhone Air, moving the RAM bar from 8 GB to 12 GB. Apple's
on-device tier is fragmenting. **Bundling your own weights is the more
predictable path for a privacy-first product.**

### App size and conversion

Both stores cap at 4 GB. Play's base download module caps at 200 MB. Google Play
internal data: for every 6 MB increase to an APK under 100 MB, install conversion
drops about 1%, but above 500 MB the sensitivity collapses to about 1% per 200 MB.

**Ship a thin shell and download the model in-app behind a progress UI.** No
credible public study measures user tolerance for post-install model download
size. That is a genuine open question, not something to invent a number for.

## 7. What users complain about

Drawn from App Store and Play reviews of the incumbents. This is the free UX
roadmap.

- **Context exhaustion** is the single most repeated complaint. *"I'm tired of
  having to start a new chat every time I'm close to 8k context."* Apps stop
  responding instead of degrading.
- **Crashes under memory pressure**, especially after the second prompt or on a
  settings change.
- **Small-model quality ceiling**, phrase looping, capability cliffs.
- **Storage.** Layla downloads 4 GB on first run and wants 8 GB+ RAM. Reviewers
  repeatedly ask for SD card support and a shared model folder so models are not
  duplicated across apps.
- **Format lock-in.** *"You can only use their special LiteRT format."*
- **No cross-session memory.** Users ask for the assistant to remember rather
  than start from scratch. **This is CI's entire product.**
- **Accessibility is broadly neglected.** PocketPal has unlabeled VoiceOver
  elements; Private LLM crashes with VoiceOver enabled. Cheap differentiator that
  nobody has taken, and the European Accessibility Act already makes it a legal
  obligation for EU sales.
- **Setup friction** dominates the gateway tier. Enchanted, OpenClaw, Home
  Assistant, and Cherry Studio all require standing up a server first.

## 8. Willingness to pay

This section should change the pricing decision more than any other.

| Source | Method | Finding |
|---|---|---|
| arXiv 2607.15134, June 2026 | Discrete choice, n=1,999 US AI assistant users | **11.20/mo** to prevent human review of conversations; **6.46/mo** for no sponsored answers; **only 2.97/mo** for no training on conversations. Users pay **3.8x more** to block human access than to block training. **Only 18% have ever paid** for a privacy plan despite 80%+ expressing concern. |
| Usercentrics, State of Digital Trust 2026 | 11,000 consumers, 7 markets | 52% would pay more for AI transparency, at an average premium of **7%**. Germany 73% at 9%. 20% switched vendors over AI data handling. |
| Bank of America Institute, data through Feb 2026 | Payments data | **Only 3% of households pay for any AI service.** Median **20/mo**. About 60% spend 20 or less. |
| CNET / eMarketer | US smartphone owners | **3% would pay extra for AI features, down from 6%** in Sept 2024, while privacy worry rose from 34% to 41%. |

Three implications:

1. **Lead with "no human ever reads this," not "we do not train on your data."**
   The first is worth 11.20/mo, the second 2.97/mo. Nearly all privacy marketing
   leads with the cheap one.
2. **The privacy premium is a premium, not a category.** 7% more on a 20/mo
   anchor, in a market where 3% of households pay anything.
3. **Awareness drives payment more than concern.** The arXiv paper found that
   *knowing* whether a platform trains on your data predicts protective action
   about twice as strongly as concern alone. Marketing that makes the data flow
   legible beats marketing that makes people anxious.

## 9. Pricing patterns that actually work here

1. **Zero is the permanent floor for local inference.** Apple, Google, and
   Samsung have all committed on-device AI as a free OS feature.
2. **One-time purchase is the only paid model with evidence**, and it works at a
   low price: 4.99 and 19.99. Both vendors market "no subscription" as the
   feature.
3. **Free app as a platform funnel** is what the funded players do. CI *does*
   have a platform to funnel into: the Companion Core appliance, Companion Hub,
   and the marketplace. This is the structure that fits.
4. **Subscriptions require a server.** A pure on-device product has no recurring
   cost to justify recurring billing. An appliance plus an LTS service agreement
   does.
5. **Lifetime tier as an anti-subscription trust signal.** Msty prices Aurum
   Lifetime at 349 against Aurum Annual at 149, about 2.3x.
6. **Meter usage, never cripple privacy features** in a free tier.

## 10. Where the gap is

Three findings converge on one opening:

- The on-device chat tier is saturated, free, and **agentless**. Only Google has
  an agent loop there, and it has no MCP.
- The agent tier has real tool depth and **no local model**. Open Minis ships
  none by design. OpenClaw refuses to host the gateway on a phone.
- Nobody has a **memory that predates the session**. Every product in Tier A
  through C starts from scratch every time.

CI is the only company in this survey that already owns the memory brain, the
appliance, and the app platform. The offline mobile app is not a new product; it
is the **client-side continuity layer of a product that already exists**. That
framing is the whole strategy.

## Sources

Model sizes from Hugging Face LFS metadata. Performance from
[Google LiteRT-LM](https://developers.google.com/edge/litert-lm/models/gemma-4),
[MLBoy iPhone 17 Pro runtime comparison](https://rockyshikoku.medium.com/local-llm-on-iphone-which-runtime-is-actually-fastest-58096685481e),
[Ricky Takkar MLX benchmark](https://rickytakkar.com/blog_russet_mlx_benchmark.html),
[Cactus LFM 2.5 350M](https://cactuscompute.com/blog/lfm2-5-350m).
Energy and thermals from [arXiv 2603.23640](https://arxiv.org/html/2603.23640v1),
[arXiv 2606.23001](https://arxiv.org/pdf/2606.23001),
[arXiv 2607.05475](https://arxiv.org/html/2607.05475).
Tool calling from the [BFCL paper](https://openreview.net/pdf?id=2GmDdhBdDk),
[jdhodges 40-case suite](https://www.jdhodges.com/blog/local-llms-on-tool-calling-2026-pt1-local-lm/),
[Local Agent Bench](https://mikeveerman.be/blog/github-2026-02-06-tool-calling-benchmark/),
[FunctionGemma card](https://huggingface.co/google/functiongemma-270m-it).
Willingness to pay from [arXiv 2607.15134](https://arxiv.org/html/2607.15134),
[Usercentrics](https://usercentrics.com/press/usercentrics-state-of-digital-trust-2026-report/),
[Bank of America Institute](https://institute.bankofamerica.com/content/dam/economic-insights/consumer-ai-usage.pdf),
[eMarketer](https://www.emarketer.com/content/interest-on-device-ai-continues-decline-consumers-arent-willing-pay).
Competitors: [Open Minis](https://github.com/OpenMinis/OpenMinis),
[OpenClaw](https://github.com/openclaw/openclaw),
[PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai),
[Google AI Edge Gallery](https://github.com/google-ai-edge/gallery),
[Private LLM](https://privatellm.app/en), [Layla](https://www.layla-network.ai/),
[elizaOS/os](https://github.com/elizaOS/os).
