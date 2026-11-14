/**
 * Persistent state for the free-running agent (Atlas 2.10, Phase 3).
 *
 * The agent loop (`loop.ts`) keeps everything in memory, so closing Atlas, a crash or the emergency stop threw
 * the whole task away. This keeps a SMALL, REDACTED record of how far a task got, so it can be picked up again
 * without starting over and without repeating what already happened.
 *
 * ── What is kept, and what deliberately is not ───────────────────────────────────────────────────────────
 * Kept: the goal, the execution mode it started in, each step's skill, its arguments (scrubbed), whether it
 * worked, a short scrubbed summary and Atlas's own read-back verdict, what changed, and Atlas's notes (a question
 * asked and the answer given). NOT kept: prompts, model replies, whole tool outputs, file contents, long
 * arguments (reduced to a length), or anything that looks like a credential (`redactSecrets`, plus any argument
 * whose NAME looks secret). Records expire: an unfinished one after 7 days, a finished one after a day.
 *
 * ── What resuming does and does not carry over ───────────────────────────────────────────────────────────
 * Nothing about permission. A resumed task runs under whatever mode is selected NOW, every step passes through
 * the executor exactly as a typed request would, the dangerous set always asks, and no earlier "yes" is
 * remembered. What a step OBSERVED is shown to the model as old: files may have changed since.
 * A step that was in flight when the task stopped and is not safe to repeat is "uncertain": it is never run
 * again on Atlas's own initiative; the model is told to read the machine to find out first.
 */

import type { ExecutionMode, SkillArgs, Storage, TaskCheckpoint } from '@atlas/core';
import { redactSecrets } from '@atlas/core';
import type { AgentRunSeed, AgentStepLog, AgentStopReason } from './loop';

/** Lower-case on purpose: `storage.rs` refuses anything else, silently. */
export const AGENT_RUNS_KEY = 'atlas.agentruns';
const KEEP = 8;
const UNFINISHED_TTL_MS = 7 * 24 * 3600 * 1000;
const FINISHED_TTL_MS = 24 * 3600 * 1000;
const MAX_STEPS = 60;
const MAX_NOTES = 20;

export type AgentRunStatus = 'running' | 'interrupted' | 'finished';

export interface StoredStep {
  skill: string;
  /** Scrubbed: short strings, numbers and booleans only. */
  args: Record<string, string | number | boolean>;
  ok: boolean;
  summary: string;
  verified?: 'confirmed' | 'unconfirmed';
  evidence?: string;
  /** Hash of the REAL arguments, so "the same action again" can be recognised without keeping them. */
  sig: string;
  /** Whether repeating it could do something the first run did not. */
  safeToRepeat: boolean;
}

export interface AgentRunRecord {
  v: 1;
  id: string;
  goal: string;
  /** The mode it started in. Informational: a resume is judged by the mode selected at that moment. */
  startedIn: ExecutionMode;
  status: AgentRunStatus;
  stoppedBecause?: AgentStopReason;
  createdAt: number;
  updatedAt: number;
  steps: StoredStep[];
  changed: string[];
  notes: string[];
  /** A step handed to the executor and not yet answered when the task stopped. */
  inFlight?: { skill: string; args: StoredStep['args']; sig: string; safeToRepeat: boolean };
  /** Two-hour checkpoints (task/checkpoint.ts), newest last; the latest is what "continue" starts from. Scrubbed text. */
  checkpoints?: TaskCheckpoint[];
}

// ── scrubbing ────────────────────────────────────────────────────────────────

const SECRET_NAME = /pass(?:word|wd)?|secret|token|api[-_]?key|credential|authori[sz]ation|cookie|private[-_]?key|\bpin\b|\botp\b/i;

/** One line, credentials masked, shortened. */
export function scrubText(text: string, max = 300): string {
  const one = redactSecrets(String(text ?? '')).replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Arguments reduced to what is worth remembering: a path or a name, never a file's contents. */
export function scrubArgs(args: SkillArgs | undefined): StoredStep['args'] {
  const out: StoredStep['args'] = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (SECRET_NAME.test(key)) {
      out[key] = '[hidden]';
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    } else if (typeof value === 'string') {
      const text = redactSecrets(value);
      out[key] = text.length > 160 ? `${text.slice(0, 100)}… [${value.length} characters]` : text;
    } else if (value !== undefined && value !== null) {
      out[key] = scrubText(JSON.stringify(value), 160);
    }
  }
  return out;
}

/** A small stable hash (FNV-1a). Not for security: it only lets a repeated action be recognised. */
export function hashSignature(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// ── the store ────────────────────────────────────────────────────────────────

export class AgentRunStore {
  /** Runs started by THIS process: any other "running" record belongs to a process that no longer exists. */
  private readonly live = new Set<string>();

  constructor(
    private readonly storage: Storage,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private alive(r: AgentRunRecord): boolean {
    const age = this.now() - r.updatedAt;
    return age <= (r.status === 'finished' ? FINISHED_TTL_MS : UNFINISHED_TTL_MS);
  }

  /** Valid, unexpired records, oldest first. A "running" record from a dead process reads as interrupted. */
  async list(): Promise<AgentRunRecord[]> {
    const raw = await this.storage.get<AgentRunRecord[]>(AGENT_RUNS_KEY).catch(() => undefined);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((r) => r && r.v === 1 && typeof r.id === 'string' && typeof r.goal === 'string' && Array.isArray(r.steps) && this.alive(r))
      .map((r) => (r.status === 'running' && !this.live.has(r.id) ? { ...r, status: 'interrupted' as const } : r));
  }

  async get(id: string): Promise<AgentRunRecord | null> {
    return (await this.list()).find((r) => r.id === id) ?? null;
  }

  /** The most recent task that can be picked up again, if any. */
  async resumable(): Promise<AgentRunRecord | null> {
    const all = (await this.list()).filter((r) => r.status === 'interrupted').sort((a, b) => b.updatedAt - a.updatedAt);
    return all[0] ?? null;
  }

  markLive(id: string, live: boolean): void {
    if (live) this.live.add(id);
    else this.live.delete(id);
  }

  async save(record: AgentRunRecord): Promise<void> {
    const all = await this.list();
    const next = [...all.filter((r) => r.id !== record.id), structuredClone(record)].sort((a, b) => a.createdAt - b.createdAt).slice(-KEEP);
    await this.storage.set(AGENT_RUNS_KEY, next);
  }

  async remove(id: string): Promise<void> {
    const rest = (await this.list()).filter((r) => r.id !== id);
    await this.storage.set(AGENT_RUNS_KEY, rest);
  }
}

// ── turning a record into what the loop needs, and back ──────────────────────

/** What the loop is seeded with when it resumes. The stored (scrubbed) text is all it has. */
export function seedFrom(record: AgentRunRecord): AgentRunSeed {
  return {
    steps: record.steps.map((s) => ({ skill: s.skill, args: s.args, ok: s.ok, summary: s.summary, ...(s.verified ? { verified: s.verified, evidence: s.evidence } : {}) }) as AgentStepLog),
    sigs: record.steps.map((s) => ({ sig: s.sig, ok: s.ok, safeToRepeat: s.safeToRepeat, skill: s.skill })),
    changed: [...record.changed],
    notes: [...record.notes],
    ...(record.inFlight ? { inFlight: { ...record.inFlight } } : {}),
    ...(record.checkpoints?.length ? { checkpoint: record.checkpoints[record.checkpoints.length - 1] } : {}),
  };
}

/** A one-line description for a card or a list: what the task was and how far it got. */
export function describeRun(record: AgentRunRecord): string {
  const ok = record.steps.filter((s) => s.ok).length;
  const where = record.status === 'finished' ? 'finished' : record.inFlight && !record.inFlight.safeToRepeat ? `stopped while running ${record.inFlight.skill}` : 'interrupted';
  const line = `“${record.goal.slice(0, 100)}” — ${where} after ${ok} step${ok === 1 ? '' : 's'} that worked${record.steps.length > ok ? ` (${record.steps.length - ok} failed)` : ''}`;
  // The last two-hour checkpoint, so the card says what continuing starts from.
  const cp = record.checkpoints?.[record.checkpoints.length - 1];
  if (!cp) return line;
  const left = cp.unfinished.length ? `; still to do then: ${cp.unfinished.slice(0, 3).join('; ')}` : '';
  return `${line}. Last checkpoint: ${cp.done.length} thing${cp.done.length === 1 ? '' : 's'} done${left}${cp.next ? `; next: ${cp.next}` : ''}`;
}

/**
 * Writes the record as the loop reports events. Persistence is best-effort and strictly ordered; a storage error
 * never reaches the task (a task must not fail because its notes could not be saved).
 */
export class AgentRunRecorder {
  readonly record: AgentRunRecord;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: AgentRunStore,
    goal: string,
    startedIn: ExecutionMode,
    existing?: AgentRunRecord,
    now: () => number = () => Date.now(),
    newId: () => string = () => `r-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
  ) {
    this.now = now;
    this.record = existing
      ? { ...existing, status: 'running', stoppedBecause: undefined, updatedAt: now() }
      : { v: 1, id: newId(), goal: scrubText(goal, 500), startedIn, status: 'running', createdAt: now(), updatedAt: now(), steps: [], changed: [], notes: [] };
    this.store.markLive(this.record.id, true);
    this.persist();
  }

  private readonly now: () => number;

  get id(): string {
    return this.record.id;
  }

  private persist(): void {
    this.record.updatedAt = this.now();
    const snapshot = structuredClone(this.record);
    this.chain = this.chain.then(() => this.store.save(snapshot)).catch(() => undefined);
  }

  /** Resolves when everything reported so far is on disk (tests, and the end of a task). */
  flush(): Promise<void> {
    return this.chain;
  }

  hooks(seed?: AgentRunSeed) {
    return {
      ...(seed ? { resume: seed } : {}),
      step: (step: AgentStepLog, meta: { sig: string; safeToRepeat: boolean; changed?: string }) => {
        this.record.steps.push({
          skill: step.skill,
          args: scrubArgs(step.args),
          ok: step.ok,
          summary: scrubText(step.summary, 300),
          ...(step.verified ? { verified: step.verified, evidence: scrubText(step.evidence ?? '', 200) } : {}),
          sig: meta.sig,
          safeToRepeat: meta.safeToRepeat,
        });
        if (this.record.steps.length > MAX_STEPS) this.record.steps.splice(0, this.record.steps.length - MAX_STEPS);
        if (meta.changed) this.record.changed.push(scrubText(meta.changed, 160));
        this.record.inFlight = undefined;
        this.persist();
      },
      inFlight: (a: { skill: string; args: SkillArgs; sig: string; safeToRepeat: boolean } | null) => {
        this.record.inFlight = a ? { skill: a.skill, args: scrubArgs(a.args), sig: a.sig, safeToRepeat: a.safeToRepeat } : undefined;
        this.persist();
      },
      note: (text: string) => {
        this.record.notes.push(scrubText(text, 300));
        if (this.record.notes.length > MAX_NOTES) this.record.notes.splice(0, this.record.notes.length - MAX_NOTES);
        this.persist();
      },
      checkpoint: (cp: TaskCheckpoint) => {
        // Already scrubbed by makeCheckpoint. Only a few are kept: the latest is what continuing needs.
        this.record.checkpoints = [...(this.record.checkpoints ?? []), cp].slice(-3);
        this.persist();
      },
      end: (e: { reason: AgentStopReason; ok: boolean }) => {
        // Stopped by F8 / closing: it can be picked up again. Anything else is over.
        const resumable = e.reason === 'halted' || e.reason === 'budget' || e.reason === 'needs-input' || (e.reason === 'no-provider' && this.record.steps.length > 0);
        this.record.status = resumable ? 'interrupted' : 'finished';
        this.record.stoppedBecause = e.reason;
        if (!resumable) this.record.inFlight = undefined;
        this.store.markLive(this.record.id, false);
        this.persist();
      },
    };
  }
}
