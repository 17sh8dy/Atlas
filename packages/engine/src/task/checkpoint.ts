/**
 * Two-hour continuation checkpoints (Atlas 2.10; Brandon's definition in docs/MASTER-PLAN-2.10.md section 18).
 *
 * A checkpoint is a PROGRESS SUMMARY that also saves the task's state. It is never an interruption, never a pause and
 * never permission: the task keeps working, in every mode, exactly as before. At each two hours of work Atlas says what
 * it has done, what it is doing now, what is unfinished, what it decided or discovered, what is blocking it or needs the
 * person's permission, and that it has saved its place. If the task is later interrupted, "continue" picks it up from
 * that saved state (`agent/run-state.ts` for the agent, the task store for a Plan First plan), and every step from there
 * is still judged by the mode selected at that moment.
 *
 * Checkpoints are made BETWEEN steps only, so a step is never cut in half to make one.
 */
import type { TaskCheckpoint } from '@atlas/core';
import { scrubText } from '../agent/run-state';

export const CHECKPOINT_EVERY_MS = 2 * 60 * 60 * 1000;
/** How many checkpoints a task keeps (the latest is what "continue" uses). */
export const CHECKPOINTS_KEPT = 3;

/** When the next checkpoint is due. Injected time, so it is tested without waiting two hours. */
export class CheckpointClock {
  private last: number;
  private readonly started: number;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly everyMs: number = CHECKPOINT_EVERY_MS,
  ) {
    this.started = this.now();
    this.last = this.started;
  }

  due(): boolean {
    return this.everyMs > 0 && this.now() - this.last >= this.everyMs;
  }

  mark(): void {
    this.last = this.now();
  }

  elapsed(): number {
    return this.now() - this.started;
  }

  at(): number {
    return this.now();
  }
}

const clean = (items: readonly string[], max: number, chars = 160) =>
  [...new Set(items.map((s) => scrubText(s, chars)).filter(Boolean))].slice(-max);

/** Build the record; every list is scrubbed, de-duplicated and short. */
export function makeCheckpoint(input: Omit<TaskCheckpoint, 'done' | 'unfinished' | 'decisions' | 'discoveries' | 'blockers'> & Partial<Pick<TaskCheckpoint, 'done' | 'unfinished' | 'decisions' | 'discoveries' | 'blockers'>>): TaskCheckpoint {
  return {
    at: input.at,
    elapsedMs: input.elapsedMs,
    done: clean(input.done ?? [], 8),
    ...(input.current ? { current: scrubText(input.current, 200) } : {}),
    unfinished: clean(input.unfinished ?? [], 6),
    decisions: clean(input.decisions ?? [], 5),
    discoveries: clean(input.discoveries ?? [], 5),
    blockers: clean(input.blockers ?? [], 5),
    ...(input.next ? { next: scrubText(input.next, 200) } : {}),
  };
}

function hoursText(ms: number): string {
  const h = ms / 3_600_000;
  const rounded = Math.round(h * 2) / 2;
  if (rounded < 1) {
    const m = Math.max(1, Math.round(ms / 60_000));
    return `${m} minute${m === 1 ? '' : 's'}`;
  }
  return `${rounded % 1 ? rounded.toFixed(1) : rounded} hour${rounded === 1 ? '' : 's'}`;
}

const list = (items: readonly string[]) => items.map((s) => `• ${s}`).join('\n');

/** What the person is told (Brandon's wording as the model). Plain, and says it is not stopping. */
export function checkpointMessage(goal: string, cp: TaskCheckpoint): string {
  const parts: string[] = [`⏱ I've been working on “${scrubText(goal, 120)}” for ${hoursText(cp.elapsedMs)}.`];
  if (cp.done.length) parts.push(`Done so far:\n${list(cp.done)}`);
  if (cp.current) parts.push(`I'm currently ${cp.current}.`);
  if (cp.unfinished.length) parts.push(`Still to do:\n${list(cp.unfinished)}`);
  if (cp.decisions.length) parts.push(`Decided along the way:\n${list(cp.decisions)}`);
  if (cp.discoveries.length) parts.push(`Found out:\n${list(cp.discoveries)}`);
  if (cp.blockers.length) parts.push(`Blocking me or needing your OK:\n${list(cp.blockers)}`);
  if (cp.next) parts.push(`Next: ${cp.next}.`);
  parts.push("I've saved the progress and can continue from this exact point. I'm carrying on now; Stop or F8 ends it.");
  return parts.join('\n\n');
}

/**
 * The latest checkpoint as history for a task being continued: what was done (do not repeat it), what was left and the
 * next action. Shown to the model as OLD and Atlas's own record; files may have changed since.
 */
export function checkpointHistory(cp: TaskCheckpoint): string {
  const lines = [`(At the last checkpoint, ${hoursText(cp.elapsedMs)} into the task — Atlas's own record, possibly out of date now:)`];
  if (cp.done.length) lines.push(`Already done, do not repeat: ${cp.done.join('; ')}.`);
  if (cp.current) lines.push(`It was in the middle of: ${cp.current}.`);
  if (cp.unfinished.length) lines.push(`Still to do then: ${cp.unfinished.join('; ')}.`);
  if (cp.decisions.length) lines.push(`Decided: ${cp.decisions.join('; ')}. (Not permission for anything new.)`);
  if (cp.blockers.length) lines.push(`Blocked by / needed permission for: ${cp.blockers.join('; ')}.`);
  if (cp.next) lines.push(`Planned next: ${cp.next}.`);
  return lines.join('\n');
}

/**
 * One line for a card: how far the last checkpoint said the task had got. Used by the agent's resume card
 * (`describeRun`) and the task kernel's resume (a Plan First plan), so both read the same.
 */
export function checkpointLine(cp: TaskCheckpoint): string {
  const left = cp.unfinished.length ? `; still to do then: ${cp.unfinished.slice(0, 3).join('; ')}` : '';
  return `Last checkpoint: ${cp.done.length} thing${cp.done.length === 1 ? '' : 's'} done${left}${cp.next ? `; next: ${cp.next}` : ''}`;
}

/** Keep the newest few. */
export function withCheckpoint(list: readonly TaskCheckpoint[] | undefined, cp: TaskCheckpoint): TaskCheckpoint[] {
  return [...(list ?? []), cp].slice(-CHECKPOINTS_KEPT);
}
