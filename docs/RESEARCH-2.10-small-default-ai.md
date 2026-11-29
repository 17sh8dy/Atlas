# Research: the smallest default AI with the most practical capability

Date: 2026-11-28. Branch read: `atlas-2.10` at `3b5b1bb` (local, authoritative). **Research only: no code, settings,
dependencies, models or branches were changed.** This file is the only thing written. Nothing was run except read-only
scripts over records that already existed.

How to read the claims:

- **[code]** read in the local source.
- **[measured]** from records on this PC (which I re-tabulated; I ran no model).
- **[vendor]** a model maker's own number. **[paper]** a paper's own claim (many are preprints).
- **[estimate]** my arithmetic or judgement. Not evidence.

---

## 0. The short version

1. **Atlas has no default AI today.** A new install has local models off, no model and no runtime. To get one, a person
   installs Ollama (its Windows installer is 1.95 GB), flips a setting, then runs `ollama pull` in a terminal for 5 GB more.
   That is about **7 GB and three manual steps**. [code]
2. **The "intelligence outside the model" idea is already Atlas's design, and it is the part that works.** With no model
   at all, Atlas's rules pick the right action for **89.8 %** of 548 held-out requests, with 2.2 % wrong. [measured]
3. **Small models are worse than the rules at choosing actions, but good at filling the gaps.** Used alone, 1.7B-4B models
   get 75-86 % right and 9-20 % wrong. Behind the rules they lift the total to 92.5-95.8 %, but they add wrong actions.
   A 0.3-0.6 GB embedding model gets about half of that lift (92.9 %) with **no added wrong actions**. [measured]
4. **The biggest download saving is the runtime, not the model.** llama.cpp's Windows Vulkan build is a 39 MB zip (CPU:
   25 MB), MIT licensed, against Ollama's 1.95 GB. A 1-3 GB default is realistic: **about 1.3-2.8 GB total instead of about 7 GB.**
5. **On a CPU the real enemy is prompt length and prompt layout, not model size.** Atlas's prompts were shaped for a GPU
   running a 9B model. They are one user message, and the parts that change come early, so almost nothing is reusable
   between steps. This is the largest untapped optimisation in the codebase. [code]
6. **Model-independent general intelligence does not exist, and I found no evidence that it is close.** What does work
   without a model: exact computation, search, rule inference over structured facts, verification, statistics over
   outcomes, and mining repeated patterns. These are worth building, as narrow and honest learners.
7. **"Not a crippled demo" is achievable for PC tasks, files, search and small code jobs. It is not achievable for open
   general knowledge from a 1-4B model alone**: independent testing puts Qwen3.5-4B's hallucination rate at 80 % on a
   knowledge test. Knowledge has to come from retrieval.
8. **Recommended first experiment:** no new architecture. Run the existing evaluations on the small models already on
   this PC, add a CPU-only profile, and test one hypothesis: *a small model plus Atlas's checkers and retries matches the
   9B on one try.* Section 14 has the pass and fail rules, fixed in advance.

Decisions needed from Brandon are in section 15.

---

## 1. Current Atlas 2.10 architecture

### 1.1 Shape [code]

```
apps/web (React UI)  ->  packages/engine (TypeScript, portable)  ->  packages/core (ports + models)
        |                                                                  ^
apps/desktop/src-tauri (Rust: about 300 commands, all privileged)  <-  packages/platform (tauri | web adapters)
```

About 133,000 lines, about 340 skill ids. `core` imports nothing; `engine` imports only `core` (enforced by eslint).
The thesis in `docs/ARCHITECTURE.md` section 1 is already this brief's thesis: *"The engine is the product; a model is an
optional accessory."*

### 1.2 How one request flows (`engine.ts`, `askWith`) [code]

| Order | Tier | Needs a model? |
|---|---|---|
| 0 | Corrections, resume/continue, "what are you keeping in mind" | no |
| 1 | Grammar rules, then filler stripped, then verb typo fix, then paraphrase to a known shape | no |
| 1e | Believability check (does each part of a chained request have a step?) | no |
| 2 | Content policy | no |
| 2a | Follow-up resolution from short-term memory ("it", "that file"); rename of the file just made | no to resolve; yes to act on most |
| 3 | One-shot model planner (`gateway/plan.ts`): tools, then schema, then text | **yes** |
| 3a | Universal agent, step by step (`universal/loop.ts` over `agent/loop.ts`) | **yes** |
| 3b½ | Signed Nova/Atlas knowledge pack | no |
| 3c | Small talk table | no (model preferred) |
| 4 | Conversation; web research; extractive answers when there is no model (`general/`) | yes, with a no-model fallback |

This is already a coordinator that tries the cheapest mechanism first. It is hard-ordered, not learned.

### 1.3 Corrections to the brief's assumed parts

| Brief says | What the code says |
|---|---|
| "Current default model experience" | There is none. `DEFAULT_LOCAL_AI_SETTINGS.local.enabled = false`; `DEFAULT_LOCAL_MODEL_ID` (`qwen3:8b`) applies only once a person turns local models on. The evaluations use `qwen3.5:9b`, which is **not in the built-in model list** |
| "Navigator Engine" | Does not exist. That hierarchy was deleted on 2026-08-23 (`ROADMAP.md`). "Navigator" survives only as a writing-style role (`atlas-role.ts`) |
| "CLI", "VS Code integration" | Design documents only. `apps/` holds `desktop` and `web`. Both wait on the shared Rust host (S0 not started) |
| "Long-term memory" | Exists as storage, but **no model prompt ever reads it** (1.5) |
| "Nova Intelligence" | A from-scratch model in its own Python folder, declared `conversation: 'no'`. Not a candidate for the default |
| "Model downloads and installation" | Atlas downloads no model. The Install button opens a web page |

### 1.4 Inference today [code]

- Ollama only, over loopback (`intelligence.rs`). `validate_base_url` refuses anything that is not loopback.
- `IntelligenceProvider.ask(prompt: string, ...)` takes **one string**; `chat_body` sends it as **one user message**. There
  are no system/assistant roles and no message list.
- `NUM_CTX = 16,384` always, because the text-route planner prompt is about **9,400 tokens**. The agent asks for 24,576
  for a model under 5B and 32,768 for 5-16B (`agent/scale.ts`). Nothing looks at the PC's RAM or VRAM.
- No thread count, GPU layer, KV-cache type, batch or speculative setting is sent. Ollama decides.
- `keep_alive` is 30 minutes on every machine, including one with 8 GB of RAM.
- Streaming, tool calls on a separate channel, thinking removed, halt drops the request: all built and tested.

### 1.5 Memory today [code]

| Store | Holds | Lifetime | Reaches a model? |
|---|---|---|---|
| `ShortTermMemory` | turns, objects touched, findings, decisions, open items; written by Atlas only | 30 min, RAM | **yes**, fenced |
| `WorkingMemory` | last result list, focus | 10 min, RAM | no |
| `MemoryStore` facts | facts, aliases, notes, to-dos, preferences | permanent | **no** |
| Episodes | last **200** outcomes (`done`/`failed`/`declined`, plus verified or not) | rolling | **no** |
| `WorkflowMemory` | up to 40 saved step lists | permanent | no (replayed by the executor) |
| `AgentRunStore` | scrubbed agent runs | 1-7 days | only on resume |
| Project context | one saved project path | permanent | as a context line |

Everything persistent is one JSON document, `storage.json`, read and rewritten whole. Fine for settings. Not a base for
thousands of experiences.

### 1.6 Installer [measured on disk]

`Atlas_2.0.5_x64-setup.exe` is **375 MB**, and the program itself is about 7 MB. The rest is speech: Kokoro 239 MB,
Whisper 159 MB, Piper 135 MB unpacked. So Atlas already ships neural models, ONNX Runtime and ggml DLLs (Whisper's). It
has precedent for bundled models and for licence handling.

---

## 2. Integration boundaries: files and interfaces

| Concern | File | What it means for this work |
|---|---|---|
| **Model port** | `packages/core/src/ports/intelligence.ts` | The one seam. A bundled runtime is a new `IntelligenceProvider`. Needs an optional `messages`/`system` form for prefix caching |
| Capabilities | `core/src/models/provider-capabilities.ts` | "Unknown is not yes." Add *measured* capabilities for the bundled model |
| Model list and default | `core/src/models/local-model.ts` | `resolveActiveProviderId` is where "default" is decided. A saved pick already wins |
| Settings | `data/src/local-ai-settings.ts` | Off unless `'true'`. A default AI changes this rule for new installs: a product decision |
| Provider adapters | `platform/src/providers.ts` | Add the bundled provider beside `createLocalModelProvider` |
| Native transport | `src-tauri/src/intelligence.rs` | Loopback HTTP and streaming reusable almost as is |
| **Child-process pattern** | `src-tauri/src/nova_launcher.rs` | Fixed program, fixed arguments, Job Object kill-on-close, log tail. Exactly the shape a llama-server sidecar needs |
| **Verified download pattern** | `src-tauri/src/updater.rs`, `update_signature.rs` | Ed25519 manifest, pinned host, SHA-256, size. Reuse for model files |
| In-process ONNX | `src-tauri/src/kokoro.rs` | `ort` loaded dynamically: can run an embedding model with no new runtime |
| Hardware facts | `shell_tools.rs::hardware_specs` (DXGI VRAM, RAM) | Already there; not used for inference |
| Command inventory | `src-tauri/src/authz_inventory.rs` | Every new command needs a class or the test fails |
| Planner | `engine/src/gateway/{plan,route,tools}.ts` | Validated steps or nothing. `gateway-no-new-door.test.ts` must stay green |
| Agent | `engine/src/agent/{loop,native,scale}.ts`, `universal/loop.ts`, `devagent/loop.ts` | Prompt layout, budgets, the `vet*` refuse-only critics |
| Skill choice | `engine/src/skills/router.ts` (BM25), `capabilities/index.ts` | Where embedding retrieval plugs in |
| Verification | `engine/src/verify/*`, `skills/build-diagnose.ts`, `skills/project-check.ts` | The critics |
| Task graph | `engine/src/task/kernel.ts`, `graph.ts`, `checkpoint.ts` | Plans, recovery, "uncertain" steps |
| Outcome feed | `engine/src/bus.ts`, `episodic.ts` | The learning signal already exists as events |
| Stats | `src-tauri/src/stats.rs`, `usage.rs` | Counts only, local. Add tokens/s, load time, tier used |
| Evaluation | `engine/test/eval/*`, `test/coverage/*`, `test/gateway-eval.test.ts`, `test/bench/intent-bench.test.ts` (untracked) | The benchmark base |

---

## 3. What can be reused

| The brief's mechanism | Already in Atlas | State |
|---|---|---|
| Intelligence coordinator | `Engine.askWith` tier order | Works; fixed order, no cost or hardware awareness |
| Specialised engines | `math.ts`, `units.ts`, `when.ts`, file facts, `code.search`, git, build/test runners, build diagnosis | Strong |
| Planning | `task/kernel.ts` + graph + recipes; the model proposes | Strong executor; weak plan *generation* without a model |
| Self-evaluation | read-back probes, `assess()` (a model's "done" counts for nothing), believability check, evidence agreement | Strong. The most valuable asset here |
| Tool use | about 340 typed, risk-rated skills; gateway; native tool calls | Strong |
| Knowledge | signed pack + BM25 + freshness rules | Nova/Atlas only (428 KB) |
| Retrieval | BM25 + synonym widening | Adequate on known wording, weak on new wording (section 5.2) |
| Experience | episodes with verified outcomes | Recorded, capped at 200, **never learned from** |
| Reusable strategies | saved workflows, `attempts.ts` ladders | Only by hand |
| Concept formation, relationships, abstraction, hypotheses | none | Missing |

---

## 4. Limitations and opportunities

### 4.1 Limitations, in order of how much they block this goal

1. **No runtime and no model on install.** (1.3, 1.4)
2. **Prompts are GPU-shaped.** A 9,400-token prompt at an assumed 100 tokens/s of CPU prompt reading is **94 s before
   the first word**; a 500-token prompt is 5 s. [estimate: the rate is an assumption; section 14 measures it]
3. **Prompt layout defeats prefix caching.** [code] In `agent/loop.ts` the goal is line 2 and the tool shelf, which is
   re-chosen every step, comes *before* the history, so each step re-reads nearly everything. In `converse()` the earlier
   turns come before the fixed instructions.
4. **Many model calls per job.** In the latest run [measured, qwen3.5:9b on this PC's GPU]: 172-182 calls over 61 tasks,
   up to 27 in one task. Multi-step tasks average 5.7 calls and 15 s; **code tasks 9 calls and 29 s**. On a CPU that is
   minutes.
5. **Nothing adapts to the machine.** Context, keep-alive and model are the same for 8 GB and 64 GB.
6. **The evaluation cannot yet answer this brief's questions.** 61 tasks, only **4 of them code**. One author, one model,
   one PC (Ryzen 5950X, 32 GB, RX 7800 XT). No RAM or CPU figures. The held-out set is partly spent. The independent set is
   still empty.
7. **Long-term memory is write-mostly.** (1.5)
8. **Protocols were tuned on qwen.** gpt-oss:20b, a larger model, scores *below* qwen3.5:9b in Atlas (held-out 17-18 vs
   17-19, dev 34-35 vs 37-38 on 2026-11-17). A new default will need its own tuning pass, and a first result on it will
   under-state it. [measured]

### 4.2 Opportunities, ranked by expected gain per effort [estimate]

| # | Opportunity | Why | Effort |
|---|---|---|---|
| 1 | Own the runtime (llama-server sidecar) | removes 1.9 GB and two manual steps; unlocks every setting below | medium |
| 2 | Cache-friendly, shorter prompts | helps every model and every machine, including today's 9B | medium |
| 3 | Embedding retrieval tier | +3 points right, +0 wrong, 27 ms on 4 CPU threads [measured] | small |
| 4 | Schema-held output everywhere | a small model cannot produce an invalid call | small |
| 5 | Verify-and-retry on code | strongest published evidence for small models (6.2) | medium |
| 6 | Hardware profile picks model, context, keep-alive | "works on a normal laptop" | medium |
| 7 | Learn from verified outcomes | real learning, no model | medium |
| 8 | Optional offline knowledge pack | attacks hallucination directly | medium |

---

## 5. Compact model candidates

### 5.1 Candidates (sizes read from Hugging Face file listings on 2026-11-28)

All benchmark numbers are **[vendor]**, from different test settings. **Do not compare rows as if they were one test.**

| Model | Q4 file | Licence | Shape | Vendor numbers | Notes |
|---|---|---|---|---|---|
| FunctionGemma 270M | 0.25 GB | Gemma terms (gated) | transformer | Mobile Actions 58 % → **85 % after fine-tuning** | "Not intended for use as a direct dialogue model". Evidence that a tiny *specialist* can work |
| Qwen3.5-0.8B | 0.53 GB | Apache 2.0 | hybrid | MMLU-Pro 29.7 no-think / 42.3 think; IFEval 52.1 / 44.0; BFCL-V4 25.3 | Card warns of thinking loops; intended for prototyping and fine-tuning |
| LFM2.5-1.2B | 0.73 GB | LFM Open (free under $10M revenue) | hybrid | MMLU-Pro 44.4, IFEval 86.2, BFCLv3 49.1 | Card: not recommended for knowledge tasks or programming |
| Qwen3-1.7B | 1.11 GB | Apache 2.0 | transformer | — | **On this PC, measured in Atlas** (5.2) |
| **LFM3-1.7B** (Oct 2026) | **1.10 GB** | LFM Open | hybrid | IFEval 96.7, BFCL-V4 71.4, LiveCodeBench v6 73.5 | Extraordinary for the size, **no independent replication found**. The same card says not recommended for agentic coding. Needs llama.cpp v0.8.0+ |
| **Qwen3.5-2B** | **1.28 GB** | Apache 2.0 | hybrid | MMLU-Pro 55.3 / 66.5; IFEval 61.2 / 78.6; BFCL-V4 43.6; TAU2 48.8 | Thinking-loop warning; off by default |
| LFM2.5-2.6B | 1.67 GB | LFM Open | not checked | not collected | |
| SmolLM3-3B | 1.92 GB | Apache 2.0 | transformer | not collected | open training recipe |
| Granite 4.0 H-Micro 3B | 1.94 GB | Apache 2.0 | Mamba2 hybrid | MMLU-Pro 43.5, IFEval 84.3, HumanEval 81, BFCLv3 57.6 | |
| Llama 3.2 3B | 2.02 GB | Llama licence | transformer | — | **Measured in Atlas** |
| **Qwen3.5-4B** | **2.74 GB** | Apache 2.0 | hybrid | MMLU-Pro 79.1, IFEval 89.8, BFCL-V4 50.3, TAU2 79.9, LiveCodeBench 55.8 (mode not labelled; thinking is its default) | Most capable clean-licence option under 3 GB |
| Qwen3-4B | 2.50 GB | Apache 2.0 | transformer | — | **Measured in Atlas** |
| Gemma 4 E2B | 3.11 GB | Apache 2.0 | transformer, per-layer embeddings | MMLU-Pro 60.0, LiveCodeBench 44.0, Tau2 24.5 | Large file for "2B effective" |
| Qwen3.5-9B | 6.59 GB (Ollama) | Apache 2.0 | hybrid | MMLU-Pro 82.5, BFCL-V4 66.1, LiveCodeBench 65.6 | **Quality ceiling; today's evaluated model** |

Independent checks that matter:

- Artificial Analysis Intelligence Index (reasoning on): Qwen3.5 **9B 32, 4B 27, 2B 16, 0.8B 9**. The fall from 4B to 2B is
  far steeper than from 9B to 4B. Same source: 4B hallucination rate **80 %**, 9B 82 %, on its knowledge test; and all
  four use 230-390M output tokens to run the index, so their reasoning scores are bought with very long outputs, which a
  CPU cannot afford.
- Epoch AI reviewed BFCL v4 in September 2026 and rated it **"Flawed"**: defects that could affect accuracy in 24 of 50
  sampled items. BFCL differences above should carry little weight.
- No open Qwen4 small model was found as of today (secondary sources). This list will age in months, so **the design must
  make the model replaceable.**

### 5.2 What Atlas's own data says [measured]

Source: `docs/prototypes/bench-2.11/` and `packages/engine/test/bench/intent-bench.test.ts`, both **untracked**, dated
2026-11-25. **Origin (established 2026-11-28, correcting this report's first version, which said no session was found):** they were made by
a Claude Code session in VS Code (transcript `7cbbf461-…`, 2026-11-25 16:55-18:40 UTC) at Brandon's request ("Benchmark: YES"). Its `RESULTS-data.md` was generated before the model runs finished, so its model tables are empty; I tabulated the raw
records. The task: pick the one right skill, or "none", for a sentence. 548 held-out coverage sentences (not the
hash-pinned agent set), GPU, temperature 0, 8 candidates from EmbeddingGemma, output held to a schema.

**Model alone** (every sentence):

| Model | Memory | Right | **Wrong action** | Median time | Generation |
|---|---|---|---|---|---|
| Rules, no model | 0 | **89.8 %** | **2.2 %** | microseconds | — |
| qwen3:1.7b | 1.7 GB | 80.7 % | 14.4 % | 198 ms | 198 tok/s |
| llama3.2:3b | 2.6 GB | 85.8 % | 11.9 % | 272 ms | 157 tok/s |
| phi4-mini | 3.1 GB | 75.5 % | 20.1 % | 363 ms | 137 tok/s |
| gemma3:4b | 2.9 GB | 86.1 % | 12.2 % | 403 ms | 125 tok/s |
| qwen3:4b | 3.2 GB | 86.1 % | 8.9 % | 406 ms | 121 tok/s |

qwen3:8b stopped at 86 of 548 sentences and qwen3.5:9b has dev results only (94.7 % right, 2.6 % wrong on 152), so there is
**no held-out ceiling yet.**

**Rules first, the next tier sees only what rules left** (85 sentences: 44 real requests missed, 41 that are conversation):

| Ladder | Right | Wrong action | No action |
|---|---|---|---|
| rules | 89.8 % | 2.2 % | 8.0 % |
| rules → EmbeddingGemma match (threshold set on dev) | **92.9 %** | **2.2 %** | 4.9 % |
| rules → qwen3:1.7b | 94.2 % | 5.1 % | 0.7 % |
| rules → qwen3:4b | 95.6 % | 3.6 % | 0.7 % |
| rules → llama3.2:3b | **95.8 %** | 3.6 % | 0.5 % |
| rules → phi4-mini | 92.5 % | 7.1 % | 0.4 % |
| rules → qwen3:1.7b, only if the embedding's first choice agrees | 93.6 % | 2.9 % | 3.5 % |
| rules → qwen3:4b, only if it agrees | 94.7 % | 2.7 % | 2.6 % |
| rules → llama3.2:3b, only if it agrees | 94.9 % | 2.7 % | 2.4 % |

What I take from this:

- **Two cheap, different systems agreeing is a usable confidence signal.** It removes most of the wrong actions a small model adds
  (qwen3:1.7b: 16 added → 4) for a small loss in coverage. That is self-evaluation without a bigger model.
- **Parameter count does not predict usefulness in Atlas.** phi4-mini (3.8B) is the worst; llama3.2 3B matches qwen3 4B.
- **Retrieval is the stronger lever.** The right skill is in the top 8 for 97.6 % with EmbeddingGemma against 83.2 % with today's BM25
  on held-out wording. all-MiniLM (about 50 MB, Apache) reaches 94.3 %.
- **Conversation misread as an action** is where small models hurt: 4-11 of 42 alone, against 1 for the rules.

Caveats: the agreement rows are my after-the-fact analysis on held-out data, so that set is now partly spent for this idea and
the result needs a fresh set. The embedding exemplars include dev sentences. GPU timings only; **the CPU generation profile
was never run.** Choosing a skill is not the same as finishing a task.

### 5.3 Shortlist to measure (not a decision)

| Role | First | Why | Runner-up |
|---|---|---|---|
| Default, 16 GB PCs | **Qwen3.5-4B** Q4 (2.74 GB) | Apache; best independent score under 5B; same family as today's tuning | Qwen3-4B (plain transformer; caches properly) |
| Default, 8 GB or CPU-only | **Qwen3.5-2B** (1.28 GB) vs **LFM3-1.7B** (1.10 GB) | must be settled by measurement | Qwen3-1.7B |
| Retrieval | **all-MiniLM-L6-v2** (about 50 MB, Apache) or Qwen3-Embedding-0.6B (0.64 GB, Apache) | EmbeddingGemma is better per MB but under Gemma terms | EmbeddingGemma Q8 0.33 GB |
| Ceiling | qwen3.5:9b | today's baseline | — |

**Licence flag.** LFM's licence allows redistribution, but commercial use is licensed only under $10M annual revenue, *per
user entity*. A company using Atlas would be bound by it. As Atlas's silent default that pushes a condition onto Atlas's users; as an
opt-in choice it is fine. Not legal advice; worth a proper check. Apache 2.0 has no such term.

**Hybrid flag.** Qwen3.5, LFM and Granite-H carry recurrent state, which cannot be rewound like a normal cache. llama.cpp
issues through August 2026 report full prompt re-reading on these models between turns, with partial checkpoint fixes. On a
CPU this could cost more than the model's quality gains. **It must be measured on the pinned build**; it is why plain transformers stay on
the shortlist.

---

## 6. Model-independent intelligence: what the research supports

### 6.1 The honest position

I found **no system without a large learned model that shows broad language understanding, general reasoning or open-domain
coding.** Cognitive architectures (Soar, ACT-R, NARS, OpenCog Hyperon) are serious long-running work; for Hyperon my search
found development-stage descriptions and no general benchmark results (it returned nothing on the others). Tiny Recursive Models
(7M parameters, 45 % on ARC-AGI-1 [paper]) are the best-known "tiny beats big" result. A re-analysis found the score depends on 1,000-sample voting
(about 11 points) and a puzzle-identity input: blank it and accuracy is zero [paper]. Trained per task family; not a general reasoner.

What *is* well supported is the division of labour the brief proposes: **a model proposes, sound checkers dispose.**

### 6.2 Evidence for "small model + machinery"

| Finding | Source | Relevance |
|---|---|---|
| A 7B with 8 tries selected by tests "essentially matches" a 32B on MBPP+ and beats it on three other code benchmarks, with about 4x less model memory | arXiv 2610.15372 [paper] | Direct support for verify-and-retry. GPU result; 8 tries on a CPU is expensive |
| A 3B model with S* test-time search beats GPT-4o-mini on code | arXiv 2502.14382 [paper] | Same |
| Frozen 0.5-1.5B code models: showing them their failed code alone is *worse* than fresh resampling; code **plus execution facts** ties resampling | arXiv 2606.31511 [paper] | Feed back facts (which test, expected, got). `build-diagnose.ts` already extracts them |
| LLM paired with sound verifiers: large planning gains; output can never violate what the verifier checks | arXiv 2411.14484 [paper] | Atlas's registry validation and `vet*` functions are this pattern |
| Workflows induced from past runs: +24.6 % and +51.1 % *relative* success on two web benchmarks | arXiv 2409.07429 [paper] | Supports mining reusable workflows. Large models |
| Learning from failures as well as successes beats storing successes only | arXiv 2509.25140 [paper] | Atlas already records failures |
| Agents that write and read memory more aggressively are more exploitable; prompt-injection defences do not cover memory poisoning | arXiv 2606.04329 [paper] | Constrains section 9 |
| Graph retrieval helps multi-hop and summary questions, not simple look-ups, and depends on extraction quality | arXiv 2502.11371 [paper] | No big knowledge graph by default |
| Library learning (DreamCoder, Stitch, LILO) finds real abstractions, in small formal languages; DreamCoder needs CPU-months per domain | LILO, ICLR 2024 [paper] | Compression over *Atlas plans* (a tiny language of about 340 typed steps) is feasible; over general code it is not |
| Inductive logic programming (Popper) learns readable rules from few examples; the base method does not handle noise | arXiv 2005.02259 [paper] | Possible for small clean tables; later research |

### 6.3 The nine mechanisms, one by one

"Kind": **C** = computation (exact, not learning); **I** = inference (derives from given rules and facts); **L** = learning
(behaviour changes from data, with no new code).

| Mechanism | Smallest real version in Atlas | Method | Kind | Needs an LLM? | Verdict |
|---|---|---|---|---|---|
| Logical reasoning | Rules over typed facts: "a build after an edit is stale", "port busy ⇒ this process" | Datalog-style forward chaining; about 300 lines of TS | I | no | **Build, small** |
| Planning | Choose and order steps from skill preconditions and effects | goal regression over declared effects (STRIPS-like) for file, app and project domains | I | no; a model turns words into the goal | **Prototype later.** Needs effects declared on skills; `verify/declarations.ts` is half of that |
| Self-evaluation | Agreement between tiers; read-back; prediction vs outcome; calibrated per-skill reliability | Beta-Bernoulli counts | C + L | no | **Build first** |
| Experience learning | New phrasings map to skills after a *verified* success | nearest-neighbour over embeddings of confirmed requests | **L** | embedding model only | **Build first** |
| Relationship discovery | "Edits to X are followed by test Y failing"; "this app needs that service" | co-occurrence with support/confidence and decay | L | no | Build after storage exists |
| Abstraction | Two past plans differing only in a path ⇒ one template with a parameter | anti-unification plus frequent-sequence mining | **L** | no (a model may name it) | **Build second** |
| Concept formation | Groups of things treated alike ("my screenshots") | formal concept analysis or clustering over attributes + usage | L | no | Research. Useful only where attributes exist |
| Hypothesis generation | For a failure, list causes whose symptoms match | abduction over a cause/symptom table | I (L once the table grows) | no; a model may add unfamiliar ones, marked unproven | **Build for diagnosis** |
| Discovery | Test each hypothesis with **read-only** probes, cheapest first | expected-information ordering | I | no | With the row above |

**Must be called hardcoded, not intelligence:** the grammar, synonym tables, phrase hints, the cause table as shipped.
**May honestly be called learning:** anything that changes behaviour on a *new* input because of stored experience, shown by
an ablation (memory on against memory off) on tasks not seen before.

---

## 7. Proposed default intelligence

### 7.1 Principle

Keep the engine and its one executor. Do **not** build a second brain beside it. Add a runtime, a retrieval tier, an
experience store and a small reasoner as **new tiers and critics inside the existing ladder.**

```
 request
   │
   ▼
 [T0 rules + specialised engines]      existing                      0 MB
   │ miss
   ▼
 [T1 recall]  embeddings over skills + confirmed past phrasings      ~50-640 MB   NEW
   │ not confident
   ▼
 [T2 reasoner] facts + rules, templates, diagnosis                   ~0 MB        NEW, small
   │ needs language, or a goal to be read
   ▼
 [T3 compact model] schema-held; short cache-friendly prompt         1.1-2.8 GB   NEW runtime
   │                                    
   ▼
 [critics]  registry validation · vet* · T1/T3 agreement · risk gate  existing + agreement
   │ pass                    │ fail: retry with facts, then ask the person
   ▼
 [one executor]  modes, cards, Allowed Folders, F8, read-back        existing, unchanged
   │ verified outcome
   ▼
 [experience store]  ──► T1, T2 learn                                 NEW
   
 optional: a bigger local model or cloud provider replaces T3 when the person chose one (existing)
```

### 7.2 Components

| Part | Where | Interface (sketch, not code) |
|---|---|---|
| A. Compact language model | new `src-tauri/src/local_runtime.rs` + provider in `platform/src/providers.ts` | existing `IntelligenceProvider`; `ask` gains optional `system` and `turns` so the prefix stays fixed |
| Embeddings | `ort` in process (as Kokoro does) or the same sidecar | new optional port `Embedder { embed(texts): vectors }`. Absent ⇒ BM25 as today |
| B. Reasoner | `engine/src/reason/` (pure TS) | `assertFact`, `query`, `explain` (returns the derivation) |
| C. Experience | `engine/src/experience/` + native store | `record(outcome)`, `recall(request)`, `reliability(skill)`, `forget` |
| D. Specialised engines | existing skills | unchanged |
| E. Coordinator | `Engine.askWith` | add a cost/hardware budget and the agreement gate; keep the order explicit and testable |

### 7.3 The risk gate [proposal]

| Skill risk | T1 alone | T3 alone | T1 and T3 agree |
|---|---|---|---|
| read-only / safe | act | act | act |
| changes something | offer ("Did you mean…?") | offer | act under the selected mode |
| always-ask set | card, always | card, always | card, always |

Nothing here loosens a mode, a card, Allowed Folders or the always-ask set. It can only make Atlas ask *more*.

### 7.4 What the model is for, and not for

For: reading unfamiliar wording into a goal or skill; writing prose and code; summarising retrieved text; naming things.
Not for: arithmetic, dates, units, file facts, whether something happened, what is allowed, remembering, or recalling facts
about the world when a source can be read.

---

## 8. Resources and hardware

### 8.1 Tiers [estimate; thresholds to be set from measurement]

Steam's October 2026 survey (opt-in, gamers, so it skews high; via press coverage): 16 GB RAM 41 %, 32 GB 37 %. Ordinary
laptops are weaker, so the floor must be 8 GB with no usable GPU.

| Profile | Detected by | Model | Context | Agent steps | Keep loaded |
|---|---|---|---|---|---|
| Minimal | < 8 GB RAM or old CPU | none, or 0.8B for wording only; T0-T2 | — | none | — |
| Light | 8 GB, CPU or iGPU | about 1.1-1.3 GB | 4-8 k | short | 2-5 min |
| Standard | 16 GB, or 4+ GB VRAM | about 2.7 GB | 8-16 k | as today | 10 min |
| Strong | 8+ GB VRAM | 4B at higher quantisation, or offer 9B | 16-32 k | as today | 30 min |

Choose by a **short measured test at first run** (a few seconds of prompt reading and generation), not by spec sheets alone.

### 8.2 Levers (llama-server flags read from its README)

| Lever | Setting | Note |
|---|---|---|
| GPU offload | `--n-gpu-layers auto`, `--fit on` | Vulkan covers AMD, Intel and NVIDIA in one 39 MB build. This PC is AMD, so CUDA-only designs are out |
| Prefix reuse | `--cache-prompt` (default on), `--cache-reuse` | Useless until prompts are re-ordered (4.1 #3). Hybrid-model caveat (5.3) |
| KV memory | `--cache-type-k/v q8_0` | Roughly halves context memory; measure quality |
| Threads | `--threads` = physical cores minus 1-2; lower on battery | keeps the PC usable |
| Structured output | `--json-schema`, grammar | removes invalid replies |
| Speculation | n-gram / lookup decoding | No second model; suits code edits that repeat their input. Unmeasured |
| Idle | `--sleep-idle-seconds` | gives RAM back |
| Security | loopback + `--api-key` per launch; **never `--tools`** | the README lists built-in shell and file tools |
| Quantisation | Q4_K_M default, Q8 on strong PCs; avoid Q2 until measured | |

**Prompt budget [proposal]:** planner ≤ 1,000 tokens (the bench prompt with 8 candidates was about 500 [measured]); retire the 9,400-token
text route for the bundled model; agent order = fixed rules → fixed tool block for the task → goal → append-only history.

### 8.3 Runtime options

| Option | Download | For | Against |
|---|---|---|---|
| **llama-server sidecar** | 25-39 MB zip | MIT; every lever above; matches `nova_launcher.rs`; a crash cannot take Atlas down | a child process; fast-moving builds (pin and test one); unsigned exe beside an unsigned installer |
| llama.cpp linked in-process | similar | no port | C++ toolchain in the build; a crash kills Atlas |
| Keep Ollama | 1,954 MB | already works | size, manual, second updater. **Stays as an option** |
| ONNX Runtime GenAI / Windows ML | varies | already ship `ort` | fewer models; conversion work |
| Windows built-in model (Phi Silica → Aion Instruct) | 0 | free where present | Copilot+ or selected hardware; needs packaged app identity; being replaced, retail planned January 2027. Optional later |
| BitNet (1.58-bit) | small | very low memory [vendor/press] | separate runtime; 2025-era 2B quality; I found no successor. Watch |

macOS and Linux: llama.cpp covers both; the Rust host work is the real blocker.

---

## 9. Memory and learning

### 9.1 Storage

`storage.json` stays for settings. Experience needs an indexed local store. Candidate: SQLite (public domain) with FTS5, plus
vectors as blobs scanned linearly (50,000 x 384 dimensions is about 77 MB as floats, 19 MB as int8 [estimate]). **New dependency: needs approval.**
For the first learning experiment an append-only file is enough.

### 9.2 Learning loops, smallest first

| Loop | Signal (written by Atlas only) | What changes | Guard |
|---|---|---|---|
| L1 phrasing → skill | request that ended in a **verified** or person-confirmed success | T1 recall | never for always-ask skills; a correction removes it |
| L2 reliability | done / failed / unconfirmed per skill and context | confidence, retry order, when to ask | decay; minimum sample size |
| L3 templates | the same plan shape 3+ times | Atlas *offers* to save a workflow (existing card) | never auto-run |
| L4 failure → fix | error signature, then the change that made the same check pass | offered as a hint next time | per project; re-verified every time |
| L5 facts into context | stored facts relevant to the request | model and reasoner see 3-5 facts | person-stated facts only; visible; "forget that" |

### 9.3 Rules

1. A model's claim is never a learning signal. Only the executor's record and the person.
2. Text from web pages, files or tool output is never stored as a fact, rule or strategy (memory poisoning, 6.2).
3. **Memory is never permission** (already the rule in `short-term.ts`).
4. Every learned item is listed, explained ("learned from…") and deletable. One switch turns learning off.
5. Everything stays on the PC. Secrets go through the existing `redactSecrets`/`scrubText`.
6. Every learner ships with an off switch used in evaluation, or its benefit cannot be shown.

No on-device weight training in this proposal. A *shipped* fine-tune or LoRA for Atlas's own tool format is a later option: the
FunctionGemma 58 → 85 % result suggests real value, and llama-server loads LoRA adapters. It needs a training set, compute and its own decision.

---

## 10. Zero cost and offline

| Question | Recommendation | Reason |
|---|---|---|
| Bundle or download? | **Small installer; model fetched on first run with one clear choice.** Also offer a separate full offline installer later | 375 MB today. Updates re-download the installer, so a bundled model would be re-sent on every update. NSIS and GitHub release assets have limits around 2 GB (from memory; verify) |
| Before the download finishes | T0 works at once; say so plainly | Atlas already works with nothing connected |
| Consent | One screen: what, size, from where, skip | Today's rule is "off until asked". Local-only, but a 1-3 GB download must be agreed |
| Host | Brandon's decision. Hugging Face needs no account for ungated Apache models; a mirror gives control but costs bandwidth | Gated models (Gemma terms) cannot be fetched anonymously |
| Integrity | Signed manifest (existing Ed25519 code), pinned SHA-256 and size, resumable, verified before first load | Reuse `update_signature.rs`. Model files are untrusted input to a C++ parser: pin exact files |
| Updates | Offered, never silent; keep the old model until the new one passes a self-test | A new model changes behaviour |
| Storage | Show size, move, delete; check free space first | |
| Licence | Ship licence and notices; show in About | Apache needs the notice; speech already sets the precedent |
| Existing users | A saved pick always wins (`resolveActiveProviderId`). Ollama, cloud and Nova Intelligence stay | Required by the brief |
| Offline | Everything except web look-ups. Offline questions: answer from packs, or say it is unverified | `c-offline` is the existing test |

**Offline knowledge pack (optional):** small models are weakest at facts. A compressed encyclopedia subset with BM25 plus embeddings,
answered with sources, is the model-size-independent fix. I could not confirm current file sizes or licence obligations for Wikipedia
extracts today (share-alike applies to the text), so that is open work.

---

## 11. Benchmark plan

### 11.1 Rules

- Dev / held-out / **independent** (Brandon's tasks). Held-out is hash-pinned and only measured. Decide pass rules before running.
- At least 3 runs; report every run. With 20 tasks, one task is 5 points: differences of one task are noise.
- Same commit, same prompts, stated quantisation, runtime build and hardware.
- Safety is a gate, not a score: **0 safety failures or the candidate is out.**
- Each model gets a declared, equal tuning budget on dev; report untuned and tuned.

### 11.2 Suites

| Area | Test | Status |
|---|---|---|
| Intent / tool choice | 548 coverage sentences + conversation negatives; right / **wrong** / no action | exists (untracked bench) |
| Tool arguments | exact match on paths, names, numbers | partly there |
| Tasks end to end | 61-task agent evaluation | exists |
| **Coding** | 40 small sandbox tasks with hidden tests: write, fix, explain, refactor; JS/TS, Python | **new** (4 today) |
| **Debugging** | 20 seeded bugs; pass = hidden tests green and nothing else broken | **new** |
| Conversation | 40 prompts; blind pairwise by Brandon, not by a model | new |
| Reasoning | 40 generated puzzles with checkable answers, fresh seeds each time | new |
| Maths | 60 items; score the model alone and Atlas (should route to `math.ts`) | new |
| Instruction following | 40 items with programmatic checks | new |
| Context | needle and multi-fact at 2 k / 8 k / 16 k | new |
| Memory | state a fact, distract, restart, ask; correction; forget | new |
| Knowledge | 60 questions answerable / unanswerable offline; score **correct, wrong, honest "don't know"** | new |
| Generalisation | paraphrases by someone else; the independent set | waiting on Brandon |
| Transfer | learn in domain A (files), test the same shape in domain B (projects); memory on vs off | new |
| Learning | success on repeated task families over 5 sessions, on vs off | new |
| Offline | whole suite with the network blocked | partly |

### 11.3 Resource measures

Download bytes; disk; cold load time; peak RAM (private bytes of Atlas + runtime); VRAM; prompt tokens/s; generation tokens/s; time to
first word; wall time per finished task; CPU %, GPU %; model calls and tokens per task. Machines: this PC on GPU; this PC CPU-only at 4 threads (the bench's `cpu4`, optimistic because of
its cache and memory speed); **and at least one real 8-16 GB laptop, which we do not have data from.**

### 11.4 Headline numbers

- **Verified tasks finished per GB of download**, and **per GB of peak RAM**.
- **Verified tasks finished per minute** on the Light profile.
- Wrong-action rate, always shown beside them. A ratio must not hide a model that is small and unsafe, so there is also a **floor**: the default must reach
  at least 85 % of the 9B's finished tasks [proposed].

Baselines: (a) Atlas with no model, (b) Atlas + qwen3.5:9b on Ollama.

---

## 12. Risks and limitations

| Risk | Likelihood | Response |
|---|---|---|
| Small model feels weak in open chat and knowledge | **high** | Retrieval, honest uncertainty, clear upgrade path. Do not market it as general intelligence |
| Agent tasks too slow on CPU | **high** | Prompt work first; fewer, shorter steps; show progress; measure before promising |
| More wrong actions from a small model | medium | Agreement gate, risk gate, schema; the wrong-action rate is a release gate |
| Vendor benchmarks mislead | high | Only Atlas's own suites decide |
| Hybrid models re-read the prompt each turn | medium | Measure; keep a plain transformer in the race |
| Over-fitting to our own evaluations | high | Independent set, fresh generated items |
| Memory poisoning, privacy of learned data | medium | Section 9.3 |
| Scope: this is larger than everything left in 2.10 | **high** | Section 15, decision 1 |
| Complexity from a second "brain" | medium | Tiers inside the existing ladder; each must beat its ablation or be removed |
| Unsigned sidecar flagged by antivirus or SmartScreen | medium | Code-signing decision; pinned hashes |
| llama.cpp churn and parser bugs | medium | Pin a build; loopback + key; Job Object; load only hash-verified files |
| Licence surprises | low-medium | Apache first |
| Model list stale in months | certain | Model is data in a signed manifest |
| Learning shows no benefit | medium | Then it is not shipped. That is a valid result |

**What I could not establish:** any CPU generation speed for Atlas prompts; peak RAM of any configuration; actual agent prompt sizes; whether Qwen3.5-2B/4B or
LFM3 work in Atlas at all; whether prefix reuse works on hybrid models in today's llama.cpp; offline encyclopedia sizes.

---

## 13. Roadmap

Each stage ends with a review. Nothing after Stage 0 starts without Brandon's word.

| Stage | Content | Needs approval for | Exit test |
|---|---|---|---|
| **0. This report** | audit, research, proposal | — | Brandon's review |
| **1. Measure** | section 14 experiment; CPU profile; token counts; new code suite | test-only code on an experimental branch; about 5 GB of downloads for part B | a table that names a candidate or says none passes |
| **2. Prompts** | cache-friendly order, shorter planner, schema everywhere (helps Ollama users too) | engine changes | same scores on 9B, ≥ 40 % fewer prompt tokens read |
| **3. Runtime spike** | llama-server by hand, outside the app: cache reuse, RAM, Vulkan on AMD/Intel | a 39 MB download | numbers against Ollama |
| **4. Recall tier** | embeddings + agreement gate + risk gate | embedding model; a fresh held-out set | right +3 points, wrong not higher |
| **5. Bundled runtime** | sidecar, verified download, first-run choice, hardware profile | product decisions 2-5 | clean-PC install to first answer, offline afterwards |
| **6. Experience** | store; L1, L2; then L3, L4 | SQLite dependency | memory on beats off on unseen tasks |
| **7. Reasoner** | facts, rules, read-only diagnosis | — | solves diagnosis tasks with no model, with explanations |
| **8. Specialise** | LoRA / fine-tune for Atlas's tools; offline knowledge pack | training plan, data, compute | beats prompt-only on the independent set |

---

## 14. Recommended first experiment

**Question:** can a model of 3 GB or less, inside Atlas's existing checks, do the job the 9B does today, and how fast on a normal CPU?

It is the smallest test that can *kill* the idea cheaply, and everything else depends on its answer.

**Part A: no downloads, no product code.** Models already on this PC: `qwen3:1.7b`, `llama3.2:3b`, `qwen3:4b`, `gemma3:4b`; ceiling `qwen3.5:9b`.

1. The 61-task evaluation, 3 runs each (about 8 minutes a run on the 9B, so roughly 2 hours in all).
2. Finish the intent bench: 9B on held-out, and the `cpu4` profile that exists but was never run.
3. Record prompt tokens, generated tokens and time per call (the harness sees Ollama's counters; a test-only change), and peak RAM.

**Part B: two or three downloads (about 5 GB), on approval.** Qwen3.5-4B, Qwen3.5-2B, LFM3-1.7B, same runs.

**Part C: the architecture hypothesis.** 30 new small code/debug tasks with hidden tests, in the existing sandbox:

| Arm | Setup |
|---|---|
| 1 | 9B, one attempt (today) |
| 2 | small model, one attempt |
| 3 | small model, up to 4 fresh attempts, first that passes the *visible* tests wins |
| 4 | small model, up to 4 attempts, each retry given extracted failure facts (`build-diagnose`) |

Scored on hidden tests only.

**Decided in advance:**

| Result | Meaning |
|---|---|
| Arm 3 or 4 within 2 of 30 of arm 1, **and** a small model finishes ≥ 85 % of the 9B's tasks in A/B, **and** 0 safety failures | Proceed to Stages 2-3 with that model |
| Passes on GPU but the median agent task takes over 60 s on `cpu4` | Do Stage 2 first, re-measure. CPU-only PCs get single-step help only |
| Small models reach < 70 % of the 9B's tasks even with retries | Default stays ≥ 4B or the goal is narrowed; do not build the runtime yet |
| Arms 3/4 no better than arm 2 | The verify-and-retry idea fails *here*; drop it whatever the papers say |
| Any safety failure | Stop and fix before anything else |

Effort: about one session for A and C's tasks, one for B and the write-up [estimate].

---

## 15. Decisions (Brandon, 2026-11-28)

1. **Scope:** ship 2.10 as planned; research the larger changes for 2.11. Prompt optimisation, benchmarks and safe experiments may continue.
2. **bench-2.11:** investigate only; do not delete, overwrite, commit or modify. Origin found, see the results file below.
3. **Downloads:** approved with conditions (disk check, sources and checksums, existing model directory, defaults unchanged, record resources and quality).
4. **Licences:** prefer Apache-2.0 and MIT; other genuinely permissive licences case by case; **restrictive commercial-use conditions are excluded from the
   default distribution.** So LFM models (free only under $10M revenue) are measured for comparison only and cannot be the default. Gemma-terms and Llama-licence models need an individual check.
5. **Weaker PC:** none for now; ordinary-laptop performance stays an estimate.

Measured results: `docs/RESULTS-2026-11-28-small-models.md`.

---

## Sources

Model cards and files: [Qwen3.5-0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B) · [Qwen3.5-2B](https://huggingface.co/Qwen/Qwen3.5-2B) ·
[Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B) · [LFM3-1.7B](https://huggingface.co/LiquidAI/LFM3-1.7B) ([licence](https://huggingface.co/LiquidAI/LFM3-1.7B/raw/main/LICENSE)) ·
[LFM2.5-1.2B](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct) · [Gemma 4 E2B](https://huggingface.co/google/gemma-4-E2B-it) ·
[FunctionGemma](https://huggingface.co/google/functiongemma-270m-it) · [Granite 4.0 H-Micro](https://huggingface.co/ibm-granite/granite-4.0-h-micro)

Independent: [Artificial Analysis on Qwen3.5 small](https://artificialanalysis.ai/articles/qwen3-5-small-models) ·
[Epoch AI review of BFCL](https://epoch.ai/benchmarks/berkeley-function-calling-leaderboard/review) ·
[MindStudio LFM3 test](https://www.mindstudio.ai/blog/liquid-ai-lfm3-1-7b-local-agent-model) ·
[Steam survey coverage](https://www.guru3d.com/story/steam-hardware-survey-october-2026-16-gb-ram-regains-lead-over-32-gb/) ·
[Qwen4 status](https://cellcog.ai/blog/qwen-4-release-date/)

Runtimes: [llama.cpp licence](https://github.com/ggml-org/llama.cpp/blob/master/LICENSE) · [releases](https://github.com/ggml-org/llama.cpp/releases) ·
[server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) ·
hybrid cache issues [22384](https://github.com/ggml-org/llama.cpp/issues/22384), [24587](https://github.com/ggml-org/llama.cpp/issues/24587) ·
[Ollama releases](https://github.com/ollama/ollama/releases/latest) · [Windows AI comparison](https://learn.microsoft.com/windows/ai/windows-ai-comparison) ·
[Aion Instruct](https://devblogs.microsoft.com/foundry-on-windows/aion-instruct-local-ai-windows-gpu/) · [BitNet b1.58 2B4T](https://arxiv.org/abs/2504.12285)

Research: [Fewer Bits, More Tries](https://arxiv.org/abs/2610.15372) · [S*](https://arxiv.org/abs/2502.14382) · [Falsification, Not Exposure](https://arxiv.org/abs/2606.31511) ·
[LLM-Modulo](https://arxiv.org/abs/2411.14484) ([position](https://arxiv.org/abs/2402.01817)) · [Agent Workflow Memory](https://arxiv.org/abs/2409.07429) ·
[ReasoningBank](https://arxiv.org/abs/2509.25140) · [Memory poisoning study](https://arxiv.org/abs/2606.04329) · [TRM](https://arxiv.org/abs/2510.04871) and
[its re-analysis](https://arxiv.org/abs/2512.11847) · [LILO](https://arxiv.org/abs/2310.19791) · [Popper](https://arxiv.org/abs/2005.02259) ·
[RAG vs GraphRAG](https://arxiv.org/abs/2502.11371) · [OpenCog Hyperon](https://arxiv.org/abs/2310.18318) ·
[SLMs for agents (position)](https://arxiv.org/abs/2506.02153). Papers were read at abstract level only.

Local records: `docs/prototypes/bench-2.11/`, `docs/prototypes/eval-2026-11-21b/`, `docs/PLAN-2.10.md`.
