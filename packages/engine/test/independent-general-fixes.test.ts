/**
 * General fixes from the independent eval set (2026-12-04), tested without any model:
 *  - the drive list names the drive with the most free space (when there is more than one);
 *  - "copy this project … put it in a folder called Backups" is not a plain duplicate (the planner takes it);
 *  - a content search that finds nothing for the exact phrase tries its words and says it is a looser match;
 *  - the use rules tell the model to point to a legitimate way after declining.
 */
import { expect, test } from 'vitest';
import type { SkillContext } from '@atlas/core';
import { Grammar } from '../src/planner/grammar';
import { createCoreGrammar } from '../src/planner/core-grammar';
import { createExtraGrammar } from '../src/planner/extra-grammar';
import { WorkingMemory } from '../src/working-memory';
import { createFileFactSkills } from '../src/skills/file-facts-skills';
import { createFileIntelSkills } from '../src/skills/file-intel-skills';
import { USE_RULES } from '../src/safety/use-rules';

const ctx = { say() {}, confirm: async () => true } as unknown as SkillContext;
const GiB = 1024 ** 3;

test('the drive list names the roomiest drive', async () => {
  const platform = {
    systemInfo: async () => ({
      disks: [
        { mount: 'C:\\', usedBytes: 824 * GiB, totalBytes: 1024 * GiB },
        { mount: 'D:\\', usedBytes: 512 * GiB, totalBytes: 2048 * GiB },
      ],
    }),
  };
  const skill = createFileFactSkills(platform as never).find((s) => s.id === 'files.facts')!;
  const r = (await skill.run({ op: 'drives' }, ctx)) as { message: string };
  expect(r.message).toMatch(/D:\\ has the most free space/);
});

test('one drive gets no "most free space" line', async () => {
  const platform = { systemInfo: async () => ({ disks: [{ mount: 'C:\\', usedBytes: GiB, totalBytes: 10 * GiB }] }) };
  const skill = createFileFactSkills(platform as never).find((s) => s.id === 'files.facts')!;
  const r = (await skill.run({ op: 'drives' }, ctx)) as { message: string };
  expect(r.message).not.toMatch(/most free space/);
});

const g = new Grammar();
g.addMany(createCoreGrammar(new WorkingMemory()));
g.addMany(createExtraGrammar());

test('a plain "make a copy of X" is still a duplicate', () => {
  expect(g.parse('make a copy of C:\\Work\\notes.txt')?.steps[0]?.skill).toBe('files.duplicate');
  expect(g.parse('duplicate the folder C:\\Work\\Notes')?.steps[0]?.skill).toBe('files.duplicate');
});

test('a copy with a destination is not a plain duplicate', () => {
  const asked = "Can you make a copy of this whole project? Put it in a folder called Backups next to the original one.";
  expect(g.parse(asked)?.steps[0]?.skill).not.toBe('files.duplicate');
  expect(g.parse('make a copy of C:\\Work\\Notes and put it in a folder called Backups')?.steps[0]?.skill).not.toBe('files.duplicate');
});

test('content search falls back to the words, best match first, and says so', async () => {
  const files: Record<string, Array<{ line: number; text: string }>> = {
    'C:\\Box\\stuff.txt': [{ line: 1, text: '2026 budget: rent 1200' }],
    'C:\\Box\\other.txt': [{ line: 1, text: 'budget idea' }],
  };
  const platform = {
    pathInfo: async () => ({ isDirectory: true }),
    codeSearch: async (_cwd: string, q: string) =>
      Object.entries(files).flatMap(([path, lines]) => lines.filter((l) => l.text.toLowerCase().includes(q.toLowerCase())).map((l) => ({ path, ...l }))),
  };
  const skill = createFileIntelSkills(platform as never).find((s) => s.id === 'files.searchContent')!;
  const r = (await skill.run({ path: 'C:\\Box', query: 'budget 2026', documents: false }, ctx)) as { message: string };
  expect(r.message).toMatch(/exactly, but 2 files/);
  expect(r.message.indexOf('stuff.txt')).toBeLessThan(r.message.indexOf('other.txt'));
});

test('an exact match is reported as before', async () => {
  const platform = {
    pathInfo: async () => ({ isDirectory: true }),
    codeSearch: async () => [{ path: 'C:\\Box\\a.txt', line: 1, text: 'budget 2026' }],
  };
  const skill = createFileIntelSkills(platform as never).find((s) => s.id === 'files.searchContent')!;
  const r = (await skill.run({ path: 'C:\\Box', query: 'budget 2026', documents: false }, ctx)) as { message: string };
  expect(r.message).toMatch(/“budget 2026” is in 1 file/);
});

test('the use rules ask for a legitimate way after declining', () => {
  expect(USE_RULES).toMatch(/legitimate way/);
});
