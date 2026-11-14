/**
 * The words on the "Resume" row (2.10 Phase 3): an agent task that stopped part-way and can be picked up again.
 * Pure, so it is tested without a DOM. The row only offers; pressing Resume sends "resume my task", and the engine
 * then shows its own card saying what already happened and that nothing is pre-approved.
 */

export interface InterruptedRun {
  id: string;
  /** Already scrubbed by the run store. */
  goal: string;
  steps: number;
  stoppedBecause?: string;
  updatedAt: number;
}

const WHY: Record<string, string> = {
  halted: 'stopped',
  budget: 'ran out of steps',
  'needs-input': 'waiting for an answer from you',
  'no-provider': 'the model was not reachable',
};

/** "5 min ago", "3 h ago", "yesterday", "4 days ago". */
export function agoText(then: number, now: number): string {
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function resumeRowText(run: InterruptedRun, now: number): { title: string; detail: string } {
  const goal = run.goal.length > 90 ? `${run.goal.slice(0, 89)}…` : run.goal;
  const why = (run.stoppedBecause && Object.hasOwn(WHY, run.stoppedBecause) && WHY[run.stoppedBecause]) || 'interrupted';
  const steps = run.steps === 0 ? 'no steps yet' : run.steps === 1 ? '1 step done' : `${run.steps} steps done`;
  return { title: goal, detail: `${why[0]!.toUpperCase()}${why.slice(1)} ${agoText(run.updatedAt, now)} · ${steps}` };
}
