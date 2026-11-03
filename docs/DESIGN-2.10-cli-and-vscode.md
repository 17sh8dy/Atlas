# Design: Atlas CLI and the VS Code extension — 2.10

Status: **proposal for Brandon's review. No CLI or extension code exists.** Written 2026-11-02. The site now shows both as
"In development" (local edit in `D:\Dev\Atlas Website`, not deployed). Package names, `winget` ids and marketplace ids in
any mock-up are **illustrative and unverified**; nothing here claims a name is free.

## The architectural fact that decides the design

The engine (`packages/core`, `packages/engine`) is portable TypeScript. But everything privileged is **not**: file access,
processes, the key vault (Windows Credential Manager), Allowed Folders, the DENY list, the emergency stop key and the
authorization inventory are in **Rust**, behind the `Platform` port. `packages/platform` has exactly two adapters: `tauri`
(everything) and `web` (almost nothing).

Therefore a CLI cannot simply `import` the engine and re-implement `Platform` in Node. That would be a **second copy of the
security boundary**, and the first one to drift. Two honest options:

| Option | Shape | For | Against |
|---|---|---|---|
| **A. Local Atlas service** | The desktop app (or a small headless `atlas-host` binary built from the same Rust crate) exposes a local, authenticated IPC endpoint. CLI and extension are thin clients: session, prompts, cards. | One security boundary. Shares models, settings, Allowed Folders, key vault. Cards show in one place. | The CLI needs the host running; a headless host is new work. |
| **B. Standalone Node core** | Re-implement `Platform` in Node. | No dependency on the app. | Duplicates authz, key handling, F8; large audit surface; two diverging copies. |

**Recommendation: A, with the Rust side factored into a crate that both the Tauri app and a headless `atlas-host` link.**
"Each with its own session and process" is satisfied: the CLI/extension start their own host process if none is running, and
every client has its own conversation state and cancel scope. The desktop window does not need to be open.

## Atlas CLI

- Commands: `atlas` (interactive chat), `atlas ask "..."` (one shot), `atlas --json` / `--output json` (stable schema for
  scripts), `atlas config`, `atlas models`, `atlas resume` (uses Phase 3 run state), `atlas mode <doIt|doItPlus|planFirst|confirmActions>`.
- **Mode and approvals are the same four modes.** Cards become terminal prompts (`[y/N]`, with the same text). Non-interactive
  use (`--json`, no TTY, CI) defaults to **deny** for anything that would show a card; a `--yes` flag must not exist for the
  dangerous set. This is the 2.0.2 lesson (no auto-approve in drivers) applied to scripting.
- **Project awareness** only for the current directory, only after the person allows that folder (existing Allowed Folders
  mechanism), never by walking up to find a repo silently.
- **Shared configuration:** read the same approved models and settings the desktop app stores; secrets stay in Credential
  Manager and are never printed or put in `--json` output.
- F8-equivalent: Ctrl+C cancels the current run through the same halt path; the global emergency stop still works.
- **Distribution:** a signed installer/zip first (same updater signature chain); `winget` only after the name is checked and
  the manifest reviewed by Brandon. No package manager publishing without his explicit approval.

## VS Code extension

- Thin client of the same host (Option A) over local IPC; it contains **no engine and no secrets**.
- Features, in order: chat panel with the editor context the user chooses to share (selection / open file, never the whole
  workspace by default); "Explain this", "Fix this" that produce a **diff the user applies** (Plan First semantics); a
  tasks view showing Phase 3 plans and resumable runs.
- Edits go through VS Code's workspace-edit API with a visible diff, not by Atlas writing files behind the editor. Terminal
  commands the model proposes appear as a card first (same read-only allowlist as Do It +; everything else asks).
- Workspace Trust: disabled in untrusted workspaces. Prompt-injection stance unchanged: file contents are fenced as
  untrusted data, as in the agent loop.
- Marketplace publishing is a separate approval; local `.vsix` for testing first.

## Shared core and the site

Both clients speak one protocol (versioned JSON over a local named pipe, per-user ACL, a per-session token) that mirrors the
engine's existing events: `say`, `confirm`, `clarify`, `activity`, `result`, `halt`. The existing `authz_inventory` test must
cover the new endpoint ("no new door" principle): the IPC server is a door and is inventoried.

Site (local only): the Download section now offers three options: Atlas Desktop (available), Atlas CLI and Atlas for VS Code
(each labelled "In development - Atlas 2.10", with "Not released yet"). It must be changed to "Available" only when a release
exists; the wording avoids promising a package name.

## Phasing

0. This design reviewed. 1. Extract the Rust host crate + IPC + `authz_inventory` coverage (the real work; security review).
2. CLI MVP (`ask`, interactive, `--json`, deny-by-default non-interactive). 3. VS Code MVP (chat + explain + diff-apply).
4. Distribution, signing, docs, site flip to "Available" (needs Brandon's go).

## Decisions needed

1. Option A (shared host, one security boundary) as recommended?
2. Is "no auto-approve for anything that would show a card in non-interactive mode" acceptable for the CLI?
3. Priority between the CLI and the extension for the first release after the speech-engine work?
