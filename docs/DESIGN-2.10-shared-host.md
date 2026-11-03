# Design addendum: the shared Rust host (step 1 of CLI / VS Code) — 2.10

Status: **plan for Brandon's review, written 2026-11-02 after approval of "one shared Rust host".** No host code exists yet.
This addendum documents the scope BEFORE building, as instructed: the first step is larger than it sounds.

## What "the host" has to be

Today the privileged side of Atlas is 309 `#[tauri::command]` functions in 66 files (about 36,000 lines of Rust), each
registered in `lib.rs` and classified in `authz_inventory.rs`:

| Class | Count | Class | Count |
|---|---|---|---|
| Read | 105 | InputSynthesis | 14 |
| ProcessOrSystem | 69 | SensitiveRead | 13 |
| FileChange | 28 | TrustChange | 12 |
| NetworkEgress | 14 | Setting | 11 |
| Updater | 8 | Secret | 6 |
| HaltPlumbing | 4 | OwnWindow | 3 |

The TypeScript engine runs in the WebView and reaches those commands through the `tauri` Platform adapter
(`packages/platform/src/tauri.ts`, 609 lines). A CLI cannot run in a WebView. So "a shared host" means two things:

1. **The engine runs somewhere other than the WebView** (a Node process) and
2. **it reaches the same privileged code through a local IPC door** instead of Tauri's `invoke`.

Both are needed; neither exists. The decision (one security boundary, no Node re-implementation of `Platform`) stands.

## The obstacle, stated plainly

Most of the 309 commands take `tauri::AppHandle` and/or `tauri::State<..>` (resource dir, managed state, window handles,
global shortcuts). They cannot be called from a process that has no Tauri runtime. The refactor is therefore not "add a server":

* **H0 (prerequisite): a host-neutral core.** Introduce a small `HostEnv` (paths for app data and resources, the managed
  stores, the halt state, an event emitter) that `AppHandle` implements, and move command bodies to take `&HostEnv`.
  Tauri commands become one-line wrappers. Done command by command; `authz_inventory` keeps working throughout because the
  wrappers keep their names. This is mechanical, large, and the real cost.
* **H1: `atlas-host` binary.** A headless executable that builds a `HostEnv` without a window and serves the core.
* **H2: the door.** A local named pipe (per-user ACL, no network listener), versioned JSON-RPC, a per-session token the
  client must present, and one inventory entry per exposed method. **The IPC door gets the same `Class` as the command it
  wraps and the same authorization path**; `authz_inventory` is extended to cover it, so a method with no class fails the test.
* **H3: the `ipc` Platform adapter** in TypeScript, used by the CLI (Node) and the extension. Same `Platform` interface, so
  the engine and every skill run unchanged.

## What is NOT allowed to differ between the app and a headless client

Allowed Folders, the DENY list, content policy, the dangerous set, delete-grounding, taint, F8 (the global stop key works
only with a desktop session; a headless host also honours a `halt` method and Ctrl+C), the key vault (secrets never cross the
pipe in either direction except as "present / absent"), and the rule that **a headless client with no TTY denies anything that
would show a card** (no `--yes` for the dangerous set).

## Proposed slicing (each slice shippable, tested, local)

| Slice | Content | Done when |
|---|---|---|
| S0 | Protocol spec + token/handshake + pipe ACL prototype with tests; **no** privileged method | handshake works, wrong token and wrong user are refused, tests green |
| S1 | `HostEnv` + move the **Read** class (105) behind it | Tauri app unchanged, `cargo test` and `authz_inventory` green, 105 methods callable headless |
| S2 | `SensitiveRead`, `Setting`, `HaltPlumbing`; the engine in Node with the `ipc` adapter; `atlas ask` read-only | `atlas ask "what is in <allowed folder>"` works with no window |
| S3 | `FileChange`, `ProcessOrSystem`, cards as terminal prompts, Phase 3 resume | write path works only through cards; non-interactive denies |
| S4 | the remaining classes that make sense headless; InputSynthesis and OwnWindow stay desktop-only | documented per class |

The CLI (step 2) can start at S2. The extension (step 3) needs S3. **Estimated effort: S0-S1 are the bulk of the risk.**

## Risks

* Command bodies that capture Tauri state in ways `HostEnv` does not cover (windows, tray, global shortcuts) stay
  desktop-only; the headless host reports them as unavailable rather than faking them.
* Two processes touching the same stores (the desktop app and a headless host at once): the host must take a single-writer
  lock on the data directory, or one of them must proxy to the other. Decide at S1; default: if the desktop app is running,
  the CLI connects to **it** (same process, same cards) instead of starting a second host.
* Cost: this refactor touches code the whole app depends on. It should land on its own branch with the full `cargo test`
  (575 tests) and the web/engine suites green at every slice.

## Decision requested

Approve S0 (protocol and security prototype, no privileged methods) as the next concrete step, with S1 on its own branch.
