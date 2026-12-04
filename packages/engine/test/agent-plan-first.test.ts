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
    async run(a, c) {
      ran.push(`${id}:${String(a.path ?? '')}`);
      // Like most list skills: the names exist only on screen, and the result carries no message and no data.
      if (id === 'storage.largestFiles') {
        c.showResults?.([{ title: 'b.log', subtitle: '3.9 KB', payload: { path: 'D:\\Work\\logs\\b.log' } }] as never, { title: '1 largest file' });
        return { ok: true, spoken: true, message: '' };
      }
      return { ok: true, message: `${id} finished` };
    },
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
  const cards: Array<{ q: string; d: string; o?: { planBrief?: { summary: string; looked: string[]; unknowns: string[] }; planSteps?: string } }> = [];
  const said: string[] = [];
  const ctx = { say: (t: string) => said.push(t), confirm: async (q: string, d = '', o?: (typeof cards)[number]['o']) => { cards.push({ q, d, ...(o ? { o } : {}) }); return opts.approve !== false; } } as unknown as SkillContext;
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
    // The card says WHAT each step acts on (found live: "Move, Move, Move" let a wrong file through unnoticed).
    expect(r.cards[0]!.d).toContain('D:\\Work\\Reports');
    expect(r.cards[0]!.d).toContain('D:\\Work\\old.txt');
    // The look ran during exploration; the two changes only after the card was approved, in the planned order.
    expect(r.ran).toEqual(['storage.largestFiles:D:\\Work', 'files.createFolder:D:\\Work\\Reports', 'files.delete:D:\\Work\\old.txt']);
    expect(out.ok).toBe(true);
    const [task] = await r.store.list();
    expect(task!.status).toBe('done');
    expect(task!.briefing).toMatch(/Not sure about/);
  });

  test('the card also carries the brief in parts, for the app to lay out; the text detail is unchanged', async () => {
    const r = rig([LOOK, planOf()], 'planFirst');
    await r.run(GOAL);
    const o = r.cards[0]!.o;
    expect(o?.planBrief?.summary).toBe('Make Reports, then clear the old file');
    expect(o?.planBrief?.unknowns).toEqual(['whether old.txt is backed up elsewhere']);
    expect(o?.planBrief?.looked.join(' ')).toMatch(/storage\.largestFiles/);
    // The steps part is the card's own step list, without the brief repeated above it.
    expect(o?.planSteps).toContain('D:\\Work\\old.txt');
    expect(o?.planSteps).not.toMatch(/looked around first/i);
    const [task] = await r.store.list();
    expect(task!.brief?.unknowns).toEqual(['whether old.txt is backed up elsewhere']);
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

describe('plan quality (found by running Plan First live with qwen3.5:9b)', () => {
  const placeholder = '{"skill":"propose_plan","args":{"summary":"move it","steps":[{"skill":"files.delete","args":{"path":"[LARGEST_FILE_PATH_FROM_STORAGE_LARGESTFILES_OUTPUT]"}}]}}';
  const relative = '{"skill":"propose_plan","args":{"summary":"move it","steps":[{"skill":"files.delete","args":{"path":"logs\\\\b.log"}}]}}';
  const real = '{"skill":"propose_plan","args":{"summary":"remove the big log","steps":[{"skill":"files.delete","args":{"path":"D:\\\\Work\\\\logs\\\\b.log"}}]}}';

  test('a plan containing a placeholder instead of a real value is rejected, and nothing runs', async () => {
    const r = rig([LOOK, placeholder, real], 'planFirst', { approve: false });
    await r.run(GOAL);
    expect(r.prompts[2]).toMatch(/placeholder/i);
    expect(r.ran).toEqual(['storage.largestFiles:D:\\Work']);
    // only the corrected plan reached the person
    expect(r.cards.length).toBe(1);
    expect(r.cards[0]!.d).toMatch(/remove the big log/);
  });

  test('a plan whose path is not complete is rejected', async () => {
    const r = rig([relative, real], 'planFirst', { approve: false });
    await r.run(GOAL);
    expect(r.prompts[1]).toMatch(/must be a full path/);
  });

  test('what a list skill shows the person reaches the model, with the full paths', async () => {
    const r = rig([LOOK, real], 'planFirst', { approve: false });
    await r.run(GOAL);
    expect(r.prompts[1]).toMatch(/1 largest file:/);
    expect(r.prompts[1]).toContain('b.log — 3.9 KB [D:\\Work\\logs\\b.log]');
  });

  test('during exploration the same look is not repeated; the model is told its result is already there', async () => {
    const r = rig([LOOK, LOOK, real], 'planFirst', { approve: false });
    await r.run(GOAL);
    expect(r.ran.filter((x) => x.startsWith('storage.largestFiles')).length).toBe(1);
    expect(r.prompts[2]).toMatch(/already ran storage\.largestFiles/);
  });
});

describe('unresolvedArg', () => {
  test('accepts real values and rejects stand-ins', async () => {
    const { unresolvedArg } = await import('../src/agent/native');
    expect(unresolvedArg({ path: 'D:\\Work\\a.txt', name: 'archive.log', to: 'Backup' })).toBeNull();
    expect(unresolvedArg({ path: '\\\\server\\share\\a.txt' })).toBeNull();
    for (const bad of ['<file>', '[PATH]', '{the file}', '${x}', '%TEMP%', 'path/to/file', 'FILE_FROM_STEP_1', 'TODO']) {
      expect(unresolvedArg({ name: bad }), bad).not.toBeNull();
    }
    expect(unresolvedArg({ path: 'logs\\b.log' })).toMatch(/full path/);
    expect(unresolvedArg({ destDir: 'Big' })).toMatch(/full path/);
  });

  test('a stand-in inside a full path is still a stand-in (seen live: "…\\logs\\<file_path_from_search>")', async () => {
    const { unresolvedArg } = await import('../src/agent/native');
    expect(unresolvedArg({ from: 'C:\\Temp\\logs\\<file_path_from_search>', to: 'C:\\Temp\\Big' })).toMatch(/placeholder/);
    expect(unresolvedArg({ destDir: 'D:\\Work\\<folder>\\Big' })).toMatch(/placeholder/);
    // Only locations: angle brackets in other text are ordinary ("<html>" in a file's content).
    expect(unresolvedArg({ path: 'D:\\Work\\index.html', content: '<html><body>hi</body></html>' })).toBeNull();
  });
});
