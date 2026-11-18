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

## Spike result: Qwen3-TTS on CPU (2026-11-07) — measured, not listened to

Setup: `qwentts.cpp` built CPU-only (the Vulkan SDK installer needs administrator rights and was not run; see PLAN-2.10.md).
Dev machine (Zen 3, 16 cores). Q8_0 models, speaker `ryan`, English, three fixed sentences, each run a cold process, so
**wall time includes model load**. One run per cell. Audio length is computed from the WAV size (24 kHz mono 16-bit).

| Model | Sentence | Wall s | Audio s | RTF | Peak MB |
|---|---|---|---|---|---|
| 0.6B | 1 (short) | 16.6 | 8.3 | 1.99 | 2024 |
| 0.6B | 2 | 7.7 | 6.2 | 1.25 | 1992 |
| 0.6B | 3 | 9.4 | 8.3 | 1.13 | 1816 |
| 1.7B | 1 (short) | 17.5 | 3.5 | 4.96 | 2046 |
| 1.7B | 2 | 17.1 | 10.0 | 1.71 | 1673 |
| 1.7B | 3 | 12.9 | 7.0 | 1.85 | 1807 |

Against the decision rule (first-sentence latency under about 2 s and RTF below 1.0): **it fails on CPU.** Every run is
slower than real time and the first sentence takes 7-17 s including load. Caveats: cold load is counted in every row, so a
resident engine would do better than these numbers; the audio lengths look odd (the 6-word sentence 1 produced 8.3 s of audio
on 0.6B and 3.5 s on 1.7B), so the output may contain padding or a stray tail, and **nobody has listened to the WAVs**
(`D:\Dev\Tools\Qwen3TTSSpike\results-Cpu\`). Quality is therefore unjudged. Memory is about 2 GB either way, versus Kokoro's
small footprint.

## Spike result: Qwen3-TTS on Vulkan GPU (2026-11-13) — measured, not listened to

Same script, sentences, models and speaker as the CPU run; `qwentts.cpp` 5916bf7 built with `-DGGML_VULKAN=ON` against the
LunarG SDK (installed by Brandon into `D:\Dev\Tools\VulkanSDK`; the script's SDK lookup was fixed for a root install). The
log confirms `Talker backend: Vulkan0` = **AMD Radeon RX 7800 XT**. One run per cell, each a cold process. "Synth" is the
tool's own `[Perf] Total` (generation only, load excluded); "Wall" includes process start and model load.

| Model | Sentence | Wall s | Synth s | Audio s | RTF wall | RTF synth | First audio (TTFA) | Code predictor ms/frame | Peak MB |
|---|---|---|---|---|---|---|---|---|---|
| 0.6B | 1 (short) | 19.9 | 10.0 | 5.5 | 3.61 | 1.80 | 4,317 ms (first ever run) | 78.7 | 1968 |
| 0.6B | 2 | 11.1 | 9.7 | 12.0 | 0.93 | **0.81** | 119 ms | 59.8 | 1865 |
| 0.6B | 3 | 9.2 | 7.8 | 9.7 | 0.95 | **0.81** | 126 ms | 59.9 | 1864 |
| 1.7B | 1 (short) | 15.3 | 3.0 | 2.9 | 5.32 | 1.04 | 137 ms | 61.7 | 2036 |
| 1.7B | 2 | 8.2 | 5.8 | 6.6 | 1.24 | **0.88** | 144 ms | 63.7 | 1878 |
| 1.7B | 3 | 7.1 | 5.0 | 5.6 | 1.26 | **0.89** | 120 ms | 63.9 | 1862 |

What this says:
- **Warm, on this GPU, it is just faster than real time** (synthesis RTF 0.81-0.89) with first audio in ~120-145 ms. Cold, it is
  not: load costs ~1.4-12 s per process (the very first run also paid shader compilation).
- **The bottleneck is not the big model.** The talker decodes at ~3 ms/frame on the GPU; the small 5-layer code predictor takes
  ~60 ms/frame, over 90% of the time, and is *slower* here than in the CPU build (~35 ms/frame on 0.6B sentence 2). It is
  probably being dispatched as many tiny GPU kernels. That is an upstream `qwentts.cpp` matter (or a flag we have not found),
  not something Atlas can fix by itself; if the predictor ran at CPU speed on a GPU talker, RTF would be roughly 0.5.
- The 1.7B model costs little extra on the GPU (same predictor), so "1.7B on GPU" and "0.6B on GPU" are close.
- Against the decision rule (first sentence under ~2 s, RTF below 1.0): **passes only as a resident engine on a capable GPU**,
  and with almost no margin. Not on CPU, not cold, not on a mid-range CPU-only PC.
- Audio lengths still look inconsistent between sizes (sentence 1: 5.5 s on 0.6B, 2.9 s on 1.7B), so padding/tail is still a
  question. **Nobody has listened to the WAVs** (`D:\Dev\Tools\Qwen3TTSSpike\results-Vulkan\`); quality is unjudged.

Conclusion: at most an optional "needs a capable GPU" engine, kept resident, after a listening test and after the predictor
speed is understood. Still not wired in, not advertised.

**Listening test (Brandon, 2026-11-17, all 12 WAVs).** Both sizes are acceptable. **1.7B sounds a little better: more
natural, less robotic.** The CPU build's output sounds a little different and a little more robotic than the Vulkan build's
(same models, sentences and speaker, so a numeric difference between the backends, not a different voice). **0.6B sentence 1
has dead air and a groaning sound on both CPU and Vulkan**, which matches the odd audio length measured for it (5.5-8.3 s for
a six-word sentence): the 0.6B model can run on past the end of a short sentence. Implication if this engine is ever wired
in: prefer 1.7B on GPU (it costs little extra there), and trim or cap the audio length for short sentences. Quality is no
longer the blocker; resident load time and the code-predictor speed (above) still are.

Conclusion (CPU run): Qwen3-TTS is not viable as a CPU default. It stays out of the installer and the site. Worth re-measuring on
the Vulkan GPU build (needs the SDK installed from an administrator terminal) and with the model kept resident, and Brandon
should listen to the WAVs before any quality claim. The `SpeechEngine` trait needs no change either way.

## Jarvis voice: identified and offered (2026-11-17)

**What it is (Brandon's forensics, 2026-11-17).** The original JARVIS (`C:\Users\Brandon\Desktop\jarvis.py`) used pyttsx3
→ SAPI5 with no voice chosen, which on this PC is **Microsoft David** (`TTS_MS_EN-US_DAVID_11.0`, en-US, male, rate 200 =
SAPI normal, volume 1.0). The SAPI token's engine is the OneCore engine (`MSTTSEngine_OneCore.dll`, CLSID
`{179F3D56-1B0B-42B2-A962-59B7EF59FE1B}`), assets `C:\Windows\Speech_OneCore\Engines\TTS\en-US\M1033David.*`. A
Windows-supplied statistical voice, not Piper/Coqui/RVC/clips. Redistribution rights are not established.

**Decision taken: use it in place, never ship it.** New engine `windows_voice.rs` (`WindowsVoiceEngine`, prefix `windows-`,
listed between Kokoro and the Piper fallback) asks Windows to speak through `Windows.Media.SpeechSynthesis`. No voice file or
DLL is bundled, copied or redistributed; a PC without the voices lists none; nothing goes over the network; Piper stays the
default. On this PC it lists David, Zira and Mark. Voice ids e.g. `windows-mstts_v110_enus_davidm`. Atlas's default pace
(1.06, tuned for Piper) maps to Windows' natural rate, so David speaks at the original JARVIS speed. Picker: a "Windows
voices" group, last.

**Same voice, measured.** The three spike sentences through the new engine and through SAPI5 "Microsoft David Desktop" (the
jarvis.py route): 2.63 / 6.03 / 6.54 s vs 2.63 / 6.02 / 6.53 s. Only the sample rate differs (16 kHz OneCore stream vs
22.05 kHz SAPI file default). Samples: `D:\Dev\Tools\WindowsVoiceSamples\` (`david-*`, `zira-*`, `mark-*`, and the SAPI
reference `jarvis-sapi-david-*`). Tests: `windows_voice::tests` (ids/labels/rates; lists installed voices and speaks a real
RIFF/WAVE clip; an uninstalled id is refused, never spoken in another voice), registry test updated.

Open: Brandon to A/B `david-*` against `jarvis-sapi-david-*` by ear; Microsoft's licence terms are only relevant if anyone
ever proposes bundling the files, which this design never does.
