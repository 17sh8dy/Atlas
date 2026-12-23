/**
 * What the main window and the Takeoff window say to each other.
 *
 * Takeoff has no engine. The main window owns the one engine (so every setting, the execution mode,
 * Full access, the model and the stop key apply to Takeoff by construction) and mirrors a small
 * snapshot of it here. Takeoff sends back only plain requests: ask, answer, stop, resume.
 */

import type { Entry } from '../atlas/useAtlas';

export const TAKEOFF_EVENT = {
  /** Takeoff -> main: "I am open, send the state." */
  hello: 'takeoff:hello',
  /** main -> Takeoff: the snapshot. */
  state: 'takeoff:state',
  /** Takeoff -> main: run this goal. */
  ask: 'takeoff:ask',
  /** Takeoff -> main: answer the open confirmation. */
  answer: 'takeoff:answer',
  /** Takeoff -> main: resume after a stop. */
  resume: 'takeoff:resume',
  /** Takeoff -> main: bring the main window forward (for a question Takeoff cannot show). */
  openMain: 'takeoff:open-main',
} as const;

export interface TakeoffEntry {
  id: number;
  kind: Entry['kind'];
  text?: string;
  question?: string;
  detail?: string;
  answered?: Entry['answered'];
  yesLabel?: string;
  noLabel?: string;
  steps?: Entry['steps'];
  headline?: string;
  at?: number;
}

export interface TakeoffSnapshot {
  entries: TakeoffEntry[];
  busy: boolean;
  awaitingAnswer: boolean;
  halted: boolean;
  hasModel: boolean;
  executionMode: string;
}

const KEEP = 40;

export function snapshotOf(
  atlas: { entries: Entry[]; busy: boolean; awaitingAnswer: boolean; halt: unknown; hasModel: boolean },
  executionMode: string,
): TakeoffSnapshot {
  return {
    entries: atlas.entries.slice(-KEEP).map((e) => ({
      id: e.id,
      kind: e.kind,
      text: e.text,
      question: e.question,
      detail: e.detail,
      answered: e.answered,
      yesLabel: e.yesLabel,
      noLabel: e.noLabel,
      steps: e.steps,
      headline: e.report?.headline,
      at: e.at,
    })),
    busy: atlas.busy,
    awaitingAnswer: atlas.awaitingAnswer,
    halted: atlas.halt !== null && atlas.halt !== undefined,
    hasModel: atlas.hasModel,
    executionMode,
  };
}
