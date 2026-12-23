/**
 * The engine kernel. One entry point: `engine.ask(text, io)`.
 *
 * ── The pipeline ────────────────────────────────────────────────────────────
 *
 *   text ─▶ 1. grammar    deterministic, instant, offline. Handles most of it.
 *           2. policy     may Atlas act on this at all? Refusals stop here,
 *                         before anything is typed, opened or played.
 *           3. triage     is this an instruction at all, or a question?
 *           4. AI plan    only for novel phrasing. Strict JSON, validated
 *                         against the registry before a single step runs.
 *           5. conversation  anything left over.
 *
 * Each tier is cheaper and more certain than the one after it, so the common
 * case never pays for the rare one. Turn every provider off and tiers 1–3 still
 * work completely — that is the whole point of the ordering.
 *
 * ── The io object ───────────────────────────────────────────────────────────
 * The engine renders nothing. It is handed `say`/`confirm`/`showResults`, so a
 * desktop window, a command bar, a tray popover and a test all drive the same
 * engine without it knowing which. Adding a surface means supplying an io, not
 * changing anything here.
 *
 * ── Halting ─────────────────────────────────────────────────────────────────
 * `halt()` aborts every run in flight. It is not how the emergency stop
 * *works* — that happens natively, below this, before this method is even
 * called (see `models/halt.ts` in `@atlas/core`). It is how the engine stops
 * *thinking about* what was just stopped: no further step, no further model
 * call, no reply to a request the person has already abandoned. Every wait
 * goes through `untilHalted`, so a run ends within a turn of the event loop
 * whatever it was waiting on.
 */

import { classifyNoise, noiseReply } from './noise';
import type {
  Clarification,
  ClarifyAnswer,
  ExecutionMode,
  IntelligenceProvider,
  IntelligenceRegistry,
  Plan,
  PlanOutcome,
  PlanStep,
  ResultRow,
  Skill,
  ConfirmOptions,
  SkillArgs,
  SkillContext,
  VoiceProfile,
} from '@atlas/core';
import {
  ATLAS_ROLE_META,
  DEFAULT_ATLAS_ROLE,
  DEFAULT_EXECUTION_MODE,
  canConverse,
  HaltController,
  HaltedError,
  untilHalted,
} from '@atlas/core';
import type { HaltSignal, ReviewPayload, SketchPayload } from '@atlas/core';
import { describeProviderFailure } from './cloud-limits';
import { ModelGateway } from './gateway/plan';
import type { Route } from './gateway/route';
import { Bus } from './bus';
import { Grammar, quotedTexts, waitForOpenedApps } from './planner/grammar';
import { Executor } from './planner/executor';
import type { ProbeRunner } from './verify/probes';
import type { TaskHost } from './task/kernel';
import { SkillRegistry } from './skills/registry';
import { createPhrasing, type Phrasing } from './phrasing';
import { WorkingMemory } from './working-memory';
import { routeQuestion, type ResearchCategory } from './web/router';
import { readQuestion, type QuestionShape } from './general/shape';
import { SKETCH_NOTE, SKETCH_NO_MODEL, SKETCH_NO_PHOTOS, extractSvg, readSketchRequest, sanitizeSvg, sketchPrompt, sketchRetryPrompt, type SketchRequest } from './general/sketch';
import { answerGeneral, nothingFoundText } from './general/answer';
import { describeRun, type AgentRunStore } from './agent/run-state';
import { rewriteQuery } from './web/query';
import { resultRows } from './skills/web-search-skills';
import { gatherEvidence } from './web/pipeline';
import { buildEvidencePrompt, formatEvidenceFallback, formatEvidenceFooter } from './web/evidence';
import { refusalFor, screenRequest } from './safety/content-policy';
import { ShortTermMemory, type MemoryObject, type RecordedStep, type Resolution, type ShortTermSnapshot } from './memory/short-term';
import { renameFollowUp } from './memory/follow-up-rename';
import { USE_RULES } from './safety/use-rules';
import { normalizeRequest, unwrapQuoted } from './text/normalize';
import { buildSentenceFor, isBuildItRedirect, openTargetOf } from './text/build-redirect';
import { readSmallTalk } from './text/smalltalk';
import { correctLeadingVerb } from './text/verb-typo';
import { paraphraseCandidates } from './planner/paraphrase';
import { CapabilityIndex } from './capabilities';
import { aboutThisMachine, isDetailedBrief, shouldRouteToAgent, trustPlan, unservedClauses } from './universal/router';
import { untouchedPaths } from './universal/loop';
import { namedDestinations } from './planner/named-destinations';
import { reporterFor, type ActivityEvent } from './planner/executor';
import { allTemplates } from './templates';
import { answerKnowledge, isProductNews, unbackedClaims, notInDocsModelUnreachable, notInDocsNoModel, type KnowledgeDeps } from './knowledge';

/**
 * What the chat model is told when an instruction reached it unresolved.
 *
 * Left alone, a model asked to "create a folder" answers as a general chatbot:
 * "I can't access your file system, here is how to do it yourself" — which is
 * true of the model and false of Atlas, whose own tools do exactly that. The
 * model still cannot act (nothing here gives it a way to), so this only
 * corrects what it says about Atlas and points the person at wording that
 * Atlas's tools do understand. One short paragraph, sent only for
 * instruction-shaped requests, so ordinary chat is neither slowed nor steered.
 */
const ACTION_CONTEXT =
  'You are Atlas, a Windows desktop assistant. Atlas itself carries out actions on this PC ' +
  '(open apps and files, create folders and files, search, and more) with its own tools; you ' +
  'only write the reply. Do not say Atlas cannot control the computer, and do not give ' +
  'command-line tutorials. If the request was not carried out, say Atlas did not catch the ' +
  'exact wording, and suggest a precise phrasing with a full folder path, for example: ' +
  'create a folder called Notes in D:\\Dev. Keep it to a sentence or two. ' +
  USE_RULES;

/**
 * A message that is about the assistant itself ("what can you do", "are you able to...", "your
 * name"). Those get Atlas's identity facts so the model answers as Atlas, accurately; anything
 * else is passed through untouched.
 */
const SELF_REFERENCE = /\b(?:you|your|yours|yourself|atlas)\b/i;

/** How the engine talks back. Supplied by whatever surface is driving it. */
export interface EngineIO {
  /**
   * `aloud: false` means show it but do not read it out — see
   * `SkillResult.aloud`. Surfaces that cannot speak may ignore it entirely.
   */
  say(text: string, options?: { aloud?: boolean; review?: ReviewPayload; sketch?: SketchPayload }): void;
  confirm(question: string, detail?: string, options?: ConfirmOptions): Promise<boolean>;
  /** See `SkillContext.offerFolder`. */
  offerFolder?(args: SkillArgs): Promise<boolean>;
  /**
   * Ask what a request left out, with choices — see `@atlas/core`'s
   * `models/clarify.ts`. Optional: a surface that cannot ask leaves it unset,
   * and Atlas then says the question in words and stops instead of guessing.
   */
  clarify?(question: Clarification): Promise<ClarifyAnswer>;
  showResults?(items: ResultRow[], meta?: { title?: string; subtitle?: string; private?: boolean }): void;
  /** Streaming conversation, when the surface supports it. */
  stream?(): { append(chunk: string): void; finish(full: string): void } | null;
  typing?(on: boolean): void;
}

export type AskOutcome =
  | { ok: boolean; mode: 'command'; plan: Plan; outcome: PlanOutcome }
  | { ok: false; mode: 'halted' }
  | {
      ok: boolean;
      mode: 'chat';
      text?: string;
      error?: string;
      /** Who wrote the reply: a connected model, or Atlas's own words. Only counted, never branched on. */
      via?: 'model' | 'atlas';
    };

/** Per-message choices from the person, as opposed to how the engine was built. */
export interface AskOptions {
  /** "Think longer": extended thinking and a fuller answer, where the model has that. */
  thinkLonger?: boolean;
}

/**
 * Sent ahead of the prompt when the person turned on "Think longer". Models
 * with a thinking mode also get it switched on (see `deeper` on the provider
 * port); this line is what reaches the ones without, and it is honest about
 * what it asks for — a fuller answer, not a promise of a better one.
 */
const DEEPER_ASK =
  'Take your time. Work through this carefully, and give a thorough, detailed answer.';

/**
 * Sent ahead of a SHORT definition question ("what is a lagoon?", "who is Ada Lovelace?").
 *
 * Two reasons, both seen on a real machine. SPEED: on a CPU-only local model, time is almost
 * entirely the length of the reply, so "what is lagoon?" took 35+ seconds to produce an encyclopaedia
 * paragraph nobody asked for; three sentences is a fraction of that. AMBIGUITY: a one-word question
 * usually has several meanings ("lagoon" is also a theme park), and the longest answer for the
 * wrong one is the worst result, so the model is asked to name the other meanings in one closing
 * line instead of guessing silently. Never sent with "Think longer", for an instruction, or for a
 * question that asks for an explanation (why/how) — those want the room.
 */
const BRIEF_ASK =
  'Answer briefly: one to three plain sentences, with no headings or lists. If the term has more than one common meaning, give the most likely one first and name the others in a short closing line, so it is easy to say which one was meant.';

/**
 * 2.10: the model decides when its own knowledge is not enough. Sent ahead of an ordinary question when Atlas can
 * search. The reply is held for its first few characters: `LOOKUP: <query>` means "check first", and Atlas runs its
 * usual evidence pipeline (the same search providers, source check and untrusted-text handling as every lookup) and
 * asks again with the sources. Anything else is the answer and streams as before, so a question the model knows
 * costs nothing extra. This is what replaces patching individual terms: the model says what it does not know.
 */
export const LOOKUP_ASK =
  'If a good answer needs facts you do not reliably know (an unfamiliar name, product, tool, command or term, or anything that may have changed recently), reply with only this line: LOOKUP: <a short web search query>. Otherwise answer directly.';
/** A command that names nothing but a pronoun: "clean it up", "fix that", "delete those". */
const BARE_REFERENCE = /^\s*(?:please\s+)?(?:[a-z]+)\s+(?:it|this|that|them|those|these)(?:\s+(?:up|out|off|away|now|again|please|for me))*\s*[.!]*$/i;
const LOOKUP_REPLY = /^\s*LOOKUP:\s*(.+)/i;
/** A tool name a model was trained to search the web with (gpt-oss's `browser.search` / `web.run`, and the like). */
const SEARCH_TOOL_NAME = /search|brows|web|lookup/i;
/** What Atlas says when the model sent back nothing at all: silence would look like Atlas ignoring the person. */
export const EMPTY_MODEL_REPLY = "I didn't get an answer back from the model that time. Try asking again, or put it another way.";

/**
 * 2.10: some models (gpt-oss) search with a browsing tool of their own training instead of the `LOOKUP:` line, even
 * when no tools were offered: the reply is empty and carries a call to e.g. `web.run`. That is the same request
 * ("check first"), so it is read as one. The query comes from the call's arguments when it has one, otherwise the
 * person's own words. Null when no call looks like a search (nothing is run either way: Atlas only searches).
 */
export function lookupFromStrayCalls(calls: readonly { name: string; arguments: unknown }[], heard: string): string | null {
  const call = calls.find((c) => SEARCH_TOOL_NAME.test(c.name));
  if (!call) return null;
  let args: unknown = call.arguments;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = { query: args };
    }
  }
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const first = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return first(v[0]);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return first(o.q ?? o.query);
    }
    return '';
  };
  let query = first(a.query ?? a.q ?? a.search_query ?? a.search);
  if (!query && typeof a.commentary === 'string') query = /["'“‘]([^"'”’]{3,})["'”’]/.exec(a.commentary)?.[1] ?? '';
  query = (query || heard).replace(/\s+/g, ' ').trim().slice(0, 200);
  return query || null;
}
/** "Continue" on its own: picks up an interrupted task only when one exists (see `askWith`). */
export const BARE_CONTINUE = /^\s*(?:ok(?:ay)?,?\s+|yes,?\s+)?(?:please\s+)?(?:continue|keep\s+going|carry\s+on|go\s+on|resume)(?:\s+please)?\s*[.!?]*\s*$/i;
/** Why an agent task stopped, in words, for short-term memory's "not done yet". */
const STOP_WORDS: Record<string, string> = {
  budget: 'it ran out of steps',
  'no-provider': 'the connection to the model was lost',
  malformed: 'the model gave unusable replies',
  'repeated-failure': 'the same step kept failing',
  declined: 'the user said no to a step',
  halted: 'the user stopped it',
  'needs-input': 'it needed an answer from the user',
};
/** "What are you keeping in mind?" — the conversation's short-term memory, not the long-term "what do you remember". */
export const SHOW_SHORT_TERM =
  /^\s*(?:hey\s+atlas,?\s+)?(?:what\s+(?:are\s+you|you're)\s+keeping\s+in\s+mind|what(?:'s|\s+is)\s+(?:in|on)\s+your\s+(?:short[-\s]term\s+memory|mind)|what\s+do\s+you\s+remember\s+(?:about\s+|from\s+)?(?:this|our)\s+conversation|show\s+(?:me\s+)?your\s+short[-\s]term\s+memory)\s*(?:right\s+now|now)?\s*[?.!]*$/i;
/** "Forget that" — let go of this conversation's short-term memory. Long-term "forget that my X" is not this. */
export const CLEAR_SHORT_TERM =
  /^\s*(?:please\s+|ok(?:ay)?,?\s+)?(?:forget\s+(?:that|it|this|all\s+(?:of\s+)?that|what\s+we\s+(?:just\s+)?(?:did|were\s+doing|talked\s+about)|this\s+conversation|everything\s+(?:from\s+)?(?:this\s+conversation|we\s+(?:just\s+)?did))|clear\s+your\s+short[-\s]term\s+memory)\s*[?.!]*$/i;

/**
 * A short follow-up that only makes sense with the previous request: "fix that", "what does it say?", "actually,
 * call it ideas.txt instead", "now run the tests". Only consulted when no rule understood the sentence on its own.
 */
const REFERS_BACK =
  /\b(?:that|those|it|its|them|they|this|these|the\s+same|instead|there|the\s+(?:issues?|problems?|errors?|bugs?|ones?|files?|results?|first|second|last))\b|^\s*(?:now|actually|also|and|then|ok(?:ay)?|so|but|great|go\s+ahead)\b/i;

/** "why you failed to create …", "what you just changed": about Atlas's own last request, so its record is needed. */
const ABOUT_WHAT_ATLAS_DID = /\byou\s+(?:just\s+)?(?:failed|couldn['’]?t|could\s+not|didn['’]?t|did|made|created|changed|stopped)\b/i;

export function refersBack(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return words > 0 && words <= 14 && REFERS_BACK.test(text);
}

/** A short "what/who is X" or "define X": the shape that has a short right answer. */
const SHORT_DEFINITION =
  /^\s*(?:(?:what|who)(?:'s|\s+is|\s+are|\s+was|\s+were)\s+(?:an?\s+|the\s+)?\S|define\s+\S|what\s+does\s+.{1,40}\s+mean\b|tell\s+me\s+about\s+\S)/i;

export function wantsBriefAnswer(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return words > 0 && words <= 10 && SHORT_DEFINITION.test(text);
}

export interface EngineOptions {
  skills: SkillRegistry;
  grammar: Grammar;
  bus?: Bus;
  intelligence?: IntelligenceRegistry;
  /** Below this, a plan is described rather than run. */
  confidenceThreshold?: number;
  /** Shapes how the executor phrases its own messages (confirmations, failures). */
  voice?: VoiceProfile;
  /**
   * Must be the same instance handed to `createCoreGrammar()`, so a result
   * list rendered here is visible to the grammar rules that resolve "it" and
   * "the second one" against it. Defaults to a fresh, empty one — which just
   * means those rules never have anything to resolve, not an error.
   */
  working?: WorkingMemory;
  /**
   * This conversation's short-term memory (2.10). Defaults to a fresh one per Engine. Never persisted; see
   * `memory/short-term.ts`.
   */
  shortTerm?: ShortTermMemory;
  /**
   * Read at the moment each plan runs, not captured at construction — cycling
   * modes (Shift+Tab) has to take effect on the very next thing Atlas does,
   * not the next time the engine happens to be rebuilt. A function rather
   * than a value for exactly that reason; see `useAtlas`'s `speechRef` for
   * the same pattern applied to speech preferences.
   */
  getExecutionMode?: () => ExecutionMode;
  /** Forwarded to the executor unchanged — see `ExecutorOptions.isPreapproved`'s doc comment. */
  isPreapproved?(skill: Skill, args: SkillArgs): Promise<boolean>;
  /**
   * Reads the machine back after a skill that declares how (`Skill.verify`). Forwarded to the
   * executor; omit it and Atlas reports actions as done, never as confirmed.
   */
  probes?: ProbeRunner;
  /**
   * The person's routing choices, read when a model is about to be asked (so a change takes
   * effect on the next request). Today there is one: whether a *cloud* model may be asked to turn
   * an instruction into a plan. It defaults to yes, which is how Atlas has always behaved; turning
   * it off keeps a cloud model to conversation and the deterministic planner does the rest.
   * It can only ever make Atlas ask a model *less*, never choose a different provider.
   */
  /**
   * Atlas's built-in knowledge (docs/PLAN-2.0.3.md §K). When present, a question about Nova or Atlas is
   * answered from the signed knowledge pack, and from Nova's public pages when it is about something current,
   * before any model or web search is needed. Absent means that tier does not exist and nothing changes.
   */
  knowledge?: KnowledgeDeps;
  /**
   * Where interrupted agent tasks are kept (agent/run-state.ts). When present, "resume my task" picks the latest one
   * up again. Absent: that phrase means nothing special and every request behaves exactly as before.
   */
  agentRuns?: AgentRunStore;
  routing?: {
    cloudPlanning?: () => boolean;
    /**
     * Whether the Universal Agent is switched on (Settings → Intelligence). Absent means OFF: nothing is offered.
     * Read at the moment of the request, so flipping the switch takes effect on the next sentence.
     */
    universalAgent?: () => boolean;
    /**
     * Whether the agent skill explores read-only and then presents ONE plan in Plan First (it was given a plan runner).
     * When true, Plan First does not ask "Work this out step by step?" first: exploring only reads, and the plan card
     * that follows is the approval. Absent: the old card is shown, as before.
     */
    planFirstExplores?: () => boolean;
    /**
     * The highest route the one-shot planner may use (`gateway/route.ts`). It can only LOWER the route the model's
     * capabilities allow (tools > schema > text), never raise it. Absent: capabilities decide, as before. For
     * per-model measurement, and a way to keep a model off a route it handles worse.
     */
    plannerRouteCeiling?: () => Route | undefined;
  };
}

/** "resume my task", "continue where you left off", "pick up the interrupted job". */
const RESUME_TASK = /^\s*(?:please\s+)?(?:(?:resume|continue|carry\s+on\s+with|pick\s+up|finish)\s+(?:my\s+|the\s+|that\s+)?(?:last\s+|previous\s+|interrupted\s+|unfinished\s+|stopped\s+)?(?:task|job)|(?:continue|carry\s+on|pick\s+up)\s+where\s+(?:you|we)\s+(?:left\s+off|stopped))\s*[.!?]*\s*$/i;

export class Engine {
  readonly skills: SkillRegistry;
  readonly grammar: Grammar;
  readonly bus: Bus;
  private readonly executor: Executor;
  /** How a plan is asked for from a connected model (gateway/plan.ts). Reads; never runs. */
  private readonly gateway: ModelGateway;
  private readonly routing: NonNullable<EngineOptions['routing']>;
  private readonly intelligence?: IntelligenceRegistry;
  private readonly knowledge?: KnowledgeDeps;
  private readonly agentRuns?: AgentRunStore;
  private readonly threshold: number;
  private readonly working: WorkingMemory;
  /**
   * Shared with the executor rather than built twice. Both of them speak as
   * Atlas, so both have to agree about his name and tone — which is the whole
   * reason `phrasing.ts` exists.
   */
  private readonly phrasing: Phrasing;
  /**
   * The chosen role's one-line writing style, put ahead of a conversational
   * prompt. Undefined for the default role, so nothing is added to what it
   * has always sent. Wording only — see `atlas-role.ts`.
   */
  private readonly styleNote: string | undefined;
  private readonly atlasName: string;
  private readonly userName: string | undefined;
  private readonly probes: ProbeRunner | undefined;
  private readonly getExecutionMode: () => ExecutionMode;
  private readonly isPreapproved?: (skill: Skill, args: SkillArgs) => Promise<boolean>;
  /** One per run in flight. A Set because `run` (a button) can overlap `ask`. */
  private readonly live = new Set<HaltController>();
  /** The last plan that ran, for "do that again". Never a repeat or an undo itself. */
  private lastPlan: Plan | null = null;
  private capIndex: CapabilityIndex | null = null;
  /** How to put the last reversible change back, for "undo that". Cleared by anything else. */
  private lastUndo: { skill: string; args: SkillArgs; label: string } | null = null;
  /** What the previous request asked to open ("Nova.Play"), so "there is no app, build it" has a subject. */
  private lastOpenTarget: string | null = null;
  /** Nesting depth of `followUp` requests; one is allowed, so a skill can never start a loop. */
  private followUpDepth = 0;
  /**
   * 2.10 task continuity: what the last request was and what came of it, so "fix that" or "what does it say?" can be
   * understood. Atlas's own record (the request, the steps that ran, what they reported), never the model's claims
   * alone, and it expires: a follow-up an hour later is a new conversation.
   */
  private readonly shortTerm: ShortTermMemory;
  /** This request's number in the conversation's short-term memory (0 = none yet). */
  private currentRequest = 0;

  constructor(options: EngineOptions) {
    this.skills = options.skills;
    this.grammar = options.grammar;
    this.bus = options.bus ?? new Bus();
    this.intelligence = options.intelligence;
    this.knowledge = options.knowledge;
    this.agentRuns = options.agentRuns;
    this.threshold = options.confidenceThreshold ?? 0.5;
    this.working = options.working ?? new WorkingMemory();
    this.shortTerm = options.shortTerm ?? new ShortTermMemory();
    this.phrasing = createPhrasing(options.voice);
    this.atlasName = options.voice?.atlasName?.trim() || 'Atlas';
    this.userName = options.voice?.userName?.trim() || undefined;
    const role = options.voice?.role;
    this.styleNote =
      role === 'custom'
        ? options.voice?.customStyle?.replace(/\s+/g, ' ').trim().slice(0, 200) || undefined
        : role && role !== DEFAULT_ATLAS_ROLE
          ? ATLAS_ROLE_META[role]?.style
          : undefined;
    this.executor = new Executor(this.skills, this.phrasing);
    this.routing = options.routing ?? {};
    this.gateway = new ModelGateway(this.skills, { useRules: USE_RULES, routeCeiling: () => this.routing.plannerRouteCeiling?.() });
    this.getExecutionMode = options.getExecutionMode ?? (() => DEFAULT_EXECUTION_MODE);
    this.isPreapproved = options.isPreapproved;
    this.probes = options.probes;
  }

  /**
   * What the task kernel runs its steps through: this engine's own `run` — the one validated
   * executor — plus the mode and the plan-card wording. Nothing here executes anything itself.
   */
  taskHost(): TaskHost {
    return {
      run: (plan, io, extra) => this.run(plan, io, extra),
      mode: () => this.getExecutionMode(),
      ...(this.probes ? { verify: (probes) => this.probes!(probes) } : {}),
      planApproval: (steps) => this.phrasing.planApproval(steps),
    };
  }

  /** The one thing every `executor.run(...)` call site below shares. */
  private executorOptions(signal: HaltSignal) {
    return {
      mode: this.getExecutionMode(),
      isPreapproved: this.isPreapproved,
      verify: this.probes,
      signal,
      // Straight onto the bus: the executor reports, the engine publishes,
      // and whatever is watching decides what a step looks like. Nothing here
      // knows a disclosure arrow exists.
      onActivity: (event: ActivityEvent) => this.bus.emit('activity:step', event),
    };
  }

  /**
   * "do that again" / "undo that". Both are answered here, not by a rule: they
   * mean "the previous thing", which only the engine knows. Each becomes an
   * ordinary plan and goes through the same executor — so a repeated delete asks
   * again, and an undo is judged by its own risk like any other step.
   */
  private interceptRepeat(raw: string, io: EngineIO): Plan | 'nothing' | null {
    const AGAIN =
      /^\s*(?:please\s+)?(?:do|run|repeat|redo|try)\s+(?:that|it|the\s+(?:last|same)(?:\s+(?:thing|one|command))?)\s*(?:again|once\s+more)?\s*[?.!]*$|^\s*(?:again|once\s+more|same\s+again|try\s+again|repeat(?:\s+that)?|redo(?:\s+that)?)\s*[?.!]*$/i;
    const UNDO =
      /^\s*(?:please\s+)?undo(?:\s+(?:that|it|the\s+last\s+(?:thing|change|one)))?\s*[?.!]*$|^\s*(?:take\s+(?:that|it)\s+back|put\s+it\s+back|revert(?:\s+that)?|change\s+it\s+back)\s*[?.!]*$/i;
    if (AGAIN.test(raw)) {
      if (!this.lastPlan) {
        io.say("There's nothing to repeat yet.");
        return 'nothing';
      }
      return { ...this.lastPlan, intent: 'again' };
    }
    // Only when there is a reversible change to undo; otherwise "undo that" is the
    // file journal's, which the grammar still handles.
    if (UNDO.test(raw) && this.lastUndo) {
      const u = this.lastUndo;
      return { source: 'direct', intent: 'undo', steps: [{ skill: u.skill, args: u.args }], confidence: 1 };
    }
    return null;
  }

  /**
   * A finished plan can hand over to a new request: its last step reports `data.followUp`, a
   * sentence ("build me an app called X"). It is asked exactly as if it had been typed, so the same
   * templates, questions and gates apply — a skill never gets a side door around them.
   */
  private followUpOf(outcome: PlanOutcome): string | null {
    if (!outcome.ok) return null;
    const data = outcome.outcomes[outcome.outcomes.length - 1]?.data;
    const next = (data as { followUp?: unknown } | undefined)?.followUp;
    return typeof next === 'string' && next.trim() && this.followUpDepth === 0 ? next.trim() : null;
  }

  private async followUp(text: string, io: EngineIO, signal: HaltSignal, options: AskOptions): Promise<AskOutcome> {
    this.followUpDepth += 1;
    try {
      return await this.askWith(text, io, signal, options);
    } finally {
      this.followUpDepth -= 1;
    }
  }

  /**
   * Keep what a request did in the conversation's short-term memory, for a follow-up that refers back to it. Atlas's
   * own record: the arguments of the steps that ran and what each reported, never the model's claims.
   */
  private rememberTask(_request: string, plan: Plan, outcome: PlanOutcome): void {
    // An agent task's own record of each step (full paths and all), rather than the one `agent.solve` step around it.
    const agentSteps = outcome.outcomes.flatMap((o) => {
      const steps = (o.data as { steps?: Array<{ skill: string; args: SkillArgs; ok: boolean; summary?: string; verified?: 'confirmed' | 'unconfirmed' }> } | undefined)?.steps;
      return o.skill === 'agent.solve' && Array.isArray(steps) ? steps : [];
    });
    const steps: RecordedStep[] = agentSteps.length
      ? agentSteps.map((st) => ({ skill: st.skill, args: st.args, ok: st.ok, report: st.summary, ...(st.verified ? { verified: st.verified } : {}) }))
      : outcome.outcomes.map((o, i) => ({ skill: o.skill, args: plan.steps[i]?.args ?? {}, ok: o.ok, report: o.message, error: o.error }));
    // An agent's own final message is its conclusion (what it found); for a plain plan the steps' reports say it all.
    const conclusion = agentSteps.length ? outcome.outcomes.find((o) => o.skill === 'agent.solve')?.message : undefined;
    this.shortTerm.recordSteps(steps, conclusion);
    // An agent task that stopped before the end leaves something open.
    for (const o of outcome.outcomes) {
      const data = o.data as { stoppedBecause?: string; goal?: string } | undefined;
      if (o.skill === 'agent.solve' && data?.stoppedBecause && data.stoppedBecause !== 'done' && data.stoppedBecause !== 'planned') {
        const goal = String(plan.steps[0]?.args?.goal ?? '').trim();
        // Said so it cannot be read as "do all of that again": what already worked is listed as done, separately.
        const did = steps.some((st) => st.ok);
        this.shortTerm.recordOpen(
          `“${goal.slice(0, 120)}” was interrupted (${STOP_WORDS[data.stoppedBecause] ?? data.stoppedBecause})${did ? '; the steps that worked are listed above as already done, so only what is missing is left' : ''}`,
        );
      }
    }
  }

  /** Earlier in this conversation, as context for a follow-up, or null when there is nothing recent. */
  private previousTask(): string | null {
    return this.shortTerm.render({ forRequest: this.currentRequest });
  }

  /**
   * "call it ideas.txt" when the previous request made or changed exactly one file: rename that file, from Atlas's own
   * record. Null (and nothing done) whenever any part does not fit: the message says more than the rename, the name
   * carries a path, "it" is not exactly one file the previous request made or changed, or renaming is not available.
   */
  private async renameJustMade(text: string, resolution: Resolution, ctx: SkillContext, signal: HaltSignal): Promise<AskOutcome | null> {
    const newName = renameFollowUp(text);
    if (!newName || resolution.status !== 'one' || resolution.objects.length !== 1) return null;
    const target = resolution.objects[0]!;
    if (target.kind !== 'file' && target.kind !== 'path') return null;
    if (!['created', 'changed', 'renamed-to', 'moved-to', 'copied-to'].includes(target.how)) return null;
    const oldName = target.ref.slice(Math.max(target.ref.lastIndexOf('\\'), target.ref.lastIndexOf('/')) + 1);
    if (oldName === newName) return null;
    const skill = this.skills.get('files.rename');
    if (!skill || !this.skills.isAvailable(skill)) return null;
    const plan: Plan = { source: 'grammar', intent: 'rename-follow-up', steps: [{ skill: 'files.rename', args: { path: target.ref, newName } }], confidence: 0.9 };
    this.shortTerm.recordDecision(`by “${resolution.reference.phrase}” they meant ${target.ref}`);
    const outcome = await this.executor.run(plan, ctx, this.executorOptions(signal));
    this.bus.emit('engine:done', { mode: 'command', plan, outcome });
    if (outcome.halted) throw new HaltedError();
    this.remember(plan, outcome);
    this.rememberTask(text, plan, outcome);
    return { ok: outcome.ok, mode: 'command', plan, outcome };
  }

  /** What Atlas is keeping in mind right now (for "what are you keeping in mind?" and the app's panel). */
  shortTermMemory(): ShortTermSnapshot {
    return this.shortTerm.snapshot();
  }

  /** Forget this conversation's short-term memory (Clear conversation, "forget that"). */
  clearShortTermMemory(): void {
    this.shortTerm.clear();
    this.working.clear();
  }

  /** Remember what just ran, so it can be repeated or put back. */
  private remember(plan: Plan, outcome: PlanOutcome): void {
    if (plan.intent === 'undo') {
      this.lastUndo = null;
      return;
    }
    if (plan.intent !== 'again') this.lastPlan = plan;
    // Only a plan whose every step succeeded and whose last step offered an undo.
    const last = outcome.outcomes[outcome.outcomes.length - 1];
    this.lastUndo = outcome.ok && last?.undo ? last.undo : null;
  }

  /** Stop every run in flight. See "Halting" in this file's header. */
  halt(): void {
    const running = [...this.live];
    this.live.clear();
    for (const controller of running) controller.abort();
    this.bus.emit('engine:halted', { runs: running.length });
  }

  async ask(text: string, io: EngineIO, options: AskOptions = {}): Promise<AskOutcome> {
    const raw = unwrapQuoted(text);
    if (!raw) return { ok: false, mode: 'chat', error: 'empty' };

    const controller = new HaltController();
    this.live.add(controller);
    this.skills.beginRequest();
    // A new request in this conversation's short-term memory. Follow-ups a skill hands over (`followUp`) are part of it.
    this.currentRequest = this.shortTerm.beginRequest(raw);
    const said: string[] = [];
    try {
      return await this.askWith(raw, this.remembering(io, said), controller.signal, options);
    } catch (err) {
      if (err instanceof HaltedError) return { ok: false, mode: 'halted' };
      throw err;
    } finally {
      this.live.delete(controller);
      // What Atlas said back, as one turn (the chat model sees it with the next request; see `converse`).
      if (said.length) this.shortTerm.recordReply(said.join('\n'));
    }
  }

  /**
   * The same io, noting what Atlas says (for the conversation's short-term memory) and when the person says no to a
   * card or picks an answer (a decision, never permission). A "yes" is not recorded: what it allowed is in what ran.
   * Built on the original object so its own methods keep working exactly as before.
   */
  private remembering(io: EngineIO, said: string[]): EngineIO {
    const memory = this.shortTerm;
    const wrapped = Object.create(io) as EngineIO;
    wrapped.say = (text, opts) => {
      if (text) said.push(text);
      io.say(text, opts);
    };
    wrapped.confirm = async (question, detail, opts) => {
      const yes = await io.confirm(question, detail, opts);
      if (!yes) memory.recordDecision(`said no to “${question.replace(/^\W+/, '').slice(0, 120)}”`);
      return yes;
    };
    if (io.stream) {
      wrapped.stream = () => {
        const s = io.stream!();
        if (!s) return s;
        return {
          append: (chunk: string) => s.append(chunk),
          finish: (full: string) => {
            if (full) said.push(full);
            s.finish(full);
          },
        };
      };
    }
    return wrapped;
  }

  private async askWith(
    raw: string,
    io: EngineIO,
    signal: HaltSignal,
    options: AskOptions = {},
  ): Promise<AskOutcome> {
    this.bus.emit('engine:ask', { text: raw });
    const ctx = this.context(io, signal);

    // 0. "there is not an app, you have to build it": a correction to the request just before it,
    //    not a new request. Without this it was read as an app NAME to look for.
    if (isBuildItRedirect(raw)) {
      const subject = this.lastOpenTarget;
      this.lastOpenTarget = null;
      if (subject && this.followUpDepth === 0) {
        io.say(`Okay — there is no “${subject}” to open, so I'll build it.`);
        return this.followUp(buildSentenceFor(subject), io, signal, options);
      }
    } else {
      this.lastOpenTarget = openTargetOf(raw);
    }

    // 0b. News about a Nova product ("what's new in Atlas?") is a knowledge question. A file rule also reads
    //     "what's new in <folder>", and a folder happens to be called Atlas, so without this the question about the
    //     product became "nothing in Atlas has changed in the last day". If the tier cannot answer, say so plainly
    //     rather than falling through to a folder search the person did not ask for.
    if (this.knowledge && isProductNews(raw)) {
      const answered = await this.answerFromKnowledge(raw, io, signal);
      if (answered) return answered;
      const said = "I couldn't get the latest release information for that: it comes from Nova's public pages, and I couldn't read them just now (I may be offline, or looking things up may be turned off in Settings). My built-in documentation doesn't have it either.";
      io.say(said);
      return { ok: false, mode: 'chat', error: 'no-release-info' };
    }

    // 0z. (2.10 Phase 3) "resume my task": pick an interrupted agent task up where it stopped. Only when a run store
    //     is configured; otherwise this phrase is left to the rules as before.
    if (this.agentRuns && RESUME_TASK.test(raw)) return this.resumeAgentTask(io, ctx, signal);
    // A bare "continue" / "keep going" (e.g. after a two-hour checkpoint, once the task was interrupted) means that task,
    // but only when there IS one to pick up; otherwise it is left to everything below, as before. The card still asks.
    if (this.agentRuns && BARE_CONTINUE.test(raw) && (await this.agentRuns.resumable().catch(() => null))) return this.resumeAgentTask(io, ctx, signal);

    // 0y. (2.10 M5) What Atlas is keeping in mind about THIS conversation, and letting go of it. Answered here because
    //     only the engine holds it; long-term memory ("what do you remember", "forget that my …") keeps its own rules.
    if (SHOW_SHORT_TERM.test(raw)) {
      const text = this.shortTerm.describe();
      io.say(text);
      return { ok: true, mode: 'chat', text };
    }
    if (CLEAR_SHORT_TERM.test(raw)) {
      this.clearShortTermMemory();
      const text = "Okay, I've let go of what we were just doing. A follow-up from here starts fresh.";
      io.say(text);
      return { ok: true, mode: 'chat', text };
    }

    // 1. Grammar — the fast path. Parsing is pure: it reads the text and
    //    builds a plan object, and nothing runs until the executor is handed
    //    one, so the policy check below still sits ahead of every action.
    const repeated = this.interceptRepeat(raw, io);
    if (repeated === 'nothing') return { ok: false, mode: 'chat', error: 'nothing-to-repeat' };
    let matched = repeated ?? this.grammar.parse(raw);
    /** What the rest of the pipeline reads: the tidied text once it earned it. */
    let understood = raw;

    // 1b. Second attempt, on the request with its conversational wrapper
    //     removed. The grammar's rules are anchored on purpose — an
    //     unanchored "open X" would claim "remind me not to open Steam" — so
    //     "yo and open YouTube" misses every one of them despite being
    //     completely clear. Rather than loosen every rule, strip the greeting
    //     and run the same rules again.
    //
    //     Only ever a *second* attempt: raw text that already matched is
    //     never re-interpreted, so this cannot change how an understood
    //     sentence behaves.
    const normalized = normalizeRequest(raw);
    const didNormalize = normalized.length > 0 && normalized !== raw;
    // 1a. (2.0.2) When the raw text matched one skill but the same request WITHOUT its manners matches a
    //     different one, the cleaner reading wins: "list my reminders please" was read as a folder called
    //     "reminders please", and "hey atlas, what time is it in tokyo" as plain "what time is it". Only
    //     manners and greetings come off (see text/normalize.ts); a repeat ("again") is never touched.
    if (matched && !repeated && didNormalize) {
      const cleaner = this.grammar.parse(normalized);
      if (cleaner && cleaner.steps[0]?.skill !== matched.steps[0]?.skill) {
        matched = cleaner;
        understood = normalized;
      }
    }
    if (!matched && didNormalize) {
      const retry = this.grammar.parse(normalized);
      if (retry) {
        matched = retry;
        understood = normalized;
      }
    }

    // 1c. Third attempt: an obvious typo in the leading word only — "openn
    //     fortnite", "launh discord" — corrected against the closed
    //     instruction-verb vocabulary and re-parsed through the same rules
    //     a correctly-spelled verb would have reached. See
    //     `text/verb-typo.ts` for why this is safe: it only ever resolves to
    //     one unambiguous verb, never changes which verb was meant, and runs
    //     before any rule (and therefore any risk check) sees the text —
    //     a typo'd "delete" still reaches `file.delete` with its usual
    //     confirmation gate, exactly as if it had been spelled correctly.
    //
    //     Runs on whichever text got this far — the filler-stripped version
    //     when there was filler to strip, the raw text otherwise — since the
    //     verb is only ever the first word once a leading greeting is gone.
    const verbCorrected = correctLeadingVerb(didNormalize ? normalized : raw);
    if (!matched && verbCorrected) {
      // Set even if the retry below still doesn't match anything — rare,
      // since a corrected verb almost always completes a rule, but when it
      // doesn't, the corrected text is still more useful than the original
      // typo to whatever reads `understood` next: the AI planner, or the
      // clarifying question in `unresolvedReply`.
      understood = verbCorrected;
      const retry = this.grammar.parse(verbCorrected);
      if (retry) matched = retry;
    }

    // 1d. Fourth attempt (2.0.2): the same sentence in another SHAPE — "would you mind opening X",
    //     "get X running", "okay so, launch X" — rewritten into wording the rules already know
    //     (`planner/paraphrase.ts`). Only reached when every attempt above found nothing, so it can
    //     never change how an understood sentence behaves; each candidate is judged by the same rules,
    //     content policy and confirmation cards as if the person had typed it.
    if (!matched) {
      for (const candidate of paraphraseCandidates(didNormalize ? normalized : raw)) {
        const retry = this.grammar.parse(candidate);
        if (retry) {
          matched = retry;
          understood = candidate;
          break;
        }
      }
    }

    // 1e. (2.0.2) Is the reading believable? A request that chains several jobs is trusted only when the plan
    //     has a step for each AND each step is a skill the capability index also finds for that part of the
    //     sentence ("check the space and then clean the temp files" must not be answered with just the first
    //     half, nor "run the build" with "open an app called the build"). A single request a rule matched is
    //     never second-guessed. With a model to hand the request goes on to the planner / agent; with none, the
    //     part that was understood still runs and what was not is said out loud afterwards.
    let notDone: string[] = [];
    if (matched && !repeated) {
      const verdict = trustPlan(matched, understood, this.index());
      if (!verdict.trust) {
        if (this.modelAllowed()) {
          this.bus.emit('engine:distrusted', { reason: verdict.reason });
          matched = null;
        } else {
          notDone = unservedClauses(understood, matched.steps);
        }
      }
    }

    // 2. Content policy. Placed here, between understanding the request and
    //    executing anything, because a refusal has to happen before the first
    //    keystroke reaches a search box — not after the browser is already
    //    open on the query. A question about a sexual subject is conversation
    //    and passes; an instruction to go and fetch explicit material does
    //    not. Refusing sexual content involving minors ignores that
    //    distinction and applies to any phrasing at all.
    const actionable =
      Boolean(matched) ||
      this.grammar.looksActionable(raw) ||
      (didNormalize && this.grammar.looksActionable(normalized)) ||
      Boolean(verbCorrected && this.grammar.looksActionable(verbCorrected));
    // Screened on the raw text as well as the tidied one, so filler can never
    // be a way to smuggle something past the check.
    const screened = screenRequest(raw, actionable);
    if (!screened.allowed) {
      // Deliberately carries the reason and not the text. Nothing downstream
      // of a refusal — the bus, an episode, a future conversation log — has
      // any business keeping a copy of the request that caused it.
      this.bus.emit('engine:refused', { reason: screened.reason });
      io.say(refusalFor(screened.reason));
      return { ok: false, mode: 'chat', error: `refused:${screened.reason}` };
    }

    // 1f. (2.10) "What is the weather in Oslo today" is a QUESTION about something current. The weather / news /
    //     stocks / sports rules answer it by opening a web search in the browser, which is right for "show me the
    //     weather" and wrong here: the person asked for the answer. When Atlas can look it up and read the result,
    //     it does; otherwise (no search available) the browser search runs exactly as before. The rules and their
    //     tests are untouched; only the choice between "open a page" and "answer" is made here.
    if (matched && matched.confidence >= this.threshold && this.answerBeatsBrowsing(matched, raw)) {
      if (this.intelligence?.active() && this.modelAllowed()) return this.converse(raw, io, ctx, signal, false, false);
      // No model: read the pages and answer from them. If that cannot be done (offline, no result), fall through to
      // the browser search below, so this never leaves the person with less than they had.
      const shape = readQuestion(raw);
      if (shape) {
        const answered = await this.answerWithoutModel(raw, shape, io, ctx, signal, undefined, { category: routeQuestion(raw).category });
        if (answered) return answered;
      }
    }

    if (matched && matched.confidence >= this.threshold) {
      const outcome = await this.executor.run(matched, ctx, this.executorOptions(signal));
      this.bus.emit('engine:done', { mode: 'command', plan: matched, outcome });
      if (outcome.halted) throw new HaltedError();
      this.remember(matched, outcome);
      this.rememberTask(understood, matched, outcome);
      if (notDone.length) {
        io.say(`I only did the first part. I haven't done: ${notDone.map((c) => `“${c}”`).join(', ')}.`);
        for (const c of notDone) this.shortTerm.recordOpen(c);
      }
      const next = this.followUpOf(outcome);
      if (next) return this.followUp(next, io, signal, options);
      return { ok: outcome.ok, mode: 'command', plan: matched, outcome };
    }

    // 2a. (2.10) A follow-up that only makes sense with the previous request ("fix that", "what does it say?",
    //     "actually, call it ideas.txt instead") and that no rule understood on its own: the agent takes it, with
    //     Atlas's record of the previous request as context. Before the one-shot planner, which would see the
    //     sentence with no context at all. Without a model or the Universal Agent it carries on exactly as before.
    const previous = this.previousTask();
    // 2·. A detailed brief (a long request, or one with its requirements listed) goes straight to the agent, as it was
    //     written. The one-shot planner below can only pick a few ready-made actions, and answered pages of
    //     requirements with whichever ones their words resembled. Without a model or the Universal Agent: as before.
    if (isDetailedBrief(raw)) {
      const context = previous && (refersBack(raw) || ABOUT_WHAT_ATLAS_DID.test(raw)) ? previous : undefined;
      const solved = await this.offerToSolve(raw.trim(), ctx, io, signal, true, context, context ? this.shortTerm.toolHint(this.currentRequest) : undefined);
      if (solved) return solved;
    }
    /** (2.10 M2) What "it" / "that file" / "the folder you just made" means, from Atlas's own record. */
    let resolution: Resolution = { status: 'none', reference: null };
    if (previous && refersBack(understood)) {
      resolution = this.shortTerm.resolve(understood, this.currentRequest);
      // Several things fit a singular "it": ask which, rather than let a model guess (a guess can touch the wrong file).
      if (resolution.status === 'several' && this.modelAllowed()) {
        const chosen = await this.askWhichOne(resolution, ctx, io);
        if (!chosen) return { ok: false, mode: 'chat', error: 'needs-input' };
        this.shortTerm.recordDecision(`by “${resolution.reference.phrase}” they meant ${chosen.ref}`);
        resolution = { status: 'one', reference: resolution.reference, objects: [chosen] };
      }
      // "actually, call it ideas.txt instead": one file made or changed by the previous request, and the whole message
      // is renaming it. Atlas renames that file itself (the model kept overwriting it instead); the step is judged by the
      // selected mode like any other. See memory/follow-up-rename.ts.
      const renamed = await this.renameJustMade(understood, resolution, ctx, signal);
      if (renamed) return renamed;
      const context = this.shortTerm.render({ forRequest: this.currentRequest, resolution }) ?? previous;
      const solved = await this.offerToSolve(understood, ctx, io, signal, true, context, this.shortTerm.toolHint(this.currentRequest));
      if (solved) return solved;
    }
    // The one-shot planner sees only the sentence, so a resolved reference is spelled out for it (no quotes: quoted text
    // is held to be copied exactly). Delete-grounding reads the request's words, not its paths, so this grounds nothing.
    const forPlanner =
      resolution.status === 'one' && resolution.objects.length === 1
        ? `${understood} (${resolution.reference.phrase} = ${resolution.objects[0]!.ref})`
        : understood;

    // 2b. A drawing: "draw me a house". The connected model writes an SVG, Atlas checks and rebuilds it (general/sketch.ts).
    const sketchAsked = readSketchRequest(raw);
    if (sketchAsked) return this.drawSketch(sketchAsked, io, signal);

    // 3. Triage — questions are conversation, not planning. Skipping this is
    //    how assistants end up trying to "run" a question.
    const instruction = actionable && !this.isQuestion(raw);
    // A model asked to plan "clean it up" will pick some tool and guess what "it" is. With nothing for the pronoun
    // to mean, ask first (only when a model is in play; the no-model path is unchanged).
    if (instruction && !previous && this.modelAllowed() && BARE_REFERENCE.test(understood)) {
      io.say(`Which file, folder or thing do you mean by “${understood.trim().slice(0, 80)}”? Tell me and I will do it.`);
      return { ok: false, mode: 'chat', error: 'needs-input' };
    }
    if (instruction) {
      const proposed = await this.planWithAI(forPlanner, signal);
      // A model's one-shot plan is held to the same standard as a rule's: a request with several jobs that came
      // back with fewer steps (or steps the capability index does not recognise for those parts) is not run as
      // if it were the whole answer. It is offered to the step-by-step agent instead; if that does not apply,
      // the understood part runs and the rest is said out loud, exactly as for a rule.
      let leftOver: string[] = [];
      if (proposed) {
        const verdict = trustPlan(proposed, understood, this.index());
        if (!verdict.trust) {
          this.bus.emit('engine:distrusted', { reason: verdict.reason, source: 'planner' });
          const solved = await this.offerToSolve(understood, ctx, io, signal);
          if (solved) return solved;
          leftOver = unservedClauses(understood, proposed.steps);
        }
      }
      if (proposed) {
        const outcome = await this.executor.run(proposed, ctx, this.executorOptions(signal));
        if (leftOver.length) {
          io.say(`I only did the first part. I haven't done: ${leftOver.map((c) => `“${c}”`).join(', ')}.`);
          for (const c of leftOver) this.shortTerm.recordOpen(c);
        }
        this.bus.emit('engine:done', { mode: 'command', plan: proposed, outcome });
        if (outcome.halted) throw new HaltedError();
        this.remember(proposed, outcome);
        this.rememberTask(understood, proposed, outcome);
        return { ok: outcome.ok, mode: 'command', plan: proposed, outcome };
      }
    }

    // 3a. (2.0.2) A job made of things Atlas can do, that no rule and no one-shot plan covered: offer to work it
    //     out step by step. Never automatic: it is a card the person must accept, and what follows is confirmed
    //     per action whatever the execution mode. See universal/router.ts for what qualifies.
    if (!this.isQuestion(raw)) {
      const solved = await this.offerToSolve(understood, ctx, io, signal);
      if (solved) return solved;
    }

    // 3b. An instruction Atlas understood the shape of but could not resolve.
    //     Without this it falls into conversation and gets answered with a
    //     paragraph about external models — which is both wrong and useless,
    //     because no model was ever needed to open an app. Ask the one
    //     question that would settle it instead.
    if (instruction && !this.intelligence?.active()) {
      io.say(this.unresolvedReply(understood));
      return { ok: false, mode: 'chat', error: 'unresolved' };
    }

    // 3b½. Documented knowledge: a question about Nova or Atlas that Atlas can answer from its own signed
    //     knowledge pack (or, for something current, a public Nova page) is answered here, with no model, no
    //     web search and no account. It declines (and everything below runs exactly as before) unless the
    //     question is about Nova/Atlas AND the pack covers it. A successful answer says nothing about whether
    //     a model is connected: the model is irrelevant to it.
    if (this.knowledge) {
      const answered = await this.answerFromKnowledge(raw, io, signal);
      if (answered) return answered;
    }

    // 3c. Small talk — the last deterministic tier.
    //
    //     Placed here, and not earlier, on purpose: the grammar, the AI
    //     planner and the unresolved-instruction reply have all had their
    //     turn already, so nothing that could possibly be an action can be
    //     intercepted by a greeting table. What is left is the set of
    //     messages that are *only* sociable — and answering those never
    //     needed a model, just a closed list. See `text/smalltalk.ts`.
    //
    //     Reads the raw text, not the tidied one: `readSmallTalk` does its
    //     own filler-stripping as a second pass, and "hey" is a greeting that
    //     `normalizeRequest` would quite reasonably treat as filler to remove.
    const social = readSmallTalk(raw);
    if (social) {
      const fallback = () => this.phrasing.smallTalk(social, this.skills.available().length);
      const provider = this.intelligence?.active();
      // A connected model that can hold a conversation answers ordinary conversation — greetings,
      // thanks, jokes, "who are you" — because it does that better than a fixed list. The list is
      // what Atlas says when there is no such model, or when the one that is connected fails.
      // Nothing here touches what Atlas may DO: this branch only chooses who writes a reply.
      if (provider && canConverse(provider.capabilities?.())) {
        return this.converse(raw, io, ctx, signal, false, false, { fallback });
      }
      const reply = fallback();
      io.say(reply);
      return { ok: true, mode: 'chat', text: reply };
    }

    // 3d. (2.10) About something on this PC — a path, "my project", "my downloads" — question-shaped or not. Only
    //     Atlas's tools can look at it, so a chat model would only say it cannot read files. The agent reads and
    //     answers instead. Needs the Universal Agent switch and a model; otherwise conversation, exactly as before.
    if (aboutThisMachine(understood)) {
      const solved = await this.offerToSolve(understood, ctx, io, signal, true);
      if (solved) return solved;
    }

    // 4. Conversation.
    return this.converse(understood, io, ctx, signal, instruction, options.thinkLonger === true);
  }

  /** One non-streaming ask: the whole reply, or why there is none. Ends at once when the person halts. */
  private askOnce(provider: IntelligenceProvider, prompt: string, signal: HaltSignal): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new HaltedError());
        return;
      }
      let done = false;
      const onAbort = () => {
        if (done) return;
        done = true;
        reject(new HaltedError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const finish = (value: { ok: true; text: string } | { ok: false; reason: string }) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      provider.ask(prompt, { onDelta: () => {}, onDone: (full) => finish({ ok: true, text: full }), onError: (reason) => finish({ ok: false, reason }) }, { signal });
    });
  }

  /**
   * "Draw me a house." The model writes SVG code; nothing it wrote is shown until it has been parsed and rebuilt from
   * an allowlist (one retry with the reason if it was unusable), and it is always shown with the note that says what
   * it is. No model, no photo-style request, or no usable drawing each get a plain, true answer instead.
   */
  private async drawSketch(req: SketchRequest, io: EngineIO, signal: HaltSignal): Promise<AskOutcome> {
    if (req.photo) {
      io.say(SKETCH_NO_PHOTOS);
      return { ok: false, mode: 'chat', error: 'photo-unsupported' };
    }
    const provider = this.intelligence?.active();
    if (!provider || !canConverse(provider.capabilities?.())) {
      io.say(SKETCH_NO_MODEL);
      return { ok: false, mode: 'chat', error: 'not-configured' };
    }
    io.typing?.(true);
    try {
      let why = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        const reply = await this.askOnce(provider, attempt === 0 ? sketchPrompt(req.subject) : sketchRetryPrompt(req.subject, why), signal);
        if (!reply.ok) {
          const limit = describeProviderFailure(reply.reason, provider.label);
          io.say(limit ?? (reply.reason === 'offline' ? `I couldn't reach your language model (it's set up in Settings → Intelligence), so I can't draw that right now.` : `⚠️ ${reply.reason}`));
          return { ok: false, mode: 'chat', error: reply.reason };
        }
        const found = extractSvg(reply.text);
        const checked = found ? sanitizeSvg(found) : ({ ok: false, reason: 'it did not contain an <svg> element' } as const);
        if (checked.ok) {
          const text = `Here is a sketch of ${req.subject}.`;
          io.say(text, { sketch: { svg: checked.svg, note: SKETCH_NOTE, subject: req.subject } });
          return { ok: true, mode: 'chat', text, via: 'model' };
        }
        why = checked.reason;
      }
      const msg = `I asked your model twice, but it did not give me a drawing I could use (${why}). Try again, or a simpler subject.`;
      io.say(msg);
      return { ok: false, mode: 'chat', error: 'sketch-invalid' };
    } finally {
      io.typing?.(false);
    }
  }

  /** The knowledge tier. Null means "not for me": the caller carries on. */
  private async answerFromKnowledge(raw: string, io: EngineIO, signal: HaltSignal): Promise<AskOutcome | null> {
    if (!this.knowledge) return null;
    const provider = this.intelligence?.active();
    const modelUsable = Boolean(provider) && canConverse(provider?.capabilities?.()) && this.modelAllowed();
    let reply;
    try {
      reply = await untilHalted(answerKnowledge(raw, this.knowledge, { modelUsable }), signal);
    } catch (err) {
      if (err instanceof HaltedError) throw err;
      return null; // a knowledge problem must never become a problem for the question
    }
    if (reply.kind === 'none') return null;
    if (reply.kind === 'say') {
      io.say(reply.text);
      this.bus.emit('knowledge:answered', { how: reply.how });
      return { ok: true, mode: 'chat', text: reply.text };
    }
    // A connected model reads the passages and answers; if it fails, the passages themselves answer.
    if (!provider) return null;
    this.bus.emit('knowledge:answered', { how: 'model' });
    // K7: the reply is held back and checked against the passages; an invented number or name swaps in the passages.
    const grounded = (full: string) => unbackedClaims(full, reply.reference, reply.question).length === 0;
    return this.converseWithProvider(provider, this.styled(reply.body), io, signal, reply.footer, reply.fallback, false, undefined, '', undefined, grounded);
  }

  private index(): CapabilityIndex {
    this.capIndex ??= new CapabilityIndex(this.skills);
    return this.capIndex;
  }

  /** A model may be asked to plan: one is connected, and a cloud one only if the person allows cloud planning. */
  private modelAllowed(): boolean {
    const provider = this.intelligence?.active();
    if (!provider) return false;
    return provider.isLocal() || !this.routing.cloudPlanning || this.routing.cloudPlanning();
  }

  /**
   * Offer the universal agent for a request nothing else could take. Returns null when it does not apply, so
   * the caller carries on exactly as before. Plan First and Confirm Actions ask before starting; in every mode each
   * action the agent then takes is judged by that mode exactly as the same action typed by the person would be.
   */
  /**
   * Several earlier things fit "it": the person picks one. Null when they did not (or this surface cannot ask), after
   * saying what the choices were, so nothing is guessed.
   */
  private async askWhichOne(resolution: Extract<Resolution, { status: 'several' }>, ctx: SkillContext, io: EngineIO): Promise<MemoryObject | null> {
    const options = resolution.objects;
    const question = `Which one do you mean by “${resolution.reference.phrase}”?`;
    if (!ctx.clarify) {
      io.say(`${question} ${options.map((o) => o.ref).join(', or ')}?`);
      return null;
    }
    const answer = await ctx.clarify({
      question,
      choices: [
        ...options.map((o, n) => ({ id: `o${n}`, label: o.ref, value: o.ref })),
        { id: 'other', label: 'Something else', input: { placeholder: 'Type the file or folder' } },
      ],
    });
    if (answer.kind === 'choice') return options[Number(answer.id.slice(1))] ?? null;
    if (answer.kind === 'text') {
      const said = answer.text.trim().toLowerCase();
      // A choice's own value comes back as text on some surfaces; anything else is a new request, not a pick.
      const hit = options.find((o) => o.ref.toLowerCase() === said || o.ref.toLowerCase().endsWith(`\\${said}`) || o.ref.toLowerCase().endsWith(`/${said}`));
      if (hit) return hit;
      io.say('Okay. Tell me the full path of the one you mean and what to do with it.');
    }
    return null;
  }

  private async offerToSolve(text: string, ctx: SkillContext, io: EngineIO, signal: HaltSignal, local = false, context?: string, toolHint?: string): Promise<AskOutcome | null> {
    // An instruction whose only object is a pronoun ("clean it up", "fix that") with nothing earlier for it to mean:
    // ask what is meant. Starting the agent would make it guess, and a guess here can touch the wrong thing.
    if (!context && !this.previousTask() && BARE_REFERENCE.test(text)) {
      io.say(`Which file, folder or thing do you mean by “${text.trim().slice(0, 80)}”? Tell me and I will do it.`);
      return { ok: false, mode: 'chat', error: 'needs-input' };
    }
    if (!this.routing.universalAgent?.() || !this.modelAllowed() || !this.skills.get('agent.solve') || !this.skills.available().some((k) => k.id === 'agent.solve')) return null;
    // `local`: the request is about something on this PC (`aboutThisMachine`), which only the agent can look at.
    const decision = local ? { route: true, reason: 'about something on this PC' } : shouldRouteToAgent(text, this.index());
    if (!decision.route) return null;
    this.bus.emit('engine:agent-offered', { reason: decision.reason });
    // 2.10: in Do It and Do It + the agent simply starts — its steps are shown as they happen, each is judged by the
    // mode like a typed request, and Stop / F8 end it. Plan First and Confirm Actions still ask before starting, as
    // those modes promise to show the person what is about to happen.
    const mode = this.getExecutionMode();
    const exploresFirst = mode === 'planFirst' && this.routing.planFirstExplores?.() === true;
    if (!exploresFirst && (mode === 'planFirst' || mode === 'confirmActions')) {
      const yes = await ctx.confirm(
        '🧩 Work this out step by step?',
        `I don't have a ready-made way to do this:\n“${text.trim().slice(0, 300)}”\n\nI can work it out one step at a time from what I can do. Anything that changes something asks you first.`,
      );
      if (!yes) {
        io.say('Okay, I won’t.');
        return { ok: false, mode: 'chat', error: 'declined' };
      }
    }
    const plan: Plan = { source: 'ai', intent: 'agent-solve', steps: [{ skill: 'agent.solve', args: { goal: text.trim(), ...(context ? { context } : {}), ...(context && toolHint ? { toolHint } : {}) } }], confidence: 0.6 };
    // Starting the agent is not itself an action on the machine; its own steps ask for themselves.
    const outcome = await this.executor.run(plan, ctx, { ...this.executorOptions(signal), approvedStep: (st) => st.skill === 'agent.solve' });
    this.bus.emit('engine:done', { mode: 'command', plan, outcome });
    this.rememberTask(text, plan, outcome);
    if (outcome.halted) throw new HaltedError();
    return { ok: outcome.ok, mode: 'command', plan, outcome };
  }

  /**
   * Picks up the most recent interrupted agent task. The card says what already happened and that nothing is carried
   * over as permission: every remaining step is judged by the mode selected now, like a typed request. A "no" ends it
   * there (the task stays resumable until it expires).
   */
  private async resumeAgentTask(io: EngineIO, ctx: SkillContext, signal: HaltSignal): Promise<AskOutcome> {
    const run = await this.agentRuns!.resumable();
    if (!run) {
      io.say('There is no interrupted task to pick up. If one was stopped more than a week ago, it has expired.');
      return { ok: false, mode: 'chat', error: 'nothing-to-resume' };
    }
    const agent = this.skills.get('agent.solve');
    if (!agent || !this.skills.isAvailable(agent)) {
      io.say('Picking a task up again needs the step-by-step agent, which is not available right now.');
      return { ok: false, mode: 'chat', error: 'agent-unavailable' };
    }
    const mode = this.getExecutionMode();
    const yes = await ctx.confirm(
      '▶️ Pick this task up where it stopped?',
      `${describeRun(run)}.

What it did before stays as it is; Atlas will not repeat what already worked. Nothing is pre-approved from last time: from here on every step is judged by the mode you have selected now (${mode === 'doItPlus' ? 'Do It +' : mode === 'planFirst' ? 'Plan First' : mode === 'confirmActions' ? 'Confirm Actions' : 'Do It?'}), and deleting, installing and similar steps still ask.`,
    );
    if (!yes) {
      io.say('Okay, I left it as it is. You can say “resume my task” again later.');
      return { ok: false, mode: 'chat', error: 'declined' };
    }
    const plan: Plan = { source: 'ai', intent: 'agent-resume', steps: [{ skill: 'agent.solve', args: { goal: run.goal, resume: run.id } }], confidence: 0.9 };
    const outcome = await this.executor.run(plan, ctx, { ...this.executorOptions(signal), approvedStep: (st) => st.skill === 'agent.solve' });
    this.bus.emit('engine:done', { mode: 'command', plan, outcome });
    if (outcome.halted) throw new HaltedError();
    return { ok: outcome.ok, mode: 'command', plan, outcome };
  }

  /** Question-shaped, and therefore conversation rather than an instruction. */
  private isQuestion(text: string): boolean {
    return text.trim().endsWith('?');
  }

  /**
   * A single "open a web search" plan from the weather / news / stocks / sports rules, for a request worded as a
   * question ("what's the weather…", "will it rain…", "how is Tesla stock doing"). Imperatives ("show me the
   * weather", "google the weather") are not questions and keep opening the browser. Needs the research skill to
   * be available: with no way to look it up, opening the search is still the best Atlas can do.
   */
  private answerBeatsBrowsing(matched: Plan, raw: string): boolean {
    if (matched.steps.length !== 1 || matched.steps[0]!.skill !== 'web.search') return false;
    if (!['weather', 'news', 'stocks', 'sports'].includes(matched.intent)) return false;
    if (!/^\s*(?:what|how|who|when|where|which|will|is|are|does|did|has|have|can|could)\b/i.test(raw) && !this.isQuestion(raw)) return false;
    const searchSkill = this.skills.get('research.search');
    if (!searchSkill || !this.skills.isAvailable(searchSkill)) return false;
    return routeQuestion(raw).search;
  }

  /**
   * Run a plan built elsewhere — a button, a result row, a saved routine, a
   * watch's continuation. `approvedStep` is forwarded to the executor unchanged:
   * see `ExecutorOptions.approvedStep` for exactly what an earlier approval may
   * and may not skip.
   */
  async run(
    plan: Plan,
    io: EngineIO,
    extra: { approvedStep?: (step: PlanStep) => boolean } = {},
  ): Promise<PlanOutcome> {
    const controller = new HaltController();
    this.live.add(controller);
    try {
      return await this.executor.run(plan, this.context(io, controller.signal), {
        ...this.executorOptions(controller.signal),
        approvedStep: extra.approvedStep,
      });
    } finally {
      this.live.delete(controller);
    }
  }

  /**
   * What would Atlas do about this sentence? The same tiers `ask` uses — the
   * grammar (as written, without filler, with a corrected leading verb), then
   * the AI planner for an instruction the grammar missed — but nothing runs.
   *
   * Exists for things that hold a plan for later: a watch's "then run the
   * tests and open it" is understood *now*, shown on the approval card, and
   * run when the condition holds. The content policy is not skipped by this —
   * whatever runs the plan later goes through the executor, which screens it.
   */
  /** The plan that last ran (not a repeat of it), or null. Read-only: for "remember that as…". */
  lastPlanned(): Plan | null {
    return this.lastPlan;
  }

  async planFor(text: string): Promise<Plan | null> {
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    const normalized = normalizeRequest(raw);
    const corrected = correctLeadingVerb(normalized || raw);
    const parsed =
      this.grammar.parse(raw) ??
      (normalized && normalized !== raw ? this.grammar.parse(normalized) : null) ??
      (corrected ? this.grammar.parse(corrected) : null);
    if (parsed) return parsed;
    if (!this.grammar.looksActionable(raw) || this.isQuestion(raw)) return null;
    const controller = new HaltController();
    this.live.add(controller);
    try {
      return await this.planWithAI(corrected ?? normalized ?? raw, controller.signal);
    } catch (err) {
      if (err instanceof HaltedError) return null;
      throw err;
    } finally {
      this.live.delete(controller);
    }
  }

  private context(io: EngineIO, signal: HaltSignal): SkillContext {
    return {
      signal,
      say: (t: string, options?: { aloud?: boolean; review?: ReviewPayload; sketch?: SketchPayload }) => io.say(t, options),
      confirm: (q: string, d?: string, o?: ConfirmOptions) => io.confirm(q, d, o),
      offerFolder: io.offerFolder ? (args) => io.offerFolder!(args) : undefined,
      clarify: io.clarify ? (question) => io.clarify!(question) : undefined,
      showResults: (items, meta) => {
        this.working.setResults(items);
        io.showResults?.(items, meta);
      },
      bus: this.bus,
      skills: this.skills,
    };
  }

  /**
   * Ask a provider to turn novel phrasing into a plan.
   *
   * Returns null whenever anything at all is off — no provider, malformed
   * JSON, an unregistered skill, a bad argument. The caller then falls through
   * to conversation. A half-understood instruction must never become a
   * half-run plan, so the bar for accepting one is: it validates completely,
   * or it isn't a plan.
   */
  private async planWithAI(text: string, signal: HaltSignal): Promise<Plan | null> {
    const provider = this.intelligence?.active();
    if (!provider) return null;
    // A cloud model asked to plan is a choice the person can turn off (Settings → Intelligence).
    // Off, the instruction stays with the deterministic planner and the ask-or-clarify path.
    if (!provider.isLocal() && this.routing.cloudPlanning && !this.routing.cloudPlanning()) return null;

    // The model gateway (gateway/plan.ts): picks the route the model is known to support, offers a
    // short list of tools or a schema, reads whatever shape comes back, validates every step with
    // the registry's own rules and re-asks once, saying what was wrong. It returns validated steps
    // or nothing, and never runs anything.
    const outcome = await this.gateway.plan(
      provider,
      text,
      signal,
      (p) => untilHalted(p, signal),
      (steps) => {
        // Anything the user put in quotes is content they wrote on purpose. A plan that no longer
        // contains it has replaced it, and is refused rather than run with something else in its
        // place (the model gets one chance to put it back).
        const planText = JSON.stringify(steps.map((step) => step.args));
        const missing = quotedTexts(text).find(
          (quoted) => quoted && !planText.includes(JSON.stringify(quoted).slice(1, -1)),
        );
        if (missing) return `The text “${missing}” was in the request and must be copied into the step exactly as written.`;
        // 2.10: every path the request names must be used by some step. "move D:\x\report.txt into D:\x\done (create
        // the folder if it does not exist)" was planned as the folder alone and reported done (`r-missing-then-create`).
        // Refused twice, the request goes to the agent, whose own check says what is not done.
        const folder = namedDestinations(text).find((name) => !planText.toLowerCase().includes(name.toLowerCase()));
        if (folder) return `The request says to put it in a folder called “${folder}”, but no step uses that folder. Use an action that takes a destination, and make it that folder.`;
        const left = untouchedPaths(text, steps.map((step) => ({ skill: step.skill, args: step.args, ok: true, summary: '' })));
        return left.length ? `The request names ${left.join(', ')}, but no step uses it. Add the step that does what the request says with it.` : null;
      },
    );
    // Counts only, for the activity log and diagnostics: which route, how many asks, how it ended.
    this.bus.emit('gateway:plan', {
      route: outcome.route ?? null,
      attempts: outcome.attempts,
      result: outcome.kind === 'steps' ? 'plan' : outcome.reason,
      steps: outcome.kind === 'steps' ? outcome.steps.length : 0,
    });
    if (outcome.kind !== 'steps') return null;

    return {
      source: 'ai',
      intent: outcome.intent,
      steps: waitForOpenedApps(outcome.steps),
      confidence: outcome.confidence,
    };
  }

  /**
   * Free-form answering. Before falling back to a plain reply, a question
   * that smells like it needs current information (see `routeQuestion`)
   * gets a search first — this is what makes "what happened in the latest
   * Fortnite update?" work, since no model's training data has that.
   */
  private async converse(
    text: string,
    io: EngineIO,
    ctx: SkillContext,
    signal: HaltSignal,
    /**
     * The request was an instruction Atlas's own tiers could not resolve. The
     * model is then told what Atlas is (see `ACTION_CONTEXT`); an ordinary
     * question or chat message is sent as it was written.
     */
    asInstruction = false,
    deeper = false,
    /**
     * Set when this is ordinary social conversation handed to the model. `fallback` is Atlas's own
     * deterministic reply, used if the model is unreachable or fails — never shown alongside the
     * model's answer.
     */
    social?: { fallback(): string },
  ): Promise<AskOutcome> {
    const provider = this.intelligence?.active();
    const searchSkill = this.skills.get('research.search');
    const canSearch = searchSkill ? this.skills.isAvailable(searchSkill) : false;

    const decision = routeQuestion(text);
    // Set when a question about current things could not be checked: the model is then told, so it says so.
    let liveCheckFailed = !canSearch && decision.search && decision.category !== 'explicit';
    // The question as a general-knowledge question Atlas could look up, if it is one (src/general).
    const general = !social && canSearch && !asInstruction ? readQuestion(text) : null;
    // A question about something current ("who is the president of France", "what season is Fortnite on") used to
    // end in a list of links when no model was there to write it up. Read the pages and answer from them first;
    // links are still what "search the web for ..." gets, and what is left when nothing answered.
    if (!social && canSearch && decision.search && decision.category !== 'explicit' && (!provider || !this.modelAllowed())) {
      if (general) {
        const answered = await this.answerWithoutModel(text, general, io, ctx, signal, undefined, { category: decision.category });
        if (answered) return answered;
      }
    }
    if (!social && canSearch && decision.search) {
      // Only render the raw result rows when there's no model to turn them
      // into an actual answer — with a provider, the synthesized reply plus
      // its sources footer *is* the answer, and showing both would be noise.
      // Likewise pages are only read when something will use what they say.
      //
      // A chat question has no plan step to hang progress on, so this makes
      // one: a parent line in the activity panel, with the search, the page
      // reads and the source check nested beneath it. Observable actions only
      // — the query, the sites, the counts — never what Atlas made of them.
      const emit = (event: ActivityEvent) => this.bus.emit('activity:step', event);
      const parent = (state: ActivityEvent['state'], detail?: string) =>
        emit({
          index: 0,
          total: 1,
          skill: 'research.web',
          label: 'Looking this up online',
          detail,
          state,
          at: Date.now(),
        });
      const searchCtx: SkillContext = {
        ...ctx,
        showResults: provider ? undefined : ctx.showResults,
        activity: reporterFor(0, 1, 'research.web', emit),
      };
      parent('running', decision.reason);
      let research;
      try {
        research = await untilHalted(
          gatherEvidence(text, decision, this.skills, searchCtx, { read: Boolean(provider) }),
          signal,
        );
      } catch (err) {
        parent('failed');
        throw err;
      }
      parent(
        research.status === 'ok' ? 'done' : 'failed',
        research.status === 'ok'
          ? `${research.packet.evidence.length} sources · ${research.packet.verification.agreement}`
          : research.status === 'no-results'
            ? 'nothing found'
            : 'search unavailable',
      );

      if (research.status === 'ok') {
        if (provider) {
          return this.converseWithProvider(
            provider,
            this.styled(buildEvidencePrompt(research.packet)),
            io,
            signal,
            formatEvidenceFooter(research.packet),
            formatEvidenceFallback(research.packet),
            deeper,
            undefined,
            '',
            undefined,
            undefined,
            // The model could not be reached: answer from the pages instead of listing what was found.
            general
              ? () => this.answerWithoutModel(text, general, io, ctx, signal, provider, { category: decision.category })
              : undefined,
          );
        }
        io.say(
          `Found ${research.results.length} result${research.results.length === 1 ? '' : 's'} for that — see below.`,
        );
        return { ok: true, mode: 'chat', text: 'search-results-shown' };
      }
      // No backend answered, or nothing was found — fall through below rather
      // than a dead end; a stale answer or an honest "I can't" both beat that.
      liveCheckFailed = decision.category !== 'explicit';
    }

    // A general-knowledge question with no model: look it up and answer from what the sources say
    // (src/general). A model that IS connected still answers first; this is only for when there is none.
    if (!provider || !this.modelAllowed()) {
      if (general) {
        const answered = await this.answerWithoutModel(text, general, io, ctx, signal);
        if (answered) return answered;
      }
    }

    if (!provider) {
      io.say(this.tooShortReply(text) ?? this.offlineReply());
      return { ok: false, mode: 'chat', error: 'not-configured' };
    }

    // A short definition question gets a short, ambiguity-aware answer (see `BRIEF_ASK`).
    const briefly = !asInstruction && !deeper && !social && wantsBriefAnswer(text);
    // A conversational prompt carries who Atlas is, so the model answers as Atlas and not as
    // itself. (An unresolved instruction already says so, in `ACTION_CONTEXT`.)
    // Only when the message is about Atlas (or is ordinary social talk): a question about the
    // capital of Peru is not given Atlas's identity (it may carry the one-line LOOKUP offer below).
    const aboutAtlas = Boolean(social) || SELF_REFERENCE.test(text);
    // 2.10: an ordinary question may be looked up first if the model says it needs to (`LOOKUP_ASK`). Not for
    // social talk, an unresolved instruction, a question about Atlas itself (its own facts are given above), or one
    // whose search was already tried just above and found nothing usable.
    const mayLookUp = canSearch && !decision.search && !social && !asInstruction && !aboutAtlas && this.modelAllowed();
    const cannotCheck =
      liveCheckFailed && !social && !asInstruction
        ? 'Atlas could not look anything up just now (no web search was available or it found nothing). This question may depend on current information: begin by saying so plainly in one short sentence, then give only what you reliably know. Do not invent headlines, prices, scores, dates or other specifics.\n\n'
        : '';
    const asked = asInstruction
      ? `${ACTION_CONTEXT}\n\n${text}`
      : briefly
        ? `${BRIEF_ASK}\n\n${text}`
        : aboutAtlas
          ? `${this.identityFacts(provider)}\n\n${text}`
          : text;
    // 2.10 M3: the recent conversation, so "give me an example" follows "explain X". Fenced as data; bounded.
    const earlier = this.shortTerm.renderTurns({ forRequest: this.currentRequest }) ?? '';
    const body = earlier + cannotCheck + (mayLookUp ? `${LOOKUP_ASK}\n\n${asked}` : asked);
    return this.converseWithProvider(
      provider,
      this.styled(body),
      io,
      signal,
      '',
      '',
      deeper,
      asInstruction ? () => this.unresolvedReply(text) : undefined,
      text,
      social?.fallback,
      undefined,
      general ? () => this.answerWithoutModel(text, general, io, ctx, signal, provider) : undefined,
      mayLookUp ? (query) => this.answerFromLookup(text, query, provider, io, ctx, signal, deeper, asked) : undefined,
    );
  }

  /**
   * The model said it needs to check before answering (`LOOKUP: <query>`). Search with its query, read the pages,
   * and answer the person's ORIGINAL question from the sources, through the same evidence pipeline every lookup
   * uses. If nothing can be looked up, the model answers from what it knows and is told to say it could not check —
   * an honest "I couldn't verify this" beats a silent guess, and beats no answer.
   */
  private async answerFromLookup(
    text: string,
    query: string,
    provider: IntelligenceProvider,
    io: EngineIO,
    ctx: SkillContext,
    signal: HaltSignal,
    deeper: boolean,
    asked: string,
  ): Promise<AskOutcome> {
    const emit = (event: ActivityEvent) => this.bus.emit('activity:step', event);
    const parent = (state: ActivityEvent['state'], detail?: string) =>
      emit({ index: 0, total: 1, skill: 'research.web', label: 'Checking before answering', detail, state, at: Date.now() });
    parent('running', query);
    const decision = { search: true, category: null, reason: 'to check before answering', topic: 'general' as const };
    let research;
    try {
      research = await untilHalted(
        gatherEvidence(text, decision, this.skills, { ...ctx, showResults: undefined, activity: reporterFor(0, 1, 'research.web', emit) }, { read: true, query }),
        signal,
      );
    } catch (err) {
      parent('failed');
      throw err;
    }
    if (research.status === 'ok') {
      parent('done', `${research.packet.evidence.length} sources · ${research.packet.verification.agreement}`);
      return this.converseWithProvider(
        provider,
        this.styled(buildEvidencePrompt(research.packet)),
        io,
        signal,
        formatEvidenceFooter(research.packet),
        formatEvidenceFallback(research.packet),
        deeper,
      );
    }
    parent('failed', research.status === 'no-results' ? 'nothing found' : 'search unavailable');
    const why = research.status === 'no-results' ? 'a web search found nothing about it' : 'I could not reach a web search just now';
    return this.converseWithProvider(
      provider,
      this.styled(`You wanted to check this before answering, but ${why}. Answer from what you know, and begin by saying plainly that you could not check it, in one short sentence. Do not invent specific facts such as command names, flags, numbers or dates.\n\n${asked}`),
      io,
      signal,
      '',
      '',
      deeper,
    );
  }

  /**
   * The model is not there (none connected, not allowed, or it could not be reached) and the question is
   * a general one: search, read and answer from the sources. Null means "could not": the caller then says
   * what it always said. The web search is the same one the model-backed path uses, so the same providers,
   * the same source check and the same untrusted-text handling apply.
   */
  private async answerWithoutModel(
    text: string,
    shape: QuestionShape,
    io: EngineIO,
    ctx: SkillContext,
    signal: HaltSignal,
    /** Set when a model IS configured but could not be reached: said after "nothing found", since it is also true. */
    unreachable?: IntelligenceProvider,
    /**
     * Set when the question is about now: one search, worded for freshness; the answer says it was read just now;
     * and when nothing answers, the results are shown as links instead of "nothing found".
     */
    current?: { category: ResearchCategory | null },
  ): Promise<AskOutcome | null> {
    const emit = (event: ActivityEvent) => this.bus.emit('activity:step', event);
    const parent = (state: ActivityEvent['state'], detail?: string) =>
      emit({ index: 0, total: 1, skill: 'research.web', label: 'Looking this up', detail, state, at: Date.now() });
    parent('running', 'no model is needed for this');
    let result;
    try {
      result = await untilHalted(
        answerGeneral(
          text,
          shape,
          this.skills,
          { ...ctx, activity: reporterFor(0, 1, 'research.web', emit) },
          current ? { queries: [rewriteQuery(text, current.category)], attempts: 1 } : {},
        ),
        signal,
      );
    } catch (err) {
      parent('failed');
      if (err instanceof HaltedError) throw err;
      return null;
    }
    if (result.kind === 'answer') {
      parent('done', 'answered from the sources');
      const said = current ? `${result.text}\nRead from the web just now; this kind of answer changes, so check the source.` : result.text;
      io.say(said);
      return { ok: true, mode: 'chat', text: said, via: 'atlas' };
    }
    if (result.kind === 'nothing') {
      parent('done', 'nothing clear found');
      if (current) {
        // Nothing read answered it, so do what was always done: list what was found.
        if (!result.results.length) return null;
        ctx.showResults?.(resultRows(result.results), { title: `Web results for "${text.trim().slice(0, 80)}"`, subtitle: `${result.results.length} found` });
        io.say(`Found ${result.results.length} result${result.results.length === 1 ? '' : 's'} for that — see below.`);
        return { ok: true, mode: 'chat', text: 'search-results-shown' };
      }
      const reply = `${nothingFoundText(result.links)}${unreachable ? ` I also couldn't reach your language model (it's set up in Settings → Intelligence).` : ''} ${this.actionsHint()}`;
      io.say(reply);
      return { ok: true, mode: 'chat', text: reply, via: 'atlas' };
    }
    parent('failed', 'search unavailable');
    return null;
  }

  /**
   * Who Atlas is, for a model about to speak as Atlas — generated from the real state each time so
   * it cannot go stale (the number of capabilities is the number there are right now).
   *
   * Deliberately small and deliberately free of anything private: no memory, no file names, no
   * system readings, and no history. The person's name is added only for a model that runs on
   * this machine; a cloud model is not told it. Nothing here claims the PC sends nothing, because
   * a connected cloud model is itself something that sends.
   */
  private identityFacts(provider: IntelligenceProvider): string {
    const name = this.atlasName;
    const count = this.skills.available().length;
    const you = provider.isLocal() && this.userName ? ` The person you are talking to is called ${this.userName}.` : '';
    return (
      `You are ${name}, a desktop assistant for Windows. ${name} itself carries out actions on this PC ` +
      `with its own tools (about ${count} of them); you only write the reply, so never claim to have ` +
      `done something yourself. What ${name} remembers is kept on this PC. Be honest about what you ` +
      `can and cannot do, and keep replies short and natural.${you}`
    );
  }

  /** Puts the role's writing style ahead of a conversational prompt; a no-op for the default role. */
  private styled(prompt: string): string {
    return this.styleNote ? `${this.styleNote}\n\n${prompt}` : prompt;
  }

  private async converseWithProvider(
    provider: IntelligenceProvider,
    promptText: string,
    io: EngineIO,
    signal: HaltSignal,
    sourcesFooter = '',
    /**
     * What to say instead of an error if the provider cannot answer. For a
     * caller that already holds something worth showing (a search's evidence):
     * a model that is off must not hide work that succeeded without it.
     */
    fallback = '',
    /** "Think longer" was on for this message. */
    deeper = false,
    /** What to say when no model can be reached, for a request that was really a command. */
    onOffline?: () => string,
    /** What the person actually typed, for a reply that quotes it back. */
    heard = '',
    /**
     * Atlas's own reply for ordinary conversation, said instead of any error if the model cannot
     * answer — whatever the reason (not set up, unreachable, a provider error).
     */
    replyOnFailure?: () => string,
    /**
     * When set, the reply is not streamed: it is held until it is whole, then shown only if this says it is
     * grounded. Otherwise `fallback` is shown in its place (the knowledge tier's passages).
     */
    grounded?: (full: string) => boolean,
    /**
     * Tried when the model cannot be reached or is not set up, before any apology: a question Atlas can
     * look up does not need it. Null means it could not either.
     */
    withoutModel?: () => Promise<AskOutcome | null>,
    /**
     * Set when the prompt carried `LOOKUP_ASK`: a reply that is `LOOKUP: <query>` is never shown, and this answers
     * instead. The first characters are held back until it is clear which kind of reply this is.
     */
    lookup?: (query: string) => Promise<AskOutcome>,
  ): Promise<AskOutcome> {
    io.typing?.(true);
    return new Promise<AskOutcome>((resolve, reject) => {
      let stream: ReturnType<NonNullable<EngineIO['stream']>> = null;
      let soFar = '';
      let over = false;
      /** With `lookup`: undecided until enough has arrived to tell an answer from a LOOKUP line. */
      let decided = !lookup;
      let wantsLookup = false;
      /** Tool calls the model made although none were offered here (see `lookupFromStrayCalls`). */
      let strayCalls: { name: string; arguments: unknown }[] = [];

      // A halted reply keeps what had already arrived (it was on screen, and
      // taking it back would be stranger than leaving it) but gets nothing
      // more, and the provider's late onDone is ignored.
      const onHalt = () => {
        if (over) return;
        over = true;
        io.typing?.(false);
        stream?.finish(soFar);
        reject(new HaltedError());
      };
      if (signal.aborted) {
        onHalt();
        return;
      }
      signal.addEventListener('abort', onHalt, { once: true });
      const settle = () => {
        over = true;
        signal.removeEventListener('abort', onHalt);
      };

      const handlers = {
        onDelta: (chunk: string) => {
          if (over) return;
          soFar += chunk;
          if (grounded) return;
          let shown = chunk;
          if (!decided) {
            const head = soFar.trimStart();
            if (head.length < 'LOOKUP:'.length && 'LOOKUP:'.startsWith(head.toUpperCase())) return;
            decided = true;
            wantsLookup = LOOKUP_REPLY.test(head);
            if (wantsLookup) return;
            shown = soFar; // what was held back, now that it is known to be an answer
          }
          if (wantsLookup) return;
          if (!stream) {
            io.typing?.(false);
            stream = io.stream?.() ?? null;
          }
          stream?.append(shown);
        },
        onToolCalls: (calls: { name: string; arguments: unknown }[]) => {
          if (!over) strayCalls = strayCalls.concat(calls);
        },
        onDone: (full: string) => {
          if (over) return;
          const asked = lookup ? LOOKUP_REPLY.exec(full) : null;
          if (lookup && asked && !stream) {
            settle();
            const query = asked[1]!.split('\n')[0]!.trim().replace(/^["'<]+|["'>]+$/g, '').slice(0, 200);
            this.bus.emit('conversation:lookup', { chars: query.length });
            lookup(query).then(resolve, reject);
            return;
          }
          const strayQuery = lookup && !full.trim() && !stream ? lookupFromStrayCalls(strayCalls, heard) : null;
          if (lookup && strayQuery) {
            settle();
            this.bus.emit('conversation:lookup', { chars: strayQuery.length });
            lookup(strayQuery).then(resolve, reject);
            return;
          }
          settle();
          io.typing?.(false);
          if (!full.trim() && !stream && !grounded) {
            const instead = fallback || EMPTY_MODEL_REPLY;
            io.say(instead);
            resolve({ ok: true, mode: 'chat', text: instead });
            return;
          }
          if (grounded && !grounded(full)) {
            const instead =
              fallback || "I started to answer, but part of it isn't in my documentation, so I'd rather not guess.";
            io.say(instead);
            resolve({ ok: true, mode: 'chat', text: instead });
            return;
          }
          const withSources = sourcesFooter ? full + sourcesFooter : full;
          if (stream) stream.finish(withSources);
          else if (withSources) io.say(withSources);
          resolve({ ok: true, mode: 'chat', text: withSources, via: 'model' });
        },
        onError: (reason: string) => {
          if (over) return;
          settle();
          io.typing?.(false);
          // Money is never a silent failure: a provider that is out of quota, over a cap the person
          // set, or looping is named, plainly, whatever else is said after it. Nothing here picks
          // another provider; that is the person's decision (see cloud-limits.ts).
          const limitNote = describeProviderFailure(reason, provider.label);
          if (limitNote) io.say(limitNote);
          // What is said when no model answered and nothing else could either (in this order): Atlas's own reply
          // for small talk, what the caller was already holding (a search's evidence), the money note alone, and
          // finally the plain account of why there is no answer.
          const conclude = (): void => {
            if (replyOnFailure) {
              const reply = replyOnFailure();
              io.say(reply);
              resolve({ ok: true, mode: 'chat', text: reply });
              return;
            }
            if (fallback) {
              io.say(fallback);
              resolve({ ok: true, mode: 'chat', text: fallback });
              return;
            }
            if (limitNote) {
              resolve({ ok: false, mode: 'chat', error: reason });
              return;
            }
            // 'not-configured'/'offline' are the two sentinel reasons this interface always understood;
            // anything else is a real provider error (a rejected key, a rate limit) worth showing verbatim
            // rather than flattening into one generic line — see ProviderStreamHandlers.onError's own doc comment.
            if (reason === 'not-configured') io.say(onOffline ? onOffline() : (this.tooShortReply(heard) ?? this.offlineReply()));
            else if (reason === 'offline') {
              // A command never needed the model: say what Atlas can do about it. A question that does need one
              // gets told so, plainly, with what still works.
              io.say(
                onOffline
                  ? onOffline()
                  : this.tooShortReply(heard) ??
                    `${notInDocsModelUnreachable("it's set up in Settings → Intelligence")} ${this.actionsHint()}`,
              );
            } else io.say(`⚠️ ${reason}`);
            resolve({ ok: false, mode: 'chat', error: reason });
          };
          // A question Atlas can look up does not need the model: try that before any of the above.
          if (withoutModel && (reason === 'offline' || reason === 'not-configured')) {
            withoutModel().then(
              (outcome) => (outcome ? resolve(outcome) : conclude()),
              () => conclude(),
            );
            return;
          }
          conclude();
        },
      };
      // The provider is asked for extended thinking if it has such a mode; the
      // wording is what reaches every provider, thinking mode or not.
      provider.ask(deeper ? `${DEEPER_ASK}\n\n${promptText}` : promptText, handlers, {
        signal,
        deeper,
      });
    });
  }

  /**
   * What to say when the request was clearly an instruction, but nothing
   * matched it.
   *
   * The old behaviour here was to fall through to `offlineReply()`, which
   * blamed a missing external model. That was wrong twice over: no model is
   * needed to open an application, and telling someone about a setting they
   * do not need is an implementation detail leaking into a conversation. A
   * short question gets the user moving; a paragraph about providers does not.
   */
  private unresolvedReply(text: string): string {
    const tiny = this.tooShortReply(text);
    if (tiny) return tiny;
    if (/^\s*(?:stop|cancel|abort|enough|halt|quit)\s*[.!]*$/i.test(text)) {
      return "Nothing is running right now. (To stop something that is in progress, press the emergency-stop key, F8.)";
    }
    // "build me a snake game": a build request Atlas has no ready-made project for. Say so, and
    // say what it CAN build on its own, instead of a generic "I didn't catch that".
    if (
      /^\s*(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:build|make|create|write|code|develop|generate|design)\s+(?:me\s+)?\S/i.test(text) &&
      /\b(?:game|app|apps|application|program|software|web\s?site|web\s?page|site|tool|bot|script|clicker|widget|extension|plugin|calculator|tracker|dashboard|launcher)\b/i.test(text)
    ) {
      const names = (group: string) =>
        allTemplates()
          .filter((t) => t.group === group)
          .map((t) => t.label.replace(/^an?\s+/, '').replace(/\s+(?:game|app)$/, ''))
          .join(', ');
      return [
        `I can build these on my own, with no model. Games: ${names('game')}. Tools: ${names('tool')}. Also a website or a blank desktop app. Try “build me a snake game in D:\\Dev\\Snake” (any new folder works; if it is not one I am allowed to use I will ask first).`,
        '',
        'For anything else, like a custom game or app, I need a language model to write the code. Start one in Settings → Intelligence and ask again. Once a project gets big, a real game engine is the right tool: say “what game engines do I have” and I can set one up.',
      ].join('\n');
    }
    const target = /^\s*(?:open|launch|start|run|go to|visit|play)\s+(.+?)\s*[?.!]*$/i.exec(text);
    const named = target?.[1]?.trim();

    if (named) {
      return `I couldn't work out what “${named}” is — I don't have an app or a site by that name. Do you know the exact name, or where it is? Tell me (“open Notepad++”), or say “search the web for ${named}”.`;
    }
    const close = this.suggestFor(text);
    const closest = close.length
      ? `\n\nThe closest things I can do:\n${close.map((c) => `• ${c.label} — try “${c.example}”`).join('\n')}`
      : '';
    return `I didn't catch what you wanted me to do there.${closest}\n\nWhat are you trying to get done? (open an app, find a file, change a setting, set a reminder…) — or ask “what can you do?” for the full list.`;
  }

  /**
   * The few skills whose names, descriptions or examples share the most words with
   * what was said — a nudge toward a phrasing that works, never a guess that runs.
   */
  private suggestFor(text: string): Array<{ label: string; example: string }> {
    const STOP = new Set(['the', 'and', 'for', 'you', 'can', 'please', 'that', 'this', 'with', 'from', 'what', 'how', 'could', 'would', 'want', 'need', 'my', 'me', 'it', 'to', 'a', 'an', 'of', 'in', 'on', 'is', 'are', 'do', 'make', 'get', 'let', 'some']);
    const words = (t: string) =>
      new Set(
        t
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 3 && !STOP.has(w))
          .map((w) => w.replace(/(?:ing|ed|es|s)$/, '')),
      );
    const wanted = words(text);
    if (!wanted.size) return [];
    const scored: Array<{ label: string; example: string; score: number }> = [];
    for (const skill of this.skills.available()) {
      const examples = skill.examples ?? [];
      // Only a phrase that is known to work is worth suggesting; a skill's name is not one.
      if (!examples.length) continue;
      const hay = words(`${skill.label} ${skill.description} ${examples.join(' ')}`);
      let score = 0;
      for (const w of wanted) if (hay.has(w)) score += 1;
      if (score < 2 && !(score === 1 && wanted.size === 1)) continue;
      // The example that shares the most with what was said, else the first.
      let best = examples[0]!;
      let bestShared = -1;
      for (const ex of examples) {
        const ew = words(ex);
        let shared = 0;
        for (const w of wanted) if (ew.has(w)) shared += 1;
        if (shared > bestShared) {
          bestShared = shared;
          best = ex;
        }
      }
      scored.push({ label: skill.label, example: best, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 3).map(({ label, example }) => ({ label, example }));
  }

  /**
   * What to say when a free-form question arrives and there is no model to
   * answer it with.
   *
   * Led by what works, not by what's missing. An external model is an optional
   * accessory here; opening with "I'm not connected" would imply the assistant
   * were broken, when in fact every action still runs and always did.
   *
   * The older version of this string opened with "That one needs an external
   * model … (Settings → Developer)", which was accurate and still wrong: it
   * was the reply to *anything* unmatched, so it is what someone got for
   * saying hello. Greetings now stop at tier 3c and never reach here, and what
   * is left is a genuine question — so the reply names the one thing that
   * would actually answer it rather than a settings page.
   */
  /**
   * A message too small to be a question ("g", "asdf", "k") is not something to explain
   * a missing model about — say what was heard and ask what was meant.
   */
  private tooShortReply(text: string): string | null {
    const noise = classifyNoise(text);
    return noise ? noiseReply(noise) : null;
  }

  private offlineReply(): string {
    const searchSkill = this.skills.get('research.search');
    const canSearch = searchSkill ? this.skills.isAvailable(searchSkill) : false;
    // Nothing in the documentation covers it and there is no model: say exactly that, not that "the AI is
    // unavailable" (which would be untrue for anything the documentation does cover).
    return `${notInDocsNoModel(canSearch)} ${this.actionsHint()}`;
  }

  private actionsHint(): string {
    return `There are ${this.skills.available().length} actions I can run; “what can you do?” shows them.`;
  }
}
