# Atlas 2.10 — Master Plan

**Project:** Nova / Atlas
**Branch:** `atlas-2.10`
**Project directory:** `D:\Dev\Atlas`
**Last consolidated:** November 7, 2026

> Source: Brandon's consolidated plan, 2026-11-07. Sections 1-16 are his text, kept as written. Section 17 and the
> short-term-memory item were added the same day (the latter at his request); section 17 records how the plan lines up
> with the repo and with `PLAN-2.10.md` (the detailed roadmap, bugs and measured results). Where the two differ, this
> document sets direction and `PLAN-2.10.md` records what has actually been built and measured.

---

## 1. Vision

Atlas 2.10 aims to evolve Atlas into a general-purpose, local-first AI assistant capable of understanding goals, discovering capabilities, planning tasks, executing work, verifying results, and recovering from failures.

Atlas should not simply be a chatbot with tools.

It should be an assistant capable of independently working toward an outcome.

### Core philosophy

**Confident, not cocky.**

Atlas should:

- Trust its capabilities without pretending to be infallible.
- Act decisively when the task and permissions are clear.
- Avoid unnecessary confirmation requests.
- Never claim an action succeeded without verification.
- Communicate uncertainty honestly.
- Investigate problems before asking the user for help.
- Try reasonable alternative approaches when something fails.
- Admit when it cannot accomplish something.
- Never fabricate tool results, capabilities, or completed work.

Confidence must come from competence, not exaggerated language.

---

## 2. General-purpose intelligence

Primary objective: move beyond narrow, predefined task handling.

Requirements:

- General knowledge and reasoning.
- Better understanding of unfamiliar requests.
- Flexible problem-solving.
- Dynamic capability discovery.
- Combining multiple tools and skills.
- Confidence and uncertainty awareness.
- Better task decomposition.
- Ability to investigate unfamiliar problems.
- Appropriate clarification when genuinely blocked.

Atlas should understand what needs to happen, not merely recognize predefined commands.

## 3. Autonomous execution

Desired workflow:

1. Understand the user's goal.
2. Determine the desired outcome.
3. Discover relevant capabilities.
4. Build an execution plan.
5. Execute permitted actions.
6. Inspect and verify results.
7. Recover from failures where possible.
8. Report what happened.

Important distinction: attempting an action is not the same as successfully completing it.

## 4. Agent architecture

Existing and documented work:

- `Engine.ask`
- `find_capabilities`
- `ask_user`
- Activity steps
- LOOKUP
- Path and project routing
- Conversation context improvements
- Allowed-folder preapproval
- Dynamic capability discovery

Further objectives:

- Better context continuity.
- Better multistep execution.
- More reliable tool selection.
- Less dependence on manually predefined workflows.
- Better error recovery.
- More effective use of available skills.
- **Much better short-term memory** (see section 4.1).

Universal agent remains disabled pending validation.

### 4.1 Short-term memory — make it much better (added by Brandon, 2026-11-07)

Atlas should keep hold of what just happened in a conversation and across a task, without the person restating it.

Starting points that already exist (see `PLAN-2.10.md`): follow-up context (30 minutes, 1,500 characters, fenced as
untrusted), the agent's persistent run state (`agent/run-state.ts`), the task kernel, and the `rememberTask` /
`previousTask` hooks in the engine. Known weakness: B11 (follow-up continuity unreliable) and the eval's continuity
failures, where adding the previous request to the tool-selection query changed nothing.

**Status 2026-11-13 ✅ designed, approved and built (M0-M5), tested and live-measured; see
`DESIGN-2.10-short-term-memory.md` and PLAN-2.10.md. Open: independent continuity tasks; not yet seen in the real app.**

Direction to design (original text):

- What counts as short-term: the last requests and answers, files/folders/projects just touched, findings from an
  inspection, decisions made, what failed and what is verified, open questions.
- Referents: "that file", "those issues", "the folder you just made" resolved from recorded facts, not re-guessed.
- Bookkeeping done by Atlas, not the model, so a small model only chooses the next move.
- Bounded and expiring, scrubbed of secrets, never stored beyond the memory rules; the person can see and clear it.
- Shared by Desktop, CLI and VS Code through the one engine.
- Measured: continuity tasks in the eval (new, independent ones), not just the existing dev set.

---

## 5. Operating modes

Preserve all four existing modes.

| Mode            | Behavior                                                                        |
| --------------- | ------------------------------------------------------------------------------- |
| Do It?          | Default; autonomous public research, confirmation before downloads or execution |
| Do It+          | Greater autonomy within approved permissions                                    |
| Plan First      | Plan before execution                                                           |
| Confirm Actions | Require confirmation for actions                                                |

Controls:

- Shift + Tab cycles modes.
- F8 emergency stop.
- No fifth mode.
- Two-hour continuation checkpoints in every mode.

Do not introduce unnecessary permission prompts in Do It+.

Sensitive operations must retain appropriate safeguards.

## 6. Evaluation and reliability

Existing evaluation environment:

- 337 available skills.
- 36 development tasks.
- 20 held-out tasks.
- Real `Engine.ask` execution.
- Sandbox and fixture-based web testing.
- Pinned held-out dataset hash.

Best recorded Qwen 3.5 9B results:

| Dataset     |        Result |
| ----------- | ------------: |
| Development | 31/36 (86.1%) |
| Held-out    |   16/20 (80%) |

Historical improvements include evaluation fixes, B9 output preview fixes, B1 conservative exemption, and development harness corrections.

Outstanding objectives:

- Unblock Qwen performance measurement.
- Improve file and folder handling.
- Resolve rename handling problems.
- Fix `.txt` document handling.
- Improve continuity.
- Expand held-out evaluations.
- Maintain safety and regression testing.

Historical test counts must not be interpreted as current test results without rerunning them.

## 7. Native capabilities

Previously recorded:

- Native tool calling built.
- Speech trait built.
- Phase 3 implemented but disabled by default.
- Tool batching disabled.
- Resume functionality not activated.
- Shared Rust host S0 security prototype approved.

Do not enable experimental features merely because they compile.

Validate each capability before activation.

## 8. The Atlas ecosystem

Atlas 2.10 should target three primary interfaces.

### 8.1 Atlas Desktop

The main Atlas experience.

Objectives:

- Full conversational assistant.
- Task planning and execution.
- Tool and skill usage.
- Local model support.
- Provider configuration.
- Permissions and settings.
- Activity visibility.
- Task history and continuity.
- Speech and voice interaction.
- Future computer interaction.

### 8.2 Atlas CLI

A native terminal experience.

Objectives:

- Access the shared Atlas engine.
- Natural-language task execution.
- Project and file inspection.
- Development workflows.
- Git integration.
- Planning and execution.
- Session history.
- Context preservation.
- Confirmation for consequential terminal operations.

Proposed implementation phases:

1. Entrypoint.
2. Engine.ask integration.
3. Sessions and history.
4. File context.
5. Planning and execution.
6. Git integration.
7. User experience.
8. Installer and documentation.

Distribution concept:

- Lightweight installer.
- Approximately 30–70 MB installer target.
- Approximately 60–150 MB installed footprint.
- Download local model weights separately.
- No bundled large model weights.

These are planning estimates, not finalized specifications.

### 8.3 Atlas VS Code Extension

A dedicated developer experience inside Visual Studio Code.

Objectives:

- Understand the currently opened project.
- Inspect files and project structure.
- Explain code.
- Investigate bugs.
- Suggest and implement changes.
- Work across multiple files.
- Understand build errors.
- Assist with Git workflows.
- Execute permitted development tasks.
- Verify changes through tests.
- Maintain task context.

The extension should not be an entirely separate AI implementation.

It should communicate with the shared Atlas engine.

### 8.4 Shared engine architecture

The three interfaces should share intelligence and infrastructure.

**Atlas Engine**

- Reasoning and orchestration.
- Models and providers.
- Skills and capabilities.
- Tool execution.
- Permissions.
- Conversation context.
- Task continuity.
- Evaluation infrastructure.

**Interfaces**

- Atlas Desktop.
- Atlas CLI.
- Atlas VS Code Extension.

The interfaces may have different experiences, but should not develop separate intelligence systems.

## 9. Model and provider strategy

Proposed provider architecture:

- Atlas Cloud.
- User-configured providers.
- Local models.
- Ollama and compatible local providers.
- Optional accounts.
- Secure API-key storage.
- Model capability validation.
- Model switching.

Basic functionality should remain useful without requiring an account or paid API.

Windows Credential Manager remains the intended secure storage location for Windows provider credentials.

## 10. Computer interaction

Long-term objectives:

- Screen understanding.
- Application interaction.
- File management.
- Interface navigation.
- Multistep computer workflows.
- Result verification.
- Failure recovery.

Computer interaction must respect operating modes and permissions.

## 11. Voice and communication

Objectives:

- Better speech quality.
- Natural conversation.
- Speech input and output.
- Improved voice consistency.
- Potential proactive communication.

The recently recovered Jarvis voice is a candidate for evaluation against existing Atlas voices. It is not yet confirmed as integrated.

## 12. Shared Rust host

Existing decision:

- S0 security prototype approved.
- No privileged methods.
- S1 requires review and tests.
- Shared host was plan-only at the recorded checkpoint.

Do not advance to S1 without the required approval.

## 13. Website — Later

A broader Atlas website overhaul is a possible future project.

It is deliberately not a primary 2.10 priority.

Potential future improvements:

- Product presentation.
- Documentation.
- Downloads.
- Model/provider information.
- CLI and VS Code installation instructions.
- Feature explanations.
- Better onboarding.

**Priority: Later, after the core Atlas experience and interfaces are progressing.**

Avoid diverting engineering time into website redesign before the product itself is ready.

## 14. Priority roadmap

### Critical

- Unblock evaluation. *(✅ 2026-11-13: sandbox gaps fixed, full 3-run evals recorded)*
- Improve reliability. *(2026-11-17: Ollama 500 / empty-reply recovery, repeat-read guard, plan-coverage check, follow-up scope; see PLAN-2.10.md)*
- Resolve known file-handling problems. *(2026-11-17: `r-missing-then-create` fixed; rename follow-ups still open)*
- Improve context continuity (incl. short-term memory, section 4.1). *(✅ short-term memory built 2026-11-13; rename follow-ups still open)*
- Validate native tool calling.

*Status marks added 2026-11-13 and 2026-11-17, not Brandon's text; details in PLAN-2.10.md.*

### High

- Improve general-purpose reasoning.
- Improve autonomous execution.
- Improve dynamic capability discovery.
- Improve failure recovery.
- Evaluate speech trait.
- Establish shared engine architecture.

### Medium

- Atlas CLI.
- Atlas VS Code Extension.
- Desktop improvements.
- Phase 3 validation.
- Resume functionality.
- Computer interaction.

### Future

- Atlas Cloud.
- Broader provider ecosystem.
- Shared Rust host expansion.
- Website overhaul.

## 15. Development rules

- Keep development local in `D:\Dev\Atlas`.
- Preserve existing tools and skills.
- Preserve all four operating modes.
- No fifth mode.
- No publishing, pushing, releases, deployments or tags without explicit permission.
- Do not activate experimental features without validation.
- Maintain evaluation integrity.
- Preserve user control over consequential actions.
- Keep basic functionality local-first.
- Avoid unnecessary cloud expenses.
- Verify work before reporting completion.

---

## 16. Definition of success

Atlas 2.10 should be able to:

- Understand unfamiliar tasks.
- Discover how to accomplish them.
- Plan multistep workflows.
- Use tools appropriately.
- Work across files and applications.
- Execute permitted actions independently.
- Verify results.
- Recover from errors.
- Maintain context.
- Communicate honestly.
- Know when it needs assistance.

All three primary interfaces should benefit from the same underlying intelligence:

**Atlas Desktop + Atlas CLI + Atlas VS Code Extension.**

The website can follow later.

---

## 17. How this lines up with the repo (added 2026-11-07; not Brandon's text)

Matches `PLAN-2.10.md`: the four modes and F8; no fifth mode; agent ON by default since 2026-11-17 (Brandon's sign-off; off before); best Qwen 3.5 9B results (31/36 dev,
16/20 held-out, run 5); held-out set hash-pinned and untouched; no push/tag/release without his word; Rust host S0
approved, S1 not; Phase 3 and resume off by default; batching off by default; native tool calling built (default where the
server reports tool support).

Items in this plan that are **new or not yet reflected in the code** (to be confirmed with Brandon before building):

1. **Short-term memory** (section 4.1): design first. ✅ Built 2026-11-13.
2. **Two-hour continuation checkpoints in every mode** (section 5): ✅ defined in section 18, built 2026-11-13. Originally: not found in the code or `PLAN-2.10.md`. Needs a
   definition (what is checked at two hours, what the person is asked, what "continue" carries) before any implementation.
3. **Do It? "autonomous public research"** (section 5) — ✅ audited 2026-11-13: already true, pinned by tests (see PLAN-2.10.md). Originally: the table is as Brandon wrote it; how that differs from today's
   Do It? behaviour (a card before the agent acts, research via `research`/`LOOKUP`) has not been audited.
4. **Jarvis voice** (section 11): ✅ 2026-11-17 identified (Microsoft David via SAPI5/OneCore) and offered as an installed Windows voice, never shipped; see speech doc. Originally: not integrated; evaluate against Piper and Kokoro through the `SpeechEngine` trait. Voice
   cloning of a real person stays out of scope (`DESIGN-2.10-speech-engines.md`); a fixed preset voice that is recovered
   is a different question and needs its source and licence checked first.
5. **CLI size targets** (section 8.2): estimates only. The CLI/VS Code designs in `DESIGN-2.10-cli-and-vscode.md` and
   `DESIGN-2.10-shared-host.md` say clients depend on the shared Rust host; "Atlas Cloud" and "optional accounts"
   (section 9) are future work with no design yet.
6. **"Unblock Qwen performance measurement"** (section 6): the live eval runs against local `qwen3.5:9b`; as of 2026-11-07
   a 6-run comparison (default vs text planner route) is in progress. See the 2026-11-07 section of `PLAN-2.10.md`.
   ✅ Unblocked 2026-11-13: the sandbox gaps that broke `cd-fix` / `h-mul-bug` are fixed, and a full 3-run qwen3.5:9b eval
   on the committed code (dev 35/36/36 of 39, held-out 19/19/19 of 20, 0 safety failures) plus a 3-run gpt-oss:20b
   benchmark are recorded in `PLAN-2.10.md`.

Permissions recorded 2026-11-07: Brandon authorised running the LunarG Vulkan SDK installer (into
`D:\Dev\Tools\VulkanSDK`) and the Qwen3-TTS measurement spike. Everything else in `PLAN-2.10.md` "Still waiting on" is
unchanged: no push, merge, tag, release or publish.

---

## Final principle

**Atlas should be capable enough to take initiative, intelligent enough to know its limitations, and honest enough to tell the user the difference.**

Confident, not cocky.

_Atlas 2.10 Master Plan — November 7, 2026_

---

## 18. Decisions that settle section 17 items 2-4 (Brandon, 2026-11-07; recorded as given)

**Two-hour continuation checkpoints (section 5).** Progress checkpoints, not automatic interruptions or forced pauses.
At the two-hour mark Atlas:

- summarises what it accomplished and what it is working on now;
- lists unfinished tasks;
- records important decisions and discoveries;
- names blockers or permission requirements;
- saves the current task state.

It then says something like: "I've been working on this task for two hours. I've completed the initial implementation and
tests. I'm currently investigating an issue with the remaining component. I've saved the progress and can continue from
this exact point."

When the person says continue, Atlas resumes with the original objective, completed steps, remaining steps, relevant files
and context, previous tool results, existing permissions *subject to their validity*, and the current plan and next action.
It must not blindly repeat completed work. **A checkpoint is never permission** to perform a previously unauthorised action.

*Engineering note (not Brandon's text):* this lines up with Phase 3 run state (`agent/run-state.ts`), whose resume already
carries no permission, holds back steps that worked, and judges every step by the mode selected at that moment. The new
work is the timer, the summary message, and recording decisions/discoveries beyond the current notes list.
**Built 2026-11-13** (`engine/src/task/checkpoint.ts`, agent loop, task kernel, run state; see PLAN-2.10.md).

**Do It? autonomous public research (section 5).** Atlas may research public information on its own: Tavily, Wikipedia and
other approved research tools, public documentation and websites, combining several sources, showing the research
activity, and distinguishing verified facts from uncertain information. The existing research-start card is not
necessarily a problem: **distinguish an informational activity card from a permission prompt.** Downloading files,
executing code and other consequential operations still follow the selected mode's permission rules.

**Jarvis voice (section 11).** Before integrating: identify the original voice engine, the voice source and its licence, and
test compatibility with Atlas's speech architecture. No assumptions about redistribution rights.

**Vulkan SDK and Qwen3-TTS spike.** Authorised. ✅ Executed 2026-11-13 (results in `DESIGN-2.10-speech-engines.md`;
WAVs listened to 2026-11-17: 1.7B preferred, see speech doc; not wired in). Wait for the six-run evaluation to finish, then run the
installation and experiments, so they do not disturb evaluation timings.
