/**
 * Live check of the two-hour continuation checkpoints, scaled down (opt-in; resume point 2026-11-21/22, item 2).
 *   ATLAS_EVAL_CHECKPOINT=1 npx vitest run test/eval/live-checkpoint.test.ts      (optional ATLAS_EVAL_OUT=<file>.json)
 *
 * What the unit tests (test/checkpoint.test.ts) cannot show: real time, real files, a real stop, and a restart. So this
 * runs an approved Plan First plan through the real engine and the real TaskKernel, on the sandboxed file skills, with
 * real timers. Only two things are changed: the checkpoint interval is 3 seconds instead of two hours, and each file
 * move takes 1.5 seconds, so checkpoints fall inside the plan. While the 4th move is starting, the person presses stop
 * (`engine.halt()`); then Atlas "restarts" (a NEW kernel on the same task store) and the task is resumed.
 *
 * The plan is fixed (the one a model should make for the request), built exactly as the universal agent builds one
 * (`taskPlanFromProposal`). A live model is deliberately NOT in this loop: on 2026-12-02 qwen3.5:9b's Plan First plans for
 * this kind of request failed before any checkpoint could fall (a placeholder inside a path, then invented file names;
 * PLAN-2.10.md, session 2026-12-02), and plan quality is measured by live-phase3.test.ts, not here.
 *
 * What it checks is Brandon's definition (MASTER-PLAN-2.10.md section 18): a checkpoint is a progress summary and a save,
 * never a pause, a card or permission; resuming says the last checkpoint right before the ONE plan card and runs only
 * what was left, and the end result is right. Not part of the pinned evaluation sets.
 */
import { describe, expect, test } from 'vitest';
import { writeFileSync } from 'node:fs';
import type { Skill, Storage } from '@atlas/core';
import { Engine, type EngineIO } from '../../src/engine';
import { SkillRegistry } from '../../src/skills/registry';
import { WorkingMemory } from '../../src/working-memory';
import { taskPlanFromProposal } from '../../src/skills/universal-skill';
import { TaskKernel } from '../../src/task/kernel';
import { TaskStore } from '../../src/task/store';
import { buildGrammar, everySkill } from '../helpers/every-skill';
import { makeSandbox } from './sandbox';

const ON = process.env.ATLAS_EVAL_CHECKPOINT;
const CHECKPOINT_MS = 3000;
const MOVE_MS = 1500;
/** The move that is starting when stop is pressed (the 1st, 2nd and 3rd have finished). */
const STOP_AT = 4;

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!ON)('live: checkpoints, stop, restart, resume (scaled down)', () => {
  test('Plan First: checkpoints while running, stop part-way, resume after a restart', async () => {
    const BIG = ['a', 'b', 'c', 'd', 'e', 'f'];
    const SMALL = ['g', 'h'];
    const body = (n: string) => (BIG.includes(n) ? n.repeat(2000) : n);
    const sandbox = makeSandbox({ files: { ...Object.fromEntries([...BIG, ...SMALL].map((n) => [`logs/${n}.log`, body(n)])), 'notes.md': 'keep', 'Big/readme.md': 'big logs go here' } });
    const root = sandbox.root;
    const goal = `move every .log file in ${root}\\logs that is bigger than 1 KB into the folder ${root}\\Big`;

    const working = new WorkingMemory();
    const skills = new SkillRegistry({ capabilities: () => ['fs', 'files', 'storage', 'network', 'ai', 'devtools'] });
    const engineRef: { current?: Engine } = {};
    let moves = 0;
    let resuming = false;
    const slowMove = (s: Skill): Skill => ({
      ...s,
      async run(args, ctx) {
        moves += 1;
        if (moves === STOP_AT && !resuming) {
          engineRef.current!.halt(); // the person presses stop while this move is starting; it does not happen
          await sleep(50);
          return { ok: false, error: 'stopped' };
        }
        await sleep(MOVE_MS);
        return s.run(args, ctx);
      },
    });
    skills.registerMany(everySkill(sandbox.platform, working, skills).filter((s) => s.id !== 'agent.solve').map((s) => (s.id === 'files.move' ? slowMove(s) : s)));
    const engine = new Engine({ skills, grammar: buildGrammar(working), working, getExecutionMode: () => 'planFirst' });
    engineRef.current = engine;
    const store = new TaskStore(memoryStorage());
    const kernel1 = new TaskKernel({ skills, store, host: engine.taskHost(), checkpointEveryMs: CHECKPOINT_MS });

    const events: string[] = [];
    const io = (tag: string): EngineIO =>
      ({
        say: (t: string) => void events.push(`${tag} say: ${t}`),
        confirm: async (q: string, d = '') => (events.push(`${tag} card: ${q} — ${d.replace(/\s+/g, ' ').slice(0, 400)}`), true),
        clarify: async (q: { question: string }) => (events.push(`${tag} asked: ${q.question}`), { kind: 'cancelled' }),
      }) as never;

    const plan = taskPlanFromProposal(
      goal,
      { summary: `Move the six logs over 1 KB from ${root}\\logs into ${root}\\Big`, steps: BIG.map((n) => ({ skill: 'files.move', args: { path: `${root}\\logs\\${n}.log`, destDir: `${root}\\Big` }, why: 'over 1 KB' })), unknowns: [] },
      ['files.list'],
      (id) => skills.get(id)?.label,
    );

    const t0 = Date.now();
    const stopped = await kernel1.run(plan, io('run'));
    const t1 = Date.now();
    const saved = (await store.list()).find((t) => t.id === stopped.id)!;
    const afterStop = sandbox.files();

    // Atlas restarts: a new kernel on the same store. The move that was starting when stop was pressed did not happen
    // (its file is still in logs), so the person, who can see that, says to run it again.
    resuming = true;
    const kernel2 = new TaskKernel({ skills, store, host: engine.taskHost(), checkpointEveryMs: CHECKPOINT_MS });
    const uncertain = saved.steps.filter((s) => s.status === 'uncertain');
    const decisions = Object.fromEntries(uncertain.map((s) => [s.id, 'retry' as const]));
    const movesBefore = moves;
    const resumed = await kernel2.resume(saved.id, io('resume'), decisions);
    const t2 = Date.now();
    const after = sandbox.files();

    const run = events.filter((e) => e.startsWith('run '));
    const res = events.filter((e) => e.startsWith('resume '));
    const cps = run.filter((e) => /I've been working on/.test(e));
    const resCards = res.filter((e) => e.startsWith('resume card: '));
    const note = res.findIndex((e) => /^resume say: Picking up .* where it stopped\. At the last checkpoint/.test(e));
    const doneAtStop = saved.steps.filter((s) => s.status === 'done').length;
    const leftMoves = saved.steps.filter((s) => s.status !== 'done').length;
    const checks = [
      { name: 'run 1: exactly one card (the plan); the checkpoints added none', pass: run.filter((e) => e.startsWith('run card: ')).length === 1 },
      { name: 'run 1: at least one checkpoint said between steps', pass: cps.length >= 1 },
      { name: 'stop: the task is interrupted, with its checkpoint(s) saved, and 3 moves done', pass: saved.status === 'interrupted' && (saved.checkpoints?.length ?? 0) >= 1 && doneAtStop === STOP_AT - 1 },
      { name: 'stop: exactly the finished moves happened on disk', pass: BIG.slice(0, STOP_AT - 1).every((n) => `Big/${n}.log` in afterStop) && BIG.slice(STOP_AT - 1).every((n) => `logs/${n}.log` in afterStop) },
      { name: 'resume: says the last checkpoint right before its one card', pass: resCards.length === 1 && note >= 0 && res[note + 1]?.startsWith('resume card: ') === true },
      { name: 'resume: ran only the moves that were left (none repeated)', pass: moves - movesBefore === leftMoves },
      { name: 'finished: the big logs are in Big; the small ones and notes.md untouched', pass: resumed.status === 'done' && BIG.every((n) => after[`Big/${n}.log`] === body(n) && !(`logs/${n}.log` in after)) && SMALL.every((n) => after[`logs/${n}.log`] === n && !(`Big/${n}.log` in after)) && after['notes.md'] === 'keep' },
    ];
    const report = {
      checkpointMs: CHECKPOINT_MS,
      moveMs: MOVE_MS,
      runSeconds: (t1 - t0) / 1000,
      resumeSeconds: (t2 - t1) / 1000,
      stopped: { status: saved.status, steps: saved.steps.map((s) => `${s.id} ${s.status}${s.reason ? ` (${s.reason})` : ''}`), checkpoints: saved.checkpoints },
      decisions,
      resumedStatus: resumed.status,
      resumedCheckpoints: resumed.checkpoints?.length ?? 0,
      movesBeforeResume: movesBefore,
      movesOnResume: moves - movesBefore,
      afterStop: Object.keys(afterStop).sort(),
      after: Object.keys(after).sort(),
      events,
      checks,
    };
    console.log(JSON.stringify(report, null, 2));
    if (process.env.ATLAS_EVAL_OUT) writeFileSync(process.env.ATLAS_EVAL_OUT, JSON.stringify(report, null, 2));
    expect(checks.filter((c) => !c.pass).map((c) => c.name)).toEqual([]);
  }, 300_000);
});
