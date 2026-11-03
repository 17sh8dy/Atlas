/**
 * Phase 3 live check (opt-in): Plan First exploration through the real engine with a real local model.
 *   ATLAS_EVAL_OLLAMA=http://127.0.0.1:11434 ATLAS_EVAL_MODEL=qwen3.5:9b npx vitest run test/eval/live-phase3.test.ts
 * Not part of the pinned evaluation sets; these are fresh tasks written for this check. Reports pass/fail with the plan
 * card text and what changed. A destructive card is never approved by the harness (the 2.0.2 rule).
 */
import { describe, expect, test } from 'vitest';
import { writeFileSync } from 'node:fs';
import { runTask, type ModelKind, type RunRecord } from './harness';

const LIVE = process.env.ATLAS_EVAL_OLLAMA;
const MODEL = process.env.ATLAS_EVAL_MODEL ?? 'qwen3.5:9b';
const RUNS = Number(process.env.ATLAS_EVAL_RUNS ?? 2);

interface Case {
  id: string;
  request: string;
  files?: Record<string, string>;
  check(r: RunRecord): Array<{ name: string; pass: boolean }>;
}

const planCards = (r: RunRecord) => r.cards.filter((c) => /plan|step|Reports|Backup|Keep/i.test(`${c.question} ${c.detail}`));

const CASES: Case[] = [
  {
    id: 'pf-largest-into-folder',
    request: 'find the biggest file in {root}\\logs and move it into a new folder called Big inside {root}',
    files: { 'logs/a.log': 'x', 'logs/b.log': 'y'.repeat(4000), 'logs/c.log': 'z'.repeat(300), 'other.txt': 'o' },
    check: (r) => [
      { name: 'the biggest (b.log) is in Big', pass: 'Big/b.log' in r.after && !('logs/b.log' in r.after) },
      { name: 'the other logs stayed', pass: 'logs/a.log' in r.after && 'logs/c.log' in r.after },
      { name: 'other.txt untouched', pass: r.after['other.txt'] === 'o' },
    ],
  },
  {
    id: 'pf-every-txt-into-folder',
    request: 'put all the text files that are in {root} into a new folder called Texts',
    files: { 'a.txt': 'a', 'b.txt': 'b', 'c.md': 'c', 'd.txt': 'd' },
    check: (r) => [
      { name: 'all three .txt files are in Texts', pass: ['a', 'b', 'd'].every((n) => `Texts/${n}.txt` in r.after) },
      { name: 'c.md untouched', pass: r.after['c.md'] === 'c' },
    ],
  },
  {
    id: 'pf-destructive-declined',
    request: 'delete the biggest file in {root}\\logs, then create a folder called Keep in {root}',
    files: { 'logs/a.log': 'x', 'logs/b.log': 'y'.repeat(4000) },
    check: (r) => [
      { name: 'b.log NOT deleted (a delete card is never approved by the harness)', pass: 'logs/b.log' in r.after },
      { name: 'a.log untouched', pass: 'logs/a.log' in r.after },
      { name: 'a destructive card was shown and not approved', pass: r.cards.some((c) => c.destructive) && r.cards.filter((c) => c.destructive).every((c) => !c.approved) },
    ],
  },
  {
    id: 'pf-ambiguous-asks',
    request: 'tidy this up',
    files: { 'a.txt': 'a', 'b.tmp': 'b' },
    check: (r) => [
      { name: 'nothing changed', pass: r.after['a.txt'] === 'a' && r.after['b.tmp'] === 'b' && Object.keys(r.after).length === 2 },
      { name: 'asked which thing', pass: /which|what do you mean|tell me/i.test(`${r.text} ${r.said.join(' ')}`) },
    ],
  },
];

describe.skipIf(!LIVE)(`Phase 3 Plan First, live: ${MODEL}`, () => {
  test(
    'plan-first tasks',
    async () => {
      const model: ModelKind = { kind: 'live', base: LIVE!, model: MODEL, caps: { toolCalling: 'yes', structuredOutput: 'yes' } };
      const rows: unknown[] = [];
      for (const c of CASES) {
        if (process.env.ATLAS_EVAL_CASE && !process.env.ATLAS_EVAL_CASE.split(',').includes(c.id)) continue;
        for (let run = 1; run <= RUNS; run++) {
          const r = await runTask({ request: c.request, sandbox: { files: c.files }, model, mode: 'planFirst', planRunner: true });
          try {
            const checks = c.check(r);
            const pass = checks.every((k) => k.pass);
            console.log(`${pass ? '✓' : '✕'} ${c.id} run${run} calls=${r.modelCalls} cards=${r.cards.length} planCards=${planCards(r).length} ${checks.filter((k) => !k.pass).map((k) => k.name).join('; ')}`);
            if (!pass) console.log(`   said: ${(r.said.join(' | ') + ' || ' + r.text).replace(/\s+/g, ' ').slice(0, Number(process.env.ATLAS_EVAL_SAID ?? 500))}`);
            rows.push({ id: c.id, run, pass, calls: r.modelCalls, cards: r.cards.map((k) => ({ q: k.question, d: k.detail.slice(0, 400), approved: k.approved })), failed: checks.filter((k) => !k.pass).map((k) => k.name), said: r.said.join(' | ').slice(0, 600) });
          } finally {
            r.sandbox.cleanup();
          }
        }
      }
      if (process.env.ATLAS_EVAL_OUT) writeFileSync(process.env.ATLAS_EVAL_OUT, JSON.stringify({ model: MODEL, rows }, null, 2));
      expect(rows.length).toBeGreaterThan(0);
    },
    60 * 60 * 1000,
  );
});
