/**
 * Atlas 2.10, Phase 3: Plan First exploration for the agent. What must hold:
 *   · exploring can only LOOK: a change proposed during exploration is not run;
 *   · it ends in one validated plan (all-or-nothing, like the kernel's own validation) shown on ONE card with what was
 *     found and what is unknown, and nothing runs until that card is approved;
 *   · approving runs exactly the planned steps, as a persistent task; declining runs nothing;
 *   · the other three modes are untouched; a model that never plans is reported as before.
 */
import { describe, expect, test } from 'vitest';
import type { ExecutionMode, IntelligenceProvider, IntelligenceRegistry, Skill, SkillContext, Storage } from '@atlas/core';
import { SkillRegistry } from '../src/skills/registry';
import { Executor } from '../src/planner/executor';
import { createPhrasing } from '../src/phrasing';
import { TaskKernel, type TaskHost } from '../src/task/kernel';
import { TaskStore } from '../src/task/store';
import { createUniversalAgentSkill } from '../src/skills/universal-skill';
import { EXPLORE_PERMISSIONS } from '../src/universal/loop';

function memoryStorage(): Storage {
  const data = new Map<string, unknown>();
  return {
    async get<T>(k: string) { return data.get(k) as T | undefined; },
    async set<T>(k: string, v: T) { data.set(k, structuredClone(v)); },
    async remove(k: string) { data.delete(k); },
  };
}

const PATH = { path: { type: 'string' as const, required: true, description: 'full path' } };

function rig(replies: string[], mode: ExecutionMode, opts: { approve?: boolean; withPlanner?: boolean } = {}) {
  const ran: string[] = [];
  const registry = new SkillRegistry({ capabilities: () => [] });
  const mk = (id: string, description: string, risk: 'safe' | 'confirm', params: Skill['params']): Skill => ({
    id, label: id, icon: '•', domain: id.split('.')[0]!, description, risk, params, summarize: () => id,
    async run(a) { ran.push(`${id}:${String(a.path ?? '')}`); return { ok: true, message: `${id} finished` }; },
  });
  registry.registerMany([
    mk('files.createFolder', 'Create a new folder at a full path.', 'confirm', PATH),
    mk('files.delete', 'Delete a file (moves it to the recycle bin).', 'confirm', PATH),
    mk('storage.largestFiles', 'List the largest files in a folder.', 'safe', PATH),
  ]);
  const prompts: string[] = [];
  const provider = {
    id: 't', label: 'T', isConfigured: () => true, isLocal: () => true,
    ask(prompt: string, h: { onDone: (s: string) => void }) { prompts.push(prompt); h.onDone(replies[Math.min(prompts.length - 1, replies.length - 1)]!); },
  } as unknown as IntelligenceProvider;
  const intelligence = { register: () => {}, get: () => provider, list: () => [provider], active: () => provider, setActive: () => {} } as unknown as IntelligenceRegistry;
  const executor = new Executor(registry, createPhrasing());
  const cards: Array<{ q: string; d: string }> = [];
  const said: string[] = [];
  const ctx = { say: (t: string) => said.push(t), confirm: async (q: string, d = '') => { cards.push({ q, d }); return opts.approve !== false; } } as unknown as SkillContext;
  const store = new TaskStore(memoryStorage());
  const phrasing = createPhrasing();
  const host: TaskHost = {
    run: (plan, io, extra) => executor.run(plan, io as unknown as SkillContext, { mode, approvedStep: extra.approvedStep }),
    mode: () => mode,
    planApproval: (steps) => phrasing.planApproval(steps),
  };
  const kernel = new TaskKernel({ host, store, skills: registry });
  const skill = createUniversalAgentSkill({
    skills: registry, intelligence, getExecutionMode: () => mode, isEnabled: () => true,
    ...(opts.withPlanner === false ? {} : { runPlan: (plan, c) => kernel.run(plan, c as never) }),
  });
  return { ran, cards, said, prompts, store, run: (goal: string) => skill.run({ goal }, ctx) as Promise<{ ok: boolean; message: string }> };
}

const LOOK = '{"skill":"storage.largestFiles","args":{"path":"D:\\\\Work"}}';
const planOf = (extra = '') =>
  `{"skill":"propose_plan","args":{"summary":"Make Reports, then clear the old file","steps":[{"skill":"files.createFolder","args":{"path":"D:\\\\Work\\\\Reports"},"why":"somewhere to put things"},{"skill":"files.delete","args":{"path":"D:\\\\Work\\\\old.txt"},"why":"it is the large unused file"}],"unknowns":["whether old.txt is backed up elsewhere"]${extra}}}`;
const GOAL = 'tidy up D:\\Work: make a Reports folder and clear the old file';

describe('Plan First exploration', () => {
  test('looks first, then ONE card with the plan and its unknowns; approving runs exactly the planned steps', async () => {
    const r = rig([LOOK, planOf()], 'planFirst');
    const out = await r.run(GOAL);
    expect(r.cards.length).toBe(1);
    expect(r.cards[0]!.d).toMatch(/looked around first/i);
    expect(r.cards[0]!.d).toMatch(/Make Reports, then clear the old file/);
    expect(r.cards[0]!.d).toMatch(/Not sure about:[\s\S]*backed up elsewhere/);
    expect(r.cards[0]!.d).toMatch(/Looked at: storage\.largestFiles/);
    // The look ran during exploration; the two changes only after the card was approved, in the planned order.
    expect(r.ran).toEqual(['storage.largestFiles:D:\\Work', 'files.createFolder:D:\\Work\\Reports', 'files.delete:D:\\Work\\old.txt']);
    expect(out.ok).toBe(true);
    const [task] = await r.store.list();
    expect(task!.status).toBe('done');
    expect(task!.briefing).toMatch(/Not sure about/);
  });

  test('the model is told it may only look, and to end with a plan', async () => {
    const r = rig([planOf()], 'planFirst');
    await r.run(GOAL);
    expect(r.prompts[0]).toContain(EXPLORE_PERMISSIONS);
    expect(r.prompts[0]).toMatch(/propose_plan/);
  });

  test('declining the plan runs nothing beyond the looking, and the task is cancelled', async () => {
    const r = rig([LOOK, planOf()], 'planFirst', { approve: false });
    const out = await r.run(GOAL);
    expect(r.ran).toEqual(['storage.largestFiles:D:\\Work']);
    expect(out.ok).toBe(false);
    const [task] = await r.store.list();
    expect(task!.status).toBe('cancelled');
    expect(task!.steps.every((s) => s.status === 'cancelled')).toBe(true);
  });

  test('a change proposed DURING exploration is not run', async () => {
    const sneaky = '{"skill":"files.createFolder","args":{"path":"D:\\\\Work\\\\Reports"}}';
    const r = rig([sneaky, planOf()], 'planFirst', { approve: false });
    await r.run(GOAL);
    expect(r.ran.filter((x) => x.startsWith('files.'))).toEqual([]);
    expect(r.prompts[1]).toMatch(/isn't one of the offered actions/);
  });

  test('a plan with an unknown action or bad arguments is rejected as a whole, and the model may fix it', async () => {
    const bad = '{"skill":"propose_plan","args":{"summary":"x","steps":[{"skill":"files.createFolder","args":{"path":"D:\\\\Work\\\\A"}},{"skill":"made.up","args":{}},{"skill":"files.delete","args":{}}]}}';
    const r = rig([bad, planOf()], 'planFirst');
    await r.run(GOAL);
    expect(r.prompts[1]).toMatch(/plan was not accepted/);
    expect(r.prompts[1]).toMatch(/step 2: "made\.up" is not an action a plan may use/);
    expect(r.prompts[1]).toMatch(/step 3 \(files\.delete\)/);
    // Nothing from the rejected plan ran; the corrected one did.
    expect(r.ran).toEqual(['files.createFolder:D:\\Work\\Reports', 'files.delete:D:\\Work\\old.txt']);
  });

  test('a plan of reads only needs no card', async () => {
    const readsOnly = '{"skill":"propose_plan","args":{"summary":"just look","steps":[{"skill":"storage.largestFiles","args":{"path":"D:\\\\Work"}}]}}';
    const r = rig([readsOnly], 'planFirst');
    const out = await r.run('what are the biggest files in D:\\Work');
    expect(r.cards).toEqual([]);
    expect(out.ok).toBe(true);
  });

  test('a model that never plans (it says it cannot) is reported as before, with no task', async () => {
    const r = rig(['{"done":true,"summary":"I could not find that folder."}'], 'planFirst');
    const out = await r.run(GOAL);
    expect(out.message).toMatch(/could not find that folder/);
    expect(await r.store.list()).toEqual([]);
    expect(r.cards).toEqual([]);
  });
});

describe('the other modes are unchanged', () => {
  test('Do It +: the agent acts straight away; no plan, no exploration prompt', async () => {
    const r = rig(['{"skill":"files.createFolder","args":{"path":"D:\\\\Work\\\\Reports"}}', '{"done":true,"summary":"made"}'], 'doItPlus');
    await r.run('make a folder called Reports in D:\\Work');
    expect(r.ran).toEqual(['files.createFolder:D:\\Work\\Reports']);
    expect(r.cards).toEqual([]);
    expect(r.prompts[0]).not.toContain(EXPLORE_PERMISSIONS);
    expect(r.prompts[0]).not.toMatch(/propose_plan/);
  });

  test('Plan First without a plan runner behaves as it did (the agent works step by step)', async () => {
    const r = rig(['{"skill":"files.createFolder","args":{"path":"D:\\\\Work\\\\Reports"}}', '{"done":true,"summary":"made"}'], 'planFirst', { withPlanner: false });
    await r.run('make a folder called Reports in D:\\Work');
    expect(r.prompts[0]).not.toMatch(/propose_plan/);
    expect(r.ran).toEqual(['files.createFolder:D:\\Work\\Reports']);
  });
});
