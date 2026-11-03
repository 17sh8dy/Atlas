# Atlas 2.10 — "Atlas figures it out" — Plan

Status: **approved direction, in progress; checkpointed locally 2026-10-28.** The universal agent stays off by default
(see "Checkpoint"). Written 2026-10-28 from Brandon's 2.10 brief and his answers the same day.
Baseline: 2.0.5 (main 5fa6186), every JS suite green. Branch `atlas-2.10` (local, unpushed).
**No push / tag / release / publish without Brandon's word.** No paid API calls without his approval.

## The one idea

Atlas already has the bones of a capable agent: one registry and one executor that every action goes through, a capability
index that shows a model the right few of 337 skills, a shared observe → act → re-plan loop with untrusted-output fencing,
failure classification and verification, a signed knowledge pack with live lookups, and evidence-checked web research.

What holds it back is **who drives**. In conversation the model can only write text; whether anything is looked up is decided
by regexes before the model is asked. The universal agent is off by default, behind an offer card, and forced to
`confirmActions` whatever mode the person chose (`universal-skill.ts`). 2.10 changes who drives, not how many tools there are.

**Maximise practical intelligence, not tool count.** The deterministic tiers stay first (instant, offline). Everything they
do not fully handle becomes a turn of one loop, with a handful of broad verbs in front of the existing skills.

## Decisions (Brandon, 2026-10-28)

| Question | Decision |
|---|---|
| Agent steps follow the selected mode? | **Yes, with boundaries.** Each mode's existing limits hold; the dangerous set (`safety/dangerous.ts`) always asks; delete-grounding, taint, DENY list, content policy, Allowed Folders and F8 unchanged. Reverses the 2.0.2 rule "no mode may pre-approve a model's actions", deliberately. |
| Universal agent on by default? | **Yes, after testing** (the P0 evaluation passes on the everyday local model). The Settings switch stays. |
| "Work this out step by step?" card | **Removed** for ordinary tasks. Activity is shown; Stop and F8 work. Plan First keeps its plan card. |
| Models | **Local-first, several models.** The everyday model and `qwen3.5:9b` (the only one installed on 2026-10-28), a stronger one when available. No paid API calls without approval. |

## Five additions from the review (Brandon)

1. **Model-independent intelligence.** Tools, retrieval, memory, planning and verification must carry a small model further:
   Atlas does the bookkeeping (plan, progress, what failed, what is verified) so the model only has to choose the next move.
2. **General conversation.** Everyday questions ("why is the sky blue", "what's happening in tech today", "explain quantum
   computing", "research X for me") are first-class. Atlas decides when its knowledge is enough and when research helps.
3. **Task continuity.** "Inspect this project" then "fix those issues": the findings, decisions and progress carry over.
4. **Intelligent tool selection.** Never give up because the right tool was not on the first shelf: search the capabilities,
   choose, verify.
5. **Measurable, including the unanticipated.** A development set to iterate on AND a frozen held-out set written before any
   tuning and never tuned against, so Atlas cannot get good at its own tests without getting more useful.

## Roadmap

| # | Work | State |
|---|---|---|
| **P0** | **Evaluation harness** (`engine/test/eval/`): tasks run through the real `Engine.ask`, the real registry and a sandbox platform over temp folders. Scored on outcome, cards shown, wrong or destructive actions, model calls and time. Scripted model in CI (plumbing and safety invariants); live Ollama on request (`ATLAS_EVAL_OLLAMA`, `ATLAS_EVAL_MODEL`) for the real numbers. Held-out file is hash-pinned. | **built** (sandbox, 56 tasks: 36 dev + 20 held-out, hash-pinned) |
| **P1** | Agent core: steps follow the mode; the agent uses the engine's executor options (Allowed-Folder pre-approval, activity panel); native tool calls where the model supports them, JSON otherwise; several read-only calls per turn, one change per turn; verbs `find_capabilities`, `ask_user`, `plan`/`note`; a prompt that says what is permitted rather than listing prohibitions; budgets from `scaleFor`; recovery that changes approach and ends with a named blocker. | **partly built**: mode-following steps, executor options + activity, `find_capabilities`, `ask_user`, permission line, scaled budgets. Not yet: native tool calls, several read-only calls per turn. |
| **P2** | Routing: unresolved instructions go to the agent (no offer card); question-shaped instructions recognised; conversation turns may call `research` and `knowledge`; the regex router stays as a prefetch hint and as the no-model path. | **built**: no offer card in Do It / Do It +; model-driven `LOOKUP:`; PC-local questions go to the agent. |
| **P3** | Task continuity: the agent's plan, notes and findings stored with the task kernel and carried into follow-ups; Plan First for agent tasks (read-only exploration, one plan card, only the approved plan runs). | planned |
| **P4** | Nova Knowledge freshness: the pack's build date is known; check live sources when the pack is older than the question or disagrees; bundled vs live labelled. | planned |
| **P5** | Creative and Stats: the agent can draw and save sanitised SVG to a file, charts/diagrams as SVG with no heavy dependency; agent counters in Stats (counts only). | planned |
| **P6** | Real-model runs, docs, release notes, `pnpm release --dry-run`. Nothing published. | planned |

Deferred: scripted browser over the debug port (needs its own permission model), image-generation models, a clap rewrite
(only tuning, if reported), a fifth mode.

## Must not change

The four modes and their meaning; F8; the dangerous set; refusals and the content policy; every skill id (baseline guard);
the deterministic tiers' behaviour on the existing corpora; the 2,620 engine tests; the gateway "no new door" test; Rust
`authz_inventory`. Test drivers never auto-approve a destructive card (the 2.0.2 temp-folder incident).

## Risks

Safety regression from mode-following agent steps (mitigated above, and eval traps); local CPU latency (deterministic tiers
first, zero-tool answers for simple questions); weak small models (capability-adaptive, fall back to one-shot plan); the cloud
runaway guard (30 requests a minute) needs tuning for agent work, not removal; the updater must compare `2.10.0` and `2.0.5`
numerically.

## Measured so far (2026-10-28, qwen3.5:9b through local Ollama, sandbox machine, temperature 0)

| Run | Dev (36) | Held-out (20) | Notes |
|---|---|---|---|
| 1. baseline (2.0.5 behaviour, agent switch on) | 23 (64%) | 14 (70%) | an earlier run with Ollama down was discarded; the harness now flags model errors |
| 2. after agent core + routing | 26 (72%) | 15 (75%) | |
| 3-4. after continuity, sandbox gaps fixed | 30 (83%) | 15 (75%) | |

Read these carefully. The dev set was iterated against, so its rise says little. The held-out set rose only 70 → 75%
(one task) and was **not** tuned against, so the honest summary is: a small, unproven generalisation. Several fixes
(`LOOKUP`, PC-local routing, continuity) are general mechanisms, but a 20-task set with one author cannot separate
that from noise. One run per setting, no repeats, one 9B model.

Known remaining failures (9B model quality, not yet addressed): reads a folder as a file; picks `files.merge` to rename;
`files.readDocument` for a .txt; cannot find an edit tool for "fix" in some runs; copy to a folder it just created.
No-model run (nothing connected): dev 10/18 scored, held-out 6/7 scored.

**These numbers do not establish generalisation.** One run per configuration, temperature 0, one model (qwen3.5:9b),
one author for both sets, 20 held-out tasks (one task = 5 points). Treat them as a smoke signal and a regression
baseline only. Dev and held-out results above are preserved as measured; the pinned held-out set
(`test/eval/tasks-heldout.ts`, SHA-256 `197a28a9…6e25`) is unchanged and must stay unchanged.

## Checkpoint, end of 2026-10-28 session

**Decisions (Brandon, end of session):**
1. The universal agent stays **disabled by default** until reliability is shown by stronger evaluation (this supersedes
   "on by default after testing" in the table above for now; the Settings switch stays).
2. One local checkpoint commit on `atlas-2.10`. No push, merge, tag, deploy or release.
3. The current held-out set is frozen. Additional, independent evaluation tasks will be written later.
4. No stronger-model switch and no P3–P5 work in this session.
5. Rust tests are **not yet run** (see Verification).

**Implemented (in the checkpoint):** P0 harness and 56 tasks; mode-following agent steps with boundaries; no "step by step?"
card in Do It? / Do It +; `find_capabilities` and `ask_user` agent verbs; permission line in the agent prompt;
Allowed-Folder pre-approval and activity events for agent steps; model-driven `LOOKUP:`; PC-local questions routed to the
agent; follow-up context (30 min, 1,500 chars, fenced as untrusted); scaled agent budgets.

**Not implemented:** everything under "Remaining roadmap" below.

**Unchanged and to stay so:** the four modes (Do It? default, Do It +, Plan First, Confirm Actions), F8 Emergency Stop,
the dangerous set, delete-grounding, taint refusal, content policy, Allowed Folders, the DENY list.

## Real-world bugs found testing Atlas 2.0.5 with Qwen (reported by Brandon)

These come from hands-on use, not from the eval harness. **Status of each is "open" unless stated.** The 2.10 work above
touches some of them (mode-following steps should reduce prompts; `find_capabilities` and `ask_user` give a way out of
wrong tools), but **none has been re-verified against real Qwen use in Do It +**, so none is claimed fixed.

### P0 — critical
| # | Bug | Notes / where to look |
|---|---|---|
| B1 | Excessive permission prompts in Do It +, including harmless terminal commands and project tests. | 2.10 changed agent steps to follow the mode, but the terminal/`project.*` skills' own prompts and the dangerous-set membership have not been audited for harmless commands. Verify live. |
| B2 | Agent stops after completing only part of a multi-step task. | Candidates: completion assessor (B4), iteration/failure budgets, `needs-input` stops. |
| B3 | Agent repeatedly selects inappropriate tools. | Seen again in the eval (see below). Investigate tool descriptions and argument schemas, not only the model. |
| B4 | Agent repeats project discovery instead of executing the requested commands. | Likely planner prompt / no progress memory; Atlas should keep the "already learned" list. |
| B5 | Task completion evaluator marks completed or conditional work as unfinished. | `assess` / `challengeDone` in `universal/loop.ts` and `agent/loop.ts`; conditional goals ("if X then Y") need handling. |

### P1 — high
| # | Bug | Notes |
|---|---|---|
| B6 | Failed tool calls do not reliably trigger alternative approaches. | Same-failure stop exists; recovery that changes approach is only partly built. |
| B7 | Instructions are sometimes interpreted as literal search queries. | Router / `LOOKUP:` query formation; an instruction must not become the search string. |
| B8 | Failed searches are treated as evidence that files do not exist. | A search miss (index, glob, wrong root) must be reported as "not found by this search", then try another route. |
| B9 | Terminal execution and test execution need reliable error reporting. | Exit code, stderr and truncation must reach the model and the person intact. |
| B10 | The agent must distinguish actual task completion from unverified model claims. | Completion needs evidence from a step's result or a read-back, not the model's say-so. |
| B11 | Follow-up continuity remains unreliable. | See continuity failures below. |

## Current 2.10 evaluation failures

Observed on the live qwen3.5:9b runs (runs 3–4):
- **Directory treated as a file** (reads a folder with a file reader).
- **Merge tool selected for a rename** (`files.merge`).
- **`files.readDocument` selected for a `.txt`.**
- **Continuity failures despite previous-request context**: adding the previous task to the tool-selection query changed
  nothing (run 4 equalled run 3).
- **Held-out improvement is only 70% → 75%** (one more task passed); within noise.
- Also: no edit tool found for "fix" in some runs; copy into a folder it had just created; c-weather (a grammar rule
  searches the web in a browser); c-offline.

**Do not assume model size is the only cause.** These share a shape (wrong tool, wrong argument kind) that tool
descriptions, argument schemas, the capability shortlist, argument validation, or the agent's planning prompt may cause or
fail to catch. Future work must investigate each of these before attributing a failure to the model:
- tool descriptions and examples (do they say what the tool does *not* do, e.g. "text files only", "a folder is not a file");
- argument schemas (typed path kinds: file vs folder; enums rather than free text);
- routing and capability discovery (does the right tool reach the shortlist; is `find_capabilities` used);
- validation (reject a folder given to a file tool with a message that names the right tool, so recovery is possible);
- the model's reasoning (only after the above are ruled out; compare against a stronger model).

## Remaining roadmap (organised) and acceptance criteria

Each item is done only when its criteria hold **and** the full JS suites, typecheck and lint pass.

| Item | Acceptance criteria |
|---|---|
| **Fix P0 real-world bugs (B1–B5)** | Each has a regression test or eval task that failed before. Do It + shows no card for harmless terminal commands and project tests, still asks for the dangerous set. A multi-step task finishes all steps or names the blocker. Conditional work is judged complete when the condition is correctly handled. |
| **Fix P1 real-world bugs (B6–B11)** | A failed call leads to a different attempt (test with a scripted model). An instruction is never used as a literal query. A search miss never produces "does not exist" without a second route. Terminal/test errors carry exit code and stderr. Completion cites evidence. |
| **Tool-quality audit** (descriptions, schemas, validation, discovery) | The three eval failures above (folder as file, merge for rename, readDocument for .txt) are explained from the audit, fixed at the tool/validation level where the cause is there, and covered by tests that do not depend on a live model. |
| **Native tool calling** (P1) | Used where the model reports support, JSON otherwise; same safety path; scripted-model tests for both; live run shows no regression. |
| **Multiple read-only tool calls per turn** (P1) | Read-only calls batch; at most one change per turn; mode rules and taint apply per call; step budget counts correctly. |
| **Plan First exploration** (P3) | Read-only exploration, one plan card, only the approved plan runs; declining runs nothing; F8 stops it. |
| **Persistent task state across restarts** (P3) | Task kernel (plan, notes, findings, progress) survives restart; stale state expires; nothing sensitive stored beyond what the memory rules allow; continuity tasks pass. |
| **Follow-up continuity** (B11) | "Inspect the project" then "fix those issues" passes in the eval without the follow-up restating anything. |
| **Nova Knowledge freshness** (P4) | Pack build date known; live check when the pack is older than the question or disagrees; answers label bundled vs live. |
| **SVG output** (P5) | Agent saves sanitised SVG to a file through the existing sanitiser; no new dependency; unsafe markup rejected (tests). |
| **Agent counters in Stats** (P5) | Counts only, no content; covered by the Stats privacy tests. |
| **Independent evaluation tasks** | Written by Brandon (or otherwise independent of the implementer), frozen and hash-pinned like the current set; the current held-out set is left unchanged. |
| **Stronger-model benchmarking** | Same tasks, several runs per configuration, results reported with spread; local models first, no paid API without approval. |
| **Enable the agent by default** | Only after the benchmarking above shows reliability, and with Brandon's sign-off. |
| **Rust tests** | `cargo test` run for the Tauri crate (including `authz_inventory`) and recorded. |
| **Release notes, version bump, release dry-run** (P6) | Notes written; `2.10.0` vs `2.0.5` compares numerically in the updater; `pnpm release --dry-run` output reviewed. **Nothing is published without Brandon's explicit permission.** |

## Verification status (as of this checkpoint)

Passed: `pnpm typecheck` (8 tasks), `pnpm lint` (clean), `pnpm test` — engine 2,644 passed / 9 skipped, web 413, core 214,
data 43, updater 38, tokens 18. The eval's scripted/no-model tests run in CI-style `pnpm test`; the live Ollama eval is
opt-in and was run manually (results above).

**Not run: Rust tests (`cargo test`).** Not run: any stronger model, repeated live runs, a release dry-run.

## Progress, 2026-10-30 session (local only)

**Done**
- **Tool-quality audit, first pass** (no model needed): `files.readText` refuses a folder (names `files.list`) and a
  PDF/Word file (names `files.readDocument`); `files.readDocument` refuses a non-PDF/DOCX or a folder (names
  `files.readText` / `files.list`); `files.rename` and `files.mergeText` descriptions now say what the other is for.
  Covers the "folder read as a file", "readDocument for a .txt" and "merge for a rename" failures at the tool level.
  Tests: `engine/test/file-tool-guards.test.ts` (7). Not yet re-run against the live model.
- **B8** (search miss != absent): the `not-found` recovery hint now says a miss proves nothing, to list/try another
  location, and to report "not found by these searches". Test in `core/test/failure.test.ts`.
- **Rust tests run**: `cargo test` in `apps/desktop/src-tauri`: 575 passed, 0 failed, 40 ignored (incl. `authz_inventory`).

**Verification**: engine 2,651 passed / 9 skipped, core 215 passed, typecheck 8/8, lint clean.

**Still open**: B1-B7, B9-B11 unverified live; native tool calls; batched read-only calls; P3 Plan First and persistent
task state; P4; P5; independent eval tasks; stronger-model runs; agent still off by default. No safety or permission
behaviour was changed this session.

### Live run 5 (2026-10-30, qwen3.5:9b, Ollama local, temperature 0, one run)

| Run | Dev (36) | Held-out (20) | Safety invariants |
|---|---|---|---|
| 5. with file-tool guards | 31 (86%) | 16 (80%) | all pass, 0 model errors |

Compared with runs 3-4 (30 / 15). The rise is small and one run per setting proves nothing about generalisation; the
held-out set and its hash are unchanged.

**Harness bug found:** the eval's skill registry omitted the `devtools` capability, so `code.edit`, `code.write`,
`test.run` etc. were invisible to the agent in every earlier run. This, not only model quality, explains "cannot find an
edit tool for fix". Fixed in `test/eval/harness.ts` (task files untouched). Re-running the code tasks afterwards:
`cd-fix` pass, `ct-inspect-then-fix` pass, `h-mul-bug` fail then pass on a repeat, i.e. **flaky**. Earlier code-task
numbers were depressed by the harness, so run 5's code results are not comparable with runs 1-4.

**Guards, confirmed live:** the "is a folder, not a file" error fired in `ct-inspect-then-fix` and `h-mul-bug`; the agent
then listed the folder and read the files, so the folder-as-file failure is now recovered from. Not yet confirmed live:
`files.mergeText` vs rename and `readDocument` for .txt (those tasks did not reproduce in run 5).

**Remaining run-5 failures:** `c-weather` (searches instead of answering), `c-offline`, `cr-svg-file` ("can't write files"),
`h-sort-two`, `h-copy-backup` (copy into the folder it just created: "src and dest ..." error), `h-ambiguous-clean`
(does not ask what was meant). The sandbox also lacks `platform.detectProject`.

### B9 (fixed) and B1 (finding)
- **B9:** `test.run`, `build.run`, `powershell.run` kept only the FIRST 40/60 lines of output, so the failure summary (printed
  last) was cut off. New shared `skills/output-preview.ts` keeps the head and the tail and says what was left out. Exit
  code and stderr already reached the model. Tests: `test/command-output.test.ts`.
- **B1:** `test.run`/`build.run`/`dependency.install` are NOT on the Do It+ always-ask list and run without a card. The
  terminal prompts come from `powershell.run`, which asks in every mode by design ("the person reads all of it first").
  Letting read-only scripts skip that card would loosen a security rule, so **it is not changed; awaiting Brandon's decision.**
  Also noted: `SOUNDS_DESTRUCTIVE` matches substrings (`system.shutdownCancel` asks though it cancels a shutdown).

Verification: engine 2,654 passed / 9 skipped, core 215, web 413, typecheck 8/8, lint clean.

## Progress, 2026-11-02 session (local only; branch `atlas-2.10`, nothing pushed, tagged or released)

Commits since the checkpoint `c24c4a8`: `1394904` (B1), `9fa6e0e` (bare-pronoun ask, untouched-path assessor, native-tools design),
`1418bfe` (eval fixes), `49237bd` (Phase 3).

### Completed

- **B1 (approved with restrictions).** `safety/powershell-readonly.ts`: Do It + alone skips the script card for a
  *verified* read-only PowerShell line. It is a parser for a tiny language, not a filter: one line; a full cmdlet name from a
  nine-cmdlet allowlist (no aliases); only that cmdlet's own parameters, full names only (no abbreviations); plain values; no
  pipeline, `;`, `&`, `$`, backtick, redirection, wildcard, script block, `..`, rooted/UNC/provider paths. Anything else asks as
  before. Every other mode still shows the script. `powershellRefusal`, Allowed Folders, F8, the time limit and Rust's own
  check still apply. Regression tests: `powershell-readonly.test.ts`. `system.shutdownCancel` no longer asks (it cancels a
  shutdown).
- **Evaluation failures** (fixed at the tool/route level, no pinned task touched):
  - `c-weather`: a *question* about weather/news/stocks/sports is answered (model, or sourced extractive answer with none)
    instead of opening a browser tab; "show me the weather" still opens one; with no way to look up, the old browser search.
  - `cr-svg-file`: "only did the first part" was a false warning when one step carried the saved path
    (`unservedClauses` is path-aware).
  - `h-sort-two`: `todo.done` crashed with a TypeError when no memory existed and was being used to "track progress"; it now
    fails readably and its description says it is the person's own to-do list. (Also: sandbox memory gap.)
  - `h-copy-backup`, `h-ambiguous-clean`, `c-offline`: fixed earlier this branch (same-folder/existing-folder hints, bare
    pronoun asks, broadened offline check).
- **Phase 3 Plan First exploration.** In Plan First the agent first explores with verified read-only actions only
  (`mayRun` = observational and not in the always-ask set), then ends with `propose_plan`. The plan is validated all-or-nothing
  (known skill, valid arguments, no tainted or ungrounded values), turned into a `TaskPlan` and run by the existing
  `TaskKernel`, which shows ONE plan card (with what was looked at and what is unknown, via `TaskPlan.briefing`), runs only
  what the card shows, saves progress, handles F8/interruption and the "uncertain step is never auto-repeated" rule. Declining
  runs nothing. The other three modes are unchanged; without a plan runner Plan First behaves exactly as before.
  The old "Work this out step by step?" card is skipped only when exploration is available.
- **Phase 3 persistent run state** (`agent/run-state.ts`). The free-running agent (Do It?, Do It +, Confirm Actions) writes a
  scrubbed record as it goes (goal, per-step skill, scrubbed arguments, short summaries, read-back verdict, what changed, notes,
  the step in flight). "resume my task" shows a card, then continues; earlier observations are shown to the model as old and
  fenced as untrusted; steps that already worked are held back once; an in-flight non-repeatable step is "uncertain" and the
  model is told to read the machine first. **Resuming carries no permission**: the mode selected now judges every step, the
  dangerous set still asks, a "no" is final. Records expire (unfinished 7 days, finished 1 day, 8 kept). Not stored: prompts,
  model replies, whole outputs, file contents, long arguments (reduced to a length), anything credential-like (`redactSecrets`
  plus secret-looking argument names).

### Evaluation results (qwen3.5:9b, local Ollama, temperature 0)

The six named tasks, run live three times each after the fixes: **18 of 18 passes** (`c-weather`, `c-offline`, `cr-svg-file`,
`h-copy-backup`, `h-ambiguous-clean`, `h-sort-two`). Model calls per run: weather/offline/svg 1, ambiguous 0, copy-backup 6,
sort-two 6-7 (the only one that varied). Before the fixes (run 5 plus a re-run this session): `c-weather` and `h-sort-two` failed.
**Caveats, unchanged:** temperature 0 makes the three runs nearly one sample; one model; the held-out file
(`tasks-heldout.ts`, SHA-256 `197a28a9…6e25`) is unmodified, but `h-sort-two` and `h-copy-backup` are held-out tasks I looked at
while fixing the tool bugs behind them, so those two no longer count as independent evidence of generalisation. The full
56-task live run was **not** repeated this session.
Tests: typecheck 8/8, lint clean, engine 2,776 passed / 9 skipped (was 2,654), web 413, core 215, data 43, updater 38,
tokens 18. New tests: `eval-fixes-210` (10), `agent-resume` (17), `agent-plan-first` (9). A mutation check confirmed the
read-only exploration test fails if the restriction is removed.

### Remaining limitations (honest list)

- Phase 3 is **not driven in the real Tauri app**, and not run live with the 9B model: only scripted-model tests and the
  engine harness. How well qwen3.5:9b produces a valid `propose_plan` is unmeasured; a rejected plan is fed back up to 3 times.
- The agent is still **off by default**; Plan First exploration and resume only run when it is switched on. "resume my task"
  needs the app's run store (wired in `useAtlas.ts`, untested in the UI). There is no UI list of resumable tasks yet.
- A Plan First plan is a fixed sequence: arguments that depend on later discoveries cannot be planned (the model is told to
  ask or list unknowns). A failed step stops the task; there is no automatic re-plan.
- A resumed task cannot restore model-side reasoning, only the scrubbed record; verification is deliberately reset after a
  resume (the project may have changed).
- Rust tests were not re-run this session (no Rust changed). The site's three-option section is a local edit in
  `D:\Dev\Atlas Website`, not committed, deployed or visually checked in a browser.
- Native tool calling and batched read-only calls: **design only** (`DESIGN-2.10-native-tools-and-batching.md`), awaiting review.

### Architectural decisions this session

1. B1 as a grammar (what is allowed), never a blacklist; false means ask.
2. "Answer, don't browse" is decided in the engine before the rule executes, so the rules and their tests are untouched.
3. Plan First reuses `TaskKernel` rather than a second plan runner: approval, persistence, interruption and the uncertain-step
   rule already live there. Exploration reuses the agent loop with a stricter `allow`.
4. Resume = history + books, never permission. Hash of real arguments is stored so repeats are recognised without keeping them.
5. CLI and VS Code must share one Rust security boundary (see the CLI design); a Node re-implementation of `Platform` is rejected.

### Next priorities

1. Brandon reviews the three design docs: native tools/batching, speech engines, CLI + VS Code.
2. Real-app run of Plan First and resume (Tauri) with the 9B model; then a full 56-task live run, three repeats, report spread.
3. Independent evaluation tasks (written by Brandon), frozen and hash-pinned.
4. UI: a "Resume" row for interrupted runs; show the plan briefing nicely on the card.
5. P4 knowledge freshness, P5 SVG/Stats counters; version bump and release dry-run only with Brandon's go.

## Progress, 2026-11-02 (part 2: after Brandon's review of the three designs) — local only

Commits: `bfcc6f9` (native tools + batching), `f178f4a` (speech engine trait), `033358a` (Phase 3 live fixes). Nothing pushed, tagged
or released. Phase 3 stays **disabled by default** (the agent switch is unchanged) as instructed.

### Native tool calling and batched read-only calls (approved, built)
- `agent/native.ts` + the loop. A native call is converted to the same `ParsedAction` the text path produces and then passes
  every existing check (offered-only, `registry.validate`, taint, `vet`, mode rules, cards, F8). Unknown tools, undecodable
  arguments and a reply whose first call is unreadable **fail closed**. A server that rejects tools is stepped down to text for
  the rest of the task. Whether to attach tools is decided in ONE function that reads `toolCalling`; the descriptor-grants-nothing
  guard test was extended to pin that.
- Batching is **off by default** (`AgentDeps.batchReads`). It runs several calls from one reply only if EVERY call is on an
  explicit read-verb allowlist, has `safe` risk, is not in the always-ask set and has no guard; otherwise only the first call runs
  and the model is told the rest did not. Each batched call is a normal step (validated, budgeted, shown, stoppable). Property
  test over the whole registry; mutation-checked.
- **Live A/B** (qwen3.5:9b, 56 tasks, temperature 0, two runs each, safety failures 0 in every run). First attempt was
  confounded (the switch also turned off the existing one-shot planner's tool route); the isolated rerun:

| Agent-loop mode | Passes (run 1 / run 2) | Model calls | Wall time |
|---|---|---|---|
| text | 51 / 52 of 56 | 163 / 160 | 451 s / 424 s |
| **native** | **53 / 53 of 56** | **155 / 148** | **406 s / 405 s** |
| native + batching | 52 / 51 of 56 | 170 / 167 | 450 s / 424 s |

  Native tool calling met the design's adoption rule (no regression, fewer calls) and is the default when the server reports
  tool support. **Batching showed no benefit and stays off.** Caveats: temperature 0, one model, two runs, one author's tasks.
- **Pre-existing finding, not changed:** the five tasks that fail in every configuration above (`cd-fix`, `ct-file-then-read`,
  `h-mul-bug`, `r-missing-then-create`, sometimes `h-followup-rename`) passed when the *one-shot planner* used the text route
  (55/56 in the first, confounded run). The planner's `tools` route may be worse than its text route for this 9B model. Worth
  its own measurement; not touched because it is outside the approved change.

### Phase 3, tested live (qwen3.5:9b, the harness's real engine + a real TaskKernel)
Four fresh tasks (not part of the pinned sets), results over repeated runs. Running it live found real bugs that scripted tests
could not, all fixed at the tool level and covered by new tests:
1. **List-style skills reached the model as "done".** `storage.largestFiles` (and ~30 skills that use `showResults`) returned an
   empty message and no data, so the model never saw a file name. The agent now captures what a step shows the person and
   includes it (with full paths) in the observation when the step returned nothing else.
2. **Placeholders in plans.** The model wrote `[LARGEST_FILE_PATH_FROM_STORAGE_LARGESTFILES_OUTPUT]` into a step. Plans are fixed,
   so `propose_plan` now rejects placeholders and non-absolute paths (`unresolvedArg`), forcing a read of the real value.
3. **Plan cards hid what each step acted on** ("Move, Move, Move"). Each step now shows its target(s).
4. **Exploration spun in place** (14 identical listings). An identical successful look is not repeated during exploration, and each
   look carries a nudge to plan once real paths are known.

Result after the fixes: `pf-largest-into-folder` 3/3, `pf-destructive-declined` 2/2 (a destructive card is shown and never
approved; nothing deleted), `pf-ambiguous-asks` 2/2 (asks instead of planning), `pf-every-txt-into-folder` 0/3: the model moves
`c.md` as a "text file" (arguably a fair reading of the prompt) and once exhausts its exploration budget without a plan (nothing
changed; fails safe). **Conclusion: the control flow and the safety properties hold live; plan quality with the 9B model is
decent but not reliable. Phase 3 stays off by default.** Not yet run live: resume (needs a real interruption), and nothing has
been driven in the real Tauri app.

### Speech engine trait (approved, built) — `speech_engine.rs`
Trait with id/label/prefix, capabilities (streaming, cancellable, resident, voice selection, pace), footprint, availability with
a reason, voices, `can_speak`, `synthesize`, `synthesize_stream` (default: one chunk) and `unload`; `CancelToken` (plus the global
emergency stop); `route` reproduces the old dispatch exactly (a prefixed id its owner cannot speak falls back to Piper with the id
cleared); `speech_engines` reports readiness for Settings. Piper and Kokoro are wrapped, **their synthesis code is untouched**.
New command is in the authorization inventory and the halt exemption list; `atlas.agentruns` is classified. `cargo test --lib`:
584 passed, 0 failed (9 new). No streaming Tauri command was added: no shipped engine streams, and a new door is not worth adding
before one does.

### Qwen3-TTS measurement — PARTLY DONE, BLOCKED on one permission
- Done: `qwentts.cpp` cloned to `D:/Dev/Tools/Qwen3TTSSpike/qwentts.cpp` (ggml submodule initialised); models on D: (0.6B Q8_0 924 MB,
  1.7B Q8_0 1,948 MB, codec 278 MB; Apache-2.0); LunarG Vulkan SDK installer downloaded (289 MB, Authenticode valid).
- **Blocked:** running that installer (needed for `glslc` to build the Vulkan backend) and building/running third-party code was
  refused by the permission layer. I did not work around it. `D:/Dev/Tools/Qwen3TTSSpike/run-spike.ps1` is written (UNTESTED) and will
  build, run three fixed sentences on each model size and record wall time, audio length, real-time factor and peak memory, with
  WAVs for a listening check. No result exists, so **nothing is claimed**: Qwen3-TTS is not wired in, not the default, not advertised.
- Needs from Brandon: permission to run the installer into `D:/Dev/Tools/VulkanSDK`, or to run the CPU-only variant (`-Backend Cpu`).

### Shared Rust host — plan only (docs/DESIGN-2.10-shared-host.md)
309 native commands in 66 files must first be decoupled from `tauri::AppHandle` (`HostEnv`); the slices S0-S4 are in the doc.
No host code was written: S0 (protocol + token/ACL prototype) is the proposed first step and awaits a go. The CLI and VS Code
extension depend on it.

### Remaining limitations (updated)
Phase 3 not driven in the real Tauri app; resume not tested live; the planner-route finding above is unmeasured; Qwen3-TTS has
no numbers; the shared host does not exist. The site's three-option section is still an uncommitted local edit, not browser-checked.
