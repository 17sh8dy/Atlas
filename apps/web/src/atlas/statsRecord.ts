/**
 * What gets counted from what happened — names only, never content.
 *
 * `stats.rs` counts what it can see natively (model requests, web fetches, spoken replies,
 * confirmation questions, stops). The outcomes only the interface sees — an action finished,
 * failed or was declined; a task ended — are reported through this module, as names from a closed
 * list the native side enforces. No skill arguments, file names, prompts or results ever pass
 * through here: the input is the *shape* of an outcome and the skill id's family, and the output
 * is `[metric, count]` pairs.
 */

import type { AskOutcome } from '@atlas/engine';
import type { PlanOutcome, Task } from '@atlas/core';

export type Metric = [name: string, count: number];

/** Which family of things a skill is about, from its id alone. */
export function areaOf(skillId: string): string {
  const head = skillId.split('.')[0]?.toLowerCase() ?? '';
  if (['files', 'file', 'folder', 'folders', 'path', 'archive', 'recycle', 'cleanup', 'disk'].includes(head)) return 'area.files';
  if (['system', 'os', 'power', 'audio', 'display', 'settings', 'env', 'services', 'process', 'window', 'volume', 'wifi', 'network', 'printer', 'startup', 'theme', 'health', 'pc', 'hardware'].includes(head)) return 'area.system';
  if (['web', 'search', 'docs', 'research', 'browser', 'news', 'weather'].includes(head)) return 'area.web';
  if (['app', 'apps', 'launch', 'winget'].includes(head)) return 'area.apps';
  if (['dev', 'git', 'project', 'build', 'devtool', 'code', 'deploy', 'engine', 'scaffold'].includes(head)) return 'area.dev';
  if (['input', 'kbm', 'uia', 'mouse', 'keyboard', 'click', 'type'].includes(head)) return 'area.input';
  return 'area.other';
}

/**
 * Skills that change what is INSIDE an existing file, and so count as "files edited". Creating a
 * file, copying, moving and deleting are not edits. Atlas records how many, never which: a count of
 * edits made, not of distinct files, since no file name is ever kept.
 */
const SINGLE_FILE_EDITS = new Set(['code.edit', 'code.write', 'files.append']);
/** Bulk edits report the files they changed in `data.files`. */
const BULK_FILE_EDITS = new Set(['code.replaceAll', 'project.recolor']);

/** How many files a successful step edited. */
export function filesEditedBy(skill: string, data: unknown): number {
  if (SINGLE_FILE_EDITS.has(skill)) return 1;
  if (BULK_FILE_EDITS.has(skill)) {
    const files = (data as { files?: unknown } | null | undefined)?.files;
    return Array.isArray(files) ? files.length : 1;
  }
  return 0;
}

function add(into: Map<string, number>, name: string, n = 1) {
  if (n > 0) into.set(name, (into.get(name) ?? 0) + n);
}

/**
 * How an agent run ended (P5, docs/PLAN-2.10.md), as one of a closed set of counter names. The stop reason is read
 * from a closed list; anything else counts as nothing, so the agent's report can never put a word of its own here.
 */
const AGENT_END: Record<string, string> = {
  done: 'agent.finished',
  budget: 'agent.blocked',
  'repeated-failure': 'agent.blocked',
  malformed: 'agent.blocked',
  'needs-input': 'agent.asked',
  declined: 'agent.stopped',
  halted: 'agent.stopped',
  planned: 'agent.planned',
};

/**
 * Counters for one run of the agent (`agent.*` skills), from the shape of its report only: how it ended, how many
 * steps it took, and how many of those Atlas confirmed by reading the machine back. Never a goal, a step's skill,
 * arguments, summaries or the message. Empty when the data is not an agent report.
 */
export function metricsForAgent(skill: string, data: unknown): Metric[] {
  if (!skill.startsWith('agent.') || !data || typeof data !== 'object') return [];
  const d = data as { stoppedBecause?: unknown; ok?: unknown; steps?: unknown };
  if (typeof d.stoppedBecause !== 'string') return [];
  const m = new Map<string, number>();
  add(m, 'agent.tasks');
  // Own keys only: "constructor" or "__proto__" must not reach a counter name through the object's prototype.
  const end = Object.hasOwn(AGENT_END, d.stoppedBecause) ? AGENT_END[d.stoppedBecause] : undefined;
  // "done" that Atlas could not stand behind (a project still failing its checks) is not a finished task.
  if (end === 'agent.finished') add(m, d.ok === true ? 'agent.finished' : 'agent.blocked');
  else if (end === 'agent.planned') {
    add(m, 'agent.planned');
    // A Plan First plan that was approved and ran to the end.
    if (d.ok === true) add(m, 'agent.finished');
  } else if (end) add(m, end);
  if (Array.isArray(d.steps)) {
    add(m, 'agent.steps', d.steps.length);
    add(m, 'agent.steps_verified', d.steps.filter((s) => (s as { verified?: unknown } | null)?.verified === 'confirmed').length);
  }
  return [...m.entries()];
}

export function metricsForPlan(plan: PlanOutcome): Metric[] {
  const m = new Map<string, number>();
  for (const step of plan.outcomes) {
    for (const [k, n] of metricsForAgent(step.skill, step.data)) add(m, k, n);
    if (step.ok) {
      add(m, 'actions.done');
      add(m, areaOf(step.skill));
      add(m, 'files.edited', filesEditedBy(step.skill, step.data));
    } else if (step.skipped) {
      add(m, 'actions.declined');
    } else if (!plan.halted) {
      add(m, 'actions.failed');
    }
  }
  if (plan.halted) add(m, 'actions.halted');
  return [...m.entries()];
}

/** One typed message and how it ended. */
export function metricsForAsk(outcome: AskOutcome | undefined): Metric[] {
  const m = new Map<string, number>();
  add(m, 'chat.messages_sent');
  if (!outcome) return [...m.entries()];
  if (outcome.mode === 'halted') {
    add(m, 'actions.halted');
  } else if (outcome.mode === 'command') {
    for (const [k, n] of metricsForPlan(outcome.outcome)) add(m, k, n);
  } else if (outcome.ok) {
    add(m, outcome.via === 'model' ? 'chat.replies_model' : 'chat.replies_atlas');
  }
  return [...m.entries()];
}

/**
 * Tasks that newly reached an end state since `before`. The first call has no baseline and counts
 * nothing, so tasks that finished in an earlier session are not counted again at startup.
 */
export function taskMetrics(before: Map<string, Task['status']> | null, now: readonly Task[]): Metric[] {
  if (!before) return [];
  const m = new Map<string, number>();
  for (const t of now) {
    const was = before.get(t.id);
    if (was === t.status) continue;
    if (t.status === 'done') add(m, 'tasks.completed');
    else if (t.status === 'failed' || t.status === 'partial') add(m, 'tasks.failed');
    else if (t.status === 'cancelled') add(m, 'tasks.cancelled');
  }
  return [...m.entries()];
}
