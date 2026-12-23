/**
 * Does this request need the universal agent?
 *
 * Asked only AFTER every deterministic route and the one-shot model planner have declined, so it never
 * competes with a request Atlas understands. The question is narrow: is this a job to DO on this PC, made of
 * things Atlas can do, rather than something to write, explain, or answer?
 *
 * It does not decide that anything runs. A "yes" only earns the person a card asking whether Atlas should
 * try to work it out, and everything the agent then does is confirmed per action. So the failure modes are
 * ordered by cost: a false "no" costs one more sentence from the person (they can say "figure out how to…");
 * a false "yes" costs one declined card. Both are cheap, which is why this is a heuristic and not a model call.
 *
 * Signals (all deterministic, no model):
 *   · generative / conversational asks are excluded outright (write, draft, explain, translate, plan a trip…);
 *   · the request must read like a task: an imperative verb, or a connective that chains actions;
 *   · the capability index must find real matches: the best hit has to clear a score floor, and a chained
 *     request needs matches in at least two capability families, so "write me a haiku and then open steam"
 *     is not read as a pure task, and "tidy my life" matches nothing and is left alone.
 */

import type { CapabilityIndex } from '../capabilities';

export interface RouteDecision {
  route: boolean;
  /** Why, in a few words: for the log and the tests. */
  reason: string;
}

/** Asks for text, an explanation, a plan on paper, or a creative piece: not a job for tools. */
const GENERATIVE =
  /^(?:please\s+)?(?:write|draft|compose|translate|summari[sz]e|explain|describe|brainstorm|tell\s+me|give\s+me\s+(?:a|an|some)\s+(?:poem|story|joke|idea|summary|essay|recipe)|plan\s+(?:a|an|my)\s+(?:trip|vacation|holiday|party|week|day|schedule|route)|suggest|recommend|rewrite|proofread|paraphrase|imagine|pretend|act\s+as|teach\s+me|help\s+me\s+(?:understand|think|decide|write))\b/i;

/** Verbs that begin a job on the PC. Broader than the grammar's list on purpose: this only nominates. */
const TASK_VERB =
  /^(?:please\s+)?(?:open|launch|start|run|show|find|search|look\s+for|go|take|close|hide|set|turn|enable|disable|make|create|build|delete|remove|move|copy|rename|play|stop|save|organi[sz]e|tidy|clean|sort|zip|unzip|extract|compress|compare|check|list|count|install|uninstall|update|download|upload|backup|back\s+up|restore|free\s+up|get\s+rid\s+of|clear|empty|kill|restart|reboot|mute|unmute|lock|print|scan|export|import|convert|merge|split|rename|archive|collect|gather|combine|clone|commit|push|pull|deploy|test|fix|find\s+out|figure\s+out|work\s+out|see\s+(?:which|what|how\s+much)|get|bring|put|send|look\s+(?:through|for|in|at)|hash|write\s+(?:the|a|this)\s+\w+\s+to)\b/i;

/** Words that chain actions: the sign of a multi-step request. */
const CHAIN = /\b(?:and\s+then|then|after\s+that|afterwards|once\s+(?:that(?:'s|\s+is)|it(?:'s|\s+is))\s+done|and\s+(?:also\s+)?(?:tell|show|let)\s+me|before\s+(?:you|that)|,\s*and)\b|;\s*\w/i;

/** The best capability hit must reach this much BM25 score to count as a real match. */
export const SCORE_FLOOR = 7;

/** Concrete things on a PC. A task with none of these ("organize my thoughts") is not a job for tools. */
const PC_THING =
  /\b(?:files?|folders?|director(?:y|ies)|documents?|downloads?|desktop|pictures?|photos?|videos?|music|drive|disk|storage|space|recycle|trash|zip|archive|backup|windows?|apps?|programs?|process(?:es)?|startup|screenshots?|screen|clipboard|project|repo|repository|branch|commit|git|tests?|build|packages?|dependencies|installers?|logs?|exe|pdf|txt|docx?|xlsx?|png|jpe?g|mp[34]|network|wifi|ip|ping|dns|volume|brightness|battery|printer|settings|terminal|powershell|command|script|server|memory|cpu|ram|todos?|notes?|reminders?|calendar)\b/i;

/** A numbered or bulleted line: how people write out requirements and rules. */
const LIST_LINE = /^[ \t]*(?:\d{1,2}[.)]|[-*•])[ \t]+\S/gm;
/** A sentence or line that opens with a job, or says there is one. Only looked for near the start of the message. */
const OPENS_A_JOB =
  /(?:^|[\n.:!]\s*)(?:please\s+)?(?:investigate|inspect|analy[sz]e|review|audit|implement|write|add|improve|refactor|set\s+up|create|make|build|fix|find|check|test|run|update|change|rename|move|copy|delete|remove|organi[sz]e|sort|clean|install|look\s+(?:at|through|for|in))\b|\byour\s+(?:task|job|goal)\s+is\b|\bi\s+(?:want|need)\s+you\s+to\b/i;
/** How much of a long message is read to see what it is about; the rest is detail (or something pasted in). */
const HEAD_CHARS = 400;
/** Past this length a message is a brief if it is a job at all: the short-request signals no longer apply. */
const SHORT_REQUEST = 600;

/**
 * A detailed brief: a job written out at length, usually with numbered requirements. Every such message used to be
 * refused as "too long to judge safely" and went to the one-shot planner instead, which turned pages of requirements
 * into one unrelated action ("Working in <folder>"). More detail is a reason to work step by step, not a reason not to.
 *
 * It is a brief when it is long or is a list of three or more items, opens with a job, and that opening names something
 * on this PC. A list alone is not enough ("write a poem with: 1. …"), nor is length (a pasted article or log).
 */
export function isDetailedBrief(text: string): boolean {
  const t = String(text ?? '').trim();
  const items = t.match(LIST_LINE)?.length ?? 0;
  if (t.length <= SHORT_REQUEST && items < 3) return false;
  const head = t.slice(0, HEAD_CHARS);
  if (!OPENS_A_JOB.test(head)) return false;
  if (LOCAL_PATH.test(head)) return true;
  // With no path, be stricter: requirements are listed, it is not asking for text, and it is about a PC or an app.
  return items >= 3 && !GENERATIVE.test(t) && !t.endsWith('?') && (PC_THING.test(head) || MAKES_SOFTWARE.test(head));
}
const MAKES_SOFTWARE = /\b(?:application|web\s*(?:app|site|page)|website|game|tool|extension|bot|dashboard)\b/i;

export function shouldRouteToAgent(text: string, index: CapabilityIndex): RouteDecision {
  const t = String(text ?? '').trim();
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 4) return { route: false, reason: 'too short to be a multi-part job' };
  if (isDetailedBrief(t)) return { route: true, reason: 'a detailed brief' };
  if (t.length > SHORT_REQUEST) return { route: false, reason: 'long, but not a job on this PC' };
  if (t.endsWith('?')) return { route: false, reason: 'a question' };
  if (GENERATIVE.test(t)) return { route: false, reason: 'asks for text or an explanation, not an action' };
  const chained = CHAIN.test(t) || chainClauses(t).length >= 2;
  if (!TASK_VERB.test(t) && !chained) return { route: false, reason: 'does not read as a task' };
  if (!PC_THING.test(t)) return { route: false, reason: 'names nothing on this PC to act on' };

  const hits = index.search(t, { limit: 12 });
  const best = hits[0]?.score ?? 0;
  if (best < SCORE_FLOOR) return { route: false, reason: `no capability matches well enough (best ${best.toFixed(1)})` };
  const families = new Set(hits.filter((h) => h.score >= best * 0.45).map((h) => h.family));
  if (chained) {
    // Every part has to be a job of its own: "write me a haiku and then open steam" has one real part only.
    const weak = chainClauses(t).find((c) => (index.search(c, { limit: 1 })[0]?.score ?? 0) < SCORE_FLOOR * 0.8);
    if (weak) return { route: false, reason: `part of it matches no capability: "${weak}"` };
  }
  return { route: true, reason: `${chained ? 'chained' : 'single'} task, ${families.size} capability ${families.size === 1 ? 'family' : 'families'}, best ${best.toFixed(1)}` };
}

/** A path on this machine: `D:\…`, `C:/…`, a UNC share, `~\…`, `.\…`. */
const LOCAL_PATH = /(?:^|[\s"'(“])(?:[a-z]:[\\/]|\\\\[^\s\\]+\\|~[\\/]|\.{1,2}[\\/])/i;
/** "my downloads", "my project", "on my PC": the person's own things, which only Atlas's tools can see. */
const MY_THING =
  /\b(?:my\s+(?:\w+\s+)?(?:files?|folders?|project|repo|repository|codebase|code|downloads|desktop|documents|pictures|photos|videos|music|drives?|disk|readme|logs?|scripts?)|on\s+(?:my|this)\s+(?:pc|computer|machine|laptop))\b/i;

/**
 * Is this about something on this PC that only Atlas's tools can look at? 2.10: such a request — "look at the
 * project in D:\x and tell me what it does", "what does D:\notes.txt say" — used to fall through to conversation,
 * where a model honestly replied that it cannot read files. It is work for the agent, question-shaped or not: the
 * agent reads with Atlas's own tools and answers from what it read. Deterministic and deliberately narrow (an
 * explicit path, or the person's own files and projects), so ordinary questions are never sent to the agent.
 */
export function aboutThisMachine(text: string): boolean {
  const t = String(text ?? '');
  return t.length <= SHORT_REQUEST && (LOCAL_PATH.test(t) || MY_THING.test(t));
}

/** Verbs that, right after "and", begin a second action ("find X and open its folder"). */
const SECOND_ACTION = /\s+and\s+(?=(?:open|show|list|copy|move|delete|remove|zip|unzip|run|check|tell|close|rename|install|start|create|clean|count|compare|find|take|send|save|print|reveal|sort|restart|stop|build|test|push|pull|commit)\b)/gi;

/** Definite chain markers between actions. */
const HARD_CHAIN = /\s*(?:;|,?\s+and\s+then\s+|,?\s+then\s+|,?\s+after\s+that,?\s+|,?\s+afterwards,?\s+)\s*/gi;

/**
 * The separate jobs a request asks for, split only at words that clearly start a new action. A plain "and"
 * ("salt and pepper", "cats and dogs") is never a split; "and" followed by a verb is ("find it and open it").
 * Clauses of fewer than two words are dropped, so "yes, then" is not a second job.
 */
export function chainClauses(text: string): string[] {
  const t = String(text ?? '').trim().replace(/[.!]+$/, '');
  if (!t) return [];
  const parts = t
    .replace(HARD_CHAIN, '\u0001')
    .replace(SECOND_ACTION, '\u0001')
    .split('\u0001')
    .map((p) => p.trim().replace(/^,\s*/, ''))
    .filter((p) => p.split(/\s+/).length >= 2);
  return parts.length ? parts : [t];
}

const DRIVE_PATH = /[A-Za-z]:[\\/][^\s"'“”‘’<>|?*]+/g;

/**
 * The clauses of a chained request that a plan did not get to. By position, as always (a plan with one step
 * has done the first clause), EXCEPT that a clause which names a path is accounted for when a step's own
 * arguments already carry that path: "create an SVG of a star and save it as D:\x\star.svg" is ONE step that
 * writes the file, and reporting "I haven't done: save it as D:\x\star.svg" after it saved is a false warning.
 * A clause with no path in it is never excused this way.
 */
export function unservedClauses(text: string, steps: ReadonlyArray<{ args?: unknown }>): string[] {
  const left = chainClauses(text).slice(steps.length);
  if (!left.length) return left;
  const carried = steps.map((s) => JSON.stringify(s.args ?? {}).replace(/\\\\/g, '\\').toLowerCase()).join('\n');
  return left.filter((clause) => {
    const paths = (clause.match(DRIVE_PATH) ?? []).map((p) => p.replace(/[.,;:!]+$/, '').replace(/\//g, '\\').toLowerCase());
    return !(paths.length > 0 && paths.every((p) => carried.includes(p) || carried.includes(p.replace(/\\/g, '/'))));
  });
}

/** Single-target file skills: a request for "all" or "every" of something is not what they do. */
const ONE_AT_A_TIME = new Set(['files.rename', 'files.move', 'files.copy', 'files.delete']);
const MANY = /\b(?:all|every|each|everything|all\s+of)\b/i;

export interface Trust {
  trust: boolean;
  reason: string;
}

/**
 * Should the deterministic reading of this request be believed?
 *
 * A single-clause request that a rule matched is trusted: that is the reliable path and is not touched.
 * A request that chains several jobs is trusted only when the plan has a step for each AND each step's
 * skill is one the capability index also finds for that part of the sentence. This is what catches
 * "check how much space downloads uses and then clean the temp files" being answered with just the first
 * half, and "install the dependencies and then run the build" ending in "open an app called the build".
 */
/**
 * Catch-all rules ("find X", "list X", "open X") will take almost any words as their X. When the "name" they
 * took is plainly not a name, the rule has been fooled by the sentence's shape and the reading is wrong:
 * "list the running programs" is not a folder called "the running programs", and "bring the volume down to 10"
 * is not an app. Deliberately small and specific; it only ever says "do not trust this", never what to do.
 */
const NOT_A_NAME: Record<string, RegExp> = {
  'files.find': /^(?:the\s+|my\s+)?(?:largest|biggest|latest|newest|oldest|smallest|recent|most\s+recent)\b/i,
  'files.list': /\b(?:running|programs|processes|windows|apps|largest|biggest|recent|latest)\b/i,
  'files.openAlias': /\b(?:running|programs|processes|largest|biggest|recent|latest|folders?\s+use)\b/i,
  'app.open': /\b(?:volume|brightness|percent|down\s+to|up\s+to|the\s+build|the\s+tests?|running\s+programs)\b/i,
};
const NAME_ARGS = ['query', 'path', 'subject', 'name', 'target'];

function foolishName(step: { skill: string; args?: unknown }): string | null {
  const rule = NOT_A_NAME[step.skill];
  if (!rule) return null;
  const args = (step.args ?? {}) as Record<string, unknown>;
  for (const k of NAME_ARGS) {
    const v = args[k];
    if (typeof v === 'string' && rule.test(v.trim())) return v.trim();
  }
  return null;
}

export function trustPlan(plan: { steps: Array<{ skill: string; args?: unknown }> }, text: string, index: CapabilityIndex): Trust {
  // An explicit hand-over to the agent IS the whole request in one step; it is never 'half understood'.
  if (plan.steps.length === 1 && plan.steps[0]!.skill === 'agent.solve') return { trust: true, reason: 'explicit request for the agent' };
  for (const st of plan.steps) {
    const bad = foolishName(st);
    if (bad) return { trust: false, reason: `${st.skill} took "${bad}" as a name, which it is not` };
  }
  const clauses = chainClauses(text);
  if (clauses.length < 2) {
    if (plan.steps.length === 1 && ONE_AT_A_TIME.has(plan.steps[0]!.skill) && MANY.test(text)) {
      return { trust: false, reason: `asks for many, but ${plan.steps[0]!.skill} does one at a time` };
    }
    return { trust: true, reason: 'single request' };
  }
  if (plan.steps.length < clauses.length) {
    return { trust: false, reason: `covers ${plan.steps.length} of ${clauses.length} parts` };
  }
  for (let i = 0; i < clauses.length; i++) {
    const step = plan.steps[i]!;
    const found = index.search(clauses[i]!, { limit: 8 }).some((h) => h.skill.id === step.skill);
    if (!found) return { trust: false, reason: `"${clauses[i]}" does not look like ${step.skill}` };
  }
  return { trust: true, reason: 'every part agrees with the capability index' };
}
