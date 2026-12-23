/**
 * The shared core of every bounded observe-act-replan loop in Atlas: propose
 * one action from the selected model, run it through the real executor, fold what
 * actually happened back into the next prompt, repeat until done, blocked,
 * or out of budget.
 *
 * ── Where this came from ─────────────────────────────────────────────────────
 * Extracted from `devagent/loop.ts` (Phase 13's developer agent) once a
 * second, genuinely different task needed the identical shape: driving
 * another application's UI by reading its `uia.tree` and deciding a next
 * click, rather than reading a project's files and deciding a next build
 * step. The mechanism — one action at a time, replanned from what just
 * happened, through the same `Executor.run` every other plan uses — has
 * nothing task-specific in it. What *is* task-specific (which skills are
 * offered, how the goal is framed, what context lines the model needs every
 * turn) is exactly what `AgentTaskConfig` below parameterizes; `devagent/loop.ts`
 * is now a thin wrapper supplying the developer-agent's own config, and
 * `uiagent/loop.ts` supplies the UI-driving one. Neither wrapper's own tests
 * needed to change — this file changes nothing about what either task does,
 * only where the code that does it lives.
 *
 * ── What makes it safe rather than a bare retry loop (unchanged from Phase 13) ──
 *  - Every proposed step still runs through `Executor.run` — the same
 *    guard/confirm/risk/content-policy pipeline as a plan from the grammar or
 *    from `planWithAI`. This loop adds no new door to action; it just decides
 *    which single-step "plan" to hand the existing one, repeatedly.
 *  - A step may only name a skill `config.allow` admits — the same
 *    "relevant by construction" discipline `attemptGoal` uses for a single
 *    skill's own strategy ladder, applied here to a whole task.
 *  - `config.maxIterations` bounds the whole task, the same shape
 *    `MAX_ATTEMPTS` bounds a single skill's ladder.
 *  - The exact same failed call (skill + args) is never retried — if the model
 *    proposes it again, the loop stops and says so, rather than spinning.
 *  - A user declining a confirm step ends the task immediately, the same
 *    rule `Executor.run` already applies within one plan.
 *  - The emergency stop ends it harder than a decline: checked before every
 *    iteration, raced against every model call, and passed into every step.
 *
 * ── The one real addition beyond what Phase 13 built ────────────────────────
 * Devagent's own "observation" was always sufficient from `.message` alone —
 * every devtools read skill (`git.diff`, `git.status`, `code.search`, …)
 * already puts its real textual payload there, `.data` only ever a
 * structured copy of the same thing. `uia.tree` and `window.list` follow the
 * opposite convention: `.message` stays empty by design (there is no chat
 * card to narrate a raw control tree to), and the real payload — the thing a
 * replanning model actually needs to see to decide a next click — lives in
 * `.data`. `observationText` below is what makes that visible to this loop:
 * fall back to a compact rendering of `.data` only when `.message` has
 * nothing, which is exactly never for the tasks Phase 13 already shipped and
 * exactly always for a `uia.tree` read — so this changes no existing
 * behaviour and enables the new one.
 *
 * ── Added in 1.0.8 ──────────────────────────────────────────────────────────
 *  - A reply is read by `parseToolCall` (native function-call shapes, fences, string arguments, truncation).
 *  - Every tool result is shown to the model inside an UNTRUSTED fence, scanned for instruction-like text, and the
 *    addresses/paths/commands in flagged text are tainted: an action carrying one is refused (`web/untrusted.ts`).
 *  - The history is compacted to a budget instead of growing; the goal, rules and acceptance criteria are outside it.
 *  - The same failure three times ends the task with the failure shown; the second time the model is told to change tack.
 *  - A task that changed the project is reported `verified` only if a build / test / project check passed AFTER the
 *    last change. "Done" from the model is not enough, and the report says what changed even after a stop.
 */

import type {
  ExecutionMode,
  IntelligenceRegistry,
  Plan,
  SkillArgs,
  SkillContext,
  StepOutcome,
} from '@atlas/core';
import type { SkillRegistry } from '../skills/registry';
import type { Executor } from '../planner/executor';
import { USE_RULES } from '../safety/use-rules';
import { HaltedError, classifyFailure, recoveryFor, untilHalted } from '@atlas/core';
import type { HaltSignal } from '@atlas/core';
import type { ToolCallParse } from './tool-call';
import { parseToolCall } from './tool-call';
import { hashSignature } from './run-state';
import { agentTools, isBatchable, nativeToolsWanted, readCalls, unresolvedArg, type NativeCalls } from './native';
import type { ModelToolCall } from '@atlas/core';
import { UNTRUSTED_RULE, fenceUntrusted, scanInjection, taintFrom, taintedBy } from '../web/untrusted';
import { TaskState, renderSpec, type ProjectSpec } from '../devagent/spec';
import type { AgentScale } from './scale';
import type { TaskCheckpoint } from '@atlas/core';
import { CheckpointClock, checkpointHistory, checkpointMessage, makeCheckpoint } from '../task/checkpoint';

export interface AgentStepLog {
  skill: string;
  args: SkillArgs;
  /** What the tool reported. Not proof: see `verified`. */
  ok: boolean;
  summary: string;
  /**
   * Whether Atlas read the machine back afterwards and saw the effect (`confirmed`), looked and could not
   * (`unconfirmed`), or had no way to look (absent). Independent of what the tool or the model said.
   */
  verified?: 'confirmed' | 'unconfirmed';
  /** What the read-back actually observed. */
  evidence?: string;
}

export type AgentStopReason =
  | 'done'
  | 'budget'
  | 'no-provider'
  | 'malformed'
  | 'repeated-failure'
  | 'declined'
  | 'halted'
  /** The model needed something only the person can say, and the question was asked (or could not be). */
  | 'needs-input'
  /** Plan First exploration ended in a validated plan, which has NOT been run: it is waiting for approval. */
  | 'planned';

/** What exploration produced: steps that passed the same validation as any plan, plus what is still unknown. */
export interface ProposedPlan {
  summary: string;
  steps: Array<{ skill: string; args: SkillArgs; why: string }>;
  unknowns: string[];
}

export interface AgentTaskReport {
  ok: boolean;
  message: string;
  steps: AgentStepLog[];
  iterations: number;
  stoppedBecause: AgentStopReason;
  /**
   * Only for tasks that change a project. `true`: a build / test / project check passed AFTER the last change and
   * nothing is failing. `false`: the project was changed and that was not observed. Absent: nothing was changed.
   * This is Atlas's own observation, never the model's word.
   */
  verified?: boolean;
  /** Why it is not verified, in a sentence. */
  unverified?: string;
  /** What the steps that succeeded changed, as "skill target". Answers "what did it change?" after a stop. */
  changed: string[];
  /** Actions refused because their arguments came from instruction-like text in a tool's output. */
  refused: string[];
  /** Set when `stoppedBecause` is `planned`: the plan, not yet run. */
  plan?: ProposedPlan;
}

/**
 * What a resumed task starts from (built from a stored, scrubbed record: `run-state.ts`). Everything here is old
 * information: the loop shows it to the model as such and never treats it as permission.
 */
export interface AgentRunSeed {
  steps: AgentStepLog[];
  /** Per earlier step, the hash of its real arguments, whether it worked and whether repeating it is harmless. */
  sigs: Array<{ sig: string; ok: boolean; safeToRepeat: boolean; skill: string }>;
  changed: string[];
  notes: string[];
  /** A step that was handed to the executor and never answered. */
  inFlight?: { skill: string; args: Record<string, string | number | boolean>; sig: string; safeToRepeat: boolean };
  /** The latest two-hour checkpoint (`task/checkpoint.ts`): done, still to do and next, for "continue". */
  checkpoint?: TaskCheckpoint;
}

/**
 * Reports a task's progress as it happens, so it can be saved, and carries the seed when resuming. All optional and
 * all one-way: nothing the hooks do can change what the loop does next except the seed at the very start.
 */
export interface AgentRunHooks {
  resume?: AgentRunSeed;
  step?(step: AgentStepLog, meta: { sig: string; safeToRepeat: boolean; changed?: string }): void;
  inFlight?(a: { skill: string; args: SkillArgs; sig: string; safeToRepeat: boolean } | null): void;
  note?(text: string): void;
  end?(e: { reason: AgentStopReason; ok: boolean }): void;
  /** A two-hour checkpoint was made: save it with the run (it is what "continue" starts from). */
  checkpoint?(cp: TaskCheckpoint): void;
}

export interface AgentDeps {
  skills: SkillRegistry;
  /** Progress reporting and resume (see `run-state.ts`). Absent: the task lives and dies in memory, as before. */
  run?: AgentRunHooks;
  /**
   * Native tool calling (`native.ts`). `auto` (the default) uses it only when the model's server reports it supports
   * tools AND the task offers a shelf; a server that refuses tools is stepped down to text for the rest of the task.
   * `off` forces the text path. A tool call is a proposal and goes through every check a text action does.
   */
  nativeTools?: 'auto' | 'off';
  /**
   * Several READ-ONLY calls in one reply may run together (one after the other, each fully checked). Off unless set:
   * it changes what one turn can do. Any reply containing a call that is not provably read-only runs only its first.
   */
  batchReads?: boolean;
  intelligence?: IntelligenceRegistry;
  executor: Executor;
  getExecutionMode: () => ExecutionMode;
  /**
   * How much of a prompt the model can really use, in characters, when known. The history of what has
   * happened is compacted to fit; it is never assumed that every model has the same room.
   */
  contextChars?: number;
  /** How big a job this model is given (see `scale.ts`). Absent: the standard, small size. */
  scale?: AgentScale;
  /** The machine read-back (`verify/probes.ts`), so a step can be independently confirmed, not merely reported. */
  verify?: import('../planner/executor').ExecutorOptions['verify'];
  /**
   * The engine's own pre-approval (Allowed Folders), so an agent step is judged exactly as the same step typed by
   * the person would be. Absent: nothing is pre-approved, which only ever means more cards, never fewer.
   */
  isPreapproved?: import('../planner/executor').ExecutorOptions['isPreapproved'];
  /**
   * Diagnostics: called with each prompt, the model's raw reply and what Atlas did with it. Off unless the caller
   * sets it (the app does so only while a developer flag is on), so prompts are never kept by default.
   */
  trace?: (event: { step: number; prompt?: string; reply?: string | null; note?: string }) => void;
  /**
   * Two-hour continuation checkpoints (`task/checkpoint.ts`). On by default every two hours of work; `everyMs` and
   * `now` exist for tests. A checkpoint says where the task is and saves it; it never pauses and never grants anything.
   */
  checkpoint?: { everyMs?: number; now?: () => number };
}

/**
 * Everything that tells one task apart from another: what it may touch, how
 * long it may run, how the goal is framed, and what to say when there is no
 * model to run it with. Nothing here is optional — a caller that wants
 * devagent's exact current behaviour supplies devagent's exact current
 * values, which is what makes this a pure extraction rather than a behaviour
 * change for the existing caller.
 */
export interface AgentTaskConfig {
  /** How the model is told what it is, e.g. "developer agent", "UI-driving agent". */
  role: string;
  /**
   * Whether a step may touch this skill — the "relevant by construction"
   * gate every task's own catalog is filtered through. Devagent's own tasks
   * happen to line up one-to-one with `skill.domain` (`git.status` is
   * domain `git`), which is *why* it originally filtered on domain alone —
   * but that is a coincidence of how those skills were organised, not a rule
   * this loop can lean on generally: `uia.tree`, `window.focus` and
   * `input.click` all share `domain: 'system'` with `os.power` and
   * `service.stop`, which a UI-driving task must never be able to reach.
   * Given the full `id` (and its domain, for a config that still wants the
   * simple case) rather than deciding for the caller.
   */
  allow(skillId: string, domain: string): boolean;
  /** Bounds the whole task — the same shape `MAX_ATTEMPTS` bounds one skill's ladder. */
  maxIterations: number;
  /** Rendered every iteration as `label: value` lines, right after the goal. */
  context: Record<string, string>;
  /**
   * Appended as "(…)" onto the "You may ONLY use these actions" line — the
   * one place devagent's own prompt carried task-specific guidance ("use the
   * project folder above for any path/cwd argument…"). Omit when a task has
   * nothing to add.
   */
  extraInstruction?: string;
  /** Shown when no model is connected. */
  noProviderMessage: string;
  /** What "done" means here. Shown every step with the status of each criterion Atlas has observed. */
  spec?: ProjectSpec;
  /** Extra context that changes as the task goes (research notes). Already fenced by whoever builds it. */
  dynamicContext?(view?: { steps: readonly AgentStepLog[] }): Record<string, string>;
  /** The parts of the goal no successful step has covered yet, for a checkpoint's "still to do". */
  remaining?(steps: readonly AgentStepLog[]): string[];
  /**
   * A one-line hint to add to the history after a step, e.g. "docs.research could look this error up". Pure and
   * deterministic; it is Atlas's own advice, shown outside the untrusted block.
   */
  hintFor?(skillId: string, resultText: string, ok: boolean): string | undefined;
  /** Bounds the history block of the prompt, in characters. */
  historyChars?: number;
  /**
   * Chooses the action catalog shown THIS iteration, from the goal and what just happened, instead of one
   * fixed catalog built up front (the universal agent re-selects every step from the whole registry). Absent:
   * the fixed catalog, exactly as before. Whatever it returns is only text for the model: a step is still
   * admitted only by `allow` and still runs through the validator and the executor.
   */
  select?(view: { goal: string; recent: string[]; steps?: readonly AgentStepLog[] }): string;
  /**
   * Whether a task that changed files must also show a passing build/test/check before it is called verified.
   * Right for building or fixing a project (the default). Wrong for a general job such as "move this file":
   * there is no build to run, and the warning would be noise; each action's own read-back (the executor's
   * "Confirmed / Not confirmed") is the evidence there. Absent or true: unchanged behaviour.
   */
  verifyProjectChanges?: boolean;
  /**
   * A last look at a validated action before it reaches the executor. Returns a reason to refuse it, or null.
   * The reason goes back to the model as the result of its attempt, so it can choose again. Absent: no extra
   * check. This can only ever REFUSE; it never adds or changes an action.
   */
  vet?(skillId: string, args: SkillArgs, goal: string): string | null;
  /**
   * Called when the model says it is done. Returns a reason the claim should not be accepted yet (for example
   * "nothing that ran covers this part of the request"), or null. The model is told once or twice and may carry
   * on; the loop never accepts a "done" that Atlas's own record contradicts without saying so. Absent: accepted.
   */
  challengeDone?(view: { goal: string; steps: readonly AgentStepLog[]; summary: string }): string | null;
  /** Tell the model once that it is repeating an action that already failed, and stop only if it insists. Absent: stop at once. */
  warnRepeatedFailure?: boolean;
  /** Give a model that only re-reads what it has seen the `challengeDone` check once before its task is closed. Absent: closed. */
  challengeCircles?: boolean;
  /** Total failed actions after which the task stops instead of trying again. Absent: only the same-failure rule. */
  maxFailures?: number;
  /**
   * How the closing report is worded. Receives the model's own summary and Atlas's record of what ran, and returns
   * the text to show: this is where "the model said" is kept apart from "Atlas saw". Absent: the summary as is.
   */
  frame?(view: { message: string; steps: readonly AgentStepLog[]; reason: AgentStopReason; ok: boolean; goal: string }): string;
  /**
   * `find_capabilities`: the model asks for tools it was not shown ("I need to rename a file"). Returns catalog
   * lines, and whatever it returns becomes offerable. It never runs anything and is not counted as a step.
   * Absent: the verb is not offered.
   */
  discover?(need: string): string;
  /**
   * `ask_user`: the model may ask the person one question when the request is genuinely ambiguous or something only
   * they know is missing. Absent: the verb is not offered.
   */
  askUser?: boolean;
  /** One line telling the model what the current mode lets it do without asking, so it does not ask first. */
  permissions?: string;
  /**
   * Plan First exploration: the model may END the task with `propose_plan` instead of acting. The plan is validated
   * all-or-nothing (known skill, valid arguments, nothing tainted or ungrounded) and returned UNRUN. `allow` says which
   * skills a plan may contain, which is wider than what exploration itself may run (reads only).
   */
  proposePlan?: { allow(skillId: string): boolean };
  /** The actions on the shelf right now (what native tool calling may name). Absent: native tools are not used. */
  shelf?(): readonly string[];
}

/** How many times one task may ask for more tools, so a model cannot spend its budget browsing. */
const MAX_DISCOVERIES = 4;
/** How many questions one task may put to the person. */
const MAX_QUESTIONS = 2;
export const FIND_VERB = 'find_capabilities';
export const ASK_VERB = 'ask_user';
export const PLAN_VERB = 'propose_plan';
const MAX_PLAN_TRIES = 3;
const MAX_PLAN_STEPS = 12;

const DEFAULT_HISTORY_CHARS = 7000;
/** The newest entries are kept in full; older ones are squeezed to a line each. */
const KEEP_FULL = 3;

/** Skills that change the project, and the checks that vouch for it. Patterns, so a new skill is covered by its name. */
const WRITES = /^(?:code\.(?:write|edit|replaceAll|replaceAllUndo)|files\.(?:create|createFolder|append|rename|move|copy|delete|batchRename|mergeText|unzip)|project\.(?:create|scaffold|recolor|recolorUndo)|app\.scaffold|dependency\.|git\.(?:commit|merge|checkout|discardChanges|init|stash)|powershell\.run)/;
const CHECKS: Array<[RegExp, (args: SkillArgs) => string]> = [
  [/^build\.run$/, (a) => (a.target === 'typecheck' || a.target === 'lint' ? String(a.target) : 'build')],
  [/^test\.run$/, () => 'test'],
  [/^build\.diagnose$/, (a) => (a.what === 'test' ? 'test' : a.what === 'typecheck' || a.what === 'lint' ? String(a.what) : 'build')],
  [/^project\.check$/, () => 'project-check'],
  [/^script\.(?:python|node)$/, () => 'script'],
];

interface ProposedAction {
  done?: boolean;
  summary?: string;
  say?: string;
  skill?: string;
  args?: Record<string, unknown>;
}

function catalogFor(skills: SkillRegistry, allow: AgentTaskConfig['allow']): string {
  const lines: string[] = [];
  for (const skill of skills.available()) {
    if (!allow(skill.id, skill.domain)) continue;
    const params = Object.entries(skill.params ?? {})
      .map(
        ([n, p]) =>
          `${n}${p.required ? '' : '?'}:${p.type}${p.enum ? `[${p.enum.join('|')}]` : ''}`,
      )
      .join(', ');
    lines.push(`${skill.id}(${params}) — ${skill.description}`);
  }
  return lines.join('\n');
}

/** Same promise-wrapping `Engine.planWithAI` uses — a provider may call
 * `onDone` synchronously, so `settled` guards against resolving twice. */
/**
 * The reply shape every agent loop asks for, as a JSON Schema. Sent ONLY to a model the server reports can be held
 * to one (`structuredOutput: 'yes'`); then the reply is always one parseable object instead of prose around JSON,
 * which is the commonest way a small model loses a step. `args` stays free-form: the registry validates it.
 */
export const AGENT_REPLY_SCHEMA: Record<string, unknown> = {
  // Exactly one of two shapes, each with its required fields. A flat schema with everything optional let a model
  // satisfy it with {"skill": …, "summary": …} and no `args` at all, then repeat that until the steps ran out
  // (seen with a real model in the app).
  anyOf: [
    {
      type: 'object',
      properties: { done: { type: 'boolean', enum: [true] }, summary: { type: 'string' } },
      required: ['done', 'summary'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { skill: { type: 'string' }, args: { type: 'object' }, say: { type: 'string' } },
      required: ['skill', 'args'],
      additionalProperties: false,
    },
  ],
};

/** What one ask returned: the words, any native tool calls, and an error reason if the server refused the request. */
interface AgentReply {
  text: string | null;
  calls: ModelToolCall[];
  error?: string;
}

/**
 * A server error that means "the model's tool call was malformed", not "tools are not supported": Ollama answers 500
 * with e.g. `expected element type <function> but have <parameter>` or `error parsing tool call: …`.
 */
export const MALFORMED_CALL = /expected element type|XML syntax error|error parsing tool call|failed to parse (?:the )?(?:tool|function) call/i;

function askAgent(
  intelligence: IntelligenceRegistry | undefined,
  prompt: string,
  signal: HaltSignal | undefined,
  contextTokens: number | undefined,
  tools: import('@atlas/core').ModelTool[] | undefined,
): Promise<AgentReply> {
  const provider = intelligence?.active();
  if (!provider) return Promise.resolve({ text: null, calls: [] });
  const structured = provider.capabilities?.()?.structuredOutput === 'yes';
  return new Promise((resolve) => {
    let settled = false;
    const calls: ModelToolCall[] = [];
    const finish = (r: AgentReply) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    provider.ask(
      prompt,
      {
        onDelta: () => {},
        onToolCalls: (c) => void calls.push(...c),
        onDone: (full) => finish({ text: full, calls }),
        onError: (reason) => finish({ text: null, calls, error: String(reason) }),
      },
      {
        signal,
        // The agent's steps are where reasoning pays; a model with no thinking mode is asked without it
        // (natively). Chat and web answers stay quick: measured 2026-12-13, thinking everywhere made
        // qwen3.5:9b reason past 8k tokens on a lookup and never answer.
        deeper: true,
        ...(contextTokens ? { contextTokens } : {}),
        // Tools and a reply schema are alternatives: with tools the server shapes the call itself.
        ...(tools ? { tools } : structured ? { responseSchema: AGENT_REPLY_SCHEMA } : {}),
      },
    );
  });
}

function signatureOf(skill: string, args: SkillArgs): string {
  const sorted = Object.keys(args)
    .sort()
    .map((k) => `${k}=${String(args[k])}`)
    .join('&');
  return `${skill}::${sorted}`;
}

function truncate(text: string, max = 1500): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * The text this loop shows the model for one step's result. `.message` wins
 * whenever it has anything — which is every devtools read skill Phase 13
 * shipped against — and only falls back to a compact rendering of `.data`
 * when `.message` is empty, which is exactly the `uia.tree`/`window.list`
 * convention this loop was extended to read. See this file's module doc.
 */
function observationText(outcome: StepOutcome | undefined, ok: boolean): string {
  const message = outcome?.message?.trim();
  if (message) return message;
  if (ok && outcome?.data !== undefined) {
    try {
      return JSON.stringify(outcome.data);
    } catch {
      return 'done';
    }
  }
  return ok ? 'done' : (outcome?.error ?? 'failed');
}

/** The same failure, whatever the line numbers, paths and counts: for noticing a loop that is going nowhere. */
function failureKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[a-z]:\\[^\s"']+|(?:\/[\w.-]+)+/g, '<path>')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .slice(0, 160);
}

interface HistoryEntry {
  full: string;
  compact: string;
}

/**
 * What has happened, within a character budget. The newest entries are shown whole; older ones shrink to one
 * line each; if that is still too much the oldest are dropped and the gap is said out loud. The goal, the
 * rules and the acceptance criteria are never part of this block, so shortening it cannot lose them.
 */
export function renderHistory(entries: readonly HistoryEntry[], budget: number, keepFull: number = KEEP_FULL): string {
  if (!entries.length) return 'Nothing has run yet.';
  const lines = entries.map((e, i) => (i >= entries.length - keepFull ? e.full : e.compact));
  let total = lines.reduce((n, l) => n + l.length + 1, 0);
  let start = 0;
  while (total > budget && start < lines.length - keepFull) {
    total -= lines[start]!.length + 1;
    start += 1;
  }
  const omitted = start > 0 ? [`(${start} earlier step${start === 1 ? '' : 's'} left out to save room — the project files hold their results)`] : [];
  return `What has happened so far:\n${[...omitted, ...lines.slice(start)].join('\n')}`;
}

const describeChange = (skill: string, args: SkillArgs) => {
  const target = args.path ?? args.file ?? args.target ?? args.name ?? args.package ?? '';
  return `${skill}${target ? ` ${String(target)}` : ''}`;
};

export async function runAgentTask(
  goal: string,
  config: AgentTaskConfig,
  deps: AgentDeps,
  ctx: SkillContext,
): Promise<AgentTaskReport> {
  const steps: AgentStepLog[] = [];
  const changed: string[] = [];
  const refused: string[] = [];
  const signal = ctx.signal;
  const state = new TaskState(config.spec ?? { goal, kind: 'unknown', stack: [], features: [], acceptance: [], open: [], milestones: [] });

  const base = (): Pick<AgentTaskReport, 'changed' | 'refused'> => ({ changed: [...changed], refused: [...refused] });
  const verification = (): Pick<AgentTaskReport, 'verified' | 'unverified'> => {
    if (!state.everChanged || config.verifyProjectChanges === false) return {};
    if (state.failingChecks.length) return { verified: false, unverified: `${state.failingChecks.join(', ')} ${state.failingChecks.length === 1 ? 'was' : 'were'} still failing at the end` };
    if (!state.verified) return { verified: false, unverified: 'the project was changed and no build, test or project check was run (and passed) afterwards' };
    return { verified: true };
  };

  const halted = (): AgentTaskReport => {
    deps.run?.end?.({ reason: 'halted', ok: false });
    return {
      ok: false,
      message: '',
      steps,
      iterations: steps.length,
      stoppedBecause: 'halted',
      ...verification(),
      ...base(),
    };
  };

  /** The model's most recent "done" summary that Atlas challenged (it is what the model found, even if unproven). */
  let lastClaim: string | undefined;
  const finish = (ok: boolean, message: string, reason: AgentStopReason, plan?: ProposedPlan): AgentTaskReport => {
    deps.run?.end?.({ reason, ok });
    // A plan is shown by whoever asked for it (as one card), not narrated here.
    if (reason === 'planned') return { ok, message, steps, iterations: steps.length, stoppedBecause: reason, ...(plan ? { plan } : {}), ...base() };
    const v = verification();
    // It had already written up what it found, was asked to check it, and then got stuck: the findings are still worth having.
    if (reason !== 'done' && lastClaim && !message.includes(lastClaim)) message = `${message}\nWhat the model had reported before that (Atlas did not check it): ${lastClaim}`;
    // A task that changed the project and never saw it work is not reported as a success.
    let text = config.frame ? config.frame({ message, steps, reason, ok, goal }) : message;
    let good = ok;
    if (reason === 'done' && v.verified === false) {
      text = `${text}\n\n⚠ Not verified: ${v.unverified}. I can't tell you it works — run the build or tests to confirm.`;
      if (state.failingChecks.length) good = false;
    }
    if (changed.length && reason !== 'done') text = `${text}\nChanged so far: ${changed.slice(0, 8).join('; ')}${changed.length > 8 ? '…' : ''}.`;
    ctx.say(text);
    return { ok: good, message: text, steps, iterations: steps.length, stoppedBecause: reason, ...v, ...base() };
  };

  if (!deps.intelligence?.active()) {
    return finish(false, config.noProviderMessage, 'no-provider');
  }

  const catalog = catalogFor(deps.skills, config.allow);
  const history: HistoryEntry[] = [];
  const failed = new Set<string>();
  const failures = new Map<string, number>();
  const taint = new Set<string>();
  // Context lines can carry earlier tool output (short-term memory's fenced reports): anything instruction-like in
  // them taints what it points at, exactly as if this task had read it itself.
  for (const value of Object.values(config.context)) if (scanInjection(value).length) for (const t of taintFrom(value)) taint.add(t);
  const goalLower = goal.toLowerCase();
  const budget = deps.scale ? deps.scale.historyChars : Math.min(config.historyChars ?? DEFAULT_HISTORY_CHARS, deps.contextChars ? Math.max(1500, Math.floor(deps.contextChars * 0.4)) : Infinity);
  const keepFull = deps.scale?.keepFull ?? KEEP_FULL;
  let malformedStreak = 0;
  /** How many times a claim of "done" was sent back because Atlas's record contradicted it. */
  let challenges = 0;
  let failedTotal = 0;
  /** Consecutive replies that named an action Atlas could not even start (not offered, or invalid arguments). */
  let unusableStreak = 0;
  /** Atlas's own look at the project before accepting "done" happens once per task. */
  let autoChecked = false;
  /** What each file was last written as, so the same file is not written again unchanged. */
  const written = new Map<string, string>();
  let discoveries = 0;
  let questions = 0;
  let planTries = 0;
  /** Exploration only: signatures of looks that already worked. */
  const exploreSeen = new Set<string>();
  /**
   * Every task (2.10, real-app check 2026-11-17): read-only looks that worked since the last change, by signature, with
   * what they showed. "what does it say?" read plan.txt, got "step one", and read it again every step until the budget
   * ran out. Nothing has changed, so the same look can only show the same thing.
   */
  const lookedAt = new Map<string, string>();
  let repeatedLooks = 0;
  let circled = false;
  /** Failed actions the model was already told not to repeat (see `warnRepeatedFailure`). */
  const warnedRepeats = new Set<string>();
  /** Further read-only calls from the same reply, run one per iteration without asking the model again. */
  const queue: ProposedAction[] = [];
  /** The server refused tools once: text for the rest of the task. */
  let nativeRefused = false;
  /** The person's answers during this task, for a checkpoint's "decided along the way". */
  const decided: string[] = [];

  // ── resuming (Phase 3) ────────────────────────────────────────────────────────────────────────────────
  // What happened before the interruption is put back as HISTORY, labelled old, and as the loop's own books. It is
  // never permission: every action from here on goes through the executor under the mode selected now.
  /** Actions that already worked before the interruption, by hash of their real arguments (changes only). */
  const alreadyDone = new Set<string>();
  /** An action that may or may not have happened when the task stopped; not safe to just run again. */
  const uncertain = new Set<string>();
  /** Each such action is held back ONCE with an explanation; a model that still wants it afterwards may have it. */
  const heldBack = new Set<string>();
  const seed = deps.run?.resume;
  if (seed) {
    steps.push(...seed.steps);
    changed.push(...seed.changed);
    if (changed.length) state.changed(); // so the "was it checked afterwards?" rule applies again, from scratch
    history.push({
      full: '(This task was interrupted and is being picked up again. Everything listed as "Earlier" happened BEFORE the interruption, possibly a while ago: files and programs may have changed since, so read what matters again before relying on it. Do not repeat what already worked; carry on from where it stopped.)',
      compact: '(resumed after an interruption)',
    });
    seed.steps.forEach((st, n) => {
      const text = st.summary;
      history.push({
        full: `Earlier — ${st.ok ? 'Ran' : 'Failed'} ${st.skill}(${JSON.stringify(st.args)}): ${fenceUntrusted(st.skill, text)}${st.verified === 'confirmed' ? ' [Atlas read it back and confirmed it at the time]' : ''}`,
        compact: `Earlier ${st.ok ? 'ran' : 'failed'} ${st.skill}: ${truncate(text.replace(/\s+/g, ' '), 80)}`,
      });
      if (scanInjection(text).length) for (const t of taintFrom(text)) taint.add(t);
      const meta = seed.sigs[n];
      if (meta?.ok && WRITES.test(st.skill)) alreadyDone.add(meta.sig);
    });
    for (const note of seed.notes) history.push({ full: `Earlier — ${note}`, compact: `Earlier note: ${truncate(note, 80)}` });
    // Continuing after a two-hour checkpoint: what it had done, what was left and what it meant to do next.
    if (seed.checkpoint) history.push({ full: checkpointHistory(seed.checkpoint), compact: '(the last checkpoint: done / still to do / next)' });
    if (seed.inFlight) {
      if (seed.inFlight.safeToRepeat) {
        history.push({ full: `(When it stopped, ${seed.inFlight.skill} was running. It only reads, so running it again is harmless.)`, compact: `(${seed.inFlight.skill} was running)` });
      } else {
        uncertain.add(seed.inFlight.sig);
        history.push({
          full: `(When it stopped, ${seed.inFlight.skill}(${JSON.stringify(seed.inFlight.args)}) was RUNNING. It may or may not have happened. Read the machine to find out (list or read what it would have changed) BEFORE doing it again; if it already happened, move on.)`,
          compact: `(${seed.inFlight.skill} may or may not have happened)`,
        });
      }
    }
  }

  // ── two-hour continuation checkpoints (task/checkpoint.ts) ─────────────────────────────────────────────
  // Between steps only. A summary and a save; the task carries on. Never a pause, never permission.
  const clock = new CheckpointClock(deps.checkpoint?.now, deps.checkpoint?.everyMs);
  const stepText = (st: AgentStepLog) => {
    const target = Object.values(st.args ?? {}).find((v) => typeof v === 'string' && v.trim()) as string | undefined;
    return `${deps.skills.get(st.skill)?.label ?? st.skill}${target ? ` ${truncate(target, 100)}` : ''}`;
  };
  const checkpointNow = () => {
    const unfinished = config.remaining?.(steps) ?? [];
    const last = steps[steps.length - 1];
    const cp = makeCheckpoint({
      at: clock.at(),
      elapsedMs: clock.elapsed(),
      done: steps.filter((st) => st.ok && WRITES.test(st.skill)).map(stepText),
      current: last ? `working on this, and the last step was “${stepText(last)}” (${last.ok ? 'it worked' : 'it failed'})` : undefined,
      unfinished,
      decisions: decided,
      discoveries: steps.filter((st) => st.ok && !WRITES.test(st.skill) && st.summary.trim()).slice(-5).map((st) => `${stepText(st)}: ${truncate(st.summary.replace(/\s+/g, ' '), 100)}`),
      blockers: [...steps.filter((st) => !st.ok).slice(-3).map((st) => `${stepText(st)} failed: ${truncate(st.summary.replace(/\s+/g, ' '), 100)}`), ...refused.slice(-2).map((r) => `refused ${r}`)],
      next: unfinished[0],
    });
    ctx.say(checkpointMessage(goal, cp));
    deps.run?.checkpoint?.(cp);
    clock.mark();
  };

  for (let i = 0; i < config.maxIterations; i++) {
    if (signal?.aborted) return halted();
    if (clock.due()) checkpointNow();
    let action: ProposedAction;
    const queued = queue.shift();
    if (queued) {
      action = queued;
      deps.trace?.({ step: i, note: 'batched read-only call' });
    } else {
      const contextLines = [
        ...Object.entries(config.context),
        ...Object.entries(config.dynamicContext?.({ steps }) ?? {}),
      ].map(([label, value]) => `${label}: ${value}`);
      const actionsLine = config.extraInstruction
        ? `You may ONLY use these actions (${config.extraInstruction}):`
        : 'You may ONLY use these actions:';
      const catalogNow = config.select ? config.select({ goal, recent: history.slice(-3).map((h) => h.compact), steps }) : catalog;
      const verbs = [
        ...(config.discover && discoveries < MAX_DISCOVERIES
          ? [`  {"skill":"${FIND_VERB}","args":{"need":string}} — when none of the actions below fits, describe what you need in a few words and Atlas shows you more of what it can do.`]
          : []),
        ...(config.proposePlan && planTries < MAX_PLAN_TRIES
          ? [`  {"skill":"${PLAN_VERB}","args":{"summary":string,"steps":[{"skill":string,"args":object,"why":string}],"unknowns"?:string[]}} — when you understand the job well enough, END here with the plan: the exact actions, in order, with real arguments you have verified by reading. Nothing in the plan runs until the user approves it. List in "unknowns" anything you could not find out or are assuming. If something blocking is missing, use ${ASK_VERB} instead of planning around a guess.`]
          : []),
        ...(config.askUser && questions < MAX_QUESTIONS
          ? [`  {"skill":"${ASK_VERB}","args":{"question":string,"options"?:string[]}} — ask instead of guessing when the goal refers to something you cannot identify ("it", "that", "those", "the file" with nothing in the goal or the recent context saying which), when two readings would do different things, or when it needs something only the user knows. Do not run a scan or change anything to find out what they meant.`]
          : []),
      ];
      const prompt = [
        `You are Atlas's ${config.role}, working step by step toward one goal.`,
        `Goal: ${goal}`,
        USE_RULES + ' If the goal is like that, reply {"done":true,"summary":...} saying you will not do it.',
        UNTRUSTED_RULE,
        ...(config.permissions ? [config.permissions] : []),
        ...contextLines,
        ...(config.spec ? [renderSpec(config.spec, state)] : []),
        'Reply with JSON only, no prose. One of these shapes:',
        '  {"done":true,"summary":string} — the goal is complete, or cannot be; explain which and why. Do not say it is complete unless a build, test or check has passed since your last change.',
        '  {"skill":string,"args":object,"say"?:string} — one next action to take.',
        ...verbs,
        actionsLine,
        catalogNow,
        '',
        renderHistory(history, budget, keepFull),
      ].join('\n');

      // Native tool calling when the server reports support and the task has a shelf; otherwise (or if refused) text.
      const provider = deps.intelligence?.active();
      const nativeOn = nativeToolsWanted(provider, { off: deps.nativeTools === 'off', refused: nativeRefused, shelf: Boolean(config.shelf) });
      const tools = nativeOn
        ? agentTools(
            (config.shelf?.() ?? []).map((id) => deps.skills.get(id)).filter((k): k is NonNullable<typeof k> => Boolean(k)),
            { find: Boolean(config.discover && discoveries < MAX_DISCOVERIES), ask: Boolean(config.askUser && questions < MAX_QUESTIONS), plan: Boolean(config.proposePlan && planTries < MAX_PLAN_TRIES) },
          )
        : undefined;
      let asked: AgentReply;
      try {
        asked = await untilHalted(askAgent(deps.intelligence, prompt, signal, deps.scale?.contextTokens, tools), signal);
        if (tools && asked.error && /unsupported|tool/i.test(asked.error) && !asked.calls.length) {
          // The server will not take tools: ask again the plain way, and stay there for this task.
          nativeRefused = true;
          deps.trace?.({ step: i, note: `native tools refused (${asked.error}); using text` });
          asked = await untilHalted(askAgent(deps.intelligence, prompt, signal, deps.scale?.contextTokens, undefined), signal);
        } else if (tools && !asked.calls.length && ((asked.error && MALFORMED_CALL.test(asked.error)) || (!asked.error && asked.text !== null && !asked.text.trim()))) {
          // (Also: an EMPTY reply with tools offered. The model answered (Ollama counted the tokens) but nothing
          // readable came back, most likely a garbled call the server dropped silently; it is not a lost connection.)
          // The server could not read the model's own tool call (Ollama: "expected element type <function> but have
          // <parameter>"). Tools work; this one reply was garbled. Ask this step again the plain way; the next step
          // offers tools as usual.
          deps.trace?.({ step: i, note: `model's tool call could not be read (${asked.error}); asking this step as text` });
          asked = await untilHalted(askAgent(deps.intelligence, prompt, signal, deps.scale?.contextTokens, undefined), signal);
        }
      } catch (err) {
        if (err instanceof HaltedError) return halted();
        throw err;
      }
      const reply = asked.text;
      const native: NativeCalls = tools ? readCalls(asked.calls) : { kind: 'none' };
      if (!reply && native.kind === 'none') {
        return finish(
          steps.some((s) => s.ok),
          "I lost the connection to the AI model partway through — here's what I'd done so far.",
          'no-provider',
        );
      }

      deps.trace?.({ step: i, prompt, reply: reply ?? '', ...(native.kind === 'calls' ? { note: `native tool call(s): ${1 + native.rest.length}` } : {}) });
      const parsed: ToolCallParse =
        native.kind === 'calls'
          ? { kind: 'action', action: native.first, notes: [] }
          : native.kind === 'invalid'
            ? { kind: 'invalid', reason: 'not-an-action', detail: native.detail }
            : parseToolCall(reply ?? '');
      if (parsed.kind === 'invalid') {
        malformedStreak += 1;
        if (malformedStreak >= 2) {
          return finish(
            steps.some((s) => s.ok),
            "I couldn't turn that into a clear next step, twice in a row — stopping rather than guessing.",
            'malformed',
          );
        }
        const hint =
          parsed.reason === 'truncated'
            ? 'It was cut off — send ONE short JSON object.'
            : parsed.reason === 'bad-arguments'
              ? `${parsed.detail} — "args" must be a JSON object.`
              : "It wasn't a single valid JSON action — try again.";
        history.push({ full: `(Your last reply was not usable: ${hint})`, compact: '(an unusable reply)' });
        continue;
      }
      malformedStreak = 0;
      action = parsed.action;
      // More than one call in the reply. They run together only if EVERY one is provably read-only and batching is on;
      // otherwise only the first runs (one change per turn) and the model is told the rest did not.
      if (native.kind === 'calls' && (native.rest.length || native.dropped)) {
        const all = [native.first, ...native.rest];
        const together =
          deps.batchReads === true &&
          native.dropped === 0 &&
          all.every((a) => !a.done && a.skill && config.allow(a.skill, deps.skills.get(a.skill)?.domain ?? '') && isBatchable(deps.skills.get(a.skill), (a.args ?? {}) as SkillArgs));
        if (together) {
          queue.push(...native.rest);
          history.push({ full: `(You sent ${all.length} read-only calls together; they run one after the other and each result follows.)`, compact: `(${all.length} reads together)` });
        } else {
          const n = native.rest.length + native.dropped;
          history.push({ full: `(Only your first action runs this turn: one change per turn. The other ${n} call${n === 1 ? ' was' : 's were'} NOT run; send ${n === 1 ? 'it' : 'them'} again, one at a time, if still needed.)`, compact: `(${n} extra call${n === 1 ? '' : 's'} not run)` });
        }
      }
    }

    if (action.done) {
      const summary =
        action.summary?.trim() || (steps.length ? 'Done.' : 'There was nothing to do.');
      // The model's word is not the record. If Atlas's own record shows part of the request uncovered, say so and let
      // it carry on, at most twice; after that the report states plainly what is and is not done.
      const challenge = config.challengeDone?.({ goal, steps, summary });
      if (challenge && challenges < 3) {
        challenges += 1;
        lastClaim = summary;
        history.push({ full: `(Atlas checked your "done" against what actually ran: ${challenge})`, compact: '(done challenged: parts not covered)' });
        continue;
      }
      // "Done" before a single step worked cannot be a build: nothing was created or changed, however
      // the summary reads. A model that says "I created the app" here made the claim up, so it is
      // reported as what it is, and the person is not told something exists that does not.
      // (A goal that asks for no change - "what does this do?" - may honestly finish with no steps.)
      if (!steps.some((s) => s.ok) && /\b(?:build|make|create|write|generate|scaffold|set\s+up|implement|add|fix|change|update|install|convert|rename|refactor)\b/i.test(goal)) {
        return finish(
          false,
          `${summary}\n\n⚠ I did not run a single step that worked, so nothing on this PC was created or changed. Ask again, or give me a more exact folder and description.`,
          'done',
        );
      }
      // The model says it is done, but files changed and nothing has vouched for them. Atlas looks for
      // itself, once, instead of reporting "done, not verified": a problem goes back to the model to
      // fix, and a pass makes the report verified. Costs one local file read, never a model call.
      const folder = config.context['Project folder'];
      if (state.everChanged && !state.verified && !autoChecked && folder && deps.skills.get('project.check') && config.allow('project.check', 'project')) {
        autoChecked = true;
        const checkPlan: Plan = { source: 'ai', intent: 'agent-step', steps: [{ skill: 'project.check', args: { path: folder } }], confidence: 1 };
        const checked = await deps.executor.run(checkPlan, ctx, { mode: deps.getExecutionMode(), signal, verify: deps.verify, isPreapproved: deps.isPreapproved });
        if (checked.halted) return halted();
        const result = checked.outcomes[0];
        const data = result?.data as { ok?: boolean } | undefined;
        const passed = Boolean(result?.ok && data?.ok !== false);
        const text = observationText(result, Boolean(result?.ok));
        steps.push({ skill: 'project.check', args: { path: folder }, ok: passed, summary: truncate(text, 300) });
        state.checked('project-check', passed);
        if (!passed) {
          history.push({
            full: `Atlas ran project.check itself before accepting "done":\n${fenceUntrusted('project.check', text)}\nFix what it found, then say done.`,
            compact: 'project.check (run by Atlas) found problems',
          });
          continue;
        }
      }
      return finish(true, summary, 'done');
    }

    const skillId = action.skill!;
    const domain = deps.skills.get(skillId)?.domain ?? '';
    deps.trace?.({ step: i, note: `action ${skillId} ${JSON.stringify(action.args ?? {}).slice(0, 200)}` });

    // The two verbs. Neither is an action on the machine: one widens what may be chosen, the other asks the person.
    if (skillId === FIND_VERB && config.discover && discoveries < MAX_DISCOVERIES) {
      discoveries += 1;
      unusableStreak = 0;
      const need = String((action.args as { need?: unknown } | undefined)?.need ?? '').trim().slice(0, 200);
      const found = need ? config.discover(need) : '';
      history.push({
        full: found ? `Atlas found these for “${need}” (they are now available):\n${found}` : `Atlas has nothing for “${need || '(nothing said)'}”. Use what is offered, or finish and say what is missing.`,
        compact: `(${FIND_VERB}: ${need.slice(0, 60)})`,
      });
      continue;
    }
    if (skillId === ASK_VERB && config.askUser && questions < MAX_QUESTIONS) {
      questions += 1;
      unusableStreak = 0;
      const a = (action.args ?? {}) as { question?: unknown; options?: unknown };
      const question = String(a.question ?? '').trim().slice(0, 300) || 'What exactly would you like me to do?';
      const options = Array.isArray(a.options) ? a.options.map(String).filter(Boolean).slice(0, 4) : [];
      if (!ctx.clarify) return finish(steps.some((s) => s.ok), question, 'needs-input');
      const answer = await ctx.clarify({
        question,
        choices: [
          ...options.map((o, n) => ({ id: `o${n}`, label: o, value: o })),
          { id: 'other', label: options.length ? 'Something else' : 'Tell me', input: { placeholder: 'Type your answer' } },
        ],
      });
      if (signal?.aborted) return halted();
      const said =
        answer.kind === 'text' ? answer.text : answer.kind === 'choice' ? (options[Number(answer.id.slice(1))] ?? '') : '';
      if (!said.trim()) return finish(steps.some((s) => s.ok), `I stopped here: I needed an answer to “${question}”.`, 'needs-input');
      history.push({ full: `You asked the user: “${question}”. They answered: “${said.slice(0, 300)}”. Carry on with that.`, compact: `(asked the user; answer: ${said.slice(0, 60)})` });
      deps.run?.note?.(`Asked “${question.slice(0, 120)}” — the user answered “${said.slice(0, 120)}”.`);
      decided.push(`asked “${question.slice(0, 100)}”; you answered “${said.slice(0, 100)}”`);
      continue;
    }
    if (skillId === PLAN_VERB && config.proposePlan && planTries < MAX_PLAN_TRIES) {
      planTries += 1;
      unusableStreak = 0;
      const a = (action.args ?? {}) as { summary?: unknown; steps?: unknown; unknowns?: unknown };
      const rawSteps = Array.isArray(a.steps) ? a.steps : [];
      const problems: string[] = [];
      const good: ProposedPlan['steps'] = [];
      if (!rawSteps.length) problems.push('"steps" must list at least one step');
      if (rawSteps.length > MAX_PLAN_STEPS) problems.push(`a plan may have at most ${MAX_PLAN_STEPS} steps`);
      rawSteps.slice(0, MAX_PLAN_STEPS).forEach((entry, n) => {
        const st = (entry ?? {}) as { skill?: unknown; args?: unknown; why?: unknown };
        const id = typeof st.skill === 'string' ? st.skill : '';
        if (!id || !deps.skills.get(id) || !config.proposePlan!.allow(id)) {
          problems.push(`step ${n + 1}: "${id || '?'}" is not an action a plan may use`);
          return;
        }
        const checked = deps.skills.validate(id, (st.args && typeof st.args === 'object' ? st.args : {}) as SkillArgs);
        if (!checked.ok) {
          problems.push(`step ${n + 1} (${id}): ${checked.error}`);
          return;
        }
        const tainted = taintedBy(checked.args, [...taint].filter((t) => !goalLower.includes(t)));
        if (tainted) {
          refused.push(`${id}: ${tainted}`);
          problems.push(`step ${n + 1} (${id}): its arguments contain “${truncate(tainted, 60)}”, which came from text in a tool's output that looked like instructions, not from the user's goal`);
          return;
        }
        const unresolved = unresolvedArg(checked.args);
        if (unresolved) {
          problems.push(`step ${n + 1} (${id}): ${unresolved}`);
          return;
        }
        const vetted = config.vet?.(id, checked.args, goal);
        if (vetted) {
          problems.push(`step ${n + 1} (${id}): ${vetted}`);
          return;
        }
        good.push({ skill: id, args: checked.args, why: typeof st.why === 'string' ? truncate(st.why.replace(/\s+/g, ' ').trim(), 160) : '' });
      });
      if (problems.length || !good.length) {
        history.push({
          full: `(Your plan was not accepted: ${problems.join('; ')}. Fix exactly these and send ${PLAN_VERB} again, or finish and say what blocks it.)`,
          compact: '(plan rejected)',
        });
        continue;
      }
      const unknowns = Array.isArray(a.unknowns) ? a.unknowns.map((x) => truncate(String(x).replace(/\s+/g, ' ').trim(), 160)).filter(Boolean).slice(0, 5) : [];
      const summary = truncate(String(a.summary ?? '').replace(/\s+/g, ' ').trim(), 300) || truncate(goal, 200);
      return finish(true, summary, 'planned', { summary, steps: good, unknowns });
    }
    if (!config.allow(skillId, domain)) {
      deps.trace?.({ step: i, note: 'not offered' });
      if (++unusableStreak >= 4) return finish(steps.some((s) => s.ok), "I couldn't get a usable action from the model four times in a row, so I'm stopping rather than keep asking.", 'malformed');
      history.push({ full: `(${skillId} isn't one of the offered actions — ignored.)`, compact: `(${skillId}: not offered)` });
      continue;
    }

    const check = deps.skills.validate(skillId, (action.args ?? {}) as SkillArgs);
    if (!check.ok) {
      deps.trace?.({ step: i, note: `validation: ${check.error}` });
      if (++unusableStreak >= 4) return finish(steps.some((s) => s.ok), `I couldn't get a usable action from the model four times in a row (the last was rejected: ${check.error}), so I'm stopping rather than keep asking.`, 'malformed');
      history.push({ full: `Tried ${skillId}: rejected — ${check.error}`, compact: `Tried ${skillId}: rejected` });
      continue;
    }

    // Nothing that came out of outside text may steer an action: if the arguments carry an address, path or
    // command that appeared in text which looked like instructions, the action is refused — before it ever
    // reaches an approval card dressed in an attacker's wording.
    const tainted = taintedBy(check.args, [...taint].filter((t) => !goalLower.includes(t)));
    if (tainted) {
      refused.push(`${skillId}: ${tainted}`);
      history.push({
        full: `(Refused ${skillId}: its arguments contain “${truncate(tainted, 80)}”, which came from text in a tool's output that looked like instructions — not from the user's goal. Pick a different step, or finish and tell the user.)`,
        compact: `(refused ${skillId}: came from untrusted text)`,
      });
      continue;
    }

    const vetted = config.vet?.(skillId, check.args, goal);
    if (vetted) {
      refused.push(`${skillId}: ${vetted}`);
      history.push({ full: `(Refused ${skillId}: ${vetted} Pick a different action, or finish and say what is missing.)`, compact: `(refused ${skillId}: not what was asked)` });
      continue;
    }

    // A file written exactly as it already is: nothing would change, so do not spend a step on it.
    if (skillId === 'files.create' && typeof check.args.path === 'string' && written.get(check.args.path.toLowerCase()) === String(check.args.content ?? '')) {
      history.push({
        full: `(${check.args.path} is already written exactly like that — nothing to do. Move on: write the next file, run a check, or say done.)`,
        compact: `(${skillId}: already written)`,
      });
      continue;
    }

    unusableStreak = 0;
    const signature = signatureOf(skillId, check.args);
    const sigHash = hashSignature(signature);
    // After a resume: an action that already worked, or that may have happened, is not run again on the spot. The model
    // is told once and decides with that in mind (it may still insist; the executor then judges it like any step).
    if (!heldBack.has(sigHash) && (alreadyDone.has(sigHash) || uncertain.has(sigHash))) {
      heldBack.add(sigHash);
      const text = alreadyDone.has(sigHash)
        ? `(${skillId} with exactly those arguments already worked before the interruption — it was not run again. Check the result by reading it if you need to, then move on to the next part. If you really need it repeated, send it again.)`
        : `(${skillId} with those arguments was running when the task stopped and may already have happened. It was not run again. Read the machine to see whether it did, then continue. If it did not, send it again.)`;
      history.push({ full: text, compact: `(${skillId}: held back after resume)` });
      deps.run?.note?.(`held back ${skillId}: already done or uncertain after the interruption`);
      continue;
    }
    // Exploring: an identical look that already worked is not repeated. Its result is in the history above; repeating it is
    // how a small model spends its whole budget going round in a circle without ever planning.
    if (config.proposePlan && exploreSeen.has(signature)) {
      history.push({
        full: `(You already ran ${skillId} with exactly those arguments; its result is in the history above. Use it: look at something ELSE if you need more, or end with ${PLAN_VERB} now.)`,
        compact: `(${skillId}: already looked at)`,
      });
      continue;
    }
    if (!config.proposePlan && lookedAt.has(signature)) {
      repeatedLooks += 1;
      if (repeatedLooks >= 3) {
        // Going round in circles is this model's way of being finished, so it gets the same check a "done" gets: an app with
        // no edit button was accepted this way, its requirements never looked at again (2026-12-20).
        const challenge = config.challengeCircles && !circled && lastClaim === undefined ? config.challengeDone?.({ goal, steps, summary: '' }) : null;
        if (challenge) {
          circled = true;
          challenges += 1;
          repeatedLooks = 0;
          history.push({ full: `(You keep looking at things you have already seen. Atlas checked what actually ran: ${challenge})`, compact: '(going in circles: told what to check)' });
          continue;
        }
        // The model's own last "done" (challenged, then re-reading) is what it found: keep it, or the finding is lost
        // and a follow-up ("fix that") has nothing to go on (ct-inspect-then-fix, 2026-11-17). Atlas's report still
        // states what is and is not covered.
        return finish(true, lastClaim ?? "I already have what that shows (above), so I'm stopping here rather than look at the same thing again.", 'done');
      }
      history.push({
        full: `(You already ran ${skillId} with exactly those arguments and nothing has changed since, so it was not run again. It showed: ${truncate(lookedAt.get(signature)!, 300)}\nUse that: if it answers the request, reply {"done":true,"summary":...} now; otherwise look at something ELSE.)`,
        compact: `(${skillId}: already looked at)`,
      });
      continue;
    }
    if (failed.has(signature)) {
      if (config.warnRepeatedFailure && !warnedRepeats.has(signature)) {
        warnedRepeats.add(signature);
        history.push({
          full: `(${skillId} with exactly those arguments already failed, so it was not run again. Try something DIFFERENT, or if nothing else can do it, reply {"done":true,"summary":...} with what you found, what was done and what could not be.)`,
          compact: `(${skillId}: already failed, not repeated)`,
        });
        continue;
      }
      return finish(
        steps.some((s) => s.ok),
        "That's the exact action that already failed — stopping rather than repeat it. Here's where things stand.",
        'repeated-failure',
      );
    }

    if (action.say) ctx.say(action.say);

    const plan: Plan = {
      source: 'ai',
      intent: 'agent-step',
      steps: [{ skill: skillId, args: check.args }],
      confidence: 1,
    };
    // Shown in the activity panel under the task, so the person can follow (and stop) what the agent is doing.
    const label = deps.skills.get(skillId)?.label ?? skillId;
    const shown = ctx.activity?.step(label, describeChange(skillId, check.args).slice(skillId.length).trim() || undefined);
    // Written down BEFORE it is handed over (the task kernel's rule): if Atlas is cut off during this step, recovery
    // knows which step was in flight and whether repeating it could do something new.
    const stepSkill = deps.skills.get(skillId);
    const safeToRepeat = (stepSkill?.riskFor?.(check.args) ?? stepSkill?.risk ?? 'confirm') === 'safe';
    deps.run?.inFlight?.({ skill: skillId, args: check.args, sig: sigHash, safeToRepeat });
    // A step that SHOWS the person a list and returns nothing else (most list-style skills) would otherwise reach the model
    // as "done", with none of the names or paths in it: what the person sees is captured and becomes the observation.
    const listed: string[] = [];
    let listTitle = '';
    const stepCtx: SkillContext = {
      ...ctx,
      showResults: (items, meta) => {
        listTitle = meta?.title ?? listTitle;
        for (const it of items.slice(0, 40)) {
          const p = (it.payload as { path?: unknown } | undefined)?.path;
          listed.push(`• ${it.title}${it.subtitle ? ` — ${it.subtitle}` : ''}${typeof p === 'string' ? ` [${p}]` : ''}`);
        }
        ctx.showResults?.(items, meta);
      },
    };
    const outcome = await deps.executor.run(plan, stepCtx, { mode: deps.getExecutionMode(), signal, verify: deps.verify, isPreapproved: deps.isPreapproved });
    if (outcome.halted) {
      shown?.failed('stopped');
      return halted();
    }
    const stepOutcome = outcome.outcomes[0];
    if (stepOutcome?.ok) shown?.done();
    else shown?.failed(stepOutcome?.skipped ? 'declined' : undefined);

    if (stepOutcome?.skipped) {
      return finish(
        steps.some((s) => s.ok),
        'Stopped there, as asked.',
        'declined',
      );
    }

    const ok = Boolean(stepOutcome?.ok);
    let resultText = observationText(stepOutcome, ok);
    if (ok && listed.length && (resultText === 'done' || !resultText.trim())) resultText = truncate(`${listTitle ? `${listTitle}:\n` : ''}${listed.join('\n')}`, 2000);
    const summary = truncate(resultText, 300);
    const logged: AgentStepLog = { skill: skillId, args: check.args, ok, summary, ...(stepOutcome?.verified ? { verified: stepOutcome.verified, evidence: stepOutcome.evidence } : {}) };
    steps.push(logged);
    if (config.proposePlan && ok) exploreSeen.add(signature);
    // Only looks whose answer changes when Atlas changes something (files, code, git). A window list or a screen read is
    // polled on purpose: it changes by itself.
    if (ok && /^(?:files|code|git)\./.test(skillId) && isBatchable(deps.skills.get(skillId), check.args)) lookedAt.set(signature, resultText);
    else lookedAt.clear(); // a change (or a failure) may make the same look show something new
    deps.run?.step?.(logged, { sig: sigHash, safeToRepeat, ...(ok && WRITES.test(skillId) ? { changed: describeChange(skillId, check.args) } : {}) });

    // What changed, and what vouches for it — from the executor's result, not from the model's description.
    if (ok && WRITES.test(skillId)) {
      changed.push(describeChange(skillId, check.args));
      state.changed();
      if (skillId === 'files.create' && typeof check.args.path === 'string') {
        written.set(check.args.path.toLowerCase(), String(check.args.content ?? ''));
      }
      // The project is different now, so an action that failed before (the build, the tests) is worth running again —
      // that is exactly how a fix is proved. Only an UNCHANGED project makes a repeat pointless.
      failed.clear();
    }
    const checkRule = CHECKS.find(([re]) => re.test(skillId));
    if (checkRule) {
      const data = stepOutcome?.data as { ok?: boolean; result?: { ok?: boolean } } | undefined;
      // build.diagnose and project.check answer ok=true even when what they found is a failure; their data says which.
      const passed = skillId === 'build.diagnose' ? Boolean(ok && data?.result?.ok) : skillId === 'project.check' ? Boolean(ok && data?.ok) : ok;
      state.checked(checkRule[1](check.args), passed);
    }

    // Anything instruction-like in the output is remembered as data, and what it pointed at is tainted.
    const findings = scanInjection(resultText);
    if (findings.length) for (const t of taintFrom(resultText)) taint.add(t);

    const hint = config.hintFor?.(skillId, resultText, ok);
    let line = `${ok ? 'Ran' : 'Failed'} ${skillId}(${JSON.stringify(check.args)}): ${fenceUntrusted(skillId, resultText)}`;
    if (hint) line += `\nAtlas's hint: ${hint}`;
    // What kind of failure this is decides what kind of recovery fits (`failure.ts`); an
    // unclassified one gets no advice rather than a guess.
    if (!ok) {
      const kind = classifyFailure(resultText);
      if (kind !== 'unknown') line += `\nAtlas's recovery note (${kind}): ${recoveryFor(kind).hint}`;
    }

    // The same failure again and again, whatever the action: change approach, then stop.
    let nudge = '';
    if (!ok) {
      failedTotal += 1;
      if (config.maxFailures && failedTotal >= config.maxFailures) {
        history.push({ full: line, compact: `Failed ${skillId}` });
        return finish(
          steps.some((s) => s.ok),
          `${failedTotal} actions have failed, so I'm stopping rather than keep trying. The last failure:\n${truncate(resultText, 300)}`,
          'repeated-failure',
        );
      }
      failed.add(signature);
      const key = failureKey(resultText);
      const n = (failures.get(key) ?? 0) + 1;
      failures.set(key, n);
      if (n >= 3) {
        history.push({ full: line, compact: `Failed ${skillId}` });
        return finish(
          steps.some((s) => s.ok),
          `The same problem came back ${n} times, so more of the same won't fix it. I'm stopping here rather than loop — the last failure was:\n${truncate(resultText, 400)}`,
          'repeated-failure',
        );
      }
      if (n === 2) nudge = "\nAtlas's note: this is the same failure as before. Try a different approach (read the file involved, look the error up with a documentation search, or change a different cause) — don't repeat the same fix.";
    }
    history.push({ full: line + nudge, compact: `${ok ? 'Ran' : 'Failed'} ${skillId}: ${truncate(resultText.replace(/\s+/g, ' '), 100)}` });
  }

  return finish(
    steps.some((s) => s.ok),
    `I made ${steps.filter((s) => s.ok).length} of ${steps.length} step${steps.length === 1 ? '' : 's'} work but ran out of steps before finishing.`,
    'budget',
  );
}
