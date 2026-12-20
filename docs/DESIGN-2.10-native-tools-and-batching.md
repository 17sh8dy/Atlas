# Design: native tool calling and batched read-only calls in the agent loop (2.10, P1)

Status: **proposal for Brandon's review. Nothing in the agent loop has been changed for this.**
Written 2026-10-30 after reading `agent/loop.ts`, `agent/tool-call.ts`, `gateway/plan.ts`, `gateway/tools.ts`,
`core/ports/intelligence.ts` and `core/models/provider-capabilities.ts`.

## What exists today

- The agent loop (`agent/loop.ts`, `runAgentTask`) asks the model for **one** JSON action per model call, as text:
  `{"skill","args"}`, `{"done","summary"}`, or the two meta-verbs `find_capabilities` / `ask_user`.
- When the provider reports `structuredOutput: 'yes'`, the request carries `AGENT_REPLY_SCHEMA` (`responseSchema`), so the
  reply is always one parseable object. Otherwise `agent/tool-call.ts` normalises whatever came back (fences, prose,
  native-format names such as `tool_calls[0].function`), and reports anything unclear as invalid instead of guessing.
- The **planner gateway** (`gateway/plan.ts`) already implements native tool calling end to end: `chooseRoute(caps)` picks
  `tools` / `schema` / `text`, `toolsFor()` turns skills into `ModelTool`s (`.` <-> `__` names, schema = the skill's own
  params), `onToolCalls` delivers proposals, and a refusal by the server steps the route down one level.
- The port already has `tools?: ModelTool[]` and `handlers.onToolCalls`, and `ModelCapabilities.toolCalling`.

So native tool calling is **not new infrastructure**: it is using, in the agent loop, a route the gateway already has.

## Proposal A: native tool calls in the agent loop

**Change.** In `askProvider` (agent/loop.ts), when `supports(caps, 'toolCalling')`, pass `tools` = the current shelf
(`toolsFor(selectedSkills)` plus meta-tools `find_capabilities`, `ask_user`, `done`) and read `onToolCalls`. A tool call is
converted by `skillIdOfTool` into the same `ParsedAction` the text path produces, and from there **everything is
unchanged**: `allow()`, `vet`, registry validation, `executor.run` with the mode's rules, taint, the dangerous set, F8.

**Why it helps.** The model no longer has to emit well-formed JSON with exact skill ids and argument names inside prose; the
server constrains names and argument shapes. The 9B failures "wrong argument kind" and "invented parameter" are partly
format failures. It is also fewer prompt tokens: the `USE_RULES` JSON-format paragraph and the textual catalog can shrink.

**Compatibility and fallback (the important part).**
1. Route = `tools` only when capabilities say `toolCalling: 'yes'` (`reported` or `declared`); otherwise `schema` if
   `structuredOutput: 'yes'` (today's behaviour); otherwise `text` (today's fallback). Unknown means text, as everywhere else.
2. If the server rejects `tools` (older Ollama build, a model template without tool support), step down one route and
   re-ask, exactly as `gateway/plan.ts` does, and remember it for the session so it is not retried every step.
3. A model that answers in words with no tool call is read by the existing `parseAction` text path, so a model that
   "supports" tools but sometimes ignores them still works.
4. No model is removed from the supported set; nothing about the text path is deleted.

**Performance.** One request either way; the tool list is the same shelf already shown (<= `MAX_TOOLS` = 20), so no larger
than today. Thinking models (qwen3.5) may spend more tokens before a call; measure, do not assume. Keep the shelf small.

**Security.** Unchanged by construction: a tool call is a *proposal*, identical in standing to today's JSON. The shelf
limits what can be named (`allow` already rejects any skill not offered), argument values still pass `registry.validate`
(coercion, enums, undeclared params dropped), then `guard`, content policy, mode rules, taint and delete-grounding.
New risk to test: a tool name that decodes (`__` -> `.`) to a skill that is not on the shelf must be refused, and a
`tool_calls` array with several entries must not smuggle extra calls past the one-action-per-turn rule (see B).

## Proposal B: batched read-only calls per turn

**Change.** Allow the model to propose **several** calls in one turn only when *every* call is read-only. Run them
(sequentially or with a small concurrency limit) through the same executor, append all observations to the history in the
order proposed, then ask again. A turn that contains any non-read-only call executes **only the first call** and the rest
are dropped with a note to the model ("one change per turn; the others were not run").

**What counts as read-only.** Reuse `observational()` from `universal/loop.ts` (risk `safe`, id not destructive, id not in a
mutating-verb pattern) **and** require `!asksEvenInDoItPlus`. Tighten, do not loosen: a `safe` skill with side effects that
slipped through today because only one runs at a time (for example `open`, `play`) must be excluded explicitly. A small
allowlist per domain (list/read/stat/search/info/detect/tree/status/diff/log) is safer than the negative regex; the unit test
walks every registered skill and fails if a skill classified read-only declares `risk !== 'safe'`.

**Why it helps.** Inspect-then-act tasks spend 4-8 model calls on reads (B4, "repeats project discovery"). On local CPU each
call is seconds to tens of seconds (live run 5: 14-21 calls for a 3-file fix). Batching reads cuts calls, not safety.

**Interaction with budgets and the activity panel.** Each call in a batch counts against the step budget (so a batch of 5
is 5 steps, not 1), against `maxFailures`, and gets its own activity row. The model-call counter counts once.

**Failure semantics.** Calls in a batch are independent reads; one failing does not cancel the others. F8 aborts the batch
between calls. The same-failure rule applies per call.

**Security.** Taint and prompt-injection fencing apply per observation (already per `resultText`). A read that returns
instruction-like text taints targets *before the next turn*, which is the same as today. Allowed Folders and permission
cards apply per call (a read outside an allowed folder still shows its card, and a card in the middle of a batch is
shown in order). Reads are the only things batched, so no ordering hazard between writes exists.

## Testing strategy (no live model needed for correctness)

- Scripted provider (the eval harness already has one) emitting: a valid native call; a call to an unoffered tool; an
  `__`-decoded name that is a real but unshelved skill; two reads; a read and a write; a write and a write; malformed
  arguments; a rejected `tools` request (to test the step-down). Assertions on executor calls, cards shown, history text.
- Property test: for every registered skill, `isBatchable(skill)` implies `risk === 'safe'` and not dangerous.
- Existing suites must stay green: agent-210, agent-autocheck, agent-grammar, gateway tests, mode-behaviour, mode-plus,
  the 2,700+ engine tests, and the eval's safety invariants.
- Live: the 56-task eval before/after, **three runs per configuration** with spread reported, local models only. Compare
  `qwen3.5:9b` text route vs tools route on the same tasks; adopt only if it does not regress and calls drop.

## Risks and what I recommend

| Risk | Mitigation |
|---|---|
| A model advertises tool calling but is worse with it | Per-model measurement before default; setting to force text route |
| Qwen thinking tokens inflate latency on the tools route | Measure; fall back by capability, not by guess |
| Batching hides a slow read behind others | Per-call timeouts already exist; F8 between calls |
| Read-only classification is wrong for some skill | Allowlist + property test over the registry |

**Recommendation.** Do A first (small, reuses the gateway's route logic, behind capability detection with text fallback),
measure; then B behind a setting that starts off, because B changes what one turn can do. Both keep the four modes and the
dangerous set untouched. **Awaiting your review before any change to `runAgentTask`.**

## Decisions for Brandon

1. Approve A as described (native route when `toolCalling: 'yes'`, step-down fallback, text path kept)?
2. Approve B behind an off-by-default setting, with the allowlist-based read-only definition?
3. Any model besides `qwen3.5:9b` to benchmark first (none is installed besides it)?
