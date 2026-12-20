# Atlas — Roadmap

Phases are completed one at a time, in full. A phase is done when it typechecks,
lints, has tests where the logic is non-trivial, and actually runs — not when
the code exists.

> **2.10 (2026-10):** the current plan, open bugs and remaining roadmap are in [PLAN-2.10.md](PLAN-2.10.md).

## Where things stand (2026-09-19)

**Read this block first; the dated paragraphs after it are history and some of
their claims (Cortex, "the only provider") are superseded here.**

**Intelligence layer, rebuilt (2026-09-19).** Cortex is gone. Atlas talks to
local Qwen3 models through Ollama directly (default Qwen3-8B with thinking
off, ~10x faster; 30B and Coder variants optional), the Nova Intelligence
sandbox has its own section, and cloud providers remain opt-in. Settings →
Intelligence lists every local model with **Install** (opens a download guide)
for any that is missing. Models are the conversation/reasoning layer only —
skills, permissions, PowerShell-style tools and confirmations are unchanged.

**Web research (committed).** Router → query rewrite → `SearchManager`
(Tavily → DuckDuckGo → Wikipedia, with cooldowns) → evidence packet with
code-computed verification → answer with inline citations and a Sources
footer. Tavily key lives only in Credential Manager. DuckDuckGo is
CAPTCHA-blocked on this machine, which is why the key matters.

**Conversation UX (committed).** Streaming replies with a live counter,
"Think longer" bubble, expandable composer, and **replies are now spoken
sentence-by-sentence as they stream** (`useSpeech.speakStream`) instead of
after the whole answer.

**Clarifying questions (committed, `e2bff4a`).** Vague requests are asked
about *before anything runs* — not just Steam: every action with a required
detail (~102 of 146), fixed-choice details as buttons, a way out always
present. A survey of 49 vague requests went 4 → 38 asked.

**Chained requests (2026-09-19).** A sentence may now chain any number of
clauses ("open notepad, open calculator and open paint"; connectors: `and`,
`then`, `and then`, `after that`, commas). Every clause must still match a
real rule on its own. A browser named first is aimed at the site that follows
("open chrome and go to a website" → asks which site → opens it *in Chrome*).

**In-app updates (2026-09-19).** `@atlas/updater` (pure TS: manifest,
version compare, verification rules, an 9-state service) + `updater.rs`
(download with progress, SHA-256 / product / version / Authenticode checks,
backup, a helper process that replaces the running program, automatic
rollback) + the top-right `UpdateBubble` and Settings → About → Updates.
Reusable: a second Nova app supplies its own `UpdateBackend` and manifest URL.
**To ship an update:** build the installer, run
`node scripts/make-update-manifest.mjs <installer> --note "..."`, create a
GitHub release `v<version>` and attach the installer **and** `latest.json`.
Tested by 38 service tests, 13 Rust tests (including the real helper's success,
failed-installer and wrong-version paths against a sandbox) and the bubble's
tests — **but never run end to end against a real published release**: no
release with a manifest exists yet, and the installed build predates the
updater, so the first update has to be installed by hand once. Not done:
code-signing (measured and reported, not required), signed manifests (the
seam exists), delta updates, and a build that cannot start at all cannot roll
itself back.

### Still open (the honest list)

- **Nova has no rate limiting in production (added 2026-09-20):** the live `nova` Pages project has no
  `RATE_LIMITER` binding, so sign-in and the password-checking account pages (change email, change
  password, delete account) are not throttled against guessing. The code is written and tested with a
  fake limiter; it needs the Durable Object binding to Nova.Help's `RateLimiterObject` attached to the
  Pages project. Do this before relying on the account pages. See Nova `docs/ACCOUNT-MANAGEMENT.md`.
- **Nova sends no email (added 2026-09-20):** there is no mail transport, so password-reset links and
  the notices "your email was changed", "your password was changed" and "your account was deleted"
  go nowhere. The code calls the mailer correctly and treats a failed send as non-fatal; a real transport
  (configured in both Nova and Nova.Help) is what is missing.
- **Settings persistence (added 2026-09-20):** theme, accent, text style and effects are saved in the
  webview's `localStorage` (`app/theme.tsx`, `text-style.tsx`, `effects.tsx`), not the `Storage` port /
  `storage.json`. They are per-build-origin and cannot follow a Nova Account. Move them onto `Storage`
  (one-time import from `localStorage`), or fold into Nova Accounts settings sync when that lands.
- **More local runtimes (added 2026-09-20):** Local Models and "Also installed on this PC" only speak
  Ollama (`intelligence.rs` streams `/api/chat` NDJSON). Add LM Studio / llama.cpp server / Jan through
  their OpenAI-compatible `/v1` endpoint (SSE) behind a runtime seam. Cline is a VS Code agent, not a
  model runtime, so it is not a target. Also possible: an Install button that runs `ollama pull`.
- **Not started:** Phase 5 Routines · Phase 9 Awareness · Phase 10 (configurable
  summon shortcut, autostart, code signing, first-run experience — the
  updater is built, see above).
- **Partial:** Phase 11 (2 of 10 skill groups: Storage, Audio, Display, Tasks,
  Users, Firewall, Environment, Windows remain) · Phase 3 (`files.find` still
  walks the disk per query; no background index) · Phase 7 · Phase 8 loose
  ends ("stop talking" command, richer visualiser, opt-in weather).
- **1.0.0 debt:** settings copy that promises the future ("always will"); six
  phrasings needing referents ("format this json"); two that reach the wrong
  skill ("open the first result and summarize it", "convert 0xff to decimal");
  "click play" without a named window.
- **Chains, what is still missing:** clauses that need *live UI state* ("go to
  the Nova server, start a call in Hangout") still need the observe-and-replan
  loop (see Ideas §7); a relevant-skill shortlist for small-model planning is
  proposed, not built; an approval-gated PowerShell action is proposed, not built.
- **Missing actions:** alarm, email, message, call, brightness. (The full, measured list is the
  1.0.6 sweep below, "What Atlas can't do yet".)
- **Owed:** a real-app click-through of streaming speech, chains and the
  Install button (all verified by tests only). Ollama does not autostart, so
  Atlas shows no models until it is running — a "Start Ollama" button is unbuilt.

### Earlier status (2026-09-11)

**2026-09-11: Phase 14 — cloud model providers + conversation streaming —
built.** Cortex streams for real now (Ollama's NDJSON → SSE →
`atlas://intelligence` events), and Atlas can optionally reach
OpenAI-compatible/Anthropic/Gemini providers a person configures themselves,
keys held in Windows Credential Manager, never in `storage.json`. This is a
deliberate, Brandon-directed reversal of Phase 4's "Cortex is the only cloud
AI" — see that phase's own section for the full reasoning and what's still
deferred (cloud streaming, a model upgrade, clicking it through in the built
app).

**2026-09-11: Phase 13 — the developer agent — built.** Project detection,
content search, git reads/writes, a build/test dispatch across seven
ecosystems, and a bounded observe-and-replan loop (`devagent.run`) that
reuses the existing executor/risk/confirm/content-policy pipeline rather than
adding a second one. See that phase's own section, below "Ideas from product
feedback," for what shipped and what's deliberately still deferred (MSBuild,
streaming build output, clicking it through against a real build).

**Done:** Phases 0, 1, 2, 6, 7, 8, **12**, **13**, and **14** — operating other windows,
synthetic input, UI Automation and screen capture, clicked through against
the real built app the same day (see Phase 12 below). Phase 11 is still only
**two of its original ten groups** built (network, services) — Phase 12
covered three domains that phase's own list didn't anticipate and is complete
on its own terms, which is why it's marked done while Phase 11 isn't.

**Phase 4 was inverted, and has been corrected by subtraction (2026-08-23).**
Cortex is the only provider Atlas will ever have, it runs on loopback, and
there is no API key anywhere in the product. Speaking and listening are Piper
and whisper.cpp with no branch at all. (Cortex's own repo has since grown a
real server and a `ConversationEngine` — see that phase's note below.
**2026-09-10:** `cortex/server.py`'s `/v1/ask` now answers through that
engine, so a running Cortex remembers a conversation across turns. The wire
contract Atlas already speaks (`{"prompt"} -> {"text"}`, no session field) did
not change, so nothing on Atlas's side needed touching — this file still only
tracks what's actually wired into Atlas, and the answer is now "the memory
too, transparently.")

**A polish pass landed 2026-09-07**, alongside Phase 12's revisions below:
Home's suggestion list traded `uppercase "hello world"` and a clipboard
transform — the two chips this session's own feedback called out as things
"not many people care about" — for what Phase 11/12 actually built: a real
screenshot, locking the PC, listing open windows; **Enhanced Effects now
reaches the composer bar and its buttons**, not just `Button`/`Surface`,
triggering on focus as well as hover since typing into a bar is not hovering
it; **a rows-only reply now speaks a summary in both chat and voice** — window
lists, "which one did you mean" cards and the like used to render a card and
say nothing at all, which was silence in voice mode and looked answered-but-
mute in chat; and **Settings remembers whether it was opened from the voice
screen or the chat**, with a back arrow that returns to exactly that instead
of always landing in chat.

**Next:** Phase 11's other eight groups (Storage, Audio, Display, Tasks,
Users, Firewall, Environment, Windows) are still what's actually next for
Atlas's own catalog — see that phase for the elevation question the services
pack already raised. Separately: [Cortex](file:///D:/Dev/Cortex) grew a
`ConversationEngine` on 2026-09-07 — session history, multi-turn context, a
`Backend`-agnostic response seam — and on 2026-09-10 `cortex/server.py`'s
`/v1/ask` was wired to answer through it instead of the backend directly, so a
running Cortex now has memory across turns. Nothing in this repo changed —
Atlas's contract with Cortex was already just `{"prompt"} -> {"text"}`, no
session field, and still is; see `cortex/conversation.py`'s own module doc for
what the engine does and doesn't do.

**Also outstanding:** Phase 3 — persistence. Conversation history still dies
with the process, and `files.find` still walks the disk on every query.

**2026-09-08:** a voice-naturalness pass shipped (`prepareForSpeech` in
`@atlas/core`, plus two small skill-message fixes and two new Rust tests
measuring the model's own trailing silence — see that commit for the full
before/after). The same conversation raised five bigger directions —
generalizing `attemptGoal()` beyond `app.open`, cross-turn context, a spoken
reply that differs from the screen one, instant acknowledgement before a
skill runs, and auditing the risk model further — recorded under "Ideas from
product feedback" near the end of this file rather than started; each needs
its own decision first.

**Version:** **`0.5.0`**, taken on 2026-08-21 when Phase 8 completed — the
trigger the [Versioning](#versioning) section names.

**Resolved (Brandon, 2026-09-10): widen it, with a user-managed allowed-folders
list.** Every file command used to be limited to `%USERPROFILE%`
(`is_permitted` in `platform.rs`), and the index only covered
Desktop/Documents/Downloads/Pictures/Videos/Music — so `D:\Dev`, where the
user's actual projects live, was refused. See Phase 3 below for what shipped:
`allowed_folders.rs`, defaulting to today's exact reach, editable in
Settings → General.

**Baseline, verified 2026-09-07:** `pnpm -r typecheck` (9 packages), root
`eslint .` clean, `pnpm test` (root script) — **397 tests** across
`core`/`data`/`engine`/`tokens`/`web` — plus the existing Rust suite
(`cargo test`, untouched today). Engine alone is 307 (up from 293 this
morning: 2 for the window-disambiguation fix, 12 for the risk-model revision).

**The window's middle caption button maximises** rather than filling the
monitor, as of 2026-08-21. tao already trims a maximised borderless window to
the work area in its own `WM_NCCALCSIZE` handler, so it needs no geometry of
our own, and it agrees with the double-click on the drag region — which was
already invoking `internal_toggle_maximize` while the button did something
else entirely.

---

## Phase 0 — Foundations ✅

The engine, the seam, and a desktop app that launches.

- `@atlas/core` — `Skill`, `Plan`, memory models, and the `Platform` /
  `Intelligence` ports. Depends on nothing.
- `@atlas/engine` — bus, skill registry, grammar, triage, executor, kernel.
  Depends only on core. **26 tests** against a scripted platform.
- `@atlas/platform` — Tauri and browser implementations, `detectPlatform()`.
- `apps/desktop` — Tauri 2 shell: frameless window, tray, `Ctrl+Space` summon,
  hide-on-close, and the Rust half of the port (files, apps, system, processes).
- `apps/web` — conversation UI, inline confirmation cards, actionable result
  rows, Settings.
- Icons generated from code, not committed as opaque binaries.

**Verified:** `pnpm typecheck` (6 packages), `pnpm lint`, `pnpm test` (26/26),
`pnpm build` (67.7 kB gzipped), `cargo check`, and a real
`Atlas_0.1.0_x64-setup.exe` at 3.6 MB.

**Clicked through, 2026-08-09:** launched the release build directly. Window
renders with the custom title bar (theme toggle, settings, minimize, close);
the welcome screen shows five live suggested actions. Typed "system status"
into the conversation input and got real CPU/memory/disk numbers back through
`platform.rs` — the whole grammar → skill → Platform → machine path works.
Settings opens and matches the documented Intelligence Providers hierarchy
(Navigator Engine always-on, Local Models/Claude/Gemini all "Planned" — that
whole hierarchy was deleted on 2026-08-23; see Phase 4). Closing
the window hides it rather than quitting — the process, tray icon, and global
hotkey window all stay registered. `Ctrl+Space` is a real OS-level global
hotkey (verified with a simulated hardware keypress, independent of focus) and
correctly re-summons the window with the conversation state still there.
Nothing broken found.

---

## Phase 1 — Settings, personalization, and the first capability batch ✅

The engine can act, but it can't be *configured*, doesn't know your name, and
its catalog was 9 skills deep. This phase doesn't wait for full memory (Phase
2) to give Atlas the smallest amount of "yours" — the storage it needs is
pulled forward from Phase 3, minimally, so this doesn't get blocked on that.

- **`Storage` port** — `packages/core/src/ports/storage.ts` (async
  get/set/remove), a Tauri implementation writing one JSON file to the app's
  data directory (`storage.rs`, no new plugin), and a `localStorage` one for
  the web build. Lives in a new `packages/data` package. (Theme persistence
  deliberately stays on its own `localStorage` key — routing it through an
  async port would flash the wrong theme on launch.)
- **Phrasing, centralized** — `packages/engine/src/phrasing.ts` closes the
  item this document used to list under the old Phase 1. Every "Opening
  Steam."-style message and the executor's own lines now come from one place,
  which is also what makes personalization possible.
- **Personalization** — what Atlas calls you, what it calls itself, a custom
  greeting. Backed by the existing `Fact` model through a small preferences
  module in `packages/data`, not a new memory store.
- **A real tabbed Settings page** — General (unchanged), Appearance (the
  theme system's "system" mode, previously unreachable, is now a control),
  Voice (an honest "coming soon," see Phase 8), Personalization, Startup
  (UI only — see Phase 10), Notifications (a real toggle, backed by a real
  `platform.notify`), Privacy (placeholder — see Phase 8's weather note),
  Default apps (placeholder), About.
- **A capability batch**, all following the existing narrow/validated Rust
  command pattern:
  - Pure logic, no native code: calculator, unit conversion, time/date.
  - File CRUD (create/rename/move/copy/delete/read a text file) — delete uses
    the OS recycle bin, never a permanent removal.
  - A small system-tool launcher (Task Manager, Device Manager, Windows
    Settings, Control Panel) — a fixed allow-list, not a general launcher.
  - Search the web / search YouTube — reuses the existing URL-opening skill.
  - Real OS notifications — this also fixes a pre-existing bug where
    `capabilities()` claimed `"notifications"` with no implementation behind
    it.
  - A colloquial-name alias table for `app.open` ("vscode" → Visual Studio
    Code) — Discord/VS Code/Steam/Fortnite/Epic Games already worked via the
    existing Start Menu scrape; this just covers how people actually type
    the names.

**Verified, 2026-08-09:** `pnpm typecheck` (9 packages), `pnpm lint`,
`pnpm test` (**48/48** — the original 26 plus 22 new), `pnpm build`
(85.2 kB gzipped main bundle), `cargo check`, a full `cargo build`, and a
real click-through against the built app: the catalog grew from 9 to
**22 actions**; Settings opens with all nine tabs; saving a name in
Personalization round-trips through the real `Storage` port (Rust JSON
file → `readVoiceProfile` → UI) and the conversation greeting picks it up
("Hey Brandon — I'm Atlas."); "what's 12 * 7", "convert 10 miles to km",
and "what time is it" all returned correct live answers; "open task
manager" showed the confirm card, and approving it launched the real
Windows Task Manager process. Nothing broken found.

## Phase 2 — Memory and vocabulary ✅

- **Memory** — a real `MemoryStore` (`packages/data`) replaces Phase 1's flat
  preferences blob: semantic facts queryable by kind/subject (`fact`,
  `preference`, `alias` share one store), and a capped (200, oldest dropped
  first), repeat-collapsing episodic timeline. A new `Memory` port in
  `@atlas/core` mirrors the `Platform`/`Storage` seam so `packages/engine`
  depends on the port, never the concrete store.
- **`engine.help`** — "what can you do?" now answers from `SkillRegistry`
  live (via a registry reference threaded into `createCoreSkills`), rendered
  as a result-row list, rather than a written list that could drift. Fixed
  a real dead end in the process: the offline reply already told users to
  say "what can you do?", but nothing had ever handled that phrase.
- **Aliases** — "remember my work folder is D:\Dev" (new `memory.remember`
  skill + grammar rule), then "open my work folder" (new `files.openAlias`
  skill + grammar rule). Mirrors `app.open`'s hardcoded alias table exactly,
  just user-defined.
- **Working memory + ordinals** — a new in-process (never persisted —
  deliberately outside Phase 3's cross-restart scope) `WorkingMemory` class
  tracks the last shown result list and current focus. Since it's pure
  in-memory state rather than storage-backed, a grammar rule can read it
  *synchronously* — resolving "open the second one," "the last one," and
  bare "it" against a result row's own `actions`, the same data a UI click
  on that row would use. Fixed a real latent bug found along the way:
  `appOpen`'s own referential guard checked the phrase *after* `clean()`
  stripped a leading "the," so "open the second one" (with nothing shown
  yet) was silently misread as an attempt to launch an app named "second
  one" instead of being declined.
- **Episodic recording** — a new `recordEpisodes(bus, memory, skills)`
  subscribes to the existing `engine:done` bus event and turns each
  successful step into an episode, keyed by skill id. Neither the engine
  nor any skill knows this exists — it only listens, per `Bus`'s own
  documented design intent for how memory should work.

**Verified, 2026-08-09:** `pnpm typecheck` (9 packages), `pnpm lint`,
`pnpm test` (**62/62** in `@atlas/engine` — the 48 from Phase 1 plus 14 new;
**9/9** in the new `@atlas/data` test suite covering `MemoryStore`'s
fact/episode logic directly), `pnpm build` (86.7 kB gzipped main bundle),
`cargo check` + full `cargo build`, and a real `Atlas_0.1.0_x64-setup.exe`.
Click-tested via a direct capture of the running window (`PrintWindow`,
independent of OS focus): the app launches showing **25 actions** (22 from
Phase 1 + `memory.remember`, `files.openAlias`, `engine.help`), and the
Settings/Personalization path from Phase 1 is untouched. The interactive
alias/ordinal/help scenarios are covered end-to-end by the engine test
suite; live OS-level keystroke automation wasn't completed this session
(the automation couldn't safely win window focus away from another
foreground app without risking stray input landing in the wrong window) —
worth a manual pass.

---

## Interlude — catalog, shell, and app resolution ✅ (2026-08-17)

Not a numbered phase: this work cut across several, and pulled Phases 6 and 7
forward with it. Recorded here so the phase list below stays honest.

- **Catalog 25 → 50 → 100 actions.** Worth stating plainly, because the count
  invites the wrong reading: skills here are **broad and parameterised**, not
  canned commands. `app.open` takes any app name, so 100 actions is 100
  capabilities. New pure packs that need no capabilities and therefore work in
  the browser build too: `utility-skills.ts` (password/uuid/random/coin/dice/
  base64/colour/word-count/case/percent/average/time-in-zone/days-until),
  `text-skills.ts` (14: replace/sort/dedupe/tidy/extract/slug/frequency/lorem,
  urlEncode/hash/hex/json/jwt/roman), `calc-skills.ts` (11: tip/interest/
  aspect/bytes/primes/fraction, zoneDiff/age/between/weekday/unix). Every one
  has a deterministic rule in `core-grammar.ts` or the new
  `planner/extra-grammar.ts`, so **none of them needs a model**.
- **Grammar rule order is the whole game.** `webImages` sits at −10.5, ahead of
  `filesFind` (whose noun list contains "images"), and declines possessives so
  "find pictures of my wedding" stays a disk search; `timeInZone` must precede
  `timeNow`; `mathPercent` and `colorConvert` must precede `mathCalculate` and
  `unitConvert`. Adding a rule means placing it, not just writing it.
- **Window chrome** — Windows-11-native caption buttons (46px, full-height,
  flush to the corner, red close, colour-only 120ms hover/press) and a
  Full screen toggle.
- **Full screen is borderless, deliberately not OS fullscreen.** An exactly
  monitor-sized borderless window gets promoted by the compositor to a
  fullscreen flip, which produced a stuttery doubled cursor (visible only while
  hovering, when the two pointers disagree about shape). The fix sizes the
  window to the monitor **minus 1px of height**, leaving the bottom screen row
  uncovered — and the obvious guess is wrong, monitor **+1px did not help**,
  since overhanging a monitor still counts as covering it. Cost: Atlas is
  `alwaysOnTop` while full screen. Note that Tauri's `setSize` sets the *inner*
  size while `outerPosition`/`outerSize` report the frame, so mixing them grows
  the window 16px per round trip.
- **Accent schemes** — 5 in `packages/tokens/src/accents.ts` (Purple default,
  Red, Orange, and two gradient ones, Sunset and Ocean), each with separate
  dark and light variants, applied as inline CSS vars on `<html>`. A gradient
  cannot live in `--color-primary` because `bg-primary/10` tints depend on it
  being flat: gradients go in `--gradient-primary` and are painted only by
  `.accent-surface`.
- **App resolution rebuilt**, after two real failures — "open CrosshairX" found
  nothing, and "Open Steelseires.GG" opened a *website*.
  1. The index only saw Start Menu `.lnk` files. `list_apps` now also reads
     Desktop (user and public), `.url` shortcuts (launcher games often have
     only one), Steam (`libraryfolders.vdf` → `appmanifest_*.acf` →
     `steam://rungameid/`), and Epic (`Manifests\*.item`).
  2. A bare `name.tld` was claimed by the URL grammar rule before apps were
     ever consulted. The design rule that came out of it: **only the layer that
     can see the installed apps can tell an app name from a domain**, so the
     decision belongs in the skill, not the grammar.
  3. Matching is now `appKey()` normalisation → alias table →
     Damerau-Levenshtein on a length-scaled budget. Several close matches show
     a "did you mean" list rather than guessing.

**Verified:** 129 engine tests, and live against the built app — "open
crosshairx" launched the real game, "Open Steelseires.GG" correctly offered the
app rather than the URL, and the full-screen cursor fix was confirmed by the
user directly (a GDI screen capture never contains the pointer, so that class
of bug can only be verified by a human looking at the screen).

---

## Phase 3 — Persistence

- ✅ **Conversation history across restarts (2026-09-10)**, using the
  `Storage` port Phase 1 already built. `useAtlas.ts` loads the transcript on
  mount and writes it back debounced (500ms — a whole turn lands as one write,
  not three) and capped at 200 entries, the same cap `MemoryStore` already
  uses for the episodic log. `Entry` needed no serialiser of its own: it was
  already a plain, JSON-safe shape, since a captured screenshot rides in a
  `SkillResult`'s own `data` field as a data: URL string, never as binary in
  an `Entry`. The one real hazard was a race — a slow first read losing to an
  early write of `[]` and silently erasing a real transcript — closed by a
  `loaded` ref gating the write effect until the read actually lands.
- ✅ **The allowed-folders question, settled (2026-09-10): widen it.**
  `is_permitted` (`platform.rs`) is no longer a hard-coded `%USERPROFILE%` —
  `allowed_folders.rs` is a user-editable list, defaulting to exactly what was
  already allowed so nobody's reach changes until they add to it, surfaced in
  Settings → General. `indexed_roots()` (what `files.find` actually walks)
  now follows the same list: the home folder still expands to its six named
  subfolders exactly as before, and anything added beyond it — `D:\Dev`, the
  motivating case — is walked directly. See that module's doc comment for why
  this is a process-wide `RwLock` rather than an `AppHandle` threaded through
  the ~20 call sites that check it.
- Command history — small, now that Storage exists.
- Still open: `files.find` still walks the disk fresh on every query — the
  allowed-folders decision above was the blocker for *what* to index; a real
  background index over that same list is the remaining work.

## Phase 4 — Intelligence: Cortex, and only Cortex 🟡 seam built, model missing

**Resolved by subtraction (2026-08-23).** This phase was half-built in the
wrong half: Claude and ChatGPT were real while local was "Planned", inverting
the rule that *the private option should be the easy one*. Rather than adding
Ollama alongside them, the cloud providers were deleted.

**Built:** one provider. `createCortexProvider` (`platform/src/providers.ts`)
calls `ask_cortex` / `cortex_reachable` (`intelligence.rs`), which accept
loopback only — host parsed, not substring-matched. Settings → Developer is
now Settings → **Intelligence**: one switch, a live Running / Not running
state, and an endpoint field that refuses anything off this machine. No key
field, because there is nothing to authenticate to. `cortex-settings.ts`
replaced `provider-keys.ts`; the API-key storage is gone entirely.

**Guarded:** `no-other-cloud-ai.test.ts` reads every `.ts`/`.tsx`/`.rs` file
in the repo and fails on a cloud hostname or a removed symbol. Confirmed to
fail when a violation is introduced — a guard nobody has watched fail is not
a guard.

**Not built:** the thing on the other end. Cortex v0.1 is a character-level
GPT with no HTTP server, so the switch reads *Not running*. Closing this phase
means Cortex serving `POST /v1/ask` `{prompt}` → `{text}` and `GET /health`,
and a model behind it that can actually answer.

**Decision (Brandon, 2026-08-21): ordinary conversation waits for Cortex.**
Saying "hello" to Atlas today gets a deterministic reply from `phrasing.ts`,
and that is where it stays. The obvious shortcut — route small talk to
whichever cloud provider happens to be configured — is refused, because it
would make the *most common* thing anyone says to an assistant the one thing
that needs a key and a network, which inverts the thesis at the exact point a
first-time user meets it.

[Cortex](file:///D:/Dev/Cortex) is the intended answer: a local model, on this
machine, for the conversational tail that grammar cannot cover. It is not
ready — v0.1 is explicitly educational and is not wired to anything — so the
sequence is Ollama or Cortex first, conversation second. Until then, small
talk being a little stiff is the honest cost of not having a local model yet,
and is preferable to it being fluent only for people who have paid for one.

## Phase 5 — Routines

> **2026-09-24 (1.0.3): the first half is built as *setups*** — "run my morning routine" /
> "get ready for work" runs a saved, validated list (Phase 16, ARCHITECTURE §6.10). Still
> open: saving an arbitrary *plan you just ran* as a routine, and running one on a schedule.

- "Save that as my morning routine", then "run my morning routine".
- Stores *validated steps*, never free text — so a routine can't become a way
  to smuggle an unvalidated instruction past the registry later.

## Phase 6 — Native OS controls ✅ mostly (delivered early, 2026-08-17)

**Built** — `apps/desktop/src-tauri/src/os.rs` on the `windows` crate 0.58,
compiled first try, exposed as the new `os` capability and seven skills in
`skills/os-skills.ts`:

| Rust | Skill |
| --- | --- |
| `lock_workstation` | `system.lock` |
| `power_action` (`ExitWindowsEx` + `SeShutdownPrivilege`) | `system.power` |
| `media_key`, `set_volume`, `toggle_mute` | `media.control`, `system.volume`, `system.mute` |
| `display_off` (`SC_MONITORPOWER`) | `system.displayOff` |
| `empty_recycle_bin` | `system.emptyRecycleBin` |

Volume went through `keybd_event` with `VK_MEDIA_*`/`VK_VOLUME_*` rather than
Core Audio COM: no COM to manage, and it routes to whatever actually owns
playback. Everything destructive (restart, shutdown, lock) is `risk: 'confirm'`,
the same safety model as file delete.

**Still open in this phase:** **brightness** (WMI methods) and **screenshots**
(needs a capture crate). Both were the parts with no obvious cheap path, which
is exactly why they're the leftovers.

## Phase 7 — Reminders, to-dos, and notes 🟡 (delivered early, 2026-08-17)

**Built** — `skills/notes-skills.ts`: `notes.add`, `notes.list`, `notes.clear`,
`todo.add`, `todo.list`, `todo.done`. Waiting for Phase 2 paid off exactly as
intended: these ride the **`Memory` port** with two new `note` and `todo` fact
kinds, so the feature added **no new store**.

**Still open: reminders.** Notes and to-dos are things you ask for; a reminder
has to *fire on its own later*, which needs scheduling and a process that is
running when the moment arrives — a genuinely different problem, and one that
brushes against "an agent that acts unprompted" in the not-doing list below.
(`time.timer` exists, but it is in-session only.) Design this before building
it.

## Phase 8 — Voice ✅ speaking and listening both built

**Both halves are in.** Atlas reads its replies aloud and hears you, and
neither needs a network.

### Speaking — done

The three options considered were Windows SAPI voices, a networked cloud
voice, and a local neural engine. The first was rejected because this machine
ships only American voices and a British one needs a language pack the user
installs by hand — an assistant that sounds right only after a system-settings
detour sounds wrong. The second broke local-first outright.

- **Engine:** Piper, pinned to the **archived MIT release** (`2023.11.14-2`).
  Development moved to `OHF-Voice/piper1-gpl`, which is GPL and would dictate
  Atlas's own licensing — do not "update" without deciding that first.
- **Model:** `en_GB-vctk-medium`, **CC BY 4.0**, 109 speakers in one file.
  Chosen over the obvious `en_GB-alan-medium`, whose training data traces to
  `MycroftAI/mimic3-voices` and carries "All Rights Reserved" with no grant to
  redistribute. Attribution belongs in Settings → About.
- **Personas are speakers, not sliders.** Pitch is not a parameter a neural
  model exposes, and faking it by resampling sounds broken rather than
  different. The five male options are five *regions* — Surrey, London,
  Birmingham, Yorkshire, Newcastle — because options that sound alike are not
  options. Pace is real (the model's length scale) and is the one slider.
- **Playback happens in the webview**, not in Rust. It was `PlaySoundW`
  originally; that failed silently, because asynchronous winmm playback does
  not outlive the `spawn_blocking` thread that starts it, and it was the wrong
  seam anyway — audio played by the OS is audio the page cannot analyse.
  `speech.rs` returns WAV bytes and `speech/player.ts` owns the rest.
- **Off by default.** An assistant that starts talking unasked is startling.

⚠️ **The bug that cost a session, written down so it is not rediscovered:**
a Tauri command returning `tauri::ipc::Response` only arrives as an
`ArrayBuffer` over the custom-protocol IPC, which the page reaches by
`fetch`ing `http://ipc.localhost`. Our CSP declared no `connect-src`, so it
inherited `default-src 'self'`, that fetch was blocked, and Tauri silently
fell back to the postMessage transport — where a raw body over 1 KB is
serialised into a JSON array of numbers. `decodeAudioData` rejects an `Array`,
the rejection was swallowed, and a 97 KB utterance became silence with no
error anywhere. **Tauri does not add the ipc source to a custom CSP.** If
`app.security.csp` is set at all, it must include
`connect-src ipc: http://ipc.localhost`.

### Listening — done

The deferral reason was real and no longer holds: every convenient
speech-recognition API is a microphone with a network cable on it, which an
assistant whose thesis is "nothing is sent anywhere" cannot ship. whisper.cpp
settles it locally.

- **Engine:** whisper.cpp (`ggml-org/whisper.cpp`, MIT), pinned to build tag
  `b4938`, plain x64 CPU build. Not the cuBLAS builds (670 MB, and this is an
  AMD machine) and not the BLAS one — it is already faster than real time.
- **Model:** `ggml-base.en.bin` (~148 MB, MIT). Chosen over `tiny.en`, which
  mishears names and technical words often enough that you stop trusting it.
  An assistant you have to repeat yourself to is worse than a text box.
- **Rust transcribes; the webview records.** The mirror of speaking, split for
  the mirror of its reason: the model needs the machine, the microphone needs
  echo cancellation, a resampler, a level meter and a silence gate that the
  browser already has. It also means the Rust half of the app has no way to
  start listening — it can only be handed something already recorded.
- **Two ways in, because they are different acts.** The composer's mic button
  dictates into the text box, where you read it before sending — a transcriber
  that acts on what it *thinks* it heard eventually deletes something. The
  voice screen is a place you go: it listens, answers aloud, listens again,
  and talking over Atlas cuts him off. Listening is confined to that screen
  and the microphone closes when you leave it.
- **The prompt is part of the engine.** Without a vocabulary line whisper
  hears the product's own name as "at this"; with one, the same audio
  transcribes correctly. The names of installed apps are appended to it,
  fetched only when the microphone is first wanted, so "open CrosshairX"
  survives the trip. Bounded, because the initial prompt shares the model's
  224-token context with the audio.
- **The gate is measured, not fixed.** A headset and a laptop array differ by
  more than speech differs from silence, so the noise floor is sampled for
  400 ms and the threshold sits a multiple above it. 300 ms of pre-roll is
  kept, because detection necessarily lags the first syllable.
- **Off by default, and enforced.** While `listening.enabled` is false nothing
  calls `getUserMedia`, the button that opens the voice screen is absent
  rather than disabled, and the stored value must read exactly `"true"` — a
  half-written preferences file cannot open a microphone.

⚠️ **WebView2 asks for microphone permission itself**, with its own prompt
("http://tauri.localhost wants to use your microphones") drawn in the
webview's process and anchored to the window's top-left. wry only registers a
`PermissionRequested` handler for clipboard, so everything else falls through
to WebView2's default UI. If that prompt turns out not to persist between
launches, the fix is a `PermissionRequested` handler consulting Atlas's own
setting — deliberately not built yet, because the setting is the consent and
duplicating it before knowing it is needed adds COM plumbing for nothing.

### Online voices — opt-in, and not a speed feature

Speaking and listening can go through a connected service instead. Off by
default and unreachable unless both the switch is on and a key is saved.

The obvious pitch is speed and it is **false on this hardware, measured**:
Piper synthesises a sentence in ~0.2 s (RTF 0.067) and whisper `base.en`
transcribes a three-second clip in 0.9 s including model load. A round trip
cannot match either. What a service offers is a different voice and a larger
transcription model that copes better with accents, noise and unfamiliar
names — so that, plus a plain statement that audio is sent, is what the
setting says. On a slower machine the argument may invert; that is why it is
a preference rather than a recommendation.

The network path lives in `voice_cloud.rs` alone, and the port exposes
`synthesizeSpeechOnline` / `transcribeSpeechOnline` as separate methods rather
than a flag, so a call site shows which one it is without following anything.

⚠️ **Both methods, and `voice_cloud.rs` behind them, were deleted on
2026-08-23.** They posted recordings and reply text to OpenAI and shared the
ChatGPT API key, so "no OpenAI" could not be true while they stood. Voice is
Piper and whisper.cpp with no branch: nothing said to or by Atlas leaves the
machine, and that is now a property of the code rather than of a switch. The
cost is the larger transcription model that coped better with accents and
noise; the local one is what there is.

### Still open in this phase

- **Weather** — deferred, and the one item on the original list that conflicts
  with local-first-by-default. If it ships, it's opt-in with the user's own
  API key — never on by default. ⚠️ It can no longer be "disclosed in Settings
  → Privacy": that tab was a placeholder and was deleted on 2026-08-23. The
  disclosure now belongs wherever the feature's own switch lives.
- A "stop talking" skill, so speech can be cut from the conversation rather
  than only from Settings or by talking over it.
- The voice screen's visualiser reads real amplitude but is a plain pair of
  rings; it was specified as something richer.
- **Ship this as 0.5.0** — see Versioning below.

## Phase 9 — Awareness

> **2026-09-24 (1.0.3):** "a build finished, a download completed" now exists, *when asked
> for*: Atlas Watch (Phase 16). Noticing unprompted is still this phase, and still sparing.

- What's focused, what changed, what you've been doing.
- Proactive notices, sparingly: a build finished, a download completed. The bar
  is high — an assistant that interrupts is worse than one that waits.

## Phase 10 — Polish and ship

- Configurable summon shortcut (see the open question in ARCHITECTURE §8).
- Autostart (Settings → Startup already has its disabled placeholder from
  Phase 1), updater, code signing.
- First-run experience: the app should teach `Ctrl+Space` without a tour.

---

## Phase 11 — The desktop assistant

**Decision (Brandon, 2026-08-21). Binding, and the reasoning matters more than
the list.**

The goal is *not* "Atlas can run PowerShell." It is:

> Atlas can perform the useful things a person would normally use PowerShell
> for.

Those are different architectures, and only one of them survives contact with
this project's first never-undo rule. **`exec(command)` is still refused.** No
arbitrary command string ever reaches Windows. Every operation keeps the shape
everything else already has:

```
request → planner → SkillRegistry → validated skill → platform implementation
```

The distinction is what makes the ambition affordable. "Run PowerShell" is one
capability that can do anything, including everything nobody sanctioned; "do
the things people use PowerShell for" is sixty capabilities that each do one
reviewable thing. The second is more work and less power, and the trade is the
entire security story of the product.

### 1. Expand the narrow skill layer (~40–60 skills)

Grouped roughly as:

| Group | What it covers | Mostly |
| --- | --- | --- |
| 🖥️ System | processes, services, uptime, system info | read + start/stop |
| 💾 Storage | disks, folders, cleanup, free space | read + destructive |
| 🌐 Network | Wi-Fi, adapters, IP/DNS, connectivity | read |
| 🔊 Audio | volume, output/input device selection | read + set |
| 🖼️ Display | resolution, monitor info, brightness where supported | read + set |
| 📅 Tasks | scheduled tasks | read + destructive |
| 👤 Users | account info, basic management | read + destructive |
| 🔥 Firewall | inspect and manage rules | read + destructive |
| ⚙️ Environment | environment variables | read + set |
| 🪟 Windows | settings, installed apps, startup items | read + set |

Already built and not to be rebuilt: `system.info`, `system.processes`,
`system.battery`, `system.disk`, `system.uptime`, `system.openTool`,
`system.lock`, `system.power`, `system.volume`, `system.mute`,
`system.displayOff`, `system.emptyRecycleBin`.

⚠️ **Implementation note that decides how much of this is even possible.**
Several of these have no ergonomic Win32 API and are genuinely shaped like
"run a command" — enumerating Wi-Fi profiles, listing scheduled tasks,
reading firewall rules. The answer is *not* to relax the exec rule for them.
It is that a skill may invoke a **fixed executable with a fixed argument
shape** whose only variable parts are validated against a closed set — the
same pattern `open_system_tool` already uses, and the same one `speech.rs`
uses to run piper. `netsh wlan show profiles` is a constant. `netsh wlan show
profile name="<validated-ssid>"` is a constant plus one checked parameter.
Neither is a command runner, and the difference is that a reader can
enumerate everything the program can ever execute.

### 2. Risk stays keyed to consequence, not to input method

The existing `SkillRisk` model already carries this, with the tightening from
2026-08-21: the test is whether an action changes something closing a window
will not undo.

- **Read** → runs. Listing services, adapters, tasks, rules, variables.
- **Reversible change** → runs. Volume, a display setting, an env var for the
  session.
- **System-changing or destructive** → confirms. Stopping a service, deleting
  a scheduled task, changing a firewall rule, removing an account.
- **Beyond that** → refused outright, not confirmed. There is no confirmation
  card that makes disabling the firewall wholesale a good idea.

⚠️ **Voice does not get its own security model,** and this is settled: the app
reaches the engine through exactly two screened seams, `engine.ask` and
`engine.run`, and voice arrives through `ask` like a keystroke does. A
capability that is dangerous when spoken is dangerous when typed.

### 3. AI becomes the fallback, not the hands

```
request
  ↓
can a local skill do it?  ── yes ──▶ run it
  ↓ no
AI works out what to do
```

**AI is not Atlas's hands. It is the reasoning layer for the cases Atlas has
no capability for yet.** That inverts the usual assistant design, where a
model is the executor and tools are its appendages, and it is the reason this
one works with nothing connected: the hands are always present, and only the
reasoning is optional.

The tiering already exists in `Engine.ask`; what was missing was saying so out
loud, which is the `feat/model-escalation-status` branch (`8f5b753`,
`d1be8ea`). **Merging that is part of this phase**, because "commands first,
AI for the rest" is exactly what it makes visible.

⚠️ Ordinary conversation is a separate question and waits for a *local* model
— see Phase 4. The fallback tier being real does not mean "hello" should
travel to a datacentre.

### 4. What "done" looks like

Not a skill count. The phase is done when a person who reaches for PowerShell
out of habit can ask for the same thing in words and get it — and when the
list of executables Atlas can ever run is still short enough to read in one
sitting.

### 5. Built so far

| Group | Skills | State |
| --- | --- | --- |
| 🌐 Network | `net.adapters`, `net.ip`, `net.wifi`, `net.savedNetworks`, `net.online` | ✅ 2026-08-21 (`0cb6f5a`) |
| 🖥️ System — services | `service.list`, `service.status`, `service.start`, `service.stop`, `service.restart` | ✅ 2026-08-22 |
| ⚙️ Environment | `environment.list`, `environment.get`, `environment.set`, `environment.setSystem`, `environment.delete`, `environment.deleteSystem` | ✅ 2026-09-10 |
| 💾 Storage | `storage.folderSize`, `storage.largestFiles`, `storage.emptyFolder` | ✅ 2026-09-10 |
| 🔊 Audio · 🖼️ Display · 📅 Tasks · 👤 Users · 🔥 Firewall · 🪟 Windows | — | not started |

**The environment pack is the template for a group whose risk tier depends on
an argument rather than the verb.** `environment.rs` has exactly two scopes —
the user's own registry key, which needs nothing, and the machine's, which
needs administrator rights the same way `services.rs` earns them (ordinary
call first, `reg.exe` re-run elevated via `ShellExecuteEx` only once Windows
has refused) — and rather than one skill with a badge that changes per call,
each scope gets its own skill id (`environment.set` vs `environment.setSystem`)
so `Skill.risk`, which is checked before anything runs, stays a fact rather
than a guess. Also the first pack to trip the grammar's path guard on
purpose: an environment variable's *value* is routinely a path (`PATH` is the
extreme case), and every rule in the block declares `pathSafe: true` because
without it a value like `C:\Program Files\Java` would silently reroute the
whole request to the AI-plan path instead of the skill that was actually
named — caught by a real test failure, not by inspection, which is why it's
worth knowing about before writing the next pack's grammar.

**The storage pack is the first destructive verb built from zero new platform
methods.** `storage.emptyFolder` needed nothing beyond `listDir` (what's
directly inside) and `deletePath` (already routes through the OS recycle bin)
— the two primitives `platform.rs` already had, composed rather than
duplicated. `folder_size` and `largest_files` are new (`disk_usage.rs`), and
both cap how much of a folder they'll walk and report `truncated: true`
rather than silently returning a number for only part of a tree too big to
finish — the same "absence is an answer" property `net.rs` established for a
machine with no Wi-Fi, applied here to a folder instead of a network.

**The network pack is the template** for a read-only group: reads are `safe`,
the answer is a sentence rather than a table dump, and absence is an answer.

**The services pack is the template for a group that can act**, and it added
the two properties the first one had no need of:

- **The friendly name is resolved before anything is asked.** People say "the
  print spooler", not "Spooler". Resolution runs against the live list, and an
  ambiguous name produces the candidates rather than a guess — a resolver that
  silently picks the first of six is indistinguishable from a correct one until
  the day it stops the wrong service.
- **Some calls are refused, not confirmed** — the tier this phase's risk model
  named and the skill model had no way to express. `Skill.guard` is that tier
  now; see §6.1 of `ARCHITECTURE.md`. `NEVER_STOP` in `services.rs` is the
  list, and stopping RPC draws no card at all.

**Elevation, decided by Brandon 2026-08-22.** Starting and stopping a service
needs administrator rights, and Atlas deliberately does not run elevated —
every capability it has, including future ones, would inherit those rights for
the sake of two verbs. So elevation is **per action**: the ordinary call is
tried first, and only once Windows has refused does the verb go back through
`ShellExecuteEx` with the `runas` verb. Windows shows its own consent dialog,
naming `sc.exe`; Atlas cannot draw it, suppress it or answer it, and the
elevated process exits when the verb is done. The rule still holds — one
constant file, two constant verbs, a validated name — what changes is the
rights that short list runs with, and who grants them.

The two alternatives were considered and declined: reporting the failure and
doing nothing (leaves three skills decorative), and running the whole app
elevated (buys convenience by giving every capability admin, forever).

⚠️ **Grammar ordering is load-bearing here.** `systemPower` claims
`/restart.*windows/`, so "restart the Windows Update service" would reboot the
machine at any order below it. The service rules sit at −6.92/−6.91, above it,
and a test is named after the collision.

---

## Phase 12 — Operating the machine

Three domains Phase 11's original ten groups didn't anticipate: controlling
*other* windows on the desktop, synthesizing mouse and keyboard input, and UI
Automation — reading and acting on another application's real controls rather
than guessing at screen coordinates. Same governing rule as Phase 11: no
`exec`, every capability a narrow validated skill, risk keyed to consequence.
See §6.6 of `ARCHITECTURE.md` for the two decisions that were genuinely new
(risk stays two-tier; an element is addressed as a path, never held live).

### Built

| Group | Skills | Risk | State |
| --- | --- | --- | --- |
| 🪟 Window control | `window.list/active/focus/minimize/maximize/restore/move/close`, `system.endProcess` | reads + move = safe; close/end = confirm, guarded against OS-critical processes | ✅ |
| 🖱️⌨️ Input | `input.moveMouse/cursorPosition/scroll/click/drag/pressKey/hotkey/typeText` | all `safe` — a click/keypress/typed string is a mechanism, not a consequence; `input.hotkey` escalates to `confirm` only for Alt+F4, via `riskFor` — see §6.6 | ✅ (revised 2026-09-07) |
| 🧩 UI Automation | `uia.tree/focusedElement/invoke/expand/collapse/setValue/typeInto` | all `safe`, for the same reason as Input — UIA is the *more* precise way to click/type, so it can't ask more than the raw-input fallback it's preferred over | ✅ (revised 2026-09-07) |
| 🖥️ Screen | `screen.capture/captureWindow/listDisplays` | all safe (read-only) | ✅ |
| ℹ️ Compatibility | `windows_compatibility` (Rust command, not a skill — informational, surfaced in About) | n/a | ✅ |

All four skill packs plus `compat.rs` shipped together, each with real Rust
unit tests (including live ones against this actual desktop — a real window
enumerated, a real UI Automation tree walked against whatever had focus, a
real screenshot encoded to a real PNG, a real Windows build number read from
the registry) and engine tests against the scripted-`Platform` double.
`pnpm -r typecheck`, root `eslint .`, and `pnpm test` all clean.

**Clicked through against the real built app, 2026-09-07** — the thing the
original commit still owed. Rebuilt with this phase's code (the prior
`atlas-desktop.exe` predated it by four days), summoned, and driven through
the composer: "what windows do I have open" listed the real desktop,
Settings → About showed a real registry read for the Windows build number,
and — the two-window "Calculator" repro that also turned up the disambiguation
bug fixed the same day (below) — a real `press enter` and a real
`close the calculator window` each drew a real confirm card, were approved,
and executed for real (the process actually exited). Nothing here was faked
or assumed from tests alone.

**Fixed the same day: a disambiguation card was speakable but not clickable.**
When a name matched more than one window (two windows both titled
"Calculator" — `CalculatorApp.exe` and its `ApplicationFrameHost.exe` shell —
found live, not hypothetically), the "which one?" card rendered plain rows
with no `actions`, so a person could only retype an exact name that didn't
exist. `resolveWindow` (`text/windows.ts`) now also matches a candidate's own
opaque `id` exactly, and every one of the four places that offers a
disambiguation list (`window.*`, `uia.*`, `screen.captureWindow`) attaches a
real click action addressed by that `id` rather than by the ambiguous name —
which also makes "the second one" work by voice or text, since ordinal
resolution (`WorkingMemory.resolveOrdinal`) reads the same `actions` field.

**Grammar stayed deliberately narrow.** Only the one-shot phrasings people
actually type in a single sentence got a rule — list/focus/minimize/maximize/
restore/close a named window, end a process, press a named key or hotkey,
type quoted text, scroll, take a screenshot, list displays. Anything needing
free-form argument extraction across multiple fields ("click the Save button
in the dialog that's open", "type X into the search field in window Y") has
no one-liner grammar and is left to the AI-plan path, which is exactly the
case that tier exists for — confirmed by the engine tests for those skills,
which invoke the registry directly the same way `window.move`'s own test does
rather than pretending a grammar rule exists.

**Decision (Brandon, 2026-09-07): risk is consequence, never input method —
raw input and UI Automation reclassified from uniform `confirm` to `safe`.**
The original call — every click, keypress and typed string asks, because
there's no way to know in advance what one will do — was real but led to the
wrong conclusion for Do It mode: a click is a *mechanism*, the same way
window-focusing is, not a consequence category of its own, and the resulting
confirm card could only ever show a coordinate or a key name, never what was
actually behind it. It protected nothing that the *named* skills for actually
destructive things (`window.close`, `files.delete`,
`system.emptyRecycleBin`, `system.endProcess` — all unchanged, still
`confirm`) didn't already cover, and it made "press enter" and "click Save"
ask "are you sure?" on the strength of the rare case they can't be told apart
from. `input.click/drag/pressKey/hotkey/typeText` and every `uia.*` action are
now `safe`. The one keystroke that is a *known* equivalent of an
already-gated named action — Alt+F4, same consequence as `window.close` —
still confirms, via a new `Skill.riskFor?(args)` escalation hook rather than
by making the whole hotkey skill ask again; see §6.6 of `ARCHITECTURE.md` for
the full reasoning and exactly what changed.

### Deferred, and why — not built as placeholders

- **Local OCR.** `screen.rs` captures real pixels; reading text out of them
  isn't built. UI Automation's bounding rectangles already say what and where
  a control is, which is what the request itself asks to prefer — OCR is a
  clean, cheap follow-up (Windows ships one), just not part of this pass.
- **A vision-based `screen.describe` skill.** Planned, then dropped: the
  intelligence port is Cortex-only and text-prompt-only (`ask(prompt: string,
  ...)` has no image channel), so there is currently no provider this skill
  could actually call. Building it anyway would have been exactly the
  placeholder-function shape this project refuses to ship. Waits for a real
  vision-capable provider.
- **An autonomous observe-and-replan loop.** The request describes "execute →
  observe → replan"; that's already true *between* turns and *within* one
  AI plan's fixed step sequence, but not *within* a single step reacting live
  to what just appeared on screen. That would be a new agentic loop — a
  separate architectural decision (iteration budget, cost if a cloud model is
  doing the looking) — and wasn't part of what this phase built.
  `attemptGoal()` (`planner/attempts.ts`, built for `app.open`) is a
  same-skill retry ladder and doesn't generalize to it.

---

## Phase 13 — The developer agent (2026-09-11)

**Brandon's brief:** evolve Atlas toward a Claude-Code-like capability — tell
it to inspect a project, find a build error, fix it, rebuild, run the tests,
and explain what changed — while staying Atlas: deterministic tools first, a
model for reasoning only, every action still declared, risk-rated and
confirmable. Explicitly **not** a request to bolt on a raw shell or a second
execution path; the brief itself named the same constraints §6 of
`ARCHITECTURE.md` already holds to.

This is the "autonomous observe-and-replan loop" Phase 12 named and deferred,
and item 7's third gap from "Ideas from product feedback" below — but scoped
down to something tractable, the same way that section's own note anticipated:
the loop only ever observes *text* (a build's stdout, a git diff, a search
result), never a UI Automation tree or a screen coordinate. That is what makes
an iteration budget something you can actually reason about.

**Built:**

1. **A devtools surface** (`apps/desktop/src-tauri/src/devtools.rs`, new
   `devtools` capability): project detection (which of cmake/cargo/npm/
   pnpm/dotnet/make/pytest a folder actually has, from its marker files —
   never a guess), a bounded recursive directory tree, content search
   (ripgrep if it's on PATH, a scoped fallback walk if not), git reads
   (status/diff/log) and two git writes (add/commit), and one dispatch point
   for build/test tooling — `run_devtool(cwd, tool, arg)`, where `tool` is a
   **closed enum naming one fixed executable and subcommand shape** (the same
   `net.rs`/`services.rs` discipline: "a reader can enumerate every program
   this file will ever run"), and `arg` is the one validated slot (a target,
   an npm script checked against `package.json`'s real keys, a test filter) —
   never a command string. Plus `writeTextFile` (overwrite an existing file)
   and `patchTextFile` (exact-substring replace, refusing an ambiguous match
   unless `replaceAll` is set — the same discipline a precise editor uses,
   not a whole-file regenerate). See `devtools.rs`'s module doc for the one
   real exception (npm/pnpm route through `cmd.exe /C` on Windows because
   they ship as `.cmd`, not `.exe` — CreateProcess can't launch those
   directly — and why the script name is validated twice over because of it).
2. **Thirteen new skills** (`packages/engine/src/skills/devtools-skills.ts`):
   `project.detect`, `project.tree`, `code.search`, `git.status`, `git.diff`,
   `git.log` (all `safe` — reads), and `git.add`, `git.commit`,
   `build.configure`, `build.run`, `test.run`, `code.write`, `code.edit` (all
   `confirm`). Build/test execution is the closest thing this catalog has run
   to arbitrary developer-authored code — an npm script or a CMake rule can do
   anything — so it starts conservative rather than reasoning its way to
   `safe` the way `app.open` eventually did; a candidate for the same audit
   Phase 12's "invisible safety" note already flags, once it has real use
   behind it.
3. **The loop itself** (`packages/engine/src/devagent/loop.ts` +
   `skills/devagent-skill.ts`, one new skill: `devagent.run`). Understand →
   inspect → act → observe → verify → continue/finish, bounded at
   **`MAX_DEV_ITERATIONS = 12`** (the same shape as `attemptGoal`'s
   `MAX_ATTEMPTS`, just sized for a real multi-step task rather than one
   skill's strategy ladder). Every iteration: build a prompt from the goal,
   the project folder, a catalog filtered to **only** the
   `project`/`git`/`build`/`test`/`code`/`files` domains, and a compact log of
   what already happened; ask Cortex for exactly one next action as strict
   JSON; validate it against the registry; run it as a one-step `Plan` through
   the **same `Executor.run`** every other plan in this engine uses — so
   guard, confirm, risk and the content policy all apply unchanged, and this
   loop adds no second door to action. Stops and says why on: the goal
   reported done, the step budget running out, Cortex not being connected, two
   malformed replies in a row, the exact same failed call being proposed
   again (never retried — the "avoid repeating identical failures" requirement
   this phase asked for), or the user declining a confirm-tier step (ends the
   whole task immediately, matching `Executor.run`'s own rule for declining
   within a plan).
4. **A `ctest` tool** was added to the dispatch enum specifically because
   CMake projects test via `ctest`, not `cmake --build --target test` — Nova
   Engine (this phase's own worked example) already uses it, per
   [[nova-engine]].

**Reused, not rebuilt:** the skill registry, `Executor` (a second instance,
same `skills`, same risk/guard/confirm/content-policy pipeline — not a
competing one), the `Plan`/`SkillContext` shapes, the allowed-folders list
(every devtools path check goes through `allowed_folders::is_permitted`, so
`D:\Dev` — widened in Phase 3 — is what makes this phase's own worked example
reachable at all), and the exact promise-wrapping `Engine.planWithAI` already
used for a one-shot AI plan, extended here to run in a loop instead of once.

**Verified:** `pnpm -r typecheck` (9 packages), root `eslint .` clean, `cargo
clippy --lib --no-deps` clean on the new file, **506 TS tests** (17 new: 14 in
`devtools-skills.test.ts` against a scripted `Platform`, plus `devagent.test.ts`
exercising the loop's real contract — a step actually reaches the real
executor, a repeated failure is refused without re-running, a skill outside
the allowed domains is never invoked even when proposed, a decline ends the
task, the budget is never exceeded — against a real `SkillRegistry` and
`Executor`, not a mocked one), **92 Rust tests** (15 new — git porcelain
parsing including a path containing a colon, ripgrep line parsing, project
detection against a real temp folder including the pnpm-over-npm preference,
the dependency-folder skip list, and the shell-metacharacter rejection the
npm/pnpm `cmd.exe` path depends on).

⚠️ **Not built, and not a placeholder — deferred honestly:**

- **MSBuild/`vswhere`.** Visual Studio's build tooling needs locating the
  install via `vswhere.exe` before it can be invoked at all, which is a real
  extra module, not a line in the dispatch table. cmake/cargo/npm/pnpm/
  dotnet/make/ctest/pytest cover this phase's own worked example (Nova
  Engine, CMake) and a wide swath of ordinary projects; MSBuild is next if a
  `.sln`-only project actually comes up.
- **A real background project index / streaming build output.** `run_devtool`
  is request/response — it waits for the whole build or test run to finish
  and returns the captured (size-capped) stdout/stderr, the same shape every
  other Rust command on this port already has. A long build blocks that one
  call; nothing here streams partial output the way Phase 4's provider
  streaming does for a chat reply. Worth revisiting if a real build turns out
  to run long enough for that to matter in practice.
- **`cargo build --bin`/`--target`, `dotnet build` project selection, `make`
  without a `Makefile` at the exact root.** The dispatch table covers the
  ordinary case of each tool; multi-binary or multi-project layouts need a
  richer argument shape than one validated string slot, deliberately not
  guessed at here.
- **Clicked through in the real app.** Verified by type checking, linting,
  and both test suites — not by building the bundle and watching
  `devagent.run` actually fix a real build error end to end. See
  [[verify-in-the-real-app]]: this is real-test-verified, not
  human-verified, same caveat Phase 12 carried at first. The npm/pnpm
  `cmd.exe /C` path in particular has never run against a real npm project on
  this machine — it follows documented Windows `CreateProcess` behavior
  (`.cmd` files need `cmd.exe` as their interpreter) but hasn't been watched
  build something real.

---

## Phase 14 — Cloud model providers + conversation streaming (2026-09-11)

**Brandon's brief:** upgrade voice/chat conversation quality — better context,
streaming, error handling — and add *optional* cloud model support
(OpenAI-compatible/Anthropic/Gemini, "Custom Provider" required) behind
proper secret storage and a clear Nova/Atlas disclosure. Explicitly not
required, and explicitly not allowed to touch Atlas's coding tools, desktop
skills, or permissions — conversation and execution stay separate, the same
line Decision 4 (`docs/ATLAS_INTEGRATION.md`, Cortex's repo) already drew.

**This reverses a binding decision, deliberately, on Brandon's own
instruction.** Phase 4 (2026-08-23) deleted Claude/ChatGPT and built
`no-other-cloud-ai.test.ts` specifically to keep a second cloud provider from
coming back "in good faith by someone who did not know the rule." That rule
was never wrong for what it was guarding against then; it is superseded now
because the person who set it is the one asking for the opposite, explicitly,
with the same safeguards this file names moved into the new design instead of
dropped. The guard test is not deleted — it's rewritten
(`cloud-providers-stay-opt-in.test.ts`) to check the new invariants: Cortex
still registers unconditionally, a cloud provider exists only because a
person configured one, and an API key can never reach `storage.json`.

**Built:**

1. **Cortex now streams** (`D:\Dev\Cortex`: `backends.py`, `conversation.py`,
   `server.py`). `OllamaBackend.ask_stream` reads Ollama's own NDJSON stream
   token-by-token; `ThinkingFilter` strips a `<think>` block that arrives
   split across chunks (with a `flush()` for the trailing text `feed` alone
   would otherwise hold back forever — a real bug, caught by its own test);
   `ConversationEngine.process_message_stream` yields `StreamChunk`s then one
   final `ConversationResponse`, degrading to a single chunk for a backend
   that can't stream; `POST /v1/ask/stream` on the server is Server-Sent
   Events, additive alongside the unchanged `/v1/ask`. **Verified against the
   real running stack** — `curl` against a live Cortex + Ollama + qwen3.5:9b
   produced real token-by-token deltas ending in a `done` event carrying the
   complete, correctly-assembled answer.
2. **Atlas consumes it for real** (`intelligence.rs::ask_cortex_stream` +
   `consume_cortex_sse`, `providers.ts::streamCortex`). A new Tauri command
   opens the SSE response, forwards each delta as an
   `atlas://intelligence/{streamId}` event, and resolves with the complete
   text once Cortex's own `done` event says so — the same "the promise stays
   the source of truth" shape the old (deleted) Claude/OpenAI streaming code
   used, rebuilt here for Cortex. `createCortexProvider`'s `ask()` now always
   takes this path.
3. **A secure secret store that didn't exist before**
   (`apps/desktop/src-tauri/src/secrets.rs`): Windows Credential Manager
   (`CredWriteW`/`CredReadW`/`CredDeleteW`), zero new dependencies — the
   `windows` crate already in this project. `read_secret` is deliberately
   **not** a `#[tauri::command]`; the only caller is `cloud_intelligence.rs`,
   and there is no path back to the renderer at all, not even transiently.
4. **Three real cloud backends, one abstraction**
   (`apps/desktop/src-tauri/src/cloud_intelligence.rs`): `OpenaiCompatible`
   (covers OpenAI, Kimi/Moonshot, and "Custom Provider" — one wire format,
   distinguished only by `baseUrl`), `Anthropic`, `Gemini`. Non-streaming,
   deliberately — see the module's own doc for why this pass stops at
   "correct and foundational" rather than also streaming three providers at
   once. Every error path is built from the *response*, never the request, so
   a key can never appear in a message shown to the user.
5. **Settings → Intelligence → Cloud Models**
   (`apps/web/src/pages/settings/intelligence/CloudProviders.tsx`): add a
   provider (five presets, all resolving to the three real kinds), enable/
   disable, test connection, choose which one is "in use," remove — and the
   required disclosure, shown before anyone has even added a provider:
   *"Nova does not provide, pay for, include, or maintain subscriptions or
   API access for these cloud AI providers…"* Config (kind/label/model/
   `baseUrl`/`enabled`) goes through the existing plain-JSON `Storage` port,
   the same `MemoryStore`-backed pattern `cortex-settings.ts` already used;
   the key never does.
6. **`IntelligenceRegistry` needed no changes at all** — it already supported
   multiple `.register()` calls and `setActive(id)`; only `useAtlas.ts`
   gained a loop over a new `cloudProviders` prop, registered *after* Cortex,
   never instead of it.

**Reused, not rebuilt:** `IntelligenceProvider`/`ProviderStreamHandlers`
(cloud providers are non-streaming today, so `ask()` just never calls
`onDelta` — `Engine.converseWithProvider` already degrades cleanly, unchanged
since the day it was written for exactly this reason), `SimpleIntelligenceRegistry`,
the `MemoryStore`/`Fact` settings pattern, and the `windows` crate already
vendored for every other native surface in this crate.

**Verified:** Python — 60 new/updated tests across `test_streaming.py` (19),
`test_server.py` (+4), all passing, plus the full existing Cortex suite (102
total) green; a real end-to-end `curl` against live Ollama. Rust — `cargo
check`/`clippy` clean, **99 tests** (22 new: 3 `secrets.rs`, 12
`cloud_intelligence.rs`, 6 `intelligence.rs` streaming/parsing, 1 `ctest`
serialization). TypeScript — `pnpm -r typecheck`/`lint` clean, **412 tests**
(10 new in `cloud-providers-stay-opt-in.test.ts`, replacing the 4 the old
guard had).

⚠️ **A real, unrelated bug found and fixed along the way, worth recording
because it's exactly what Brandon asked about**: Ollama's own Windows app had
`D:\Ollama Models` (missing a backslash) saved as its models path — not an
Atlas or `OLLAMA_MODELS` env-var problem, a typo in Ollama's own settings
database (`%LOCALAPPDATA%\Ollama\db.sqlite`, `settings.models` column) — so
it was silently falling back to `C:\Users\Brandon\.ollama\models` and had
already put 6.6 GB — the same `qwen3.5:9b` already correctly sitting under
`D:\Ollama\Models` — half-duplicated there as 3.5 GB. Fixed by editing that
one field directly (Ollama was stopped first) and confirmed by relaunch: no
more "models path not accessible" warning, `ollama list` reads from `D:`.
**The stray 3.5 GB on `C:` was deliberately left alone** — not this session's
call to delete. Also confirmed while investigating: this machine's RX 7800 XT
is already doing real GPU inference for Ollama (ROCm 7.1, all 34/34 layers of
qwen3.5:9b offloaded) — no WSL2, nothing further needed.

⚠️ **Deferred, not built as a placeholder:**

- **Cloud provider streaming.** `ask()` calls `onDone` once; see
  `cloud_intelligence.rs`'s module doc. Adding it is a change to that file
  alone — the abstraction and the TS-side degrade-cleanly path are both
  already in place.
- **A model upgrade.** Brandon chose to keep `qwen3.5:9b` rather than also
  pull `gpt-oss:20b` this pass, specifically to keep this phase's scope to
  streaming + the provider foundation. The VRAM headroom for it is confirmed
  real (16 GB card, ~4.9 GB used by qwen3.5:9b today).
- **Clicked through in the real app.** Verified by the real Cortex+Ollama
  stack directly (the Python/HTTP layer) and by type checking, linting and
  both test suites on the Atlas side — not by building the bundle and
  watching Settings → Intelligence → Cloud Models actually save a key, test a
  real OpenAI/Anthropic/Gemini account, and hold a streamed Cortex
  conversation inside the running app. See [[verify-in-the-real-app]].

---

## Ideas from product feedback (Brandon, 2026-09-08) — not yet phased

Five directions raised together in one conversation, ranging from "partly
built already" to "a real architectural decision nobody's made yet." None of
this was acted on the day it was raised — each is substantial enough to
deserve its own decision before code starts, the same way every other
"Decision (Brandon, …)" in this file was made before its phase began. Recorded
here so the reasoning survives to whichever session picks one up, numbered as
they were raised (there was no "4").

### 1. Goal understanding — generalizing what already exists

The request: "Open Fortnite" should mean *get Fortnite running*, tried through
several relevant approaches in order, rather than either a single fixed
strategy or an unbounded search. That is not a proposal for new
architecture — it is `attemptGoal()` (`planner/attempts.ts`), built for
`app.open` already: a small, ordered, skill-declared strategy list, each entry
relevant to that skill's own purpose by construction, that stops the instant
one *commits* (takes a real action) rather than trying the rest. It is
explicitly not a general retry loop or "let Atlas improvise" — see that
file's own module doc, which draws exactly the "check known locations, try
the launcher, try the shortcut" vs. "randomly search the PC, try unrelated
things" line this feedback draws independently.

What's real and undecided is generalizing it *beyond* `app.open` — the exact
gap this file already named while Phase 12 was being written (see "Deferred,
and why" just above). The design question isn't "should other skills get
this," it's *which ones*, and what their strategy ladders would actually be:
`files.find` failing an exact match could fall back to a fuzzy one; a web
skill failing a direct fetch could fall back to a search. Each ladder has to
be written deliberately by the skill that owns it, the same way `app.open`'s
was — this is not a mechanism that generalizes itself.

### 2. Context and memory across turns

Two different things are bundled under "memory" here, and they're at very
different distances from done:

- **Referring to what was just shown.** "Open the second one," "the last
  one," bare "it" against a result list — this is `WorkingMemory` and
  `resolveOrdinal`, built in Phase 2 and extended in Phase 12 so a window
  disambiguation card's rows carry the same `actions` an ordinal resolves
  against. If "Find my Atlas project… Open it" doesn't already work, it's
  because `files.find`'s result isn't wired into that same mechanism, not
  because the mechanism doesn't exist — worth checking before assuming this
  needs new infrastructure.
- **Carrying an implicit target forward.** "Open Chrome," then "search for
  Fortnite tournaments" — nothing here refers back to a shown result; it's
  reusing the *subject of a previous command* as a default argument for one
  that's missing it. That's genuinely new: it needs something that remembers
  "the last thing I opened/acted on," separate from `WorkingMemory`'s
  last-shown-list, and a grammar rule willing to consult it only when the
  sentence is otherwise incomplete — never overriding an explicit target.
  Cortex's own repo grew session history and a `ConversationEngine` on
  2026-09-07 (see "Where things stand" above), which is a plausible
  foundation, but it's LLM-context-window memory, not the deterministic kind
  the rest of Atlas's grammar tier relies on — reconciling those two is
  itself a design question.

### 3. A spoken response is not a screen response, read aloud

This is the direct sequel to today's speech-naturalness pass. `prepareForSpeech`
(`@atlas/core`) cleans up *how* the existing message is pronounced — strips
icons, naturalises a path, turns a `·` into a pause — but it is still the same
words, in the same order, that the transcript shows. What's being asked for
here is a different message: "I found 3 matching files in your Downloads
folder." on screen, "Yep, I found three matching files. They're in your
Downloads folder." out loud. That means a skill result would need to carry a
spoken variant, or `Phrasing` would need to generate one — a materially bigger
change than cleanup, because it's rewriting content and length, not
symbols.

The rest of that list sorts into what already exists and what doesn't:

- **Interruption ("stop talking")** partly exists — barge-in
  (`useListening.ts`, `Voice.tsx`'s "Talking over Atlas stops him") already
  stops speech the instant the microphone hears you start talking, while
  listening is on. A typed "stop" while Atlas is mid-sentence and the mic is
  off is a different, smaller, and currently unbuilt path.
- **Faster response start** is already a designed property of the speech
  pipeline specifically — `segmentForSpeech` ships the first sentence the
  moment it's ready rather than waiting on the whole reply, and Kokoro's
  engine stays warm for exactly this reason (see `kokoro.rs`'s module doc).
  What is *not* fast yet is the reply text itself when a request needs
  Cortex — that's item 5, below.
- **Natural response lengths, better follow-ups, context awareness** overlap
  heavily with item 2 and with whatever "spoken variant" ends up meaning —
  worth deciding together rather than separately.
- **Natural silence** wasn't concrete enough here to scope; worth a real
  example the next time this comes up.

### 5. Response tiers — acknowledge, then work

"Sure." → does the thing → "Discord's open." The instant/working/finished/
needs-clarification/needs-confirmation split described here is a good
description of states the executor and `ExecutionMode` already model
internally (a plan is safe, consequential, or blocked; a step is running or
done) — what doesn't exist is surfacing an *early*, separate acknowledgement
before a skill's `run()` resolves, rather than one message after it. Today
`io.say` fires once, synchronously, with the result. An instant "Sure." would
mean the executor speaking *before* invoking a skill, for requests where doing
so is honest — never for one where "sure" would be a promise the subsequent
attempt might not keep. That "never" is the real design work: which requests
get a pre-ack, and how that interacts with Plan First's up-front approval,
which already shows the whole plan before anything runs specifically so
approval is never split across two moments.

### 6. Invisible safety — already the direction; no new decision needed today

This one isn't a request for new work so much as an endorsement of a decision
already made and dated in this file: "risk is consequence, never input
method" (2026-09-07, above; §6.6 of `ARCHITECTURE.md`), and the same day's fix
making a disambiguation card check the guard before it ever renders one. The
concrete next step in this direction, whenever it's picked up, is auditing
whether any of the skills still marked `confirm` are actually gated by
*mechanism* rather than *consequence* the way raw input used to be — not a big
lift, but a real one, and worth doing deliberately rather than by hunting.

### 7. Multi-step, app-specific chains (Brandon, 2026-09-10) — three separate gaps, not one

> **Update 2026-09-19:** the second gap below is partly closed — chains of any
> length now split, and a named browser is carried into the site step. What
> remains is the third gap: clauses whose target only exists in live UI state.

The concrete test case: *"Open Discord on Brave, go to the Nova server, and
start a call in the Hangout voice channel."* Asked directly rather than
guessed at from feedback, so recorded slightly differently from 1–6 above,
but it's the same kind of thing — three already-named gaps meeting in one
sentence, not a new capability to design from scratch:

- **No named-browser targeting.** `platform.openUrl` (`platform.rs`) opens
  an http(s) URL through `open::that_detached`, which is the OS's *default*
  handler — there is no "open this URL in Brave specifically" today. If
  Brave isn't the default browser, "on Brave" cannot be honoured at all; if
  it is, saying so is redundant. A real fix needs a skill that resolves
  "Brave" against `listApps()` the way `app.open` already does, then either
  launches it with the URL as an argument or launches it first and calls
  `openUrl` while the resolved app is what's in front — a small, real
  design question, not a placeholder.
- **The grammar chains at most two clauses, each independently complete.**
  `COMPOUND_CONNECTOR` (`grammar.ts`) splits on one "and"/"and then" and
  requires *both* halves to match a grammar rule standing alone — "go to the
  Nova server" and "start a call in the Hangout channel" have no such rule
  and never will, because which server and which channel depends on what
  Discord actually renders at that moment, not on fixed phrasing.
- **That's item 3 from "Deferred, and why" (Phase 12, above) by another
  name: an autonomous observe-and-replan loop.** "Go to the Nova server"
  means *read the UI Automation tree, find the element that says Nova among
  however many servers are listed, click it* — and the same again for the
  voice channel. `attemptGoal()` doesn't generalize to this (it's a
  same-skill retry ladder, not a look-then-act cycle), and building it means
  deciding an iteration budget and what happens when nothing matches, the
  same open questions that deferred it the first time. It also means the
  AI-plan path actually carrying out a multi-step plan against *live,
  re-observed* state rather than a fixed sequence decided once up front —
  which depends on Cortex being capable of that kind of reasoning at all;
  untested against anything this specific as of tonight.

Today's honest answer, asked of the app directly rather than inferred:
keyboard/mouse control and UI Automation are real and verified (Phase 12,
clicked through against the real desktop) for *named, one-shot* targets —
closing a window, typing into a focused field, pressing a hotkey. A chain
that requires finding a specific server and a specific channel inside
another application's own UI, live, is the gap above, and doesn't exist yet.

---

## Versioning

**Decision (2026-08-19): when Phase 8 — Voice ships, the version goes to
0.5.0, at minimum. ✅ Taken on 2026-08-21**, once both halves of Voice were
built — Atlas speaks and listens, which is the "something a user can feel"
the decision was waiting for.

`0.1.0` is the number the project was created with and it has not moved since,
which now badly understates the build: Phases 0, 1 and 2 are complete, 6 and 7
landed early, half of 4 exists, and the catalog is a hundred actions deep. The
About screen reading "Version 0.1.0" tells a first-time user this is a sketch.

Voice is the right moment to correct it rather than doing it now, because a
version number should mark something a user can feel. Speaking and being
spoken to is that; a quiet renumber between builds is not.

**Three files have to move together**, or the app and its installer disagree
about what they are:

| File | Why it matters |
| --- | --- |
| `apps/desktop/src-tauri/tauri.conf.json` | Authoritative. Feeds `getVersion()`, which is what Settings → About actually displays, and names the installer (now `Atlas_0.5.0_x64-setup.exe`). |
| `apps/desktop/src-tauri/Cargo.toml` | The crate version. |
| `apps/desktop/package.json` | Keeps the workspace honest. |

The root `package.json` stays at `0.0.0` — it is a private workspace root and
is not a shipped artifact.

Nothing reads the version at runtime beyond the About screen, so this is a
rename, not a migration. Do it as its own commit, so `git log` has one place
that says when and why the number changed.

`Cargo.lock` moves too — it records the crate's own version, so it is part of
the same commit rather than a stray diff in the next one.

**2026-09-10: 0.85.0.** What it marks: three new Phase 11 skill packs
(Environment, Storage — see that phase's own table), Phase 3's first two
pieces (the conversation transcript surviving a restart, and the
allowed-folders list widening past `%USERPROFILE%`), Cortex actually
remembering a conversation across turns now that `/v1/ask` answers through
its `ConversationEngine`, and the Nova product switcher finished and given a
full-screen "View all" view. Same three files, same reasoning: a lot to feel
in one sitting, not a quiet renumber.

---

## Toward 1.0.0 — settings copy, and the reachability debt (2026-09-17)

Two lists. The first is Brandon's, from reading the settings screens. The
second is what an honest audit of "can Atlas actually do what it says"
turned up — the fixed half is already done and described below it.

### 1. Settings copy that promises too much

The problem with all three is the same: they are written as permanent
guarantees about the future, and the future is not ours to promise. A
statement that stops being true is worse than a weaker one that stays true.

- **Account → "Atlas does not need an account"** — and the body's "all of it
  runs signed out, **and always will**." Today's truth is that nothing
  requires an account. "Always will" is a forward promise about a product
  that has barely shipped. Rewrite as a present-tense fact about what is
  true now, not a vow.
- **Account → "Your memory stays here"** — "Atlas does not sync what it
  remembers about you, signed in or not." Same shape, and this one is
  likelier to change: sync is a reasonable thing to want, and the paragraph
  currently forecloses it in the user's mind. Say what is true today, and say
  that if it ever changes it will be something you turn on, never something
  that happens because an account exists.
- **Intelligence → "it needs no account or key"** (Cortex) is fine and
  factual. The page around it is not: it presents Cortex, cloud providers and
  the "nothing above is required" footnote as three peers, and it reads as
  unfinished because **Brandon is undecided whether Cortex stays at all** —
  [[Nova Intelligence]] may replace the Navigator Engine's reasoning layer.
  Do not restructure this page until that decision is made; rewriting it
  twice is worse than leaving it once. The decision is the blocker, not the
  markup.

### 2. What Atlas says it can do, versus what it can

Audited 2026-09-17 by sweeping every skill's advertised `examples` against
the grammar, and by running the live Rust tests against this machine.

**The native layer is real.** All 21 live tests pass against real hardware:
the mouse really moves (`GetCursorPos` measured after `SendInput`), keys
really fire, the UI Automation tree really walks the foreground window, the
screen really captures to a real PNG, windows really enumerate. Nothing in
`platform.rs`, `input.rs`, `uia.rs`, `window.rs` or `screen.rs` is a stub.

**What was not real was the reachability.** A capability you cannot ask for
does not exist, and 24 of the phrasings Atlas *prints to the user as
examples* reached nothing. The intended route for those was the AI planner —
but Atlas is built to be fully useful with no provider connected, and on this
machine Cortex is switched on with nothing listening on its port. So the
rule, now enforced by `advertised-examples.test.ts`: **the AI tier may make a
phrasing better understood; it may never be the only thing that makes a
documented one work.**

Fixed in this pass:

| Was broken | Now |
|---|---|
| Store/UWP apps invisible — "open Calculator" failed, as did Settings, Paint, Photos, Snipping Tool, Terminal, Clock, Camera, Sticky Notes, Mail, Maps | `shell:AppsFolder` enumerated via COM; **56 more apps**, 226 → 282 |
| Mouse unreachable: no rule for click, move or drag | `click at 500, 300`, `right-click at …`, `double click at …`, `move the mouse to …`, `drag from … to …` |
| The whole `uia.*` pack unreachable — and its examples named controls ("the save button") that the skills could not accept, since they only took the numeric path `uia.tree` prints | Skills take a `control` **name**, resolved against a freshly-read tree (exact → automationId → access-key-stripped → contains, enabled first). Grammar for activate/expand/collapse/set/type-into |
| `calculate 200 / 8 + 1` understood by nothing, while `200/8+1` worked | A lone `/` between spaces was matching the file-path detector, putting the whole grammar into path-safe mode |
| `where is the mouse` — question-shaped, so filtered out | opted in via `questionSafe` |
| 3 of 4 environment-variable skills unreachable | get / set / delete / deleteSystem all have rules; system scope matched first so it cannot be mistaken for the per-user one |
| `window.move` (both forms) and per-window screenshots unreachable | `move the X window to 0, 0`, `resize the X window to 800 by 600`, `take a screenshot of the X window` |

Still owed, and recorded in the test's own `NOT_YET_REACHABLE` and
`REACHES_ANOTHER_SKILL` lists rather than here, so they cannot rot:

- **Six phrasings need conversational referents** — "format this json",
  "decode this jwt", "most common words in this" all mean *the clipboard*;
  "read that article" means *the last search result*. That is a real feature
  (a notion of what "this" and "that" point at), not a missing regex, which
  is why none of them got a bodged rule. `turn it down a bit` needs a sense
  of degree. `where are my screenshots` is question-shaped and `files.find`
  is not question-safe for it.
- **Five examples reach the wrong skill**, which is worse than reaching none
  — a confident wrong action instead of an honest miss. Two are genuine
  misfires worth fixing before 1.0.0: `open the first result and summarize
  it` goes to `app.open` and hunts for an application called "the first
  result", and `convert 0xff to decimal` is claimed by unit conversion.

Not started, and the honest gap in the "operate any app" story:

- **Finding a control on screen without naming its window.** "click play"
  cannot work today and deliberately does not guess — clicking wherever the
  pointer happens to sit would be worse than not understanding. Doing it
  properly means searching the foreground window's UIA tree by name, which
  the resolver added above already does; what is missing is the decision
  about *which* window, and that is a design question, not a regex.

---

## Phase 15 — Letting Atlas run the desktop (2026-09-23)

Brandon's brief: *"Atlas, clean up my Downloads folder. Put installers in
Software, images in Images, and ask me before deleting anything."* — inspects,
understands, creates folders, moves files, shows what it's doing, confirms
anything destructive, reports exactly what changed. And, more broadly: a huge
native capability layer.

### What the audit found

Atlas already had 154 skills and a real native layer (Phases 11–13), and every
*primitive* for that sentence existed. What it lacked was not power but four
things that make power safe to hand a real folder:

| Gap | Effect before |
| --- | --- |
| **Nothing built a plan from a folder's contents.** Only the AI planner could compose `list → classify → move`, and the AI tier is the one that may be absent. | The headline sentence worked only with a model connected — violating the rule that the AI tier may never be the *only* route to a documented phrasing. |
| **Approval was per step, and about arguments, not consequences.** `files.move` × 200 = 200 cards; `storage.emptyFolder` asked about "downloads" and deleted a list nobody was shown. | Either click-fatigue or blind consent. |
| **`move_path` keeps the source's name and fails on any clash.** | A bulk tidy hits clashes constantly; each one would abort or need special-casing. |
| **No record, so no undo and no honest report.** | "Reports exactly what changed" was unanswerable after the fact. |

### Built (this phase)

- **`Skill.preview`** — a read-only hook the executor calls in place of the generic
  prompt, so the card shows the real plan; one approval; the approval is for that
  list (fingerprint re-checked in `run`). Never softened by any mode. ARCHITECTURE §6.8.
- **`files.organize`** — loose files by type into subfolders, into folders the
  person names ("installers in Software, images in Images", quoted names, absolute
  destinations). No delete in it at all. Leaves folders, unrecognised files,
  unfinished downloads and files modified in the last two minutes alone, and
  counts them. Clashes become `name (2).ext`.
- **`files.undo` / `files.history`** over a journal (`atlas.file-journal`) written
  as it goes. Undo re-checks every move, never overwrites, resumes if interrupted.
- **`move_path_to`** (Rust) — exact-destination move, never overwrites, both ends
  vetted, halt-swept.
- **`storage.emptyFolder`** now lists what it will send to the recycle bin.
- Grammar: "clean up / organize / tidy / sort out / declutter my downloads (folder)",
  "undo that", "what did you just change" — no model needed. The `tidy` text rule
  used to swallow "clean up my downloads" as a text-trim; the new rule sits above it.
- Verified: 68 engine tests over an in-memory disk, plus a test over a **real
  folder on disk** (real timestamps, real renames, a real fresh file, a real name
  clash), plus a real-disk Rust test for the command.

### Next, in order of leverage

Each of these is one more instance of the rails above — a `preview`, one approval,
the journal — not a new safety model.

1. ~~**Journal every file change, not just the organizer's.**~~ ✅ **Done 2026-09-23** —
   `withFileJournal` wraps the single-file skills; move and rename are undoable, the rest are
   recorded with a stated reason. "Undo that" means the newest change of any kind
   (ARCHITECTURE §6.8). Verified in the real app with a plain `files.move`.
2. **Read-only scan foundation.** A bounded recursive `files.scan` returning size,
   age, kind and hash-on-demand. Everything below is a query over it.
3. **Bulk skills on the same rails:** `files.findDuplicates` (read) →
   `files.removeDuplicates` (recycle bin only, preview, keeps one); `files.cleanOld`
   ("installers older than 90 days" → recycle, preview); `files.renameBatch`
   (pattern, preview); `files.sortByDate`; `files.zip` / `files.extract` (a fixed
   API, never a command line).
4. **The unbuilt Phase 11 groups** — installed apps (list; uninstall = confirm),
   startup items, scheduled tasks, default apps, audio/display devices, firewall and
   users (read first), and a **closed list of `ms-settings:` deep links** ("open Bluetooth
   settings") — the highest capability-per-line item in the Windows layer, because a
   URI from a fixed table needs no new native code. Fixed executables with validated
   arguments only, as before.
5. **Routines** (Phase 5, still unbuilt) — save a plan under a name ("my morning
   routine"), run it on a phrase or a schedule. The plan already carries steps,
   risks and previews, so a routine inherits every gate. This is what makes Atlas
   *run* the desktop rather than answer it.
6. **Conversational referents** — "this"/"that"/"those" resolving to the clipboard,
   the last result, or the last batch ("undo *those*"). The reachability debt above
   is mostly this. A design question about what a referent may point at, not a regex.
7. **A files agent** on the shared `agent/loop.ts` (as devagent and uiagent are):
   an allow-list of read skills + the bulk skills, for jobs that need looking before
   deciding ("find the biggest things I haven't opened this year and tidy them").
   Only worth building once 2–3 exist to give it something to look with.
8. **Proactive strategic clarification** — deferred by Brandon; still deferred.

### Not doing, and why

- **`exec`.** Unchanged (Phase 11). Every item above is a fixed operation.
- **An "Other" folder.** A catch-all turns a tidy folder into a tidy folder plus a
  junk drawer. Unknown stays put and is counted.
- **Recursing into subfolders by default.** A project directory is one unit.
- **Deleting empty folders after an undo.** Atlas does not delete folders on its own
  initiative; it says they are still there.
- **Acting unprompted.** "Downloads has 400 files — want me to tidy it?" is a
  Phase 9 *suggestion*; the tidy itself still goes through a card.

---

## Phase 16 — 1.0.3: doing, not answering (2026-09-24)

Brandon's brief: *Atlas should specialise in doing, not just answering. You tell it a goal,
it understands your PC, plans, acts, **verifies**, and reports back.* Two concrete shapes:

- **Atlas Watch**: "watch this download", "let me know when this finishes", "monitor this
  process and continue when it's done", "when this build finishes, run the tests, package it,
  and open the result". Background-agent behaviour for the PC.
- **A true PC agent**: "get my PC ready for recording". Open OBS, check the mic, check
  storage, close distracting apps, put Discord where it belongs, make sure the game launches,
  and **check that it actually worked**. "Recording setup complete. OBS is active, MV7+ is
  selected, 347 GB of recording storage is available" is a different feeling from "I clicked X."

Decisions taken with Brandon before building:

| Question | Decision |
| --- | --- |
| A watch fires while you're away. Who approves its steps? | **Up front.** One card when the watch is made lists every follow-up step, and approving it covers exactly that list. |
| How far into OBS? | **Process level.** No OBS WebSocket setup. And not OBS-specific: setups work for any goal, and when a request isn't specific enough Atlas **asks**. |
| How are setups defined? | **Guided questions the first time + Settings → Setups** to review and change them. |
| Do watches survive a restart? | **Yes, with safe recovery.** Store condition, approval, expiry and step progress. Resume only what was approved, never repeat a possibly-finished step blind, ask when unsure, say what resumed, and respect the stop and every existing rule. No cloud needed. |

### Built

- **Atlas Watch** (ARCHITECTURE §6.9). `watch.create` / `list` / `pause` / `resume` / `cancel`
  / `answer`, `WatchManager`, six condition kinds, persistence with the recovery table,
  Settings → Watches. The emergency stop pauses every watch.
- **Setups** (ARCHITECTURE §6.10). `setup.run` / `save` / `list` / `delete`. Guided first run
  offering the real mic and real drives. A card only when something will close. Act, wait,
  re-read, and report only what was verified. Settings → Setups.
- **`window.place`**: "put Discord on the left", halves, quarters, centre, maximized, per
  display, inside the work area.
- **`system.audioDevices`** + Rust `audio_devices` (`audio.rs`): the default mic and speakers
  by name. Read-only, and flags virtual devices.
- **Build / test / package in plain words, no model needed**: "run the tests in D:\Dev\App",
  "package it", "open the result". `build.run` / `test.run` now detect the project's system
  themselves, and "package" maps to the project's own `package`/`dist` script.
- **Executor**: `approvedStep` (an earlier approval covers exactly its steps, never a guard,
  the policy or a preview) and `SkillPreview` kind `proceed` (looked, nothing consequential,
  go ahead). `Engine.planFor` understands a sentence without running it.
- **Tests**: watch manager and recovery (22), setups end to end through the real engine (9),
  phrasing (35), spec parser (6). The advertised-examples sweep now covers the dev-tools skills
  too. That surfaced five examples that never worked; three now do, and two are recorded as the
  "this project" referent gap.

### Not done in 1.0.3, and why

- **Setting the default microphone.** No documented Windows API. Atlas reports and points
  at Sound settings.
- **OBS scenes and sources.** Process level only, by decision. The OBS WebSocket would be an
  opt-in integration later.
- **Agents as watch continuations.** `devagent.run` deciding its own steps with nobody
  watching is exactly the thing the approval model can't cover. See Atlas Mobile below for
  what would have to be true first.
- **Watches on arbitrary predicates** (CPU below 10%, a window title changing, a file's
  contents). Each would be one more closed condition kind with its own reliability rule. None
  of them is a free-form expression.

### Next, in order of leverage

1. **Drive both features in the real app** end to end, including a real restart mid-watch and
   a real recording setup. The unit tests use fakes; the Rust audio read was verified live.
2. **Conversational referents** ("this project", "that folder", "those files"). It's now the
   most common gap: two dev examples, and every "this build" whose folder had to be asked for.
3. **More condition kinds**, each with a stated reliability rule: CPU/GPU idle (a render
   finishing), a window title changing, a file stopping growing (a recording finishing).
4. **Setups as watch triggers**, done well: "when Fortnite starts, get ready for recording"
   works today but stops at the setup's card. A setup approved *at watch time* would need the
   close list fixed at approval too.
5. **Scheduled setups**: "every weekday at 9, get ready for work" (Phase 5's schedule half).

---

## Phase 17 — 1.0.5: colours, modes that mean something, Nova Intelligence that starts (2026-09-29)

Brandon's brief: more accent colours, Purple as the default, Nova Intelligence that starts when
clicked, a broader Account line, and the three execution modes made real.

### Built

- **Accent colours:** Emerald (#39D98A / #A3FFD1 / #101B17) and Titanium (#D1D5DB / #FFFFFF /
  #17191D) exactly as given, plus Arctic, Gold and Rose. The third colour is the button label in
  dark mode. Light mode takes each hue down to a shade that reads on white. Contrast is pinned by
  `packages/tokens/test/accents.test.ts`.
- **Purple default:** it already was (`DEFAULT_ACCENT`, `tokens.css`, `theme.tsx`), so nothing
  changed. Now pinned by a test. A person who had picked another accent keeps it.
- **Nova Intelligence starts:** Settings → Intelligence finds the NovaIntelligence folder, starts
  its server, shows Starting / Running / Not running, lets you choose the folder, and starts it on
  launch unless "Start automatically" is off. See ARCHITECTURE §6.11 for why it is found rather
  than shipped.
- **Account:** the signed-in line says "across Nova products" instead of listing some of them.
- **Modes:** Do It? is the default (it already was), with your descriptions. All three modes now
  differ in behaviour, and a button is checked for what it does before it is pressed.

### Behaviour changes worth knowing

- **`files.delete` no longer runs silently in an Allowed Folder under Do It?** It did before.
  Your spec lists deletion as needing approval, and being recoverable from the Recycle Bin did
  not seem to make it routine. It is one line in `PREAPPROVABLE_PATH_ARGS` to change back.
- **`uia.invoke` can now ask** where it used to press anything by name.

### Added after review (same day)

- **Deletes keep asking** in Do It? (Brandon's decision: do not revert).
- **Coordinate clicks are checked.** `input.click`/`drag` and the new `kbm.*` look at what is at the
  point (window, accessibility tree, the same judgement a named button gets) before clicking.
  Harmless and verified: automatic. Would pay/send/delete/install, or cannot be identified: asks,
  and the card names the target ("Click “Pay now” (button) in Checkout, at 400, 300"). Enter and
  Space are judged by the focused control. See `safety/ui-target.ts`.
- **`kbm.*` toolset:** click, double_click, right_click, middle_click, drag, move_mouse, scroll,
  get_cursor_position, press_key, hotkey, type_text, key_sequence, get_active_window,
  get_ui_elements (with click coordinates), click_element (by name). Also allowed for the UI agent.
- **Add It? / Not Now:** a step refused for a path outside Allowed Folders offers to add that folder
  (a file offers its folder) and retries once on yes. It never offers a whole drive, Windows,
  Program Files, ProgramData or AppData.
- **Sunset and Ocean** darkened (same hues) so a white label clears 4.5:1 on both gradient stops,
  at rest and under the hover brightening. Purple's dark fill nudged to 120 88 251, which its own
  stylesheet comment said it already was.

### Administrator approval and protected input (approved 2026-09-29)

Built as ARCHITECTURE section 6.12: a closed set of elevated operations approved on an Atlas card
(operation, fixed program, exact arguments, reason, "Windows will show its own UAC prompt") before
Windows is asked; a single-use, 60-second token bound to the operation, arguments, program identity
and target state, cleared by F8; input refused for Windows permission screens and for windows above
Atlas (by desktop, process image and token, not title), failing closed when it cannot tell; and
input results that say `blocked` / `sent` / `changed` / `verified` instead of assuming success.

Kept as approved: no elevated helper, no arbitrary elevated command, no unrestricted administrator
access, and the fixed `sc.exe` / `reg.exe` allowlist. One tightening beyond the brief: machine-wide
`Path`, `PATHEXT`, `ComSpec`, `SystemRoot`, `windir`, `PSModulePath` and `TEMP` are no longer
settable with administrator rights (they decide what runs for every account).

**Limits.** An elevated process that has already started may finish after F8 and cannot be
recalled; F8 cannot dismiss the Windows prompt. Windows-catalog-signed tools are identified by path
and content hash, not Authenticode. A control that will not expose its text cannot be verified
(`sent, not verified`). The check of a target and the input itself are two steps, so a window that
changes in between is not caught by the renderer (the native command checks again itself).
Reading a control's text back is limited to the focused element; a page with no accessibility tree
is asked about on every click.

**Still to test by hand on a real desktop** (a script cannot answer a UAC prompt): allow and deny a
real service stop end to end; press F8 with the Atlas card open and with the UAC prompt open; try to
send input while the UAC prompt is showing; try a click into a genuinely elevated window (e.g. an
elevated Notepad); confirm ordinary windows are not over-blocked in daily use.

### Drag and drop onto the chat bar

Files (and folders) dragged in from outside Atlas attach to the message: any number, any type
(PNG, JPG, MP4, documents…), as references, never read. Nothing is drawn until a file is being
dragged **over the chat bar**: the dashed "Drop to attach" overlay is not in the page at all at any
other time, and never takes the pointer. A drop anywhere else attaches nothing. Capped at 25 files
per drop; a path already attached is not added twice. It uses Tauri's native drag events
(`Platform.onFileDrag`) because the webview swallows an OS drag and hands the DOM no paths; the
browser build has no drop zone. Code: `atlas/useFileDrop.ts`, `components/DropOverlay.tsx`,
`buildAttachments` in `atlas/useAttachments.ts`.

**Not driven in the real app:** an OS-level drag cannot be scripted from here, so the overlay,
its position over the bar and the drop itself want a hand test (see the steps given with 1.0.5).
Dragging from an elevated Explorer will not work (Windows blocks it), and enabling native drops
means in-page HTML drag-and-drop does not fire (nothing in Atlas uses it today).

### Not done, and why

- **Nova Intelligence is not bundled.** It would add gigabytes to a 374 MB installer for a
  model that cannot hold a conversation yet.
- **Red (dark and hover), Orange (light) and Purple (hover)** are still below 4.5:1 for a white
  label. They were not part of the request; pinned at a floor by `accents.test.ts`.
- **Dark-mode Sunset/Ocean as text**: the darker fill is about 3.4:1 against the dark page, so
  accent-coloured *text* (e.g. a link) is dimmer than before; buttons and rings are fine.
- **A page with no accessibility tree** (games, canvases, browsers with accessibility off) is
  asked about on every click, because there is nothing to verify.

---

## Phase 18 — 1.0.6: the update that rolled back (2026-09-30)

1.0.5 was published, and the first real update to it **rolled back**: "The new version did not
start properly. Atlas went back to version 1.0.4." The rollback did its job (nothing was lost);
the cause was a bug that had been in Atlas all along.

- **Cause.** Setup registered the summon key (Ctrl+Space) with `?`. If another program already
  owned it, setup returned the error and Tauri panicked (`HotKey already registered`), which in a
  release build is a fast-fail (`0xc0000409`). **What held the key at that moment is not proven**:
  the likeliest cause is a race with the previous copy of Atlas still closing during the handoff,
  the alternative another program. The second update attempt, minutes later, succeeded with the
  same binary, which fits a transient holder. 1.0.4 has the same line, so it was equally exposed.
- **How it was found.** Windows' Application log (`Application Error`, faulting module
  `atlas-desktop.exe` 1.0.5) and the updater log ("never confirmed its launch"), then the release
  binary run by hand with stderr captured while another copy held the key (which reproduced the
  panic exactly).
- **Fix.** Registering the summon key can no longer abort startup. Atlas starts, is reachable from
  the tray icon, records the reason, and Settings → General says so. It also keeps retrying for
  about a minute, so a key that is only held briefly (the previous copy closing) is picked up
  without a restart. Pinned by a test that the registration is handled and not propagated; checked
  for real by starting the old and the fixed build while the key was held (old: crashed; fixed:
  stayed up). **The retry's pickup was not exercised live** — that needed closing the running Atlas.
- **"No message for the update."** The 1.0.5 manifest had `"releaseNotes": []`, so the update
  prompt had nothing to say. `pnpm release` now reads `release-notes/<version>.txt` (or `--note`)
  and **refuses to publish a release with no notes**.
- **Not changed:** the updater itself worked as designed — it installed, noticed the new version
  never confirmed, and restored 1.0.4.

---

## Sweep for 1.0.6 — what Atlas can't do yet (2026-09-30, vision excluded)

Brandon's brief: sweep what Atlas can't do (not vision), add it tomorrow, then release 1.0.6.
**This is the To-Do for that.** *Updated 2026-09-30: much of it is built — see Phase 19 for what, and for what is still open.*

**Method, and its limits.** 257 everyday requests I wrote across 12 areas, run through the same
grammar the app registers (plus the engine's own filler-stripping, typo and small-talk tiers) with
no AI model. That measures the floor the rule "the AI tier may never be the only route" cares
about. It is not a claim that a connected model couldn't do more, and the phrases are my picks,
not user data. **114 routed, 143 did not.** Of the 114, about 20 went to the wrong action (C).
There are 190 skills in 22 domains today.

### A. No skill exists (a real capability is missing)

- **Power and display:** sleep, hibernate (`system.power` has only shutdown / restart / sign-out);
  shutdown after a delay, cancel a shutdown; brightness (get and set); night light; dark mode;
  do-not-disturb; airplane mode; Bluetooth and Wi-Fi on/off; hotspot; wallpaper; resolution and
  multi-monitor projection; power plan; mouse speed; default printer; print a file; time zone and
  language; show file extensions / hidden files.
- **Audio:** volume "set to N" (it only steps up/down), microphone mute and volume, switch output
  device (devices are read-only), per-app volume.
- **Files:** zip / unzip; restore from the Recycle Bin; compare two files; duplicate finder (a
  search for the word "duplicate" runs instead); batch rename; image convert / resize; video
  compress; properties and attributes (read-only, hidden); copy a file's path; search *inside*
  files; "what changed in this folder".
- **Apps and windows:** install, uninstall, update (winget); manage startup apps; pin to the
  taskbar; set the default browser; always-on-top; move a window to another monitor; minimize all
  / show desktop; restart Explorer; **run as administrator** (see C).
- **Time:** alarms, stopwatch, recurring reminders. **There is no alarm and no scheduler**, so
  "remind me to call mom at 5" only adds a to-do (see C). Calendar: none.
- **Communication:** email, text, calls, social posting, chat messages, meetings. Zero skills; it
  can only open the app. Needs a decision first (accounts / OAuth), see D.
- **Live information:** weather, news, translate, define, stocks, sports, travel time, downloads,
  bookmarks. There is web search and Wikipedia but no live-data skill. (Weather is on the
  "deliberately not, by default" list: opt-in only.)
- **Media:** play a named track / playlist, what's playing, seek, shuffle (`media.control` is
  play/pause/next/previous/stop only).
- **Network:** ping, flush DNS, speed test, restart an adapter (it lists them instead).
- **Developer:** branch / checkout / push / pull / stash / PR; scaffolding from a framework
  template; run a script by name (dev server, audit, format, lint); deploy; open a terminal or the
  editor in a project.
- **Automation:** recurring schedules and routines (Phase 5, not started); event triggers ("when I
  plug in headphones"); "save this as a routine"; "do that again"; undo beyond file moves.
- **Keyboard and mouse:** hold a key or a button down (only press / click / drag exist).

### B. The skill exists but the phrasing doesn't reach it (cheap: grammar only)

Volume "set to 30"; "maximize spotify" / "bring notepad to the front" / "close notepad" / "what
window is in front" (window skills exist, bare app names don't reach them); "stop the music";
"create a folder called X on the desktop" and "create a text file called X with Y"; rename / copy /
move / delete / read a file by bare name or "in downloads" (needs a location resolver); "reveal it
in Explorer"; "copy hello to the clipboard"; "uppercase hello", "reverse the text", "count the words
in ..." without quotes; "square root of 144", "12 factorial"; `git status` / "commit my changes" /
"show git log"; "search my code for TODO"; "read this out loud"; "what did I tell you about ...";
"what do I have to do today"; "play lofi on youtube"; "type hello" (deliberately not guessed at,
see the 1.0.5 instruction-following work).

### C. Routed, but to the wrong action (worse than a miss)

- **`press alt tab` -> `uia.invoke` and `push to github` -> `uia.invoke`**: they would try to click
  a control called "alt tab" / "to github". These two should be a hotkey and a git action.
- **`run notepad as administrator` opens it normally.** The words "as administrator" are silently
  dropped, which is the same class of bug as the 1.0.5 instruction-following fix. It should either
  do it (through the approved elevation path) or say it can't.
- **`remind me to call mom at 5` -> a to-do that never fires.** It reads like a reminder.
- **`app.open` swallows anything after "open / run / start"**: "run backup every night at 2am",
  "start a stopwatch", "start the dev server", "open a pull request", "run npm audit", "open the
  terminal in this folder", "open this project in vscode", "open two notepad windows", "open a new
  tab", "open an incognito window", "open maps to the nearest pharmacy", "open the last file I
  downloaded" all become "an app called <the rest of the sentence>". Mostly an honest "not
  installed", but unhelpful, and it hides that the request was understood wrongly.
- `restart the network adapter` lists adapters; `find duplicate files` searches for the name
  "duplicate in"; `what day is it in tokyo` returns the local time.

### D. Needs a decision, not just code

- **Email / messaging / calendar / calls:** each needs an account. Nova Account is Atlas-optional
  and must never gate a feature, so this is a per-provider OAuth question, and "sending on your
  behalf" is on the always-ask list.
- **General questions, summarising, rewriting, translating, explaining:** need a model. That is by
  design (Atlas works with none); the open question is what the no-model answer says.
- **Scheduler:** a background scheduler makes Atlas act when nobody is looking. Watches already set
  the precedent (approved up front, stops and asks on anything unexpected); a scheduler should
  follow the same rules.
- **Run as administrator:** must go through `elevation.rs` (closed operation list) or be refused
  honestly; it cannot become a general "run this elevated".

### Suggested order for tomorrow

1. **C first** (fixes that make Atlas stop doing the wrong thing): the two `uia.invoke` misroutes,
   "as administrator" dropped, reminders that don't fire, and `app.open` refusing to swallow a
   sentence. Each is a small, testable change.
2. **B next** (biggest gain for least risk): grammar for skills that already exist.
3. **A, cheapest and most asked-for first**: sleep / hibernate / delayed shutdown, volume "set to
   N", brightness, mic mute, dark mode, alarms + a real reminder, then zip / unzip and
   Recycle-Bin restore.
4. **D** only after Brandon decides.

Every new action keeps the rules already in force: closed skills (no `exec`), risk keyed to
consequence, no grammar phrasing that only works through the AI tier, the emergency stop, and an
example in `advertised-examples.test.ts` for each new skill.

**Release 1.0.6 checklist (tomorrow):** add the day's changes to `release-notes/1.0.6.txt` (the
release script refuses to publish without it), run the full gate, commit, push, `pnpm release`,
check the installer URL returns 200, bump `VERSION` in the Atlas Website `script.js`, push it, and
test an installed 1.0.5 through the in-app update to 1.0.6 (that end-to-end has still never been
run, and it is what 1.0.6 exists to fix).

---

## Ideas for later — subscriptions, memory, Atlas Mobile (Brandon, 2026-09-24)

Recorded, not decided. Each needs its own decision before any code, as every "Ideas"
section in this file does. Three standing rules apply to all of it, and any plan that breaks
one of them has to say so out loud:

- **A Nova Account is optional and unlocks nothing that exists today** (see the Nova Accounts
  rule: one shared identity, never per-product auth, never gating an existing feature). A
  subscription can add new things. It may not take away or fence off anything Atlas already
  does signed out.
- **Local-first.** The local case is the whole product. Anything that needs a server is an
  addition on top, and Atlas keeps working when that server is gone.
- **Atlas does what it's asked.** Remote control is still the person asking. It is not Atlas
  deciding on its own.

### Possible subscription ideas

| Idea | What it would add | Constraint it must respect |
| --- | --- | --- |
| **Atlas Memory (cloud)** | Memory that follows you across devices and reinstalls: preferences, people, projects, "what I was working on", setups and watches. Today Atlas has *local* memory (facts, episodes, notes, the transcript), and Brandon's read is that it "has near no memory" in practice. | Local memory stays free and gets better regardless. The paid part is sync and continuity, not remembering at all. Encrypted, exportable, deletable, and off until you turn it on. |
| **Atlas Mobile** | Atlas on the phone: talk to your PC's Atlas from anywhere (below). | Needs a relay (below). Pairing via Nova Account. The PC stays the thing that acts. |
| **Hosted models** | A capable model without running Ollama or bringing a key. | The AI tier never becomes the only route to a documented phrasing (existing rule). Local models stay first-class. |
| **More background capacity** | Longer-lived watches, more of them, scheduled setups that run while you're away. | The approval model (§6.9) is unchanged. Paying buys capacity, not fewer safeguards. |
| **Image & video generation (hosted)** — added 2026-10-02 | Generating images and video on a server for people whose PC can't. A local generator stays the free path (see "Ideas for later — search, add-ons…" below). | Optional and clearly marked as leaving the computer. Never the only way to do something Atlas does today. The "no cloud vision" rule is about *reading* your screen and is untouched, but a generation prompt does leave the PC, so it needs its own disclosure. Model licences (some image models are non-commercial) and Nova Legal's `subscriptions` document (still a placeholder) have to be settled first. |

Not proposed: charging for anything Atlas does today, ads, or selling usage data.

### Atlas Mobile — your PC's Atlas, from your phone

The pitch, in Brandon's words: *"Hey Atlas, I'm at the gym. Check what you're doing related
to Nova OS. If the background command finished, continue adding the features that are in the
roadmap."* The phone transcribes it, sends it to **your** Atlas, and Atlas checks its current
job, reads the roadmap, works out what's done, carries on, sends progress, and **asks for
approval when something needs it**. Later: *"Atlas, what's the status?"* → *"Navigation is
finished. I'm on the settings architecture. I hit an authentication issue and paused before
changing anything that could affect existing users."*

That's far more compelling than a mobile chat app, and much of it now has a foundation:

| Piece | Status |
| --- | --- |
| "What's the status?" answered from real state | **Built for watches**: `watch.list`, step states, logs, "waiting for you". |
| Background jobs that survive and resume safely | **Built**: §6.9's recovery rules. |
| Approval requests that wait for a person | **Built**: awaiting-approval questions. They would need to be delivered to a phone. |
| Voice in, local transcription | **Built** on the PC (Whisper). A phone would record and send, or transcribe itself. |
| A phone ↔ PC channel | **Not built.** The hard part. |
| "Continue the roadmap" (an agent choosing its own steps unattended) | **Deliberately not allowed** today (Phase 16 "Not done"). |

What has to be decided before building it:

1. **The channel.** A relay the PC dials *out* to (no open ports on the home network), end-to-
   end encrypted between the paired phone and PC, with the relay seeing only ciphertext.
   Pairing through the Nova Account (the device grant already used by six products). The
   relay is the first server Atlas would *depend on* for a feature, so it has to be
   optional and fail closed.
2. **What a phone may ask for.** Reading status and answering an approval card are safe to
   allow remotely. Starting new actions remotely is a different trust level. A reasonable
   first version is *status + approve/deny + start a saved setup or watch*, not free-form
   commands.
3. **Unattended agents.** "Continue adding features from the roadmap" means `devagent.run`
   choosing its own steps while nobody watches the screen. That needs its own safety model
   first: a budget, an allowlist that excludes anything irreversible, a stop condition on
   "this could affect existing users" (Brandon's own example), a commit-per-step trail, and an
   approval pushed to the phone before anything outside the project folder. The approve-
   upfront model §6.9 uses for fixed steps doesn't cover a plan that doesn't exist yet.
4. **The emergency stop, remotely.** The phone must be able to press it, and a remote stop has
   to be at least as strong as F8.

### Nova OS

Brandon's example names *Nova OS* as the project Atlas is working on. It isn't in this repo
or anywhere recorded yet. If it becomes a project, it gets its own entry. It is not a rename
of Atlas.

---

## Ideas for later — search, add-ons, local intelligence (Brandon, 2026-10-02)

Recorded, not decided; each needs its own decision before code. The same three standing rules
as the section above apply, plus: **local models only for reading your screen** (no cloud
vision), and **never train on Claude's outputs** (distillation breaks Anthropic's terms) — only
data that is public-domain, Brandon's own, or permissively licensed.

### 1. A private search for Atlas — and primary vs secondary sources

**Where search stands (read from the code, 2026-10-02):** Atlas has no engine of its own. It asks
Tavily (with a key), DuckDuckGo or Wikipedia for up to 8 results, keeps up to 5 (one per site
first), and reads the top 3 pages (≤ 2 MB each, ~6,000 characters kept, 9 s timeout). Sources are
numbered and cited, and a code check (not the model) counts independent sites and whether they
agree. DuckDuckGo showed a CAPTCHA from this machine on 2026-09-19 (not re-checked). It is
believed, not confirmed, that the page reader does not run JavaScript.

**Not built: primary vs secondary.** Nothing distinguishes an official source from a wiki. Idea,
done in code like the existing agreement check: tag sources *primary* (the subject's own site,
government/university pages, original papers, publisher/vendor docs), *secondary* (news,
wikis), *weakest* (forums, aggregators); show the tag on each citation; let "corroborated"
require a primary source when one exists. It is a best-guess label, not proof.

**A private index:** realistic for a small, chosen set of sites (official docs, wikis, papers):
polite crawling (robots.txt, site terms), local full-text search (+ optional embeddings),
refresh on a schedule, each site tagged primary/secondary up front, which also solves the
labelling problem. A whole-web engine is not realistic for one person (crawl, storage, ranking,
spam) and stays out. Suggested shape: curated local index + one search service for the rest.

### 2. Bundled add-ons (Atlas feels like one app)

Helper engines installed with Atlas and started in the background by name, so no separate
program is ever visible. Decided shape, not built:

- **Downloaded on demand** as add-ons in Settings (models are gigabytes); the installer stays small.
- **Named and allowlisted** helpers only. This is not `exec`; arbitrary commands stay refused.
- **Licences checked per tool/model before bundling** (ffmpeg builds differ; some image models
  are non-commercial; Nova Cut already chose not to bundle ffmpeg).
- **One heavy model in VRAM at a time** (16 GB card: the chat model and an image model can't both fit).
- **Order:** OCR (Windows has one built in) and the curated search index first, then ffmpeg,
  then local image generation last (heaviest; AMD on Windows is slower and rougher).

### 3. More local intelligence

Real gains, in order of leverage: send the planner only a relevant shortlist of skills (the
catalogue is ~13.5k characters on every planning call, measured 2026-09-20), better retrieval
over the local index, a reranker, bigger catalogued models where the hardware allows, a small
fine-tune on data Brandon owns. **Nova Intelligence stays a learning sandbox**: its limit is
training data, not steps, and it is not wired to Atlas.

### 4. A safe place to test what Atlas can do

Atlas acts on the real PC, so a throwaway test environment is worth having before new powers:
a scratch folder or a virtual machine, an action log, the existing stop key (F8), tests with
hostile web pages (prompt injection is the realistic risk with a local model), and **no real
keys or logins inside**. Windows Sandbox reset this PC earlier (traced to the CPU, see the
crash notes), so fix that first or use a VM. Prompted by reports of Anthropic's Claude Mythos
Preview system card (April 2026), where an early version told to escape a sandbox did so: the
lesson taken is "assume an agent will try", not that Atlas's local model is anywhere near that.

### 5. Images, video, game-making and editing

Atlas as the *conductor*, not the engine: understanding images with a local vision model plus
OCR; generating them with a local generator Atlas calls; editing with ffmpeg / Nova Cut for
exact trims, crops and colour fixes; game-making by a local coding model writing into a sandbox
project, running the tests, and handing the result over for review. Quality will sit below the
best cloud models, and creative judgment is limited. Hosted generation is a possible paid
add-on (see the subscription table above).

---

## Phase 19 — 1.0.6: what Atlas could not do, and now can (2026-09-30)

The sweep above was the To-Do. This is what was built from it, in the order it was
suggested, and — as important — what was **not**.

**Method, so it can be trusted.** Every new skill has its own tests, an example that is
enforced by `advertised-examples.test.ts` (it must parse to *its own skill*), and a
risk set by consequence. Every new native command takes an enumerated or range-checked
argument and starts with the emergency-stop check (the halt sweep fails the build
otherwise; pure reads are listed under "Reads" there). Where it could be done safely, the
Windows call was **run for real on this PC** and put back (the `live_round_trip` tests,
`#[ignore]`d — run with `cargo test --lib live_round_trip -- --ignored`).

### C — wrong routes, fixed

- `press alt tab` / `press windows d` / `press control alt delete` are hotkeys (they were a
  click on a control called "alt tab"). A button is still a button.
- `push to github` is `git.push` (confirm). It was a click on "to github".
- `run notepad as administrator` is **refused in words** (`app.runAsAdmin`) and opens
  nothing. It used to open it normally with the words dropped. Atlas still never launches
  anything elevated — elevation stays the closed list in `elevation.rs`.
- `remind me to call mom at 5` is a real reminder (below). `remind me to buy milk` with no
  time is still a to-do.
- A sentence is no longer an app name: `run backup every night at 2am`, `run npm audit`,
  `open two notepad windows`, `open an incognito window`, `open a new tab`, `open a pull
  request`, `open maps to the nearest pharmacy`, `open the last file I downloaded` decline
  instead of "an app called <the sentence>". (`open the terminal in this folder` and `open
  this project in vscode` are real now.)
- `what day is it in tokyo` answers for Tokyo with the date (`time.inZone` already existed;
  its phrasing missed "day" and "date").
- **Not fixed:** `restart the network adapter` still lists adapters; `find notes.txt in
  documents` still searches for the odd query ".txt in" (pre-existing in `filesFind`).

### A — new capabilities

| Area | What you can say | Notes |
|---|---|---|
| Reminders & alarms | "remind me to call mom at 5", "…in 10 minutes", "…tomorrow at 9", "…every day at 3pm", "set an alarm for 7am", "what are my reminders", "cancel my reminder about mom" | Kept in storage, checked once a second, **survive a restart**; one that came due while Atlas was closed fires as "missed". Bare hour with no am/pm = the soonest one ahead, and the reply says the resolved time. Notification only — a reminder never acts. |
| Stopwatch | start / stop / how long / reset | In memory (says so). |
| Power | sleep, hibernate, "shut down in 30 minutes", "restart in an hour", "cancel the shutdown" | Windows' own countdown. Hibernate refused with a reason when it is off. `sleep`, `shutdownIn` are `confirm` and are barred from watch continuations like `system.power`. |
| Audio | "set the volume to 30", "what is the volume", "mute"/"unmute" (exact now, not a flip), "mute my mic", "set the microphone volume to 70" | `IAudioEndpointVolume`. |
| Look & feel | dark / light mode, "set my wallpaper to X in pictures", "set the mouse speed to 12", "show file extensions", "show hidden files" | Registry (user hive) / SPI. |
| Notifications & radios | do not disturb, turn Wi-Fi / Bluetooth on or off, airplane mode, "is bluetooth on" | Turning one **off** asks. |
| Explorer | "restart explorer" | `confirm` (closes File Explorer windows). |
| Windows | "maximize spotify", "close notepad", "bring notepad to the front", "show desktop", "keep notepad on top" | New `window.pin` / `window.unpin`. |
| Files | zip, unzip, "find duplicate files in downloads", "what changed in documents this week", hide/unhide or make read-only, copy a file's path, compare two files, search inside files | Spoken targets ("notes.txt in documents", "my work folder") resolve through `locate.ts`; two candidates are **reported, never guessed**. Zip/unzip never overwrite, are zip-slip and zip-bomb guarded; duplicates and changes are read-only and never offer to delete. |
| Developer | "git status", "which branch am i on", "commit everything with message …", "switch to branch dev", "pull the latest", "push my changes", "stash my changes", "open this project in vscode", "open a terminal here" | Folder optional: the **current project** fills in (set by "use D:\Dev\X as my project", or by the last successful dev skill). No flags pass through: no `--force`, no `-D`; pull is `--ff-only`; push goes only to the branch's own upstream. Network git runs with prompts off. |
| Network | "ping google.com" | ICMP API directly, not `ping.exe`. |
| Media | "what's playing", shuffle on/off | System media session. |

### Round 2 (same day, after "fix/add the rest")

| Area | What you can say | Notes |
|---|---|---|
| Names, not paths | "delete notes.txt in documents", "move report.pdf to downloads", "create a folder called Projects on my desktop", "documents/trip/a.txt" | `spoken-paths.ts` wraps the old file skills *outside* the journal, so "undo that" still has the real path. Cards read "send X to the Recycle Bin". |
| Recycle Bin | "what's in the recycle bin", "restore notes.txt from the recycle bin" | Parses `$I` records; never overwrites; only back into allowed folders. |
| Display / audio | "set the brightness to 60", "set spotify volume to 30", "mute chrome", "switch to high performance", "extend my screens" | Brightness over DDC/CI (both monitors answered). Per-app volume needs the app to be playing. Second-screen-only / PC-only ask. |
| Startup, printers | "what apps start with windows", "stop discord starting with windows", "what printers do i have", "set my default printer to X", "print report.pdf" | Startup only flips Windows' own flag. Print asks. |
| Only-the-person settings | "change my default browser", "night light", "hotspot", "time zone", "resolution", "pin X to the taskbar", "restart the network adapter", "update windows" | Opens the right Settings page and **says why** it cannot do it itself. |
| Net | "run a speed test", "flush the dns cache" | Speed test downloads 25 MB from Cloudflare, on request only. DNS flush needs no admin here. |
| Media (ffmpeg) | "compress clip.mp4", "convert song.wav to mp3", "resize photo.jpg to 800 wide" | Always a **new** file; original untouched. ffmpeg is found, not bundled. |
| Batch rename | "rename the files in X replacing A with B", prefix / suffix / number / lowercase | One card with the exact before → after list; refuses (nothing renamed) on any collision; shifts go via temp names. |
| Mail and calendar | "email bob@x.com about lunch", "add dentist to my calendar tomorrow at 3pm" | **Compose only.** Opens your mail app addressed and worded / your calendar with a filled-in `.ics`. Nothing sent. No accounts. |
| Look-ups | "define X", "translate X to Spanish", "weather in Paris", "latest news about X", "stock price of X", "how long to drive to X" | Web searches the person asked for; nothing polled. |
| Windows | "move spotify to my second monitor", "hold w for 3 seconds" | Hold is capped at 10 s and **always released**, even on the emergency stop. |
| Projects | "create a react app called my-app in documents", "deploy to vercel" | Vite templates only; refuses an existing folder. Deploy asks and says it publishes. |
| Apps | "install spotify", "uninstall vlc", "update vlc", "which apps need updates" | winget, fixed arguments, validated id. Resolved to an exact package first; two plausible apps = report, install nothing. |
| Do that again / undo | "do that again", "undo that" | Engine-level. A repeat re-asks for anything that asks; undo is one step deep and only for reversible settings (volume, mute, mic, theme, DND, mouse speed, Explorer options, brightness, power plan, startup, always-on-top, file attributes, reminders). |
| **Routines** | "every day at 8 open spotify", "run backup every night at 2am", "what are my scheduled routines", "cancel all scheduled routines" | The one thing that acts unattended *repeatedly*, so it is strict: approved once as exact steps; **only steps that never need asking**, and never power/sleep/typing/clicking/services; a step that wants to ask is denied and the routine stops; the emergency stop pauses every routine; a run more than 30 min late is skipped, never caught up; edited-on-disk steps no longer match the approval and do not run. (Say "scheduled routines" — "my routines" alone is the saved setups.) |
| Events | "when I plug in my headphones, tell me" | New `device-appears` Watch condition, matched by name. |

### What was verified, and how

- **Engine 1272, web 260, core 130, data 32, updater 38, tokens 18, Rust 263**, lint and
  typecheck clean.
- **Driven through the real Tauri app** (dev build, real keystrokes, screenshots read back),
  with the effect checked on the machine, not just the reply: stopwatch; a reminder that
  fired a real Windows toast **and survived an app restart**; volume / mic mute / dark mode /
  Do Not Disturb (registry read back); brightness (monitors read back); duplicates with
  clean paths; zip, unzip, compare, hide/unhide a file (attributes read back); delete →
  Recycle Bin → restore (file gone, then back); batch rename (file renamed on disk);
  convert / compress / resize (real files made, 208 KB → 82 KB); a speed test (739 Mbps);
  flush DNS; "do that again" and "undo that"; creating and cancelling a routine; a React
  app scaffolded for real; a winget search with the real parser, which correctly refused to
  guess between VLC entries; startup-app list with Turn on/off buttons.
- **Run for real and restored (Rust `live_round_trip` tests):** speakers, mic, theme, mouse
  speed, Explorer options, DND, brightness, an app's mute, the power plan, ICMP loopback, a
  real git round trip, the file tools, a deleted file restored, ffmpeg convert/resize.
- **Bugs the live drive found and fixed:** `\\?\` prefixes in every displayed path; cards
  reading "… · true" (added `Skill.confirmAs`); nested folders ("documents/trip") not
  resolving; apostrophe-less "whats playing" falling to the AI tier; a stale Vite transform
  after adding an import (restart the dev server when a *new* module is imported); two cards
  for a batch rename (now one); the capability browser missing the new `comms` domain.

### ⚠️ Still NOT verified

- **Executed effects I would not run on your machine mid-session:** sleep, hibernate, a timed
  shutdown, restart Explorer, wallpaper, Wi-Fi / Bluetooth / airplane (this PC has no
  radios), now-playing / shuffle (nothing was playing), projection modes, print, hold-a-key
  into a real app, deploy, and an actual `winget install` / uninstall / upgrade.
- **Do Not Disturb actually suppressing banners** (the registry value is proven).
- **A routine firing on its own at its time** (the scheduler is unit-tested with a fake
  clock; creation/list/cancel are proven live, the 8 AM run is not).
- **git pull / push over a real network**; **terminal / VS Code launch**.
- **The device-appears watch with real hardware.**

### Not built

Night light and hotspot *control* (Windows keeps them to itself — the pages open instead),
changing the default browser / time zone / resolution (same), taskbar pinning, switching the
default **output device** (no documented API), hibernation toggling, and the parts of D that
need an account: sending email, calendar sync, calls, texts, social posting, a **cloud**
scheduler. "Update all apps" is deliberately absent (one app at a time).

### Decisions worth knowing

- `files.zip`, `files.unzip` are `safe` (create-only, never overwrite); `files.attributes`
  is `confirm` unless it only reads; git `checkout` / `pull` / `push` / `stash` are
  `confirm`; Wi-Fi/Bluetooth off, restart explorer, sleep, timed shutdown are `confirm`.
- Changing `path` to optional on the developer skills means nothing asks "which folder?"
  up front any more; the skill asks itself when there is no current project.
- The current project is stored as a plain `fact` (`current-project`), so "what do you
  remember" can show it.

---


### Round 3 (tool catalog) — see docs/TOOL-CATALOG.md

The catalog tags every tool Atlas could have (have / partial / built here / missing / won't) and maps it to ONE
skill id. Built from it: more system tools, restart an app, lint/typecheck/format by phrasing, `web.searchSite`,
`engine.searchSkills`, `files.hash` / `listArchive` / `search` / `findEmpty` / `compareFolders`, `git.merge` /
`tag` / `tags` / `unstage` / `discardChanges` / `init`, `net.dnsLookup` / `traceroute`, `system.processInfo` (never
the command line) / `firmware`, `security.status`. Gates: engine 1296, web 267, Rust 274, typecheck + lint clean.
DRIVEN LIVE in the real Tauri app (2026-09-30): hash, zip contents, find by type, empty folders, compare folders, DNS, BIOS, firewall status, process path, skill search, trace route, git tag/tags/merge/unstage/discard/init, restart app, media info/trim/frame/rotate/thumbnail, site search. NOT driven: Services / Disk Management / Resource Monitor / Registry Editor (UAC prompts block input; Event Viewer worked). Gates: engine 1298, web 267, Rust 277, lint + typecheck clean.
Round 3b (same day): `files.duplicate`, `files.createShortcut`, `cleanup.review` / `cleanup.clean`, clipboard history (opt-in, memory only, secrets skipped, list not saved with the conversation), `engine.selfTest`, Settings → General scroll speed. Driven live: all of them (installers clean → Recycle Bin verified; temp/crash-dump clean only up to the confirmation card, then declined — those are real files). Gates: engine 1314, web 275, Rust 285.
Found live and fixed: new git skills ignored the current project; protected processes were 'not running' for read-only lookups; .git internals listed as empty folders; restart reopened a different app (Notepad -> Notepad++).

## 2026-10-02 — Do It +, and running scripts (Brandon's request)

- **Do It + (fourth execution mode).** Far fewer questions for work you trust (writing files, build, test, scripts, local git, installing a project's own dependencies), while the dangerous set in `engine/safety/dangerous.ts` still asks every time. Settings → General shows its note; Shift+Tab cycles to it. Tests: `mode-plus.test.ts` (8). ARCHITECTURE §6.11 updated. This supersedes the old "no fourth mode" line only in the sense that it asks less, never nothing.
- **`script.python` / `script.node`** (`python game.py`, `node app.js`). Closed enum entries `python-run` / `node-run` in `devtools.rs`: one script **inside the project folder** (relative path, right extension, no `..`, never an option), run directly (no shell) under the emergency stop and stopped after **30 s**. Still running at the limit is reported as "still running, did not crash", not a failure. Risk `confirm`. Also reachable by phrase ("run python game.py in D:\\Dev\\X"). Verified with real Python: finished, crashed, and a script that never exits (`run_script_reports_finished_crashed_and_still_running`).

## 2026-10-03 — Build without a model, a PowerShell last resort, and folders that do not exist yet (Brandon's request)

Brandon asked Atlas to build a clicker game and it answered "I didn't catch that": a build request only ever reached
`devagent.run` through the AI planner, so with no model every build sentence (even the one Atlas printed as its own
example) fell through. His brief: Atlas should build and edit nearly anything with no model, using its tool catalog and
PowerShell if needed; and an inaccessible folder should be a Yes/No button that adds it to Settings, not a dead end.

- **`app.scaffold` + `app-grammar.ts` + `templates/`.** "Build me a clicker game [in D:\Dev\X]" is now a grammar plan:
  `app.scaffold` → `dependency.installAll` → `project.play`. Templates: `clicker` (a finished desktop clicker: ten
  generators priced `base × 1.15^owned` with closed-form bulk and max-buy, milestones, 49 upgrades incl. synergies,
  Rift Surges, ascension `floor(cbrt(run/1e9))` shards with a shard shop, 15 achievements, offline progress, save
  export/import; numbers format into Qa/Qi/… and past Dc to `1.23e45`), `desktop` (blank Electron window) and `website`.
  The game rules are a pure `game.js` that `test.js` checks (`npm test`); balance is pinned by a test that plays it
  (1 trillion in about 1h50m for a steady player, bounded 1h–4h). Verified in a real browser: clicking, buying, max-buy,
  upgrades, ascension, shard shop, 3 h offline, surge, export/import, narrow layout.
  Honest limits: a request with no template ("a snake game", "a todo app", Tauri, React…) is NOT claimed and not faked;
  with no model Atlas now says what it can build instead of "I didn't catch that". A Tauri request is not turned into an
  Electron one (Tauri needs a Rust build and icon files this route cannot write: `create_file` is text only).
- **`powershell.run`: the general runner Atlas deliberately did not have, now fenced.** Shown in FULL on a `preview`
  card that no mode softens (Do It + included), approved per script (the approval is a fingerprint of the script shown);
  refusal table for the classes that have their own gated skills or exist to hide a script (elevation, encoded/built-up
  commands, downloads, permanent deletes, disks/registry/services/tasks, ending processes/power, credentials,
  keystrokes) — one table in `safety/powershell-policy.ts` and `powershell.rs`, with a test that fails if they differ;
  every drive path written in the script must be in Allowed Folders (else the usual Add It? card); 60 s limit, capped
  output, emergency stop. ⚠️ A blocklist is a seatbelt, not a boundary: a script can build a path or a command at run
  time. The card is the consent. Reached by `run powershell: …`, by the planner as a last resort, and by the dev agent.
- **Add It? for folders that do not exist yet.** `folderToOffer` offers the nearest existing ancestor (3 levels, never a
  drive root) for something about to be created, and finds paths written inside a script.

## 1.0.7 — a library of things Atlas can build with no model, plugins, and game engines (2026-10-03)

Brandon: "we need to make a lot of tools like game.js", Atlas should say once a game gets to AAA scale it needs a game
engine, and plugins (an Unreal one if possible). Everything on branch `v1.0.7`, not pushed.

- **Ollama context.** Atlas sent no `num_ctx`, so Ollama's default (4,096) silently cut the ~9,400-token planner prompt
  to ~2,050 (`truncating input prompt limit=2050 prompt=9357` in its log): the model never saw most of the catalog and
  its plans failed. `chat_body` now sends one fixed `num_ctx` of 16,384 (fixed on purpose: Ollama reloads a model when it
  changes). Test-pinned.
- **Eighteen ready-made projects** (`packages/engine/src/templates/`), each a pure rules file with its own `test.js`, a
  page, and a launcher: games — Snake, 2048, Minesweeper, Memory, Tic-Tac-Toe, Breakout, Clicker; tools — To-do, Notes,
  Pomodoro, Calculator, Unit converter, Password generator, Budget, Habits, Kanban, Flashcards. `web-app.ts` is the shared
  frame, so a new one is its rules + page + tests only. What the tests prove rather than assume: Tic-Tac-Toe's AI never
  loses (every possible human game, both sides, plus the known 255,168-game total); the calculator agrees with JavaScript
  on 1,000 random sums and has no `eval`; the password generator rejects modulo bias; the notes renderer cannot be made
  to emit script; budget money is integer cents and its CSV defuses spreadsheet formulas; SM-2 intervals are exact.
  `templates.test.ts` writes every project to disk, syntax-checks it, runs its own tests, and rejects inline styles
  (the CSP blocks them). All 19 played in a real browser with zero console errors.
- **Matching.** Words are whole phrases, longest wins; single everyday words (notes, budget, habits, blog) deliberately do
  not trigger a build ("make notes.txt read only" is not a notes app). "A game" / "an app" with no kind asks which, with
  every project as a button.
- **Plugins, as data** (`packages/engine/src/plugins/`, `docs/PLUGINS.md`). A plugin is a folder with a `plugin.json` that
  adds templates; nothing in it is ever executed. `manifest.ts` is the security boundary: paths, executable extensions,
  files an engine runs by itself, `package.json` (so no plugin can make `npm install` run its choice), a template cannot
  take a built-in's id; checked again where files are written. Verified live with a good plugin (loaded and built a
  project) and a hostile one (refused, with the exact reason).
- **Game engines.** `engines.rs` finds Unreal (registry, Epic launcher list), Unity, Godot and Blender, reporting only editors that
  exist on disk; Atlas never starts one. Built-in **Unreal Engine project** template: a content-only `.uproject` pointed
  at the newest Unreal found, Python editor scripting on, and `Scripts/build_starter_level.py`. **Verified against UE 5.7
  on this PC** headless (no window, no GPU): it loaded the project, ran the script, saved the level; the same for a project
  Atlas itself wrote. NOT verified: opening the full editor and pressing Play (deliberately not started). Godot, Unity and Blender
  project templates also exist (detection-only, nothing downloaded): checked for valid JSON/Python/scene structure and safe
  paths, but NOT opened in the real programs, none of which is installed here.
- **The engine note.** A request that is clearly past hand-written code (AAA, 3D, open world, "like GTA") gets
  `engine.advise` instead of a toy: it says what a real engine supplies, names what is installed, offers the Unreal
  project, and will not open the editor for you. A finished game ends with a one-line pointer. The developer agent is told
  to say the same instead of faking it.
- Skills: `engine.list`, `engine.advise`, `plugin.list`, `plugin.reload`, `plugin.openFolder`.
- Not built: a Settings page for plugins (the skills and `docs/PLUGINS.md` cover it), a C++
  Unreal variant (needs Visual Studio to compile, so it could not be checked here).

## 1.0.8 — use rules, and Atlas the same under any model (2026-10-07)

On branch `v1.0.8`, not pushed, not built. The 1.0.8 build and release are for the next session.

- **Use rules.** The Acceptable Use Policy and Atlas Terms (NovaLegal, pushed and deployed) now list prohibited uses and state
  that they apply whichever model is connected. In Atlas, `safety/use-rules.ts` holds one general `USE_RULES` sentence sent
  to a connected model on the paths where Atlas acts: the action context, the planner and the agent loop. A plain question
  is still sent bare. The Atlas Terms "what Atlas sends" list describes it, so change both together.
- **Deferred on purpose:** a deterministic check on harmful action requests in `content-policy.ts`. Keep it narrow if it
  comes back (operative verb plus target, no large term lists). Known gap: `kbm.type_text` / `kbm.key_sequence` text is
  not content-screened (the policy only screens destination-style arguments).
- **The model never changes the tools.** `SkillRegistry.catalog(request)` caps the planner catalog at a fixed
  `CATALOG_BUDGET_CHARS` and ranks it by the request, so a small context window can no longer hide tools.
  `provider-invariance.test.ts` runs one engine under no/local/cloud/custom/failing models and pins identical tools,
  prompts, confirm gates and refusals. Rule: no branch on provider or `isLocal` outside the intelligence layer.
- **Built (2026-10-08):** the batch Brandon picked — PC health (live metrics, GPU, Windows errors, software, drivers,
  network usage, the evidence-based report), `files.verify` / `files.readDocument` / `files.searchContent` /
  `files.mergeText` / `registry.read`, `build.diagnose` and `git.releaseNotes`, the standard run report
  (`workflow.last`), bulk-rename preview, notification tidy-up, **background keyboard and mouse** (accessibility
  first, asks before the real ones) and the builder's **check** step. Details and the safety rules are in
  `TOOL-CATALOG.md` ("1.0.8 — PC health…"). Still to do from the earlier list: firewall rules, permissions,
  services enable/disable, region screenshot (all change the machine or need new native work — separate decisions).
- **1.0.9 target:** the full builder loop — describe → build → preview → request changes → targeted edits → rebuild →
  verify. The foundation (`project.check`, `builder.status`, the remembered build) is in 1.0.8.

## 1.0.9 — the builder loop, and a calmer "I can't tell what that was" (2026-10-09)

On branch `v1.0.9`, not pushed, not released. Built with typecheck, lint and 1911 engine tests green; the new release exe
was built but NOT yet driven in the real app (Brandon's installed Atlas was running and shares the WebView2 profile).

- **Builder loop** (`skills/builder-skills.ts`): describe → build → check (1.0.8) → **change → verify → undo**.
  `builder.change` (confirms) snapshots every readable text file to `.atlas-backup\change-<time>`, has the developer agent
  make only the asked change, runs `project.check` again, then reports what changed and whether it is *verified* (agent saw a
  build/test pass AND the check is clean — never the model's word). `builder.revert` restores the snapshot (never deletes
  files the change added). History (last 10) lives in the `builder.last` fact and shows in `builder.status`. Grammar rule
  `builderLoop` (order 85, just before `editProject`): "make the buttons bigger", "add a shop to the game" → change then
  `project.play`; "undo the last change to my game"; "rebuild it"; "preview the game". A bare "it" is NOT enough to claim a
  sentence ("make it louder" stays elsewhere): it needs a UI part (button, title, shop…) or a project noun (the game, my app).
  No model → the skill says so and lists what works alone (recolour, replace, play).
- **Noise** (`noise.ts`): a lone letter/digit, keyboard mash (rows both ways, 4+ keys), a repeated character, six
  consonants in a row, only punctuation, or several of those → "You just said “g” — what did you mean to type, or what do you
  need?". Thinking sounds ("hmm", "uh") get "I'm here. What do you need?". Real words, two-letter words, y/n/k, numbers,
  smileys and emoji are left alone. Applied only on the no-model / model-unreachable paths (provider invariance).
- **Voice**: offline `text.pronounce` ("how do you pronounce chicken") and "how do you spell …".
- Small: accuracy note under the chat box, Nova Legal + Discord links in About, Local Models wording not tied to Ollama.
- **Six read-only assist tools** (`skills/assist-skills.ts`, phrasings in `planner/assist-grammar.ts`, logic in pure modules beside
  it): `atlas.selfAudit` (how every tool is declared: ids, descriptions, param types/enums/defaults, risk, hidden-by),
  `workflow.dryRun` (plans a request through the normal planner and lists each step: runs / asks / changes something / cannot
  run here / unknown tool - runs nothing), `diagnostics.explainFailure` (28 known failure shapes, quotes the triggering line,
  says "I don't recognise that" instead of guessing), `git.changeImpact` (git status + JS/TS import graph: dependents, tests,
  untested changed code, package/lockfile/tsconfig/.env/CI changes), `config.diff` (JSON/.env/ini/TOML/simple YAML by key;
  secrets never printed), `knowledge.citeEvidence` (exact passages with file and line from a folder's text files; says so when
  nothing matches). Checked against existing tools first: `files.duplicates` (duplicate analysis), `uia.tree` (UI inspection),
  `engine.selfTest` (install health) and `routine.resume` (un-pause) already cover the neighbouring ideas, so those were NOT
  duplicated. Not built: `api.testEndpoint` (needs a new native HTTP request command with its own network guards - a separate
  decision) and checkpointed routine resume (part of "transactional workflows", a larger feature).
- **Known gaps:** a change can only be verified if the project has a build/test the agent can run (a plain HTML page gets
  the file check only, and says "not verified"); snapshot skips files over 256 KB and says so; the change itself was only
  tested with a stand-in agent — no run with a real local model (qwen3.5:9b, GPU-crash history).

## Deliberately not doing

- **An unfenced `exec`.** Rejected in ARCHITECTURE §6.1. The one general runner is `powershell.run` above: the person
  reads the whole script every time, nothing softens that, and a table of things it will not do sits next to the machine.
- **Cloud sync by default.** Local-first means the local case is the whole
  product, not the offline mode of a server product.
- **An agent that acts unprompted.** Atlas does what you ask. Proactivity in
  Phase 9 means *noticing*, not deciding.
  A watch (Phase 16) is not an exception: it was asked for, its steps were
  approved when it was made, and anything else it meets stops and asks.
- **Weather, by default.** See Phase 8 — the one exception to "no network
  calls," and only ever opt-in.
