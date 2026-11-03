# Design: choosing a speech engine (Kokoro, Qwen3-TTS, others) — 2.10

Status: **proposal for Brandon's review. No speech code has been changed.** Written 2026-11-02 after reading
`apps/desktop/src-tauri/src/speech.rs` and `kokoro.rs`. Nothing is downloaded, bundled or published.

## What exists today

- Two engines, one routing rule. **Piper** is the default: instant, ships with the app, spawned per utterance (`speech.rs`).
  **Kokoro** ("the refined voice") is resident in-process: an 82M-parameter Apache-2.0 model run through onnxruntime
  (`load-dynamic`), phonemised with espeak-ng borrowed from Piper's vendor folder (`kokoro.rs`). Measured real-time factor
  0.15-0.23 on the dev machine; the first sentence pays the model load.
- Selection is by **voice id prefix**: `speech.rs` has `REFINED_PREFIX = "kokoro-"`; `kokoro::voices(&app)` lists voices,
  `kokoro::can_speak(...)` says whether it can serve a request, and `available()` reports false (rather than failing at
  synthesis time) when its files are missing. The UI (`Voice.tsx`) and the player (`speech/player.ts`) already pipeline
  synthesis a sentence at a time.
- Authorization: `authz_inventory.rs` tracks the commands; speech commands are in it. A new engine must be added there.

So a second refined engine is not a rewrite. It is a third prefix behind the same two questions the code already asks
("what voices?", "can you speak this?").

## Qwen3-TTS: what is known, and what is not

From a web search on 2026-11-02 (**not verified against upstream; treat sizes as approximate**):

- Licence **Apache 2.0** (model and codec); community GGUF tooling `qwentts.cpp` is MIT.
- Two talker sizes, **0.6B and 1.7B**. Community GGUF quantisations: roughly 0.6-1.0 GB for the smaller quants, about
  1.8 GB for BF16. One third-party page claims 2.8 GB; unverified.
- Runs on CPU/CUDA/Metal/Vulkan through GGUF builds. **No official ONNX export of the whole model was found**; one
  community project pairs a GGUF predictor with an ONNX vocoder (about 5.5 tokens/s on an unstated CPU).
- Sources: Hugging Face `Qwen3-TTS-GGUF` model cards, `darkautism/qwen3-tts`, `localclaw.io/tts/qwen3-tts`.

**Consequence.** Kokoro is a small ONNX model on a runtime Atlas already ships. Qwen3-TTS is roughly 10-20x larger, would
need a different runtime (a GGUF engine such as llama.cpp/qwentts.cpp, or a Python sidecar), and its CPU speed is
unknown. It may not reach real time on a CPU-only PC. That is a measurement, not an assumption either way: the spike below
exists to answer it before any promise is made on the site or in the installer.

## Proposed architecture

1. **A `SpeechEngine` trait in Rust** extracted from what `speech.rs` already does for Piper and Kokoro:
   `id()`, `label()`, `available(&app) -> Availability` (with a reason, so Settings can say "needs download" / "needs a GPU"),
   `voices(&app)`, `can_speak(&app, voice_id)`, `synthesize(&app, text, voice_id, pace) -> Wav`, `footprint() -> {download_mb, disk_mb, ram_mb}`.
   Piper and Kokoro become the first two implementations with **no behaviour change**; the prefix routing becomes
   "ask each engine whether it owns this voice id" (`piper-`, `kokoro-`, `qwen3-`). The TypeScript side already treats
   voices as opaque ids.
2. **Engines are components, not bundle contents.** Installer page: "Speech engine - choose which to install; add more
   later." Piper is always installed (it is the fallback that works offline at once). Kokoro and Qwen3-TTS are optional,
   downloaded on demand with the sizes shown honestly (model + runtime + disk needed). The same download path is used from
   Settings later, so the installer choice is not a one-way door.
3. **Downloads are verified like the knowledge pack and updater:** pinned URL, SHA-256 in a signed manifest, written under
   Atlas's own data folder, never executed. Models are data. An engine that needs a native runtime (GGUF) ships that
   runtime inside Atlas's signed build or as a separately signed component; Atlas does not download and run unsigned
   binaries.
4. **Preview before choosing.** Each installed engine speaks one fixed sentence in Settings. No quality ranking claims.
5. **Safe failure.** If the chosen engine is missing, too slow (a rolling real-time-factor check > 1.0 for three
   sentences), or errors, speech falls back to Piper for that reply and Settings shows why. Speech never blocks an answer.
6. **Resource rule.** One resident refined engine at a time (unload the other), so choosing both does not double RAM.

## Spike before commitment (Qwen3-TTS)

On the dev machine (Zen 3, 16 cores, AMD GPU, no CUDA), measure for the 0.6B model at Q8/Q4: cold load time, time to first
sentence, real-time factor on 3 typical replies, peak RAM, and whether the Vulkan build works on AMD. Decision rule:
ship as "High quality" only if first-sentence latency is under about 2 s and RTF is below 1.0 on a mid-range CPU or GPU;
otherwise list it as "needs a capable GPU" or defer. Output a one-page result into this doc.

## Security and licensing

- Voice cloning features (Qwen3-TTS supports cloning from a sample, per the community listings) are **out of scope**:
  no cloning of a real person's voice without a consent design, and it conflicts with the content policy. Only fixed preset voices.
- Add each engine's licence text to the About/credits page; record model card URLs and commit hashes in the manifest.
- No telemetry: synthesis stays local; text never leaves the machine (same as Piper/Kokoro).

## Tests

Rust: engine-selection table (voice id to engine), fallback on missing files, `available()` reasons, authz inventory entry
per new command. TS: Settings lists only installed engines, shows size and reason strings, and falls back correctly
(mock `tts` backend). Manual: listen test on the real machine (audio has never been auto-verified here).

## Decisions needed

1. Approve the `SpeechEngine` trait refactor (no behaviour change) as the first step?
2. Approve the Qwen3-TTS **measurement spike** (downloads about 1-2 GB of model files to D:, not C:)?
3. Installer: one page "Speech engine" with Piper always included, Kokoro default-checked, Qwen3-TTS unchecked?
