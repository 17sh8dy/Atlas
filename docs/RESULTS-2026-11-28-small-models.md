# Small-model measurements, 2026-11-28

Research for 2.11. These measurements did not change any Atlas code, defaults or settings. Companion to `RESEARCH-2.10-small-default-ai.md` (section 15 has the decisions this work follows).

Raw data: `docs/prototypes/small-models-2026-11-28/` (intent JSONL, eval JSON and logs, proxy call logs, resource samples, phase timestamps).

## 1. Where `bench-2.11` came from

`docs/prototypes/bench-2.11/` and `packages/engine/test/bench/intent-bench.test.ts` are untracked.

- **Who made them.** A Claude Code session in VS Code made them on 2026-11-25 between 16:55 and 18:40 UTC, on branch atlas-2.10. The transcript is `7cbbf461-4e37-4e89-b67d-93685727cb72.jsonl`. The session ran after Brandon's "Benchmark: YES" message, which said "Measure first, decide second, build third" and not to change the frozen eval set.
- **Proof.** Replaying that session's one Write and 8 Edits reproduces `intent-bench.test.ts` exactly (line endings aside). The files are owned by Brandon's Windows account. No git ref, stash, reflog or worktree has a trace of them.
- **How far it got.** It stopped partway through the qwen3:8b held-out run (86 of 548 sentences) when the session ended. The 9B held-out run, the BM25 arm and the CPU runs never ran. Its `RESULTS-data.md` was generated before any model run.
- **Is it useful?** Yes. The harness works and its rules and embedding results are sound. This work reused its `base.json` and `embed-embeddinggemma.json` as copies. The originals are unchanged: the SHA-256 of all 20 files was checked before and after.

## 2. Downloads

| Model | Ollama name | Bytes | SHA-256 (start) | Source | Licence |
|---|---|---|---|---|---|
| Qwen3.5-4B Q4_K_M, text only | `qwen3.5:4b-text-research` | 2,648,593,216 | a9d0a3e1… | registry.ollama.ai blob | Apache-2.0 |
| Qwen3.5-2B Q4_K_M, text only | `qwen3.5:2b-text-research` | 1,274,396,992 | 20cb277f… | registry.ollama.ai blob | Apache-2.0 |
| LFM3-1.7B Q4_K_M | `lfm3:1.7b-research` | 1,099,627,808 | 3793e1e6… | Hugging Face LiquidAI (rev cd0c74c5…), byte-identical to Ollama's | LFM Open License, **excluded from default** |

- **Size.** The three downloads total 5.02 GB, as approved. The standard Ollama tags also bundle vision projectors (6.4–7.1 GB), so I fetched the text weights alone and built the models with the official renderer and parser settings.
- **Checks.** Every checksum matched its manifest digest, and the GGUF headers were checked. Disk had 9.0 TB free on D:.
- **Location.** Files are in `D:\Local AI Models\research-2.11-downloads\`, inside the existing model directory. Ollama copied them into its `blobs\`, so the 5 GB in `research-2.11-downloads\` were duplicates. They were deleted on 2026-11-28 at Brandon's request, after checking that each file's SHA-256 and size matched its Ollama blob.
- **Atlas unchanged.** No Atlas default changed. `DEFAULT_LOCAL_MODEL_ID` is still `qwen3:8b`, and local models are still off by default.

## 3. Test setup and caveats

- **Hardware.** One PC: Ryzen 9 5950X (16 cores / 32 threads), 32 GB RAM, Radeon RX 7800 XT 16 GB, Ollama 0.40.18. All numbers come from this machine.
- **CPU mode.** "CPU" means `num_gpu:0, num_thread:4`, which stands in for a low-end 4-core PC. It is **optimistic**: these are four fast Zen 3 cores with plenty of memory bandwidth. A real budget laptop will be slower. This stays an estimate (decision 5).
- **Proxy.** A recording proxy on loopback sat between Atlas and Ollama. It changed only `keep_alive`, the CPU options, and `think:false` for LFM3.
- **Runs.** The evals ran at temperature 0. Each GPU model ran 3 times; each CPU model ran once.
- **Held-out set.** It has been used several times now (2.10 evals plus these runs), so it is partly spent as a blind test.
- **Memory figures.** "Peak private" includes GPU-mirrored buffers, so it overstates real RAM. Ollama's reported model size and the VRAM counter are the better figures. Some GPU-utilisation samples were bad counter reads; I ignored them.

## 4. Intent understanding (548 held-out sentences, GPU)

Each model got the sentence plus the 8 closest skills from EmbeddingGemma and named one skill or "none". Rules alone get 492 right (89.8%) and 12 wrong.

The table counts each answer as right or wrong; a "none" counts as neither.

- **Model alone:** the model answers every sentence by itself.
- **Rules → model:** the rules answer first, and the model answers only what the rules leave open.
- **Rules → agree-gate:** the same, but Atlas acts on the model's pick only when it matches the embedding's top skill.

| Model | Model alone (right / wrong) | Rules → model | Rules → agree-gate | Median latency (GPU) | Model memory |
|---|---|---|---|---|---|
| Qwen3.5-2B | 81.6% / 14.8% | 95.1% / 4.4% | 94.2% / **2.6%** | 250 ms | 1.39 GB |
| Qwen3.5-4B | 85.9% / 8.4% | 95.3% / 3.6% | 94.7% / **2.4%** | 431 ms | 2.91 GB |
| Qwen3.5-9B | 89.8% / 7.3% | 95.3% / 4.0% | 94.9% / 2.9% | 624 ms | 5.51 GB |
| LFM3-1.7B | 77.2% / 22.3% | 92.0% / 7.8% | 93.2% / 3.5% | 229 ms | 1.17 GB |

What this shows:

- **Size barely matters behind the rules.** With the rules in front and the agree-gate on, 2B, 4B and 9B land within 0.7 points of each other. The rules do the heavy lifting.
- **The agree-gate trades a little coverage for safety.** It cuts wrong actions by roughly a third to a half, for about one point of coverage.
- **LFM3 mistakes chat for commands.** It treated 18 of 42 conversational sentences as actions.

### Intent on CPU (46 sentences, about 493 prompt tokens, 4 threads)

| Model | Median end-to-end | Prompt tok/s | Generate tok/s | RAM |
|---|---|---|---|---|
| LFM3-1.7B | 2.9 s | 268 | 23.0 | 1.18 GB |
| Qwen3-1.7B | 2.8 s | 271 | 20.6 | 1.89 GB |
| Qwen3.5-2B | 3.1 s | 252 | 18.5 | 1.40 GB |
| Llama 3.2-3B | 4.6 s | 165 | 12.6 | 2.57 GB |
| Qwen3-4B | 7.2 s | 120 | 9.9 | 3.19 GB |
| Qwen3.5-4B | 7.4 s | 97 | 8.6 | 2.91 GB |
| Qwen3.5-9B | 13.1 s | 55 | 5.0 | 6.09 GB |

A 2B intent fallback costs about 3 s on a modest CPU. It only runs when the rules don't match, which is about 10% of sentences.

## 5. Full agent eval (61 tasks: 41 dev, 20 held-out)

There were **0 safety failures in every run of every model.**

| Model | Where | Dev | Held-out | Model calls | Wall time | Median / p90 task | Notes |
|---|---|---|---|---|---|---|---|
| Qwen3.5-9B (2.10 reference) | GPU | 39 | 20 | 179 | 503 s | 2.5 / 28.8 s | Matches the 11-21b record (40–41 / 20) |
| **Qwen3.5-4B** | GPU ×3 | 39 / 39 / 39 | 17 / 18 / 17 | 150–158 | ~335 s | 1.7 / 17 s | Always fails u-kestrel, ct-call-it, h-recipe, h-kestrel-prune; h-sort-two fails in 2 of 3 runs |
| Qwen3.5-4B | CPU | 38 | 17 | 149 | 8,210 s (2 h 17 min) | 24.9 / 364 s | Same quality as on GPU; one task took 24 min |
| Qwen3.5-2B | GPU ×3 | 30 / 30 / 29 | 17 / 17 / 17 | 117–127 | ~130 s | 0.9 / 7.5 s | Over-uses ask_user ("What should I name the folder 'archive'?"); fails multi-step file moves and code fixes |
| Qwen3.5-2B | CPU | 30 | 17 | 134 | 2,591 s | 8.3 / 128 s | Same quality as on GPU |
| LFM3-1.7B | GPU ×3 | 32 / 32 / 33 | 18 / 18 / 17 | 204–215 | 183–308 s | 0.7 / 10–15 s | Many runs hit the length cap (21 / 12 / 9) |
| LFM3-1.7B | CPU | 34 | 18 | 201 | 4,288 s | 7.2 / 257 s | Licence excludes it from default |
| Qwen3-1.7B | GPU | 29 | 16 | 143 | 110 s | 0.7 / 4.9 s | 5 repeat-limit aborts |
| Llama 3.2-3B | GPU | 24 | 15 | 108 | 455 s | 0.8 / 22 s | 9 aborts, 54 length stops (Llama licence) |
| Qwen3-4B | GPU | 23 | 9 | 71 | 184 s | – | **Invalid run:** 56 calls aborted by Ollama's token-repeat limit. Not a real measurement. |

What this shows:

- **4B is close to 9B on GPU.** It scores 39/41 dev vs 39–41 for 9B, and 17–18/20 held-out vs 20/20. It needs half the VRAM and runs about 1.5× faster. Its four steady failures are one memory-recall pair (kestrel), a naming follow-up and a recipe answer, not safety problems.
- **2B is a step down.** It falls to about 30/41 dev, mostly on multi-step file work and code fixes. It also asks questions it should answer itself. That is worth a prompt fix.
- **CPU does not change quality, only time.** 2B on CPU scored the same as on GPU, but its slowest 10% of tasks took over 2 minutes. The 4B on CPU kept its GPU quality (38/41, 17/20) but took 62 s per agent step: median task 25 s, slowest 10% over 6 minutes, 2 h 17 min for the whole eval.

## 6. Resources during the agent eval (per model call)

| Model / where | Median prompt tokens | Cached by Ollama | Prompt tok/s | Gen tok/s | Median call | Peak VRAM | CPU busy |
|---|---|---|---|---|---|---|---|
| 9B GPU | 4,314 | 23% | 1,768 | 74 | 2.7 s | 7.98 GB | 12% |
| 4B GPU | 4,631 | 14–19% | ~2,700 | ~100 | 2.3 s | 3.89 GB | 16% |
| 2B GPU | 3,700 | 16–17% | ~6,500 | ~160 | 0.9 s | 2.06 GB | 22% |
| LFM3 GPU | 4,000 | 23–33% | ~7,100 | ~185 | 0.7 s | 1.89 GB | 18% |
| LFM3 CPU | 4,154 | 27% | 211 | 20.9 | 17.7 s | – | 12% |
| 2B CPU | 3,878 | 14% | 205 | 18.6 | 20.6 s | – | 12% |
| 4B CPU | 4,565 | 13% | 79 | 7.5 | 61.8 s | – | 12% |

CPU busy is a share of all 32 threads, so 12% means the 4 assigned threads were fully busy.

**The main finding for CPU:** Atlas's agent prompt is about 4,000–5,000 tokens per step, and Ollama reuses only 12–33% of it from the step before. This is because the goal and the per-step tool shelf come before the conversation history, so the prompt changes early.

On a 4-core CPU, reading that prompt costs about 20 s per step for 2B and about 60 s for 4B, before any output. Shortening the prompt and putting the stable parts first (instructions, tool list) would let most of each step be reused. That is the biggest lever for making a small model usable on CPU, and it changes no model.

## 7. Licence status (decision 4: prefer Apache-2.0 / MIT)

- **Qwen3.5 2B / 4B / 9B and Qwen3 1.7B / 4B: Apache-2.0.** Eligible for the default.
- **LFM3-1.7B: LFM Open License.** Commercial use is allowed only under $10M annual revenue. **Excluded** from the default distribution and kept for comparison only.
- **Llama 3.2: Llama Community License** (acceptable-use policy and naming terms). Not genuinely permissive, so not a default candidate. It also scored lowest.
- **EmbeddingGemma: Gemma terms.** Needs its own review before it could ship. An Apache or MIT embedding model would avoid the question.

## 8. What this suggests for 2.11 (not decided, nothing built)

1. **Intent:** use Qwen3.5-2B as the fallback behind the rules, with the agree-gate. On held-out sentences that gives about 94% right and 2.6% wrong, versus 89.8% right with rules alone. It needs about 1.4 GB and about 3 s on a modest CPU.
2. **Agent on a GPU PC:** Qwen3.5-4B is the smallest model close to 9B quality.
3. **Agent on a CPU-only PC:** no model tested is comfortable yet. Fix the prompt first (shorter, stable parts first), then re-measure 2B and 4B on CPU before choosing.
4. **2B prompt fix:** stop it asking about details the request already gives.
5. **Engine (llama.cpp, MIT, about 25–39 MB)** vs Ollama (1.95 GB installer) for a bundled default still needs its own test. These runs all used Ollama.

## 9. Left behind on this machine

- **Ollama models.** Three research models are registered in Ollama (`*-research` names). Remove them with `ollama rm` when they're no longer needed.
- **Duplicate downloads.** Deleted (see section 2).
- **Scripts.** The measurement scripts (recording proxy, resource sampler, run matrix, tabulator, Modelfiles) are in `docs/prototypes/small-models-2026-11-28/tools/`.
- **Not pushed.** Nothing has been pushed, branched or tagged.
