/**
 * Native tool calling and batched read-only calls for the agent loop (Atlas 2.10, P1; docs/DESIGN-2.10-native-tools-and-batching.md).
 *
 * ── The one rule ───────────────────────────────────────────────────────────────────────────────────────
 * A native tool call is a PROPOSAL, with exactly the standing of the JSON a model writes in text. This file only
 * converts it into the same `ParsedAction` the text path produces. From there everything is unchanged and in the
 * loop: the action must be one that was offered (`allow`), its arguments pass `registry.validate`, tainted values
 * are refused, `vet` and the content policy apply, and the executor judges it under the person's execution mode.
 * Nothing here runs anything, grants anything or reads a permission.
 *
 * ── Batching ───────────────────────────────────────────────────────────────────────────────────────────
 * Several calls in one reply are only ever run together when EVERY one of them is read-only by an ALLOWLIST (below),
 * not by a pattern of what is forbidden. If any call is not, only the first call is taken and the rest are dropped
 * with a note ("one change per turn"). Each batched call is then handled by the loop exactly like a call of its own
 * (validated, tainted-checked, executed, budgeted, shown in the activity panel), one after the other.
 */

import { supports, type IntelligenceProvider, type ModelTool, type ModelToolCall, type Skill, type SkillArgs } from '@atlas/core';
import { asksEvenInDoItPlus } from '../safety/dangerous';
import { toolFor, skillIdOfTool, toolName, MAX_TOOLS } from '../gateway/tools';
import { parseToolCall, type ParsedAction } from './tool-call';

/** The "I am finished" tool. A skill id never contains `__`, and this has no dot, so it cannot collide with one. */
export const DONE_TOOL = 'done';
/** Most calls taken from one reply. */
export const MAX_BATCH = 5;

const DONE: ModelTool = {
  name: DONE_TOOL,
  description: 'Call this when the goal is complete, or cannot be completed. Say which and why. Do not call it unless the work is actually finished and checked.',
  parameters: { type: 'object', properties: { summary: { type: 'string', description: 'What was done, or what blocks it.' } }, required: ['summary'], additionalProperties: false },
};

const VERB_TOOLS: Record<string, ModelTool> = {
  find_capabilities: {
    name: 'find_capabilities',
    description: 'Call this when none of the other tools fit. Say in a few words what you need and you will be shown more.',
    parameters: { type: 'object', properties: { need: { type: 'string', description: 'What you need to be able to do.' } }, required: ['need'], additionalProperties: false },
  },
  ask_user: {
    name: 'ask_user',
    description: 'Ask the user ONE question when the request is genuinely ambiguous or only they know something. Do not guess.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
      required: ['question'],
      additionalProperties: false,
    },
  },
  propose_plan: {
    name: 'propose_plan',
    description: 'End exploration with the plan: exact actions in order with real arguments. Nothing runs until the user approves it.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        steps: { type: 'array', items: { type: 'object', properties: { skill: { type: 'string' }, args: { type: 'object' }, why: { type: 'string' } }, required: ['skill', 'args'] } },
        unknowns: { type: 'array', items: { type: 'string' } },
      },
      required: ['summary', 'steps'],
      additionalProperties: false,
    },
  },
};

/**
 * Whether to ask in the native tool-calling form. The ONLY place in the agent code that reads whether a model supports
 * tools, and it decides HOW the request is worded, nothing else: a tool call ends in exactly the checks a text action does.
 * (Pinned by `capability-descriptor-grants-nothing.test.ts`.)
 */
export function nativeToolsWanted(provider: IntelligenceProvider | null | undefined, o: { off: boolean; refused: boolean; shelf: boolean }): boolean {
  return !o.off && !o.refused && o.shelf && supports(provider?.capabilities?.(), 'toolCalling');
}

/** The tools to offer this step: the actions currently on the shelf, then only the verbs the loop is offering. */
export function agentTools(shelf: readonly Skill[], verbs: { find: boolean; ask: boolean; plan: boolean }): ModelTool[] {
  const tools = shelf.slice(-MAX_TOOLS).map(toolFor);
  if (verbs.find) tools.push(VERB_TOOLS.find_capabilities!);
  if (verbs.ask) tools.push(VERB_TOOLS.ask_user!);
  if (verbs.plan) tools.push(VERB_TOOLS.propose_plan!);
  tools.push(DONE);
  return tools;
}

export type NativeCalls =
  | { kind: 'none' }
  | { kind: 'invalid'; detail: string }
  /** `first` is what the loop acts on now; `rest` are the further calls (already readable), in order. */
  | { kind: 'calls'; first: ParsedAction; rest: ParsedAction[]; dropped: number };

/** One call as the action the text path would have produced. Fails closed: anything unclear is invalid. */
export function actionOf(call: ModelToolCall): { ok: true; action: ParsedAction } | { ok: false; detail: string } {
  const name = String(call?.name ?? '').trim();
  if (!name) return { ok: false, detail: 'a tool call with no name' };
  if (name === DONE_TOOL) {
    const o = call.arguments && typeof call.arguments === 'object' ? (call.arguments as { summary?: unknown }) : {};
    return { ok: true, action: { done: true, summary: typeof o.summary === 'string' ? o.summary : '' } };
  }
  // Only the form providers accept is decoded. `find_capabilities` and friends have no dot and are left as they are.
  const id = skillIdOfTool(name);
  const parsed = parseToolCall(JSON.stringify({ skill: id, args: call.arguments ?? {} }));
  if (parsed.kind !== 'action' || !parsed.action.skill) return { ok: false, detail: parsed.kind === 'invalid' ? parsed.detail : 'not an action' };
  return { ok: true, action: parsed.action };
}

/** The calls of one reply, in order. The first must be readable or the whole reply is invalid (fail closed). */
export function readCalls(calls: readonly ModelToolCall[]): NativeCalls {
  if (!calls.length) return { kind: 'none' };
  const readable: ParsedAction[] = [];
  let dropped = 0;
  for (const call of calls.slice(0, MAX_BATCH)) {
    const r = actionOf(call);
    if (r.ok) readable.push(r.action);
    else dropped += 1;
  }
  dropped += Math.max(0, calls.length - MAX_BATCH);
  const first = readable[0];
  if (!first) return { kind: 'invalid', detail: 'none of the tool calls could be read' };
  // A reply that begins with something unreadable is not trusted to have meant the later calls: only a clean prefix counts.
  if (!actionOf(calls[0]!).ok) return { kind: 'invalid', detail: 'the first tool call could not be read' };
  return { kind: 'calls', first, rest: readable.slice(1), dropped };
}

/**
 * The method part of a skill id must be one of these to be batched: they only look. An allowlist on purpose: a new
 * skill is NOT batchable until it is named here. `open`, `play`, `run`, `check` (builds), `set`, `add`... are absent.
 */
const READ_METHOD = /^(?:list|read\w*|stat\w*|search\w*|info|detect\w*|tree|status|diff|log|find\w*|count\w*|largest\w*|facts|peek|inspect\w*|describe\w*|get\w*)$/;

/** Is this one call read-only beyond doubt? Used only to decide whether several calls may run in one turn. */
export function isBatchable(skill: Skill | null | undefined, args: SkillArgs): boolean {
  if (!skill) return false;
  const method = skill.id.split('.').slice(1).join('.');
  if (!READ_METHOD.test(method)) return false;
  if ((skill.riskFor?.(args) ?? skill.risk) !== 'safe') return false;
  if (asksEvenInDoItPlus(skill)) return false;
  if (skill.guard?.(args)) return false;
  return true;
}

/** Text that stands in for a value the model does not have: "[PATH_FROM_STEP_1]", "<file>", "${x}", "%VAR%", "path/to/...". */
const PLACEHOLDER = /^\s*[[<{(]\s*[\w .-]{3,}\s*[\]>})]\s*$|\$\{|%[A-Za-z_]+%|\b(?:path|file|folder)\/to\b|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,}\b|\b(?:TODO|TBD|PLACEHOLDER)\b/;
/** Parameters whose value is a location. In a PLAN these must be real and complete: the plan runs later, from anywhere. */
const LOCATION_PARAM = /^(?:path|file|folder|dir|directory|source|src|from|destDir|dest|destination)$/i;
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|[\\/]|~[\\/])/;

/**
 * Why a planned step's arguments are not real yet, or null. A plan is fixed and approved before it runs, so it cannot refer
 * to "the file found in step 1": a placeholder, or a path that is not complete, would be approved as text and then fail (or,
 * worse, resolve to something else). Rejected here so the model must go and read the real value first.
 */
export function unresolvedArg(args: SkillArgs): string | null {
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== 'string') continue;
    // A location may hide a stand-in INSIDE a real-looking path ("D:\logs\<file_path_from_search>", seen live 2026-12-02).
    // Windows never allows < or > in a path, so in a location they are always a stand-in; elsewhere ("<html>" in a file's
    // content) they are left alone.
    if (PLACEHOLDER.test(value) || (LOCATION_PARAM.test(key) && /[<>]/.test(value))) return `"${key}" is a placeholder (“${value.slice(0, 60)}”), not a real value. A plan is fixed: read the real one first and use it exactly`;
    if (LOCATION_PARAM.test(key) && value.trim() && !ABSOLUTE.test(value.trim())) return `"${key}" must be a full path, not “${value.slice(0, 60)}”. Use the complete path exactly as you saw it`;
  }
  return null;
}

export { toolName };
