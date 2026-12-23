/**
 * The universal agent: the existing observe → act → re-plan loop (`agent/loop.ts`) pointed at the WHOLE
 * capability registry instead of one task's fixed filter.
 *
 * The devagent and the UI agent each see a small, fixed catalog because no model can usefully choose among
 * three hundred tools. This one does not show three hundred: every step it asks the `CapabilityIndex` for
 * the best few (the goal plus what has just happened, widened with the shared vocabulary) and shows only
 * those, so the prompt stays the same size however many capabilities exist. What it adds is only that
 * choice. Everything else is the loop that already ships:
 *
 *   · an action is admitted only if it was among the capabilities shown (this step or an earlier one) and
 *     is not on the short DENY list below; the model cannot name a tool it was never offered;
 *   · every admitted action is validated and run by the real `Executor`, so execution modes, previews,
 *     confirmations, Allowed Folders, the content policy, F8 and read-back verification all apply
 *     unchanged. A "yes" to one step never covers another;
 *   · a tool's output is fenced as untrusted, and an address, path or command that came from
 *     instruction-like text cannot steer a later action;
 *   · the same failure twice changes tack, three times ends the task; a budget ends it regardless.
 *
 * It runs through `agent.solve`: when the person asks ("figure out how to…"), or, with the Universal Agent switch on,
 * when the engine routes a job, a question about something on this PC, or a follow-up to it (engine.ts 2a, 3a, 3d).
 * It needs a model connected. 2.10 added `find_capabilities` (ask for tools that were not shown), `ask_user` (one
 * question to the person when it matters) and a line telling the model what the current mode lets it do.
 */

import type { ExecutionMode, Skill, SkillContext } from '@atlas/core';
import { FIND_VERB, runAgentTask, type AgentDeps, type AgentStepLog, type AgentStopReason, type AgentTaskReport } from '../agent/loop';
import { CapabilityIndex } from '../capabilities';
import { chainClauses, isDetailedBrief } from './router';
import { asksEvenInDoItPlus } from '../safety/dangerous';

/** Enough for a real multi-step job, few enough to end a task that is going nowhere. */
export const MAX_UNIVERSAL_ITERATIONS = 14;
/** Capabilities shown per step. */
export const CATALOG_SIZE = 14;

/**
 * Never available to the universal agent, however well they match: other agents (no agents inside agents),
 * and the skills that arrange for things to happen later or change what Atlas remembers or trusts. They are
 * for the person to ask for directly; an agent working through a goal has no business making them.
 */
const DENY = new Set([
  'devagent.run',
  'uiagent.run',
  'ui.drive',
  'agent.solve',
  'workflow.remember',
  'workflow.replay',
  'workflow.forget',
  'routine.create',
  'routine.cancel',
  'watch.create',
  'watch.cancel',
  'setup.run',
]);

/** Skills that remove or end something, whatever their declared risk (some ask for themselves). */
const DESTRUCTIVE_ID = /(?:^|\.)(?:clean|delete|remove|empty|erase|wipe|uninstall|discard|endProcess|emptyRecycleBin|emptyFolder|kill)/i;

/** Words a goal may use for an enum value the model picked, beyond the value itself. */
const ENUM_ALIASES: Record<string, string[]> = {
  temp: ['temp', 'tmp', 'temporary'],
  crashdumps: ['crash', 'dump'],
  installers: ['installer', 'setup'],
};

/**
 * Building and testing a project. Their choices say HOW to do the work (which template, which build tool), which the
 * person rarely spells out: "create a web app" was refused `project.scaffold` because it never said "vanilla", and
 * "build it" refused npm. Nothing here removes anything, so the rule below does not apply to them.
 */
const CHOICE_IS_HOW = new Set(['project.scaffold', 'dependency.install', 'build.configure', 'build.run', 'build.diagnose', 'test.run']);

/**
 * An action that removes things must be grounded in what was asked. The model once answered "delete the old log
 * files" with `cleanup.clean(kind: temp)`: a different set of files entirely, on a card showing 459 of them.
 * The card caught it; this stops it earlier. For a destructive skill, every enum choice must be something the
 * goal actually talks about. It can only refuse, never change the action.
 */
export function vetDestructive(skill: Skill | null, args: Record<string, unknown>, goal: string): string | null {
  if (!skill || CHOICE_IS_HOW.has(skill.id)) return null;
  const destructive = skill.risk === 'confirm' || DESTRUCTIVE_ID.test(skill.id);
  if (!destructive) return null;
  // Only the WORDS of the request count: a folder that happens to be called "Temp" or "Downloads" in a path
  // must not make a request about log files look like it asked for a temp cleanup.
  const said = goal
    .replace(/[a-z]:[\\/][^\s"']*/gi, ' ')
    .replace(/(?:^|\s)(?:~?\/|\.{1,2}\/)[^\s"']*/g, ' ')
    .toLowerCase();
  for (const [name, param] of Object.entries(skill.params ?? {})) {
    const value = args[name];
    if (!param.enum || typeof value !== 'string' || !value) continue;
    const words = ENUM_ALIASES[value.toLowerCase()] ?? [value.toLowerCase().slice(0, Math.max(4, Math.min(value.length, 6)))];
    if (!words.some((w) => said.includes(w))) {
      return `the request never mentions "${value}", so ${skill.id} with ${name}=${value} is not what was asked.`;
    }
  }
  return null;
}

/** Skills that write a NEW file at `path`. */
const WRITES_NEW_FILE = new Set(['files.create', 'code.write']);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')) + 1);

/**
 * A file the request names to move or put somewhere must be moved, not stood in for. "put a.jpg and b.jpg into a new
 * folder called pictures" was answered with `files.create pictures\a.jpg` (an EMPTY file), then a move of the real a.jpg
 * that collided with it, leaving the original where it was (h-sort-two, 2026-11-21; the held-out check only asks that
 * the files exist, so it sometimes passed like that). Refused: creating a file whose name the request mentions, at a
 * place other than the exact path it names, unless the request asks to create that file ("create notes.txt",
 * "make a file named todo.md"). It can only refuse, never change the action.
 */
export function vetStandIn(skillId: string, args: Record<string, unknown>, goal: string): string | null {
  if (!WRITES_NEW_FILE.has(skillId)) return null;
  const path = typeof args.path === 'string' ? args.path.trim() : '';
  const name = baseName(path);
  if (!name || !/\.[a-z0-9]{1,8}$/i.test(name)) return null;
  const n = escapeRe(name);
  // The request must mention this file by name (alone, or at the end of a path)...
  const mentioned = new RegExp(String.raw`(?:^|[\s"“'(\\/])${n}(?=$|[\s"”'),.;:!?])`, 'i');
  if (!mentioned.test(goal)) return null;
  // ...not ask for it to be made...
  const madeHere = new RegExp(
    String.raw`\b(?:create|make|write|save|new|generate|add)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:new\s+|blank\s+|empty\s+)?(?:(?:text|markdown|python|js|javascript|html|css|json|config)\s+)?(?:file|document|note|script|page)?\s*(?:called|named|as)?\s*["“']?(?:[a-z]:[\\/][^\s"']*[\\/])?${n}`,
    'i',
  );
  if (madeHere.test(goal)) return null;
  // ...and the request must be about putting it somewhere (a move, a sort, "into"). Otherwise this rule says nothing.
  if (!/\b(?:move|put|place|sort|organi[sz]e|file\s+away|tidy|into|in\s+to)\b/i.test(goal)) return null;
  // Writing exactly at a path the request names (e.g. "overwrite D:\x\a.txt with …") is not a stand-in.
  if (goal.toLowerCase().includes(path.toLowerCase())) return null;
  return `the request names ${name} as a file that already exists and should be moved; creating a new ${name} would leave an empty stand-in and the real file where it was. Use files.move (or files.copy if it asks to keep the original) on the existing file.`;
}

function paramList(skill: Skill): string {
  return Object.entries(skill.params ?? {})
    .map(([n, p]) => `${n}${p.required ? '' : '?'}:${p.type}${p.enum ? `[${p.enum.join('|')}]` : ''}`)
    .join(', ');
}

/** A goal that asks to be TOLD something rather than to have something done. */
const ASKS_FOR_INFO = /^(?:what|which|who|whose|where|when|why|how|is|are|was|were|does|do|did|has|have|tell\s+me|show\s+me|explain|describe|summari[sz]e)\b|\?$/i;

/** What a person is told about how far a task got, in Atlas's own words and never the model's. */
export type Completion = 'verified' | 'reported' | 'partial' | 'nothing';

export interface Assessment {
  completion: Completion;
  /** The parts of the request that no successful action covers. */
  unmet: string[];
}

/** Does this successful step merely look at things (so "confirmed" is not the right question)? */
function observational(deps: { skills: { get(id: string): Skill | null } }, id: string): boolean {
  const k = deps.skills.get(id);
  return Boolean(k && k.risk === 'safe' && !DESTRUCTIVE_ID.test(id) && !/(?:^|\.)(?:create|move|copy|rename|write|set|install|add|open|start|run|edit|append|zip|unzip|restart|mute|volume)/i.test(id));
}

/**
 * How far did this get? From the executor's record only. A part of the request counts as covered when some
 * SUCCESSFUL action is a capability the index also finds for that part of the sentence; the model saying "done"
 * counts for nothing.
 */
export function assess(goal: string, steps: readonly AgentStepLog[], index: CapabilityIndex, deps: { skills: { get(id: string): Skill | null } }): Assessment {
  const ok = steps.filter((st) => st.ok);
  // A detailed brief is pages of requirements and rules. Matching its words to tool names says nothing about whether
  // it was met (and made every finished brief "not done", quoting the whole message back). What Atlas can tell from its
  // record is whether anything worked and whether the places it names were touched; it never calls a brief confirmed.
  if (isDetailedBrief(goal)) {
    if (!ok.length) return { completion: 'nothing', unmet: ['what you asked for'] };
    const missed = untouchedPaths(goal, ok).map((p) => `the item ${p}`);
    return { completion: missed.length ? 'partial' : 'reported', unmet: missed };
  }
  const parts = chainClauses(goal);
  // A one-part question ("what does it say?") answered by looking things up is covered by those looks, whatever the
  // index makes of the sentence's words. A request for a CHANGE is never covered by reads alone.
  const answeredQuestion = parts.length === 1 && ASKS_FOR_INFO.test(goal.trim()) && ok.length > 0 && ok.every((st) => observational(deps, st.skill));
  const unmet = answeredQuestion
    ? []
    : parts.filter((part) => {
        const candidates = new Set(index.search(part, { limit: 8 }).map((h) => h.skill.id));
        return !ok.some((st) => candidates.has(st.skill));
      });
  if (!ok.length) return { completion: 'nothing', unmet: parts };
  // A request that names several things ("put a.jpg and b.jpg into a folder") is not done while one of them was
  // never touched, however well the clause as a whole matches the actions that ran.
  if (!answeredQuestion) for (const named of untouchedPaths(goal, ok)) unmet.push(`the item ${named}`);
  if (unmet.length) return { completion: 'partial', unmet };
  const changing = ok.filter((st) => !observational(deps, st.skill));
  const allConfirmed = changing.length > 0 && changing.every((st) => st.verified === 'confirmed');
  return { completion: changing.length === 0 || allConfirmed ? 'verified' : 'reported', unmet: [] };
}

/** Drive-letter paths the request spells out that no successful step's arguments mention (or sit inside). */
export function untouchedPaths(goal: string, ok: readonly AgentStepLog[]): string[] {
  const found = goal.match(/[A-Za-z]:[/\\][^\s"'<>|?*,;]*[^\s"'<>|?*,;.!)]/g) ?? [];
  const slashes = /[/\\]+/g;
  const named = [...new Set(found.map((p) => p.replace(/[/\\]+$/, '')))];
  if (!named.length) return [];
  const norm = (t: string) => t.replace(slashes, '/').toLowerCase();
  const touched = ok.map((st) => norm(Object.values(st.args ?? {}).filter((v): v is string => typeof v === 'string').join(' | ')));
  return named.filter((path) => !touched.some((t) => t.includes(norm(path))));
}

function stepLine(st: AgentStepLog, observed: boolean): string {
  const target = st.args && typeof st.args === 'object' ? String(Object.values(st.args).find((v) => typeof v === 'string' && v) ?? '') : '';
  const what = `${st.skill}${target ? ` (${target.length > 60 ? `…${target.slice(-57)}` : target})` : ''}`;
  if (!st.ok) return `✕ Failed: ${what}: ${st.summary.replace(/\s+/g, ' ').slice(0, 140)}`;
  if (st.verified === 'confirmed') return `✓ Confirmed by Atlas: ${what}${st.evidence ? `, ${st.evidence}` : ''}`;
  if (st.verified === 'unconfirmed') return `◐ Reported done, but Atlas could not confirm it: ${what}${st.evidence ? `, ${st.evidence}` : ''}`;
  return observed ? `• Looked at: ${what}` : `• Reported done by the tool; Atlas has no independent check for this one: ${what}`;
}

/**
 * The closing report: three things kept apart. WHAT ATLAS RECORDED (each step, and whether the machine was
 * read back to confirm it), WHAT IS NOT DONE (parts of the request no successful action covers), and, last and
 * labelled, WHAT THE MODEL SAID. The model's sentence is never allowed to stand in for the other two.
 */
export function frameReport(
  goal: string,
  view: { message: string; steps: readonly AgentStepLog[]; reason: AgentStopReason },
  index: CapabilityIndex,
  deps: { skills: { get(id: string): Skill | null } },
): string {
  if (view.reason === 'no-provider' && !view.steps.length) return view.message;
  // 2.10: a task that only LOOKED at things (a question about a file or a project) is answered with the answer
  // first, then what it was based on. Nothing was changed, so there is nothing to confirm; the steps say what was read.
  const okSteps = view.steps.filter((st) => st.ok);
  if (view.reason === 'done' && view.message.trim() && okSteps.length && view.steps.every((st) => st.ok && observational(deps, st.skill))) {
    return [view.message.trim(), '', 'Based on what I looked at:', ...view.steps.map((st) => stepLine(st, true))].join('\n');
  }
  if (view.reason === 'needs-input' && !okSteps.length) return view.message;
  const a = assess(goal, view.steps, index, deps);
  const headline: Record<Completion, string> = {
    verified: 'Done, and Atlas confirmed it.',
    reported: 'Done as far as the tools reported; Atlas could not independently confirm all of it.',
    partial: 'Only part of this was done.',
    nothing: 'Nothing was done.',
  };
  const lines = [headline[a.completion]];
  if (view.steps.length) lines.push('', ...view.steps.map((st) => stepLine(st, st.ok && observational(deps, st.skill))));
  if (a.unmet.length) lines.push('', `Not done: ${a.unmet.map((u) => `“${u}”`).join('; ')}.`);
  if (view.reason !== 'done') lines.push('', `It stopped because: ${view.message.replace(/\s+/g, ' ').trim()}`);
  else if (view.message.trim()) lines.push('', `The model's own summary (Atlas did not check this): ${view.message.replace(/\s+/g, ' ').trim()}`);
  return lines.join('\n');
}

/**
 * What kind of job the goal is. It decides which few tools are always on the shelf (a general index hit can miss
 * the obvious one) and what "done" has to show. Plain patterns on the person's own words, never the model's.
 */
export const RESEARCH_GOAL = /\b(?:research|look\s*up|find\s*out|search\s+(?:the\s+)?(?:web|internet|online)|google|latest|newest|news|compare|reviews?|sources?)\b/i;
export const CODING_GOAL = /\b(?:code|function|bug|fix|refactor|implement|script|tests?|build|compile|typecheck|lint|repo|repository|commit|npm|pnpm|python|typescript|javascript|rust|cargo)\b/i;
/** Wants more than a snippet: the answer has to come from the pages themselves. */
const READ_PAGES_GOAL = /\b(?:research|compare|reviews?|sources?|in\s+depth|explain)\b/i;
const RESEARCH_SHELF = ['research.search', 'research.open'];
const CODING_SHELF = ['code.search', 'files.readText', 'code.edit', 'code.write', 'build.run', 'test.run', 'project.check', 'git.status', 'git.diff'];
/** For making something new: code.write and code.edit are for files that are already there. */
const CREATE_SHELF = ['files.create', 'files.createFolder'];
const MAKES_SOMETHING = /\b(?:create|build|make|write|generate|scaffold|implement)\b/i;
const CODE_CHANGES = /^(?:code\.(?:write|edit|replaceAll)|files\.(?:create|append))$/;
const CODE_CHECKS = /^(?:build\.run|test\.run|build\.diagnose|project\.check|script\.(?:python|node))$/;

/**
 * 2.10: a goal that names a place on disk can always look at it. "look at the project in D:\x\app and tell me what it
 * does" had project.detect, builders and calendar.add on the shelf but nothing that lists a folder or reads a file
 * (`cd-explain`, every run). Both are safe and only look.
 * ONLY for a request to be TOLD something about the place, never one asking for a change: pinned for every goal naming
 * a path it cost held-out tasks (A/B 2026-11-17: 18/17/19 with, 19/19/19 without; for coding goals only it still cost
 * the file-moving task). Narrowed twice on Brandon's call, so this choice was informed by held-out results; see
 * docs/PLAN-2.10.md. The independent task set is the clean measure of it.
 */
const NAMES_A_PATH = /\b[A-Za-z]:[/\\]/;
const READ_SHELF = ['files.list', 'files.readText'];
/** Asks to be told something: "tell me", "what's in", "explain", "look at … and tell me", a question mark. */
const ASKS_TO_BE_TOLD = /\b(?:tell\s+me|show\s+me|explain|describe|summari[sz]e|what(?:'s|\s+is|\s+are|\s+does|\s+do)|which|how\s+many|is\s+there|are\s+there)\b|\?\s*$/i;
/** Asks for a change: then the shelf is the change's tools, not extra reading. */
const ASKS_FOR_CHANGE = /\b(?:move|copy|rename|delete|remove|create|make|put|write|fix|edit|change|organi[sz]e|sort|install|run|build|add|replace|zip|unzip)\b/i;
/** The read tools belong on the shelf for this goal: it names a place and only asks to be told about it. */
export function wantsReadShelf(goal: string): boolean {
  return NAMES_A_PATH.test(goal) && ASKS_TO_BE_TOLD.test(goal) && !ASKS_FOR_CHANGE.test(goal) && !CODING_GOAL.test(goal);
}

/** The tools pinned to the shelf for this goal, only those that exist and are not denied. */
export function shelfFor(
  goal: string,
  deps: { skills: { get(id: string): Skill | null; isAvailableId?(id: string): boolean } },
): string[] {
  const coding = CODING_GOAL.test(goal);
  const ids = [
    // With full access on, the command line is always to hand.
    ...(deps.skills.isAvailableId?.('shell.full') ? ['shell.full'] : []),
    ...(RESEARCH_GOAL.test(goal) ? RESEARCH_SHELF : []),
    ...(coding && MAKES_SOMETHING.test(goal) ? CREATE_SHELF : []),
    ...(coding ? CODING_SHELF : []),
    // A detailed brief about a place needs to see what is in it, whatever else it asks for: without these the 9B, told to
    // investigate a folder, had no way to list it and guessed at file names until it was stopped (2026-12-20).
    ...(wantsReadShelf(goal) || (NAMES_A_PATH.test(goal) && isDetailedBrief(goal)) ? READ_SHELF : []),
  ];
  return [...new Set(ids)].filter((id) => !DENY.has(id) && deps.skills.get(id));
}

/** Atlas's own advice after a step, shown outside the untrusted output. */
export function adviceFor(skillId: string, ok: boolean): string | undefined {
  if (skillId === 'research.search') return ok ? 'Open the best one or two results with research.open before answering; do not answer from the snippets alone, and name the pages you used.' : 'Try different wording or a narrower question before giving up.';
  if (skillId === 'research.open' && ok) return 'If this answers it, finish and name the page; if not, open another result or search again with better words.';
  if (CODE_CHANGES.test(skillId) && ok) return 'Check the change: run build.run, test.run or project.check if they are offered.';
  if (!ok && /^(?:build\.run|test\.run)$/.test(skillId)) return 'Read the first error, fix that one cause, then run it again.';
  return undefined;
}

/** Why a "done" is not yet believable for this kind of job, or null. */
export function jobChallenge(goal: string, steps: readonly AgentStepLog[]): string | null {
  const ok = steps.filter((st) => st.ok);
  const searched = ok.some((st) => /^(?:research\.search|web\.search)/.test(st.skill));
  if (RESEARCH_GOAL.test(goal)) {
    if (!searched) return 'this needs information from the web, but no search ran. Search with research.search first and do not answer from memory.';
    if (READ_PAGES_GOAL.test(goal) && !ok.some((st) => st.skill === 'research.open')) return 'you searched but opened no page. Open the best one or two results with research.open and answer from them, naming the pages.';
  }
  if (ok.some((st) => CODE_CHANGES.test(st.skill)) && !ok.some((st) => CODE_CHECKS.test(st.skill))) return 'you changed code but ran no build, test or check afterwards. Run one, or say plainly that you could not.';
  return null;
}

/** Atlas's own tally of the request's parts, so the model works through them in order. */
export function progressFor(goal: string, steps: readonly AgentStepLog[], index: CapabilityIndex, deps: { skills: { get(id: string): Skill | null } }): Record<string, string> {
  const parts = chainClauses(goal);
  if (parts.length < 2) return {};
  const unmet = new Set(assess(goal, steps, index, deps).unmet);
  const tally = parts.map((part, i) => `${i + 1}. [${unmet.has(part) ? 'open' : 'done'}] ${part}`).join(' | ');
  return { "Progress (Atlas's own record of what ran, not your say-so; work on the first open part next)": tally };
}

/** Retry limits for a task that is going badly. */
export const MAX_FAILED_ACTIONS = 4;

/**
 * What the person's execution mode lets the agent do, in one line the model reads every step. The point is
 * confidence: the model chooses actions and Atlas's own rules decide what asks, so the model never needs to ask
 * "may I?" itself. This only DESCRIBES the executor's rules; the executor still enforces them.
 */
export function permissionsFor(mode: ExecutionMode): string {
  const common = 'You do not need to ask the user for permission: choose the action, and Atlas shows the user a card whenever its rules require one.';
  switch (mode) {
    case 'doItPlus':
      return `Permissions (Do It +): reading, searching, writing and editing files, building and running tests run straight away. Deleting, installing, pushing, ending programs and power actions show the user a card. ${common}`;
    case 'planFirst':
    case 'confirmActions':
      return `Permissions (${mode === 'planFirst' ? 'Plan First' : 'Confirm Actions'}): reading and searching run straight away; every action that changes something shows the user a card first. ${common}`;
    default:
      return `Permissions (Do It): reading, searching and looking things up run straight away; ordinary file work in the user's Allowed Folders runs too; other changes show the user a card. ${common}`;
  }
}

/** What the model is told while exploring for Plan First (the executor's rules are unchanged and still enforced). */
export const EXPLORE_PERMISSIONS =
  'Plan First, exploration: you may only LOOK (reading, listing, searching, checking) and you cannot change anything yet. Find out what you need: real paths, names, what exists, what is installed. Then END the task with propose_plan, listing the exact actions in order with arguments you have verified. Nothing in the plan runs until the user approves it. Say in "unknowns" what you could not find out; if something blocking is missing, ask with ask_user instead.';

export async function runUniversalTask(
  goal: string,
  deps: AgentDeps,
  ctx: SkillContext,
  /** `context`: Atlas's record of the previous request, for a follow-up ("fix that"). Shown every step, never part of the goal. */
  /** `toolHint`: the tools and names the earlier request touched; only used to choose the shelf (set by Atlas). */
  extra: { context?: string; explore?: boolean; toolHint?: string } = {},
): Promise<AgentTaskReport> {
  const index = new CapabilityIndex(deps.skills);
  /** Everything that has been offered so far in this task (an earlier step's tool may be wanted again). */
  const offered = new Set<string>();
  const shelf = shelfFor(goal, deps);
  // A bigger model gets a longer job (agent/scale.ts); with no size known, the long-standing default.
  const maxIterations = Math.max(MAX_UNIVERSAL_ITERATIONS, deps.scale?.maxIterations ?? 0);
  // Plan First exploration: the task may only LOOK (verified read-only actions), then must end with a plan. Whether a
  // skill merely looks is judged from its declared risk and the dangerous set, never from the model's description.
  const explore = extra.explore === true;
  /** A detailed brief is read back to the model once before "done" is accepted: Atlas cannot check requirements itself. */
  let briefReviewed = !isDetailedBrief(goal);
  const mayRun = (id: string): boolean => !explore || (observational(deps, id) && !asksEvenInDoItPlus({ id }));

  return runAgentTask(
    goal,
    {
      role: 'general task agent',
      maxIterations,
      maxFailures: Math.max(MAX_FAILED_ACTIONS, Math.floor(maxIterations / 3)),
      permissions: explore ? EXPLORE_PERMISSIONS : permissionsFor(deps.getExecutionMode()),
      ...(explore ? { proposePlan: { allow: (id: string) => !DENY.has(id) && Boolean(deps.skills.get(id)) } } : {}),
      askUser: true,
      warnRepeatedFailure: true,
      challengeCircles: isDetailedBrief(goal),
      discover: (need) => {
        const lines: string[] = [];
        for (const { skill } of index.search(need, { limit: 8 })) {
          if (DENY.has(skill.id)) continue;
          offered.add(skill.id);
          lines.push(`${skill.id}(${paramList(skill)}) — ${skill.description}`);
        }
        return lines.join('\n');
      },
      verifyProjectChanges: false,
      context: extra.context ? { 'Earlier in this conversation': extra.context } : {},
      allow: (skillId) => offered.has(skillId) && !DENY.has(skillId) && mayRun(skillId),
      // What native tool calling may name this step: exactly what the text catalog offers, nothing wider.
      shelf: () => [...offered].filter((id) => !DENY.has(id) && mayRun(id)),
      vet: (skillId, args, g) => vetDestructive(deps.skills.get(skillId), args, g) ?? vetStandIn(skillId, args, g),
      // "Done" is checked against the executor's record. Up to twice the model is sent back to do the missing part
      // or to say what blocks it; the report then states what is and is not done whatever it answers.
      dynamicContext: (view) => progressFor(goal, view?.steps ?? [], index, deps),
      // A two-hour checkpoint's "still to do": the same assessment "done" is checked against.
      remaining: (steps) => assess(goal, steps, index, deps).unmet,
      hintFor: (skillId, _text, ok) =>
        explore && ok
          ? `Once you know the real, full paths of everything the job needs, END with propose_plan now. Do not keep re-checking what you already know.`
          : adviceFor(skillId, ok),
      challengeDone: ({ goal: g, steps }) => {
        // Exploring changes nothing by design, so "nothing that ran covers the request" would be true and useless.
        if (explore) return null;
        const a = assess(g, steps, index, deps);
        if (!a.unmet.length) {
          const job = jobChallenge(g, steps);
          if (briefReviewed) return isDetailedBrief(g) ? null : job; // a brief is sent back once, with everything in it
          briefReviewed = true;
          const changed = steps.some((st) => st.ok && !observational(deps, st.skill));
          return `${job ? `${job} Also, ` : ''}${changed ? '' : 'so far you have only looked, and nothing was created or changed. '}go through the goal's requirements one by one against what actually ran. Do any that are missing now. If all are met, or the rest cannot be done, finish and say plainly which are done, which are not, and what was not tested.`;
        }
        // Point at the offered action that fits the first missing part, with the arguments it takes: a small model
        // that gave up ("the path does not exist") usually only needs to be shown the next move.
        const first = a.unmet[0]!;
        const fit = index.search(first, { limit: 6 }).find((h) => offered.has(h.skill.id) && !DENY.has(h.skill.id));
        const hint = fit ? ` For “${first}” the offered action ${fit.skill.id}(${paramList(fit.skill)}) fits.` : '';
        return `nothing that actually ran covers: ${a.unmet.map((u) => `"${u}"`).join('; ')}.${hint} Do that part now, copying any path exactly as it is written in the goal, or finish and say plainly what blocks it. Do not describe a step as done unless an action ran for it.`;
      },
      frame: ({ message, steps, reason }) => frameReport(goal, { message, steps, reason }, index, deps),
      extraInstruction:
        `these are the best matches right now, and the list follows the task as it goes; if none fits, use ${FIND_VERB}. Prefer the most specific action, and use powershell.run only when nothing else fits. Give each part of the request its own action, and call a part done only when an action ran for it. Copy every path exactly as written in the goal. Remove or end only what the request names exactly. After a failure, read the error, then try a different action or different arguments. For current or unfamiliar facts, search, open the best page and name it. After changing code, run a build, test or check before saying done`,
      noProviderMessage:
        'Working a task out step by step needs an AI model connected: turn one on in Settings → Intelligence, then ask again.',
      select({ goal: g, recent, steps }) {
        // Follow the first part of the request nothing has covered yet, so the shelf moves with the job.
        const focus = steps?.length ? assess(g, steps, index, deps).unmet[0] : undefined;
        // A follow-up ("what does it say?") means nothing to the index on its own; what the previous request touched
        // (its tools and paths) is what says which tools are wanted.
        const query = [focus ?? '', g, (extra.toolHint ?? extra.context ?? '').replace(/\s+/g, ' ').slice(0, 300), ...recent].join(' ').slice(0, 900);
        const { hits } = index.disclose(query, { limit: CATALOG_SIZE });
        const lines: string[] = [];
        const show = (skill: Skill) => {
          if (offered.has(skill.id) && lines.some((l) => l.startsWith(`${skill.id}(`))) return;
          offered.add(skill.id);
          lines.push(`${skill.id}(${paramList(skill)}) — ${skill.description}`);
        };
        for (const id of shelf) {
          const skill = deps.skills.get(id);
          if (skill) show(skill);
        }
        for (const { skill } of hits) {
          if (DENY.has(skill.id)) continue;
          show(skill);
        }
        return lines.length ? lines.join('\n') : '(nothing matches this goal; reply {"done":true,...} and say what is missing)';
      },
    },
    deps,
    ctx,
  );
}
