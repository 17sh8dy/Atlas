# Atlas 2.15: Takeoff, the two model options, and separate digital mice

Date: 2026-12-21. Status: Takeoff built (uncommitted, not run in the real app yet). Models and mice are proposals.

## 1. Atlas Takeoff (built)

A second, compact, always-on-top window (label `takeoff`), opened from a rocket button in the topbar between Voice and Settings.
It has **no engine of its own**. The main window keeps the one engine and mirrors a snapshot to Takeoff over Tauri events
(`apps/web/src/takeoff/protocol.ts`). So every setting applies by construction:

| Setting | How Takeoff follows it |
|---|---|
| Typing speed / reply animation | replies drawn with `RevealText` using the saved Text & colors style |
| Text color, theme, accent | same providers; `storage` listeners make a change in either window apply live in the other |
| Emergency stop | red Abort calls native `halt_now` directly (works even if the main window is busy); the global stop key still works; after a stop, one click clears it |
| Full access | chip shows the native state; turning it on/off stays in Settings (it raises a Windows prompt) |
| Execution mode, model | engine's own; shown as chips; risky actions show Yes/No in Takeoff |

Files: `src-tauri/src/takeoff.rs` (open/close commands, classified OwnWindow in `authz_inventory.rs`), `capabilities/default.json`
(adds window `takeoff`), `platform` port `takeoff?`, `takeoff/{protocol,useTakeoffHost,TakeoffApp}`.
Known limits: "clarify" questions are answered in the main window (Takeoff shows a link); a "flight" shows only what happened since it opened.

## 2. Does Atlas come with a model? No.

Verified in 2.10 research (`RESEARCH-2.10-small-default-ai.md`): local models are off by default, no runtime and no model are bundled; the
evaluations use `qwen3.5:9b` through Ollama (about 7 GB and three manual steps). The rules engine alone picks the right action for
about 90 % of held-out requests.

Your two options map well onto what exists (Settings → Intelligence already has local models and cloud providers):

1. **Atlas Local**: a built-in model. Recommendation: do **not** bundle a 9B in the installer (about 5-6 GB at Q4). Ship a small
   runtime (llama.cpp Vulkan zip is about 39 MB, MIT) and download the model on first run with a progress bar and an "offline after
   that" promise. Default size: measured on this PC, Qwen3.5 **4B** scored 39/41 dev and 17-18/20 held-out in the agent eval, 2B about
   30/41, 9B 39/20 (same ceiling). So the 4B is the best default for "smallest model that works"; offer the 9B as the upgrade for
   capable GPUs. Licence: Qwen3.5 is Apache-2.0, in line with your licence rule.
2. **Atlas Intelligence**: bring your own (Ollama or other local runtime, cloud, custom endpoint). Already mostly built. Needs a clear
   first-run chooser and capability labels (vision? tools? context size?) per model.

Decision needed from you: bundle-on-install vs download-on-first-run for Local (I recommend download-on-first-run). This is a 2.11-style
architecture change, so I built nothing for it.

## 3. Separate, extremely fast "digital mice" for Atlas: research

Goal: Atlas drives apps with its own pointer while the person keeps theirs. Fastest first:

1. **UI Automation patterns (already used, `uia.rs`)**: Invoke / SetValue / Expand act on the control directly. No cursor, no focus
   change, no pixel math: the fastest and safest. Limits: custom-drawn apps and games expose nothing.
2. **Window messages to a specific window (PostMessage WM_*BUTTON*, WM_CHAR)**: no real cursor involved, fast, works on many classic
   Win32 apps, ignored by many modern/Chromium apps and games. Good second tier.
3. **Synthetic pointer devices (`CreateSyntheticPointerDevice` + `InjectSyntheticPointerInput`, Windows 10 1809+)**: the supported
   way to inject a *touch or pen* contact at a screen position. Microsoft's docs say the type must be `PT_TOUCH` or `PT_PEN`, so there is
   no second "mouse" device. Touch/pen injection is the best candidate for a genuinely separate pointer; **whether it leaves the person's
   mouse cursor alone and works on Chromium/Electron must be tested on this PC before anything is promised** (the docs I found do not say).
   Needs the app to accept touch/pen input.
4. **Virtual HID / driver approaches (Interception, a virtual HID mouse)**: a second mouse device still drives the single Windows cursor,
   and drivers add signing, anti-cheat and security-review costs. Not recommended.
5. **Separate session (a hidden desktop, RDP/Sandbox/VM)**: true parallel mouse and keyboard with zero interference, but heavy, and
   apps need to be inside it. Worth it only for "Atlas works in its own desktop" as a later feature.
6. **Speed**: the cost is rarely the input call (sub-millisecond); it is the model step per action (OSWorld-Human reports planning and
   reflection calls dominate latency). So "fast" comes from: UIA tree instead of screenshots, batching several actions per model call
   (already designed in `DESIGN-2.10-native-tools-and-batching.md`), and a small model.

Atlas's on-screen pointer (`agent_cursor.rs`) is only a picture today and stays that way.
Proposed next step: a 1-day spike measuring (3) on this PC against Notepad, File Explorer, Chrome and an Electron app, recording
whether the real cursor moves and the per-click latency.

## 4. Things I could not verify

- "OpenAI Skydive" is real (https://openai.com/index/meet-skydive/, 2026-12-14, Windows added 2026-12-18). It is a voice/typed computer-use
  mode of the ChatGPT desktop app built on the GPT-6 family. Model size is not published. Claims: over 10x faster than their earlier computer
  use, 17-26x faster action response, a live video feed instead of screenshot round trips, voice streamed straight into the model, work
  starting before the request is finished, a real-time safeguard that can block an action, a few-seconds pause before sending or
  deleting, moving the mouse takes control, stop with a button / Escape twice / the start shortcut, overlay drawings and text, cursor-speed
  and overlay-color settings, and no stored screen video or audio. It does not say whether it uses accessibility APIs or a separate cursor
  (it implies a shared one). Ideas worth copying for Takeoff are listed in the chat reply of 2026-12-21.
- Takeoff has been type-checked, linted and unit-tested (web 424 pass, authz inventory 9 pass) but **not opened in the running app**.
