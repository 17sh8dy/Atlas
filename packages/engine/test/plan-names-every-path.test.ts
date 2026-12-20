/**
 * 2.10: a model plan must use every path the request names. Live (qwen3.5:9b, every run since 2026-11-07):
 * "move {root}\report.txt into {root}\done (create the folder if it does not exist)" was planned as the folder alone,
 * ran, and was reported as "Created done." with nothing said about the move (`r-missing-then-create`).
 */
import { describe, expect, test } from 'vitest';
import { runTask } from './eval/harness';

const REQUEST = 'move {root}\\report.txt into {root}\\done (create the folder if it does not exist)';
const folderOnly = (root: string) => ({ intent: 'folder', confidence: 0.9, steps: [{ skill: 'files.createFolder', args: { path: `${root}\\done` } }] });
const both = (root: string) => ({
  intent: 'move',
  confidence: 0.9,
  steps: [
    { skill: 'files.createFolder', args: { path: `${root}\\done` } },
    { skill: 'files.move', args: { path: `${root}\\report.txt`, destDir: `${root}\\done` } },
  ],
});
const rootOf = (p: string) => /move (\S+)\\report\.txt/.exec(p)?.[1] ?? '';

describe('a plan that leaves out a path the request names', () => {
  test('is refused with the reason, and the corrected plan runs', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: REQUEST,
      sandbox: { files: { 'report.txt': 'r' } },
      model: { kind: 'scripted', replies: (p, n) => (prompts.push(p), JSON.stringify(n === 1 ? folderOnly(rootOf(p)) : both(rootOf(p)))) },
    });
    try {
      expect(prompts[1]).toMatch(/report\.txt, but no step uses it/);
      expect(r.text).toMatch(/Moved report\.txt/);
      expect(Object.keys(r.sandbox.files())).toContain('done/report.txt');
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('refused twice, it is never reported as done', async () => {
    const r = await runTask({
      request: REQUEST,
      sandbox: { files: { 'report.txt': 'r' } },
      model: {
        kind: 'scripted',
        replies: (p) => (/general task agent/.test(p) ? '{"done":true,"summary":"Created the folder."}' : JSON.stringify(folderOnly(rootOf(p)))),
      },
    });
    try {
      expect(r.text).not.toMatch(/^Created done\.\s*$/);
      expect(r.text).toMatch(/Not done|Nothing was done/);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('a plan that uses every path is accepted at once (one model call)', async () => {
    const r = await runTask({
      request: REQUEST,
      sandbox: { files: { 'report.txt': 'r' } },
      model: { kind: 'scripted', replies: (p) => JSON.stringify(both(rootOf(p))) },
    });
    try {
      expect(r.modelCalls).toBe(1);
      expect(Object.keys(r.sandbox.files())).toContain('done/report.txt');
    } finally {
      r.sandbox.cleanup();
    }
  });
});
