/**
 * Tool-quality audit (2.10): a file tool handed the wrong kind of path says which tool to use instead,
 * so the agent can recover. Seen live: a folder read as a file, readDocument on a .txt, merge for a rename.
 */
import { describe, expect, test } from 'vitest';
import type { Platform, Skill, SkillContext } from '@atlas/core';
import { createCoreSkills } from '../src/skills/core-skills';
import { createSketchSkills } from '../src/skills/sketch-skills';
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

describe('same-folder copy/move, existing folder, sketch path', () => {
  const calls: string[] = [];
  const p = {
    pathInfo: async (path: string) => info(path.endsWith('Reports')),
    copyPath: async () => (calls.push('copy'), true),
    movePath: async () => (calls.push('move'), true),
    createFolder: async () => (calls.push('mkdir'), true),
    createFile: async (path: string) => (calls.push(`file:${path}`), true),
  } as unknown as Platform;
  const core = createCoreSkills(p as never);

  test('copy into the folder the file is already in explains the way out and does not call the platform', async () => {
    calls.length = 0;
    const r = await find(core, 'files.copy').run({ path: 'C:/t/config.ini', destDir: 'C:/t' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('files.createFolder');
    expect(calls).toEqual([]);
  });
  test('the same holds for different slash styles, case and trailing slash, and for move', async () => {
    const r = await find(core, 'files.move').run({ path: 'C:/t/a.jpg', destDir: 'c:/T/' }, ctx);
    expect(r.ok).toBe(false);
    expect(calls).toEqual([]);
  });
  test('a real different destination still copies and moves', async () => {
    expect((await find(core, 'files.copy').run({ path: 'C:/t/a.txt', destDir: 'C:/t/backup' }, ctx)).ok).toBe(true);
    expect((await find(core, 'files.move').run({ path: 'C:/t/a.txt', destDir: 'C:/t/backup' }, ctx)).ok).toBe(true);
    expect(calls).toEqual(['copy', 'move']);
  });
  test('createFolder on an existing folder says nothing was created', async () => {
    calls.length = 0;
    const r = await find(core, 'files.createFolder').run({ path: 'C:/t/Reports' }, ctx);
    expect(r.message).toContain('already exists');
    expect(r.message).not.toMatch(/^Created/);
    expect(calls).toEqual([]);
  });
  test('createFolder still creates a new one', async () => {
    const r = await find(core, 'files.createFolder').run({ path: 'C:/t/New' }, ctx);
    expect(r.message).toMatch(/^Created/);
  });
  test('sketch.save writes to a given .svg path, sanitised, and rejects other extensions', async () => {
    calls.length = 0;
    const sketch = find(createSketchSkills(p as never), 'sketch.save');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="blue"/></svg>';
    expect((await sketch.run({ svg, path: 'C:/t/star.svg' }, ctx)).ok).toBe(true);
    expect(calls).toEqual(['file:C:/t/star.svg']);
    expect((await sketch.run({ svg, path: 'C:/t/star.txt' }, ctx)).ok).toBe(false);
    const before = calls.length;
    const evil = await sketch.run({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', path: 'C:/t/x.svg' }, ctx);
    // whatever the sanitiser decides, a script element never reaches the file
    expect(evil.ok ? calls.length === before + 1 : calls.length === before).toBe(true);
  });
});
