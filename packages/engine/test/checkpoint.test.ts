/**
 * Two-hour continuation checkpoints (2.10; Brandon's definition, MASTER-PLAN-2.10.md section 18).
 * A checkpoint is a progress summary and a save: never a pause, never a card, never permission. Every mode. Made
 * between steps only. "Continue" picks up from the saved state without repeating what worked.
 * Time is injected, so nothing here waits two hours.
 */
import { describe, expect, test } from 'vitest';
import type { ExecutionMode, IntelligenceProvider, IntelligenceRegistry, PlanBrief, Skill, SkillContext, Storage, TaskCheckpoint, TaskPlan } from '@atlas/core';
import { UNKNOWN_CAPABILITIES } from '@atlas/core';
import { SkillRegistry } from '../src/skills/registry';
import { Executor } from '../src/planner/executor';
import { runUniversalTask } from '../src/universal/loop';
import type { AgentDeps } from '../src/agent/loop';
import { AgentRunRecorder, AgentRunStore, describeRun, seedFrom } from '../src/agent/run-state';
import { CHECKPOINT_EVERY_MS, CheckpointClock, checkpointMessage, makeCheckpoint } from '../src/task/checkpoint';
import { Engine, BARE_CONTINUE, type EngineIO } from '../src/engine';
import { Grammar } from '../src/planner/grammar';
import { PLAN_FIRST_LOOKED, PLAN_FIRST_RESUMED, TaskKernel } from '../src/task/kernel';
import { TaskStore } from '../src/task/store';

const HOUR = 3_600_000;

function memoryStorage(): Storage {
  const data = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return data.has(key) ? (structuredClone(data.get(key)) as T) : undefined;
    },
    async set(key: string, value: unknown) {
      data.set(key, structuredClone(value));
    },
    async remove(key: string) {
      data.delete(key);
    },
  } as unknown as Storage;
}

describe('the clock and the message', () => {
  test('due every two hours by default, and only then', () => {
    let t = 0;
    const clock = new CheckpointClock(() => t);
    expect(CHECKPOINT_EVERY_MS).toBe(2 * HOUR);
    t = 2 * HOUR - 1;
    expect(clock.due()).toBe(false);
    t = 2 * HOUR;
    expect(clock.due()).toBe(true);
    clock.mark();
    t = 3 * HOUR;
    expect(clock.due()).toBe(false);
    t = 4 * HOUR;
    expect(clock.due()).toBe(true);
    expect(clock.elapsed()).toBe(4 * HOUR);
  });

  test('says how long, what is done, now, still to do, decided, found, blockers, next, and that it saved and carries on', () => {
    const cp = makeCheckpoint({
      at: 0,
      elapsedMs: 2 * HOUR,
      done: ['Create a file D:\\Work\\a.txt'],
      current: 'working on this, and the last step was “Run tests D:\\Work” (it failed)',
      unfinished: ['make the tests pass'],
      decisions: ['asked “which folder?”; you answered “D:\\Work”'],
      discoveries: ['Read a file D:\\Work\\calc.js: add() returns a - b'],
      blockers: ['Run tests D:\\Work failed: 1 failing'],
      next: 'make the tests pass',
    });
    const text = checkpointMessage('fix the calculator', cp);
    expect(text).toMatch(/I've been working on “fix the calculator” for 2 hours\./);
    for (const part of [/Done so far:\n• Create a file/, /I'm currently working on this/, /Still to do:\n• make the tests pass/, /Decided along the way:/, /Found out:/, /Blocking me or needing your OK:/, /Next: make the tests pass\./]) expect(text).toMatch(part);
    expect(text).toMatch(/I've saved the progress and can continue from this exact point\. I'm carrying on now/);
  });

  test('scrubs and bounds what it keeps', () => {
    const cp = makeCheckpoint({ at: 0, elapsedMs: 1, done: Array.from({ length: 30 }, (_, i) => `step ${i} token=sk-abcdefghijklmnopqrstuvwxyz0123456789`) });
    expect(cp.done.length).toBeLessThanOrEqual(8);
    expect(JSON.stringify(cp)).not.toMatch(/sk-abcdefghijklmnopqrstuvwxyz0123456789/);
  });
});

/** An agent rig: each step the model proposes takes an hour of (fake) time. */
function agentRig(script: Array<{ skill: string; args: Record<string, string> } | 'done'>, mode: ExecutionMode, run?: AgentDeps['run'], everyMs?: number) {
  let t = 0;
  const ran: string[] = [];
  const said: string[] = [];
  const cards: string[] = [];
  const registry = new SkillRegistry({ capabilities: () => [] });
  const PATH = { path: { type: 'string' as const, required: true, description: 'full path' } };
  const mk = (id: string, risk: 'safe' | 'confirm'): Skill => ({
    id, label: id, icon: '•', domain: id.split('.')[0]!, description: `${id} a file`, risk, params: PATH, summarize: () => id,
    async run(a) {
      ran.push(`${id}:${String(a.path)}`);
      t += HOUR;
      return { ok: true, message: `${id} finished` };
    },
  });
  registry.registerMany([mk('files.readText', 'safe'), mk('files.list', 'safe'), mk('files.createFolder', 'confirm')]);
  let n = 0;
  const provider = {
    id: 't', label: 'T', isConfigured: () => true, isLocal: () => true,
    capabilities: () => ({ ...UNKNOWN_CAPABILITIES, conversation: 'yes', toolCalling: 'no' }),
    ask(_p: string, h: { onDone(t: string): void }) {
      const next = script[Math.min(n++, script.length - 1)]!;
      h.onDone(next === 'done' ? '{"done":true,"summary":"all done"}' : JSON.stringify(next));
    },
  } as unknown as IntelligenceProvider;
  const intelligence = { register: () => {}, get: () => provider, list: () => [provider], active: () => provider, setActive: () => {} } as unknown as IntelligenceRegistry;
  const ctx = { say: (s: string) => said.push(s), confirm: async (q: string) => (cards.push(q), true), signal: new AbortController().signal } as unknown as SkillContext;
  const deps: AgentDeps = { skills: registry, intelligence, executor: new Executor(registry), getExecutionMode: () => mode, checkpoint: { now: () => t, ...(everyMs !== undefined ? { everyMs } : {}) }, ...(run ? { run } : {}) };
  return { ran, said, cards, run: (goal: string) => runUniversalTask(goal, deps, ctx) };
}

const SCRIPT = [
  { skill: 'files.readText', args: { path: 'D:\\Work\\a.txt' } },
  { skill: 'files.readText', args: { path: 'D:\\Work\\b.txt' } },
  { skill: 'files.readText', args: { path: 'D:\\Work\\c.txt' } },
  'done' as const,
];
const GOAL = 'read D:\\Work\\a.txt, D:\\Work\\b.txt and D:\\Work\\c.txt';

describe('the agent loop', () => {
  for (const mode of ['doIt', 'doItPlus', 'confirmActions'] as const) {
    test(`${mode}: after two hours of work it says a checkpoint between steps and carries on; no card is added`, async () => {
      const with2h = agentRig(SCRIPT, mode);
      const report = await with2h.run(GOAL);
      // It carried on: all three steps ran and the task finished.
      expect(with2h.ran).toEqual(['files.readText:D:\\Work\\a.txt', 'files.readText:D:\\Work\\b.txt', 'files.readText:D:\\Work\\c.txt']);
      expect(report.stoppedBecause).toBe('done');
      const checkpoints = with2h.said.filter((s) => /I've been working on/.test(s));
      expect(checkpoints).toHaveLength(1);
      expect(checkpoints[0]).toMatch(/for 2 hours/);
      expect(checkpoints[0]).toMatch(/Found out:[\s\S]*files\.readText D:\\Work\\a\.txt/);
      // Between steps: after the second step's output and before the third's.
      const at = with2h.said.indexOf(checkpoints[0]!);
      expect(with2h.said.slice(0, at).filter((s) => /files\.readText finished/.test(s))).toHaveLength(2);
      expect(with2h.said.slice(at + 1).filter((s) => /files\.readText finished/.test(s))).toHaveLength(1);
      // Exactly the cards the same task shows with checkpoints off: a checkpoint never adds one.
      const off = agentRig(SCRIPT, mode, undefined, 0);
      await off.run(GOAL);
      expect(with2h.cards).toEqual(off.cards);
      expect(off.said.some((s) => /I've been working on/.test(s))).toBe(false);
    });
  }

  test('a short task makes no checkpoint', async () => {
    const r = agentRig([{ skill: 'files.list', args: { path: 'D:\\Work' } }, 'done'], 'doIt');
    await r.run('look at D:\\Work');
    expect(r.said.some((s) => /I've been working on/.test(s))).toBe(false);
  });
});

describe('saved, and what "continue" starts from', () => {
  test('the checkpoint is saved with the run; a resume gets it as history, and the card mentions it', async () => {
    const store = new AgentRunStore(memoryStorage());
    const recorder = new AgentRunRecorder(store, GOAL, 'doIt');
    const r = agentRig(SCRIPT, 'doIt', recorder.hooks());
    await r.run(GOAL);
    await recorder.flush();
    const saved = (await store.get(recorder.id))!;
    expect(saved.checkpoints).toHaveLength(1);
    const cp = saved.checkpoints![0]!;
    expect(cp.elapsedMs).toBe(2 * HOUR);
    const seed = seedFrom({ ...saved, status: 'interrupted' });
    expect(seed.checkpoint).toEqual(cp);
    expect(describeRun({ ...saved, status: 'interrupted' })).toMatch(/Last checkpoint: \d+ things? done/);
  });

  test('a resumed task sees the checkpoint in its history: done (do not repeat) and what was next', async () => {
    const cp: TaskCheckpoint = makeCheckpoint({ at: 0, elapsedMs: 2 * HOUR, done: ['files.createFolder D:\\Work\\Out'], unfinished: ['read b.txt'], next: 'read b.txt' });
    const prompts: string[] = [];
    const registry = new SkillRegistry({ capabilities: () => [] });
    const provider = {
      id: 't', label: 'T', isConfigured: () => true, isLocal: () => true,
      capabilities: () => ({ ...UNKNOWN_CAPABILITIES, conversation: 'yes', toolCalling: 'no' }),
      ask(p: string, h: { onDone(t: string): void }) {
        prompts.push(p);
        h.onDone('{"done":true,"summary":"ok"}');
      },
    } as unknown as IntelligenceProvider;
    const intelligence = { register: () => {}, get: () => provider, list: () => [provider], active: () => provider, setActive: () => {} } as unknown as IntelligenceRegistry;
    const deps: AgentDeps = {
      skills: registry, intelligence, executor: new Executor(registry), getExecutionMode: () => 'doIt',
      run: { resume: { steps: [], sigs: [], changed: [], notes: [], checkpoint: cp } },
    };
    await runUniversalTask(GOAL, deps, { say: () => {}, confirm: async () => false, signal: new AbortController().signal } as unknown as SkillContext);
    expect(prompts[0]).toMatch(/At the last checkpoint, 2 hours into the task/);
    expect(prompts[0]).toMatch(/Already done, do not repeat: files\.createFolder D:\\Work\\Out/);
    expect(prompts[0]).toMatch(/Planned next: read b\.txt/);
  });
});

describe('the task kernel (an approved Plan First plan)', () => {
  test('a checkpoint between steps, saved on the task; the plan runs exactly its steps and nothing is asked again', async () => {
    let t = 0;
    const ran: string[] = [];
    const registry = new SkillRegistry({ capabilities: () => [] });
    const slow = (id: string): Skill => ({ id, label: `Step ${id}`, domain: 'x', description: id, risk: 'safe', params: {}, async run() { ran.push(id); t += HOUR; return { ok: true, message: `${id} done` }; } });
    registry.registerMany([slow('x.a'), slow('x.b'), slow('x.c')]);
    const engine = new Engine({ skills: registry, grammar: new Grammar(), getExecutionMode: () => 'doIt' });
    const kernel = new TaskKernel({ host: engine.taskHost(), store: new TaskStore(memoryStorage()), skills: registry, now: () => t, sleep: async () => {} });
    const said: string[] = [];
    const asked: string[] = [];
    const io: EngineIO = { say: (s) => said.push(s), confirm: async (q) => (asked.push(q), true) };
    const plan: TaskPlan = { goal: 'three slow steps', source: 'recipe', steps: [{ id: 'a', skill: 'x.a', args: {} }, { id: 'b', skill: 'x.b', args: {}, dependsOn: ['a'] }, { id: 'c', skill: 'x.c', args: {}, dependsOn: ['b'] }] };
    const task = await kernel.run(plan, io);
    expect(ran).toEqual(['x.a', 'x.b', 'x.c']);
    expect(task.status).toBe('done');
    const cps = said.filter((s) => /I've been working on “three slow steps”/.test(s));
    expect(cps).toHaveLength(1);
    expect(cps[0]).toMatch(/Done so far:\n• Step x\.a\n• Step x\.b/);
    expect(cps[0]).toMatch(/Next: Step x\.c\./);
    expect(task.checkpoints).toHaveLength(1);
    expect(task.checkpoints![0]!.unfinished).toEqual(['Step x.c']);
    expect(asked.filter((q) => /checkpoint|continue/i.test(q))).toEqual([]);
  });

  /** An interrupted plan saved with a checkpoint: step a done, b and c (consequential) still to run. */
  async function interruptedPlan(mode: ExecutionMode, withCheckpoint = true, briefing?: string, brief?: PlanBrief) {
    const ran: string[] = [];
    const registry = new SkillRegistry({ capabilities: () => [] });
    const step = (id: string, risk: 'safe' | 'confirm'): Skill => ({ id, label: `Step ${id}`, domain: 'x', description: id, risk, params: {}, async run() { ran.push(id); return { ok: true, message: `${id} done` }; } });
    registry.registerMany([step('x.a', 'safe'), step('x.b', 'confirm'), step('x.c', 'confirm')]);
    const engine = new Engine({ skills: registry, grammar: new Grammar(), getExecutionMode: () => mode });
    const store = new TaskStore(memoryStorage());
    await store.save({
      id: 'stopped',
      goal: 'tidy the reports',
      source: 'recipe',
      onFailure: 'stop',
      status: 'interrupted',
      createdAt: 1,
      updatedAt: 2,
      steps: [
        { id: 'a', skill: 'x.a', args: {}, label: 'Step x.a', status: 'done', attempts: 1, safeToRepeat: true },
        { id: 'b', skill: 'x.b', args: {}, label: 'Step x.b', status: 'pending', attempts: 0, safeToRepeat: false, dependsOn: ['a'] },
        { id: 'c', skill: 'x.c', args: {}, label: 'Step x.c', status: 'pending', attempts: 0, safeToRepeat: false, dependsOn: ['b'] },
      ],
      ...(withCheckpoint ? { checkpoints: [makeCheckpoint({ at: 1, elapsedMs: 2 * HOUR, done: ['Step x.a'], unfinished: ['Step x.b', 'Step x.c'], next: 'Step x.b' })] } : {}),
      ...(briefing ? { briefing } : {}),
      ...(brief ? { brief } : {}),
    });
    const kernel = new TaskKernel({ host: engine.taskHost(), store, skills: registry, now: () => 3, sleep: async () => {} });
    const events: string[] = [];
    const details: string[] = [];
    const extras: unknown[] = [];
    const io: EngineIO = { say: (s) => events.push(`say: ${s}`), confirm: async (q, d, extra) => (events.push(`card: ${q}`), details.push(d ?? ''), extras.push(extra), true) };
    const task = await kernel.resume('stopped', io, {});
    return { ran, events, task, details, extras };
  }

  test('Plan First: a resumed card does not say "nothing has been changed yet" once steps have finished', async () => {
    const brief: PlanBrief = { summary: 'tidy the reports', looked: ['files.list'], unknowns: [] };
    const { details, extras, task } = await interruptedPlan('planFirst', true, `${PLAN_FIRST_LOOKED}\nPlan: tidy the reports`, brief);
    expect(details).toHaveLength(1);
    expect(details[0]).not.toContain('nothing has been changed yet');
    expect(details[0]).toContain(PLAN_FIRST_RESUMED);
    expect(details[0]).toContain('Plan: tidy the reports');
    // The app's structured card is told too (it draws its own first line), and the saved task is not changed by it.
    expect((extras[0] as { planBrief?: PlanBrief }).planBrief).toEqual({ ...brief, resumed: true });
    expect(task.brief).toEqual(brief);
  });

  test('a short stretch is said as "1 minute", not "1 minutes"', () => {
    expect(checkpointMessage('g', makeCheckpoint({ at: 0, elapsedMs: 3000 }))).toMatch(/for 1 minute\./);
    expect(checkpointMessage('g', makeCheckpoint({ at: 0, elapsedMs: 20 * 60_000 }))).toMatch(/for 20 minutes\./);
  });
  const NOTE = /^say: Picking up “tidy the reports” where it stopped\. At the last checkpoint, 1 thing done; still to do then: Step x\.b; Step x\.c; next: Step x\.b\. Steps that already finished are not run again\.$/;

  test('Plan First: resuming says the last checkpoint right before the plan card (one card), and runs only what was left', async () => {
    const { ran, events, task } = await interruptedPlan('planFirst');
    const cards = events.filter((e) => e.startsWith('card: '));
    expect(cards).toEqual(['card: ⚠️ Run this plan?']);
    const note = events.findIndex((e) => NOTE.test(e));
    expect(note).toBeGreaterThanOrEqual(0);
    expect(note).toBe(events.indexOf(cards[0]!) - 1);
    expect(ran).toEqual(['x.b', 'x.c']);
    expect(task.status).toBe('done');
  });

  test('without a card (Do It) it is still said; with no checkpoint, nothing extra', async () => {
    const shown = await interruptedPlan('doIt');
    expect(shown.events.filter((e) => NOTE.test(e))).toHaveLength(1);
    expect(shown.ran).toEqual(['x.b', 'x.c']);

    const none = await interruptedPlan('planFirst', false);
    expect(none.events.filter((e) => /Picking up|checkpoint/i.test(e))).toEqual([]);
    expect(none.events.filter((e) => e.startsWith('card: '))).toHaveLength(1);
  });
});

describe('"continue"', () => {
  test('a bare continue is recognised; a sentence that merely starts with it is not', () => {
    for (const s of ['continue', 'keep going', 'okay, carry on', 'yes, continue please', 'resume']) expect(BARE_CONTINUE.test(s), s).toBe(true);
    for (const s of ['continue the story about dragons', 'keep going on about it', 'resume playback']) expect(BARE_CONTINUE.test(s), s).toBe(false);
  });

  test('with nothing to pick up, "continue" is left to everything else (no resume card)', async () => {
    const asked: string[] = [];
    const engine = new Engine({
      skills: new SkillRegistry({ capabilities: () => [] }),
      grammar: new Grammar(),
      agentRuns: new AgentRunStore(memoryStorage()),
    });
    await engine.ask('continue', { say: () => {}, confirm: async (q) => (asked.push(q), false) });
    expect(asked.filter((q) => /Pick this task up/.test(q))).toEqual([]);
  });
});
