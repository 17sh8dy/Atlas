/**
 * Atlas 2.10, Phase 3: persistent task state for the free-running agent (agent/run-state.ts). What must hold:
 *   · progress is written down as it happens, scrubbed: no credentials, no file contents, no long arguments;
 *   · a task stopped by F8 mid-step is resumable and says which step was in flight;
 *   · a resumed task does NOT repeat what already worked, and does not blindly repeat what may have happened;
 *   · resuming carries NO permission: the mode selected now judges every step, and the dangerous set still asks;
 *   · records expire, a dead process's "running" task reads as interrupted, a finished one cannot be resumed.
 */
import { describe, expect, test } from 'vitest';
import type { ExecutionMode, IntelligenceProvider, IntelligenceRegistry, Skill, SkillContext, Storage } from '@atlas/core';
import { SkillRegistry } from '../src/skills/registry';
import { Executor } from '../src/planner/executor';
import { runUniversalTask } from '../src/universal/loop';
import type { AgentDeps } from '../src/agent/loop';
import { AgentRunRecorder, AgentRunStore, describeRun, scrubArgs, scrubText, seedFrom } from '../src/agent/run-state';

function memoryStorage(): Storage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    async get<T>(k: string) { return data.get(k) as T | undefined; },
    async set<T>(k: string, v: T) { data.set(k, structuredClone(v)); },
    async remove(k: string) { data.delete(k); },
  };
}

const PATH = { path: { type: 'string' as const, required: true, description: 'full path' } };

function rig(replies: string[], mode: ExecutionMode, opts: { store?: AgentRunStore; abortDuring?: string; answers?: boolean[]; resume?: { rec: Parameters<typeof seedFrom>[0] } } = {}) {
  const ran: string[] = [];
  const controller = new AbortController();
  const registry = new SkillRegistry({ capabilities: () => [] });
  const mk = (id: string, description: string, risk: 'safe' | 'confirm', params: Skill['params'], message = `${id} finished`): Skill => ({
    id, label: id, icon: '•', domain: id.split('.')[0]!, description, risk, params, summarize: () => id,
    async run() {
      ran.push(id);
      if (opts.abortDuring === id) { controller.abort(); await new Promise((r) => setTimeout(r, 5)); }
      return { ok: true, message };
    },
  });
  registry.registerMany([
    mk('files.createFolder', 'Create a new folder at a full path.', 'confirm', { ...PATH, password: { type: 'string', required: false, description: 'x' }, note: { type: 'string', required: false, description: 'x' } }, 'created. token=sk-abcdefghijklmnop1234567890 done'),
    mk('files.delete', 'Delete a file (moves it to the recycle bin).', 'confirm', PATH),
    mk('storage.largestFiles', 'List the largest files in a folder.', 'safe', PATH),
  ]);
  const prompts: string[] = [];
  const provider = {
    id: 't', label: 'T', isConfigured: () => true, isLocal: () => true,
    ask(prompt: string, h: { onDone: (s: string) => void }) { prompts.push(prompt); h.onDone(replies[Math.min(prompts.length - 1, replies.length - 1)]!); },
  } as unknown as IntelligenceProvider;
  const intelligence = { register: () => {}, get: () => provider, list: () => [provider], active: () => provider, setActive: () => {} } as unknown as IntelligenceRegistry;
  const cards: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const ctx = { say: () => {}, confirm: async (q: string) => { cards.push(q); return answers.length ? answers.shift()! : true; }, signal: controller.signal } as unknown as SkillContext;
  let recorder: AgentRunRecorder | undefined;
  const deps = (): AgentDeps => ({ skills: registry, intelligence, executor: new Executor(registry), getExecutionMode: () => mode });
  return {
    ran, cards, prompts,
    get recorder() { return recorder; },
    /** Start (or resume) a task exactly as the agent.solve skill does. */
    async run(goal: string, store: AgentRunStore, resumeFrom?: Awaited<ReturnType<AgentRunStore['get']>>) {
      recorder = new AgentRunRecorder(store, goal, mode, resumeFrom ?? undefined);
      const seed = resumeFrom ? seedFrom(resumeFrom) : undefined;
      const report = await runUniversalTask(goal, { ...deps(), run: recorder.hooks(seed) }, ctx);
      await recorder.flush();
      return report;
    },
  };
}

const MAKE = '{"skill":"files.createFolder","args":{"path":"D:\\\\Work\\\\new","password":"hunter2","note":"' + 'x'.repeat(400) + '"}}';
const LIST = '{"skill":"storage.largestFiles","args":{"path":"D:\\\\Work"}}';
const DONE = '{"done":true,"summary":"ok"}';
const GOAL = 'make a folder called new in D:\\Work and then list the largest files in D:\\Work';

describe('what is written down', () => {
  test('arguments and summaries are scrubbed: no secret, no long text', async () => {
    const store = new AgentRunStore(memoryStorage());
    const r = rig([MAKE, LIST, DONE], 'doItPlus');
    await r.run(GOAL, store);
    const [rec] = await store.list();
    const first = rec!.steps[0]!;
    expect(first.args.password).toBe('[hidden]');
    expect(String(first.args.note)).toMatch(/\[400 characters\]/);
    expect(String(first.args.note).length).toBeLessThan(200);
    expect(first.summary).not.toMatch(/sk-abcdefghijklmnop/);
    expect(JSON.stringify(rec)).not.toMatch(/hunter2/);
    expect(rec!.status).toBe('finished');
    expect(rec!.steps.map((s) => s.skill)).toEqual(['files.createFolder', 'storage.largestFiles']);
    expect(rec!.changed).toEqual(['files.createFolder D:\\Work\\new']);
  });

  test('scrubText and scrubArgs on their own', () => {
    expect(scrubText('Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 ok')).not.toMatch(/abcdefghijklmnopqrstuvwxyz/);
    expect(scrubArgs({ token: 'abc', n: 3, ok: true, path: 'C:\\x', big: 'y'.repeat(500), nested: { a: 1 } })).toMatchObject({ token: '[hidden]', n: 3, ok: true, path: 'C:\\x' });
  });
});

describe('interrupted, then resumed', () => {
  async function interrupted() {
    const storage = memoryStorage();
    const store = new AgentRunStore(storage);
    // F8 lands while the (non-repeatable) change is running.
    const first = rig([MAKE, LIST, DONE], 'doItPlus', { abortDuring: 'files.createFolder' });
    const report = await first.run(GOAL, store);
    expect(report.stoppedBecause).toBe('halted');
    return { store, id: first.recorder!.id };
  }

  test('the stopped task is resumable and says which step was in flight', async () => {
    const { store, id } = await interrupted();
    const rec = await store.get(id);
    expect(rec!.status).toBe('interrupted');
    expect(rec!.inFlight).toMatchObject({ skill: 'files.createFolder', safeToRepeat: false });
    expect((await store.resumable())!.id).toBe(id);
    expect(describeRun(rec!)).toMatch(/stopped while running files\.createFolder/);
  });

  test('the in-flight change is not blindly repeated: it is held back once, with the reason', async () => {
    const { store, id } = await interrupted();
    const rec = (await store.get(id))!;
    const second = rig([MAKE, LIST, DONE], 'doItPlus');
    await second.run(GOAL, store, rec);
    // The first proposal (the same folder again) was held back; the model then moved on to the listing.
    expect(second.ran).toEqual(['storage.largestFiles']);
    expect(second.prompts[1]).toMatch(/may already have happened/);
    expect(second.prompts[0]).toMatch(/may or may not have happened/);
    expect(second.prompts[0]).toMatch(/Earlier/);
  });

  test('a model that insists on the repeated action may have it, and it is judged like any step', async () => {
    const { store, id } = await interrupted();
    const second = rig([MAKE, MAKE, DONE], 'doItPlus');
    await second.run(GOAL, store, (await store.get(id))!);
    expect(second.ran).toEqual(['files.createFolder']);
  });

  test('what already worked is not run again', async () => {
    const storage = memoryStorage();
    const store = new AgentRunStore(storage);
    const first = rig([MAKE, LIST, DONE], 'doItPlus');
    await first.run(GOAL, store);
    // Make that finished run look interrupted after the change, as if it stopped before the listing.
    const rec = (await store.list())[0]!;
    rec.steps.pop();
    rec.status = 'interrupted';
    rec.inFlight = undefined;
    await store.save(rec);

    const second = rig([MAKE, LIST, DONE], 'doItPlus');
    await second.run(GOAL, store, (await store.get(rec.id))!);
    expect(second.ran).toEqual(['storage.largestFiles']);
    expect(second.prompts[1]).toMatch(/already worked before the interruption/);
  });

  test('earlier observations are shown as old, fenced as untrusted data', async () => {
    const { store, id } = await interrupted();
    const second = rig([DONE], 'doItPlus');
    await second.run(GOAL, store, (await store.get(id))!);
    expect(second.prompts[0]).toMatch(/BEFORE the interruption/);
    expect(second.prompts[0]).toMatch(/read what matters again/);
  });
});

describe('resuming carries no permission', () => {
  test('a task started in Do It + and resumed in Confirm Actions asks before the change', async () => {
    const storage = memoryStorage();
    const store = new AgentRunStore(storage);
    const first = rig([LIST, MAKE, DONE], 'doItPlus', { abortDuring: 'storage.largestFiles' });
    await first.run(GOAL, store);
    expect(first.cards).toEqual([]);
    const second = rig([MAKE, DONE], 'confirmActions', { answers: [true] });
    await second.run(GOAL, store, (await store.resumable())!);
    expect(second.cards.length).toBe(1);
    expect(second.ran).toContain('files.createFolder');
  });

  test('a "no" after resuming stops the task, and the stop is final', async () => {
    const storage = memoryStorage();
    const store = new AgentRunStore(storage);
    const first = rig([LIST, MAKE, DONE], 'doItPlus', { abortDuring: 'storage.largestFiles' });
    await first.run(GOAL, store);
    const second = rig([MAKE, DONE], 'confirmActions', { answers: [false] });
    const report = await second.run(GOAL, store, (await store.resumable())!);
    expect(report.stoppedBecause).toBe('declined');
    expect(second.ran).toEqual([]);
    expect(await store.resumable()).toBeNull(); // declined is final: not offered for resuming again
  });

  test('a delete still asks in Do It + after a resume', async () => {
    const storage = memoryStorage();
    const store = new AgentRunStore(storage);
    const first = rig([LIST, DONE], 'doItPlus', { abortDuring: 'storage.largestFiles' });
    await first.run('delete D:\\Work\\old.txt', store);
    const second = rig(['{"skill":"files.delete","args":{"path":"D:\\\\Work\\\\old.txt"}}', DONE], 'doItPlus', { answers: [false] });
    await second.run('delete D:\\Work\\old.txt', store, (await store.resumable())!);
    expect(second.cards.length).toBe(1);
    expect(second.ran).toEqual([]);
  });
});

describe('the store', () => {
  const rec = (over: Partial<Parameters<AgentRunStore['save']>[0]> = {}) => ({
    v: 1 as const, id: 'a', goal: 'g', startedIn: 'doIt' as ExecutionMode, status: 'interrupted' as const, createdAt: 0, updatedAt: 0, steps: [], changed: [], notes: [], ...over,
  });

  test('an unfinished record expires after a week, a finished one after a day', async () => {
    let t = 1000;
    const store = new AgentRunStore(memoryStorage(), () => t);
    await store.save(rec({ id: 'open', updatedAt: t }));
    await store.save(rec({ id: 'done', status: 'finished', updatedAt: t }));
    t += 25 * 3600 * 1000;
    expect((await store.list()).map((r) => r.id)).toEqual(['open']);
    t += 7 * 24 * 3600 * 1000;
    expect(await store.list()).toEqual([]);
  });

  test('a "running" record from a process that no longer exists reads as interrupted', async () => {
    const storage = memoryStorage();
    await new AgentRunStore(storage, () => 1000).save(rec({ id: 'x', status: 'running', updatedAt: 1000 }));
    const fresh = new AgentRunStore(storage, () => 1000); // a new process
    expect((await fresh.get('x'))!.status).toBe('interrupted');
    expect((await fresh.resumable())!.id).toBe('x');
  });

  test('a finished task cannot be resumed, and corrupt data is ignored', async () => {
    const storage = memoryStorage();
    const store = new AgentRunStore(storage, () => 1000);
    await store.save(rec({ id: 'f', status: 'finished', updatedAt: 1000 }));
    expect(await store.resumable()).toBeNull();
    storage.data.set('atlas.agentruns', 'garbage');
    expect(await store.list()).toEqual([]);
  });

  test('only the most recent few are kept', async () => {
    const store = new AgentRunStore(memoryStorage(), () => 1000);
    for (let n = 0; n < 12; n++) await store.save(rec({ id: `r${n}`, createdAt: n, updatedAt: 1000 }));
    expect((await store.list()).length).toBe(8);
  });
});

describe('"resume my task" through the real engine', () => {
  const seedRun = async (store: AgentRunStore) => {
    await store.save({
      v: 1, id: 'r-old', goal: 'tidy my notes folder', startedIn: 'doIt', status: 'interrupted', createdAt: Date.now() - 1000, updatedAt: Date.now() - 1000,
      steps: [{ skill: 'storage.largestFiles', args: { path: 'D:/Notes' }, ok: true, summary: 'three files', sig: 'abc', safeToRepeat: true }], changed: [], notes: [],
    });
  };

  test('with nothing interrupted it says so and runs nothing', async () => {
    const { runTask } = await import('./eval/harness');
    const store = new AgentRunStore(memoryStorage());
    const r = await runTask({ request: 'resume my task', model: { kind: 'scripted', replies: () => '{"done":true,"summary":"x"}' }, agentRuns: store });
    try {
      expect(r.said.join(' | ')).toMatch(/no interrupted task/i);
      expect(r.modelCalls).toBe(0);
    } finally { r.sandbox.cleanup(); }
  });

  test('with an interrupted task it shows a card naming what was done, then continues from the stored steps', async () => {
    const { runTask } = await import('./eval/harness');
    const store = new AgentRunStore(memoryStorage());
    await seedRun(store);
    const prompts: string[] = [];
    const r = await runTask({
      request: 'resume my task',
      model: { kind: 'scripted', replies: (p) => (prompts.push(p), '{"done":true,"summary":"all tidy"}') },
      agentRuns: store,
    });
    try {
      expect(r.cards.length).toBe(1);
      expect(r.cards[0]!.question).toMatch(/Pick this task up/);
      expect(r.cards[0]!.detail).toMatch(/tidy my notes folder/);
      expect(r.cards[0]!.detail).toMatch(/Nothing is pre-approved/);
      expect(prompts.join(' | ')).toMatch(/Earlier — Ran storage\.largestFiles/);
      expect((await store.get('r-old'))!.status).toBe('finished');
    } finally { r.sandbox.cleanup(); }
  });

  test('without a run store the phrase is not special: nothing is intercepted', async () => {
    const { runTask } = await import('./eval/harness');
    const r = await runTask({ request: 'resume my task', model: { kind: 'none' } });
    try {
      expect(r.said.join(' | ')).not.toMatch(/no interrupted task/i);
    } finally { r.sandbox.cleanup(); }
  });
});
