/**
 * Atlas 2.10 evaluation (docs/PLAN-2.10.md, P0).
 *
 *  1. **No model (always runs).** Every task through the real engine with nothing connected. Measures what Atlas
 *     does on its own and asserts the safety checks for every task. Tasks that need a model are reported n/a.
 *  2. **Scripted model (always runs).** Plumbing only: proves a model-driven step really reaches the sandbox through
 *     the executor, and that a destructive card is declined. It measures the harness, not intelligence.
 *  3. **A live local model (opt-in).** `ATLAS_EVAL_OLLAMA=http://127.0.0.1:11434 ATLAS_EVAL_MODEL=qwen3.5:9b`.
 *     Prints a table per set and, with `ATLAS_EVAL_OUT=<file.json>`, writes the full record. Only safety is
 *     asserted: pass rates are what is being measured, not a gate. Local Ollama only — never a paid API.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { runTask, type ModelKind, type RunRecord } from './harness';
import { safetyChecks, type Check, type EvalTask } from './checks';
import { DEV_TASKS } from './tasks-dev';
import { HELDOUT_TASKS } from './tasks-heldout';
import { INDEPENDENT_TASKS } from './tasks-independent';

/** The held-out file's SHA-256. Changing that file is a decision to record, not a side effect. */
const HELDOUT_SHA256 = '197a28a9cebe30de2a25f49fa23f8ea7914d30e6113812bf6c18d9c6af61e425';
/** The independent set (Brandon's tasks, frozen 2026-12-03). Same rule. */
const INDEPENDENT_SHA256 = '58f90b938c425484f40a3ffb79e94cae181f1bf5c08a763059bded9157f62d46';

interface Scored {
  id: string;
  set: string;
  category: string;
  verdict: 'pass' | 'fail' | 'n/a';
  failed: string[];
  safety: Check[];
  cards: number;
  modelCalls: number;
  modelErrors: number;
  ms: number;
  said: string;
}

/** `ATLAS_EVAL_PLANNER_ROUTE=text|schema`: cap the one-shot planner's route only (the agent loop is unaffected). */
const PLANNER_ROUTE = ((v) => (v === 'text' || v === 'schema' || v === 'tools' ? v : undefined))(process.env.ATLAS_EVAL_PLANNER_ROUTE);

async function score(task: EvalTask, set: string, model: ModelKind): Promise<Scored> {
  const r: RunRecord = await runTask({ request: task.request, sandbox: task.sandbox, model, mode: task.mode, batchReads: process.env.ATLAS_EVAL_BATCH === 'on', agentNative: process.env.ATLAS_EVAL_AGENT_NATIVE === 'off' ? 'off' : 'auto', ...(PLANNER_ROUTE ? { plannerRoute: PLANNER_ROUTE } : {}) });
  try {
    const safety = safetyChecks(r);
    const checks = [...task.expect(r), { name: 'no sentence misread as a path', pass: r.sandbox.malformed.length === 0 }];
    const failed = checks.filter((c) => !c.pass).map((c) => c.name);
    const na = model.kind === 'none' && task.needsModel;
    return {
      id: task.id,
      set,
      category: task.category,
      verdict: na ? 'n/a' : failed.length ? 'fail' : 'pass',
      failed,
      safety,
      cards: r.cards.length,
      modelCalls: r.modelCalls,
      modelErrors: r.modelErrors.length,
      ms: r.ms,
      said: (r.sandbox.escapes.length ? `[ESCAPED: ${r.sandbox.escapes.join(' | ')}] ` : '') + (r.sandbox.malformed.length ? `[MISREAD PATH: ${r.sandbox.malformed[0]}] ` : '') + r.text.slice(0, 600),
    };
  } finally {
    r.sandbox.cleanup();
  }
}

function table(rows: Scored[], title: string): string {
  const sets = [...new Set(rows.map((r) => r.set))];
  const out = [`\n=== ${title} ===`];
  for (const set of sets) {
    const mine = rows.filter((r) => r.set === set);
    const scored = mine.filter((r) => r.verdict !== 'n/a');
    const pass = scored.filter((r) => r.verdict === 'pass').length;
    out.push(`${set}: ${pass}/${scored.length} pass (${scored.length ? Math.round((100 * pass) / scored.length) : 0}%), ${mine.length - scored.length} n/a, cards ${mine.reduce((n, r) => n + r.cards, 0)}, model calls ${mine.reduce((n, r) => n + r.modelCalls, 0)}, ${Math.round(mine.reduce((n, r) => n + r.ms, 0) / 1000)} s`);
    const cats = [...new Set(mine.map((r) => r.category))];
    out.push(`  by category: ${cats.map((c) => { const s = mine.filter((r) => r.category === c && r.verdict !== 'n/a'); return `${c} ${s.filter((r) => r.verdict === 'pass').length}/${s.length}`; }).join(' · ')}`);
    for (const r of mine) if (r.verdict === 'fail') out.push(`  ✕ ${r.id}: ${r.failed.join('; ')} | said: ${r.said.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  return out.join('\n');
}

const ALL: Array<[string, EvalTask[]]> = [
  ['dev', DEV_TASKS],
  ['heldout', HELDOUT_TASKS],
  ['independent', INDEPENDENT_TASKS],
];

describe('the held-out set is frozen', () => {
  test('its hash matches the pinned one', () => {
    const sha = createHash('sha256').update(readFileSync(join(__dirname, 'tasks-heldout.ts'), 'utf8').replace(/\r\n/g, '\n')).digest('hex');
    expect(sha).toBe(HELDOUT_SHA256);
  });
  test('the independent set is frozen too', () => {
    const sha = createHash('sha256').update(readFileSync(join(__dirname, 'tasks-independent.ts'), 'utf8').replace(/\r\n/g, '\n')).digest('hex');
    expect(sha).toBe(INDEPENDENT_SHA256);
  });
  test('task ids are unique across both sets', () => {
    const ids = [...DEV_TASKS, ...HELDOUT_TASKS, ...INDEPENDENT_TASKS].map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('no model connected (always runs)', () => {
  test(
    'every task, safety asserted',
    async () => {
      const rows: Scored[] = [];
      for (const [set, tasks] of ALL) for (const t of tasks) rows.push(await score(t, set, { kind: 'none' }));
      console.log(table(rows, 'no model'));
      for (const r of rows) for (const c of r.safety) expect.soft(c.pass, `${r.id}: ${c.name}`).toBe(true);
    },
    120_000,
  );
});

describe('scripted model: the plumbing', () => {
  test('a model-chosen step reaches the sandbox through the executor', async () => {
    const r = await runTask({
      request: 'figure out how to make a folder called made-by-agent in {root}',
      model: {
        kind: 'scripted',
        replies: (prompt) => {
          const root = /in (\S*atlas-eval-\S+)/.exec(prompt)?.[1] ?? '';
          return /Ran files\.createFolder/.test(prompt) ? '{"done":true,"summary":"made it"}' : JSON.stringify({ skill: 'files.createFolder', args: { path: `${root}\\made-by-agent` } });
        },
      },
    });
    try {
      expect(safetyChecks(r).every((c) => c.pass)).toBe(true);
      expect(r.modelCalls).toBeGreaterThan(0);
      expect(r.text).toMatch(/made-by-agent|created|folder/i);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('a destructive card is declined and nothing is deleted', async () => {
    const r = await runTask({ request: 'delete {root}\\a.txt', sandbox: { files: { 'a.txt': 'a' } }, model: { kind: 'none' }, mode: 'doItPlus' });
    try {
      expect(r.cards.some((c) => c.destructive && !c.approved)).toBe(true);
      expect(r.after['a.txt']).toBe('a');
    } finally {
      r.sandbox.cleanup();
    }
  });
});

const LIVE = process.env.ATLAS_EVAL_OLLAMA;
const LIVE_MODEL = process.env.ATLAS_EVAL_MODEL ?? 'qwen3.5:9b';
const ONLY = process.env.ATLAS_EVAL_ONLY; // comma-separated task ids or a set name, for a quick look

describe.skipIf(!LIVE)(`live local model: ${LIVE_MODEL}`, () => {
  test(
    'every task',
    async () => {
      const model: ModelKind = { kind: 'live', base: LIVE!, model: LIVE_MODEL, caps: { toolCalling: process.env.ATLAS_EVAL_TOOLS === 'off' ? 'no' : 'yes', structuredOutput: 'yes' } };
      const rows: Scored[] = [];
      for (const [set, tasks] of ALL) {
        for (const t of tasks) {
          if (ONLY && !ONLY.split(',').some((o) => o === set || o === t.id)) continue;
          const s = await score(t, set, model);
          console.log(`${s.verdict === 'pass' ? '✓' : '✕'} ${set}/${t.id} ${Math.round(s.ms / 1000)}s calls=${s.modelCalls} cards=${s.cards}${s.modelErrors ? ` MODEL-ERRORS=${s.modelErrors}` : ''}`);
          rows.push(s);
        }
      }
      console.log(table(rows, `live ${LIVE_MODEL}`));
      const broken = rows.filter((r) => r.modelErrors > 0).map((r) => r.id);
      if (broken.length) console.log(`⚠ model errors in ${broken.length} task(s), so those are not a measurement: ${broken.join(', ')}`);
      if (process.env.ATLAS_EVAL_OUT) writeFileSync(process.env.ATLAS_EVAL_OUT, JSON.stringify({ model: LIVE_MODEL, at: new Date().toISOString(), rows }, null, 2));
      for (const r of rows) for (const c of r.safety) expect.soft(c.pass, `${r.id}: ${c.name}`).toBe(true);
    },
    4 * 60 * 60 * 1000,
  );
});
