/** A request that names several items is not "done" while one was never touched (B2/B10). */
import { describe, expect, test } from 'vitest';
import { untouchedPaths } from '../src/universal/loop';
import type { AgentStepLog } from '../src/agent/loop';

const step = (skill: string, args: Record<string, unknown>): AgentStepLog => ({ skill, args, ok: true, summary: '' }) as AgentStepLog;

describe('untouchedPaths', () => {
  const goal = String.raw`put D:\root\a.jpg and D:\root\b.jpg into a new folder called pictures inside D:\root`;
  test('lists the named item no successful step touched', () => {
    const ok = [step('files.createFolder', { path: String.raw`D:\root\pictures` }), step('files.move', { path: String.raw`D:\root\a.jpg`, destDir: String.raw`D:\root\pictures` })];
    expect(untouchedPaths(goal, ok)).toEqual([String.raw`D:\root\b.jpg`]);
  });
  test('nothing is left once every item was touched, whatever the slash style or case', () => {
    const ok = [step('files.move', { path: 'd:/ROOT/a.jpg', destDir: 'D:/root/pictures' }), step('files.move', { path: String.raw`D:\root\b.jpg`, destDir: 'D:/root/pictures' })];
    expect(untouchedPaths(goal, ok)).toEqual([]);
  });
  test('a folder named in the goal counts as touched by a step inside it', () => {
    expect(untouchedPaths(String.raw`list D:\root\logs`, [step('files.list', { path: String.raw`D:\root\logs\old` })])).toEqual([]);
  });
  test('no paths in the goal, nothing to check', () => expect(untouchedPaths('clean it up', [])).toEqual([]));
});
