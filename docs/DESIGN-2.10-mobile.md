# Design: Atlas Mobile and the small-model push — 2.10

Status: **plan for Brandon's review, written 2026-12-17.** No mobile code exists yet.
Decided with Brandon on 2026-12-17: the phone is a **web app (PWA) served by the PC's own Atlas**, reached over the
home network or a private tunnel the user owns. Nova operates no relay or cloud service. This replaces the relay idea in
ROADMAP.md ("Atlas Mobile"), which would have made a Nova-hosted server a dependency.

Principle: the local assistant is the complete product. A phone is another door to it, never a second brain.

## 1. Shape

```
phone browser (PWA) --HTTPS/WSS--> Atlas on the PC (Rust listener, opt-in) --> the running engine in the WebView
```

* The engine stays where it is (the WebView). The PC-side listener is a thin, authenticated bridge. It does not need the
  shared Rust host from DESIGN-2.10-shared-host.md, so this is far smaller than H0-H3.
* Off by default. A Settings switch turns it on. Nothing listens until then.
* The PC does the acting. The phone sends text or audio, receives the streamed reply, approval cards and status.

## 2. What the phone may do (first version)

| Allowed | Not in v1 |
|---|---|
| Send a message and read the streamed reply | Free-running unattended agents |
| Status of the current job, watches, "what are you doing" | Anything that bypasses an approval card |
| Approve or deny a card (the card says what and where) | Approving from a stale card |
| The emergency stop, at least as strong as F8 | Remote Full access (the elevated helper) |
| Dictate: the phone records and the PC's Whisper transcribes | File upload and browsing the PC's disk |

Every request runs through the same Allowed Folders, DENY list, content policy and taint rules as a typed one. A request
from the phone is marked as remote, and **anything that would show a card shows it on the phone and waits**. A timeout
denies.

## 3. Pairing and security (the part that must not be wrong)

1. Settings > Phone shows a QR code containing `https://<pc-address>:<port>/pair#<one-time secret>`. The secret is valid
   for 2 minutes and one use.
2. The phone generates a keypair and sends its public key. The PC stores the key, a name and the date. It keeps no
   shared password.
3. Every later request is signed by the phone's key and carries a nonce, so a copied request cannot be replayed.
4. Settings lists paired phones, with "Revoke" and "Revoke all". Revoking takes effect on the next request.
5. Transport is HTTPS only. A phone treats plain LAN HTTP as insecure, and the microphone and service worker need a
   secure context. The PC makes a certificate for its own name. The pairing QR carries the certificate fingerprint, and
   the PWA pins it. A tunnel the user owns (Tailscale `serve`, WireGuard) is the way in from outside the home.
6. The listener binds to the LAN interface only when asked, rate-limits failed pairing, and logs every remote request in
   a list the user can read. No port is opened on the router, and Atlas never does this itself.
7. The authz inventory gets one class for remote requests. A method with no class fails the test, as in the shared-host
   design.

Open risk to decide before S2: a certificate the phone has to trust. Pinning in the PWA works for fetch and WebSocket
only after the user accepts it once. Test on a real Android and a real iPhone before promising this.

## 4. Slices (each shippable, tested, local)

| Slice | Content | Done when |
|---|---|---|
| M0 | The web UI is usable at phone width: chat, cards, settings. No server | Chat and an approval card work at 360 px and 390 px in a browser with touch emulation |
| M1 | Rust listener + pairing + signed requests + revoke. No engine bridge. Tests for wrong key, replay, expired secret | A paired phone gets `status`, and an unpaired one gets nothing |
| M2 | The bridge: send a message, stream events, approve or deny a card, stop | A phone drives a real conversation end to end, and the stop works |
| M3 | PWA install, dictation upload, "Phone" settings page, request log | The installed PWA works on Android and iPhone over Wi-Fi and a tunnel |
| M4 | Notifications: Web Push needs a push service, so v1 uses an in-app badge when the PWA is open. Decide whether to go further | Decision recorded, nothing hosted by Nova |

M0 has no security surface and can start now.

## 5. The small model (about 10B) — where the gains are

Measured so far (qwen3.5:9b, local): dev + held-out 60/61 with thinking off; the independent set went 7/6/8, then
10/10/10 of 15 (docs/prototypes/eval-2026-12-13). Thinking on agent steps only costs about 2x the time and showed no gain
on tasks that are already near the ceiling. Levers still open, in priority order:

1. **Fix the three tasks that fail every run** (make-website, backup-project, other-account). Each is a general bug,
   not a prompt tweak.
2. **Harder, vaguer tasks** to test whether reasoning helps at all. The current sets can't show it.
3. **Model-first routing** for requests the phrase matcher doesn't catch, so a small model decides instead of a regex.
4. **Context budget on a phone-driven session.** The phone sends short, spoken-style requests. Add dictated-style
   tasks to a new eval set (no punctuation, filler, "uh", mis-heard names).
5. **Prompt cache and shelf size**: fewer tools in front of the model means better picks. This is the lever already
   measured in the 2.11 research.
6. The independent set is no longer clean. **Brandon writes a new frozen set** (docs/eval-independent/TASKS.md) before
   any claim that a number improved.

## 6. Release gate for 2.10 (on Brandon's word, step by step)

The 2.10 branch is not tagged or pushed. Before any release:

* Version bump: `tauri.conf.json` still says 2.0.5, and `Cargo.toml` and `package.json` must agree.
* A fresh independent-set measurement, and all three always-failing tasks fixed or listed in the notes.
* The known-failing Rust test `pc_health::...signed_and_a_disguised_file_is_flagged` fixed or explained.
* A release-notes file for 2.10, a check of the real app (scripts/e2e), and `pnpm release --dry-run`. The script refuses
  to run off `main`, so the merge to `main` comes first and needs Brandon's word.
* The mobile slices are **not** a release condition. 2.10 can ship without them.

## 7. App stores (noted by Brandon, 2026-12-17)

Atlas will be put on the app stores at some point. Nothing is decided or built. What this changes now:

* Keep the phone client **separable from the desktop UI** so it can later be wrapped as a store app (Capacitor or a
  Tauri mobile shell) without a rewrite. No desktop-only APIs inside shared components.
* A store app is where native push notifications and background voice become possible (M4 in section 4).
* Store review needs: a privacy policy and data-safety answers (the "nothing leaves your PC" story is the strength),
  account deletion if accounts exist, no remote code download that changes behaviour, and no hidden Full access.
* Both stores take a 15-30% cut of in-app purchases. Settle Nova pricing and the "account unlocks nothing that exists
  today" rule before choosing what to sell inside the app.
* Apple requires a Mac to build and sign iOS, plus a paid developer account. Google Play also needs a paid account.
