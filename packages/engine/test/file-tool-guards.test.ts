/**
 * Tool-quality audit (2.10): a file tool handed the wrong kind of path says which tool to use instead,
 * so the agent can recover. Seen live: a folder read as a file, readDocument on a .txt, merge for a rename.
 */
import { describe, expect, test } from 'vitest';
import type { Platform, Skill, SkillContext } from '@atlas/core';
import { createCoreSkills } from '../src/skills/core-skills';
import { createFileIntelSkills } from '../src/skills/file-intel-skills';

const ctx = {} as SkillContext;
const info = (isDirectory: boolean) => ({ isDirectory, sizeBytes: 1, modifiedAt: 0, entryCount: 2 });
function platformFor(dirs: string[]): Platform {
  return {
    pathInfo: async (p: string) => info(dirs.includes(p)),
    readTextFile: async () => 'hello',
    documentText: async () => ({ text: 'doc', format: 'PDF', truncated: false }),
  } as unknown as Platform;
}
const find = (skills: Skill[], id: string) => skills.find((s) => s.id === id)!;

describe('file tools name the right tool when given the wrong kind of path', () => {
  const p = platformFor(['D:/proj']);
  const core = createCoreSkills(p as never);
  const intel = createFileIntelSkills(p as never);

  test('files.readText on a folder points at files.list', async () => {
    const r = await find(core, 'files.readText').run({ path: 'D:/proj' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('files.list');
  });
  test('files.readText on a PDF points at files.readDocument', async () => {
    const r = await find(core, 'files.readText').run({ path: 'D:/a.pdf' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('files.readDocument');
  });
  test('files.readText still reads a normal text file', async () => {
    const r = await find(core, 'files.readText').run({ path: 'D:/a.txt' }, ctx);
    expect(r.ok).toBe(true);
  });
  test('files.readDocument on a .txt points at files.readText', async () => {
    const r = await find(intel, 'files.readDocument').run({ path: 'D:/a.txt' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('files.readText');
  });
  test('files.readDocument on a folder points at files.list', async () => {
    const r = await find(intel, 'files.readDocument').run({ path: 'D:/proj' }, ctx);
    expect(r.error).toContain('files.list');
  });
  test('files.readDocument still reads a pdf', async () => {
    expect((await find(intel, 'files.readDocument').run({ path: 'D:/a.pdf' }, ctx)).ok).toBe(true);
  });
  test('descriptions steer rename and merge apart', () => {
    expect(find(core, 'files.rename').description).toContain('files.mergeText');
    expect(find(intel, 'files.mergeText').description).toContain('files.rename');
  });
});
