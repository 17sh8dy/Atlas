/**
 * Two general fixes found by the independent eval set (2026-12-04), tested without any model:
 *  - a plan step naming an action that does not exist ends the turn WITH a reply (it used to end with none);
 *  - a "/" in a new file's name ("PC Specs 12/3/26") is part of the name, not folders: it becomes "-", and the user is told.
 */
import { expect, test } from 'vitest';
import type { Plan, SkillContext } from '@atlas/core';
import { SkillRegistry } from '../src/skills/registry';
import { Executor } from '../src/planner/executor';
import { createCoreSkills } from '../src/skills/core-skills';
import { WorkingMemory } from '../src/working-memory';

const sink = () => {
  const said: string[] = [];
  return { said, ctx: { say: (t: string) => said.push(t), confirm: async () => true } as unknown as SkillContext };
};

test('a step naming a missing action says so', async () => {
  const registry = new SkillRegistry({ capabilities: () => [] });
  const { said, ctx } = sink();
  const plan = { source: 'grammar', intent: 'x', steps: [{ skill: 'nope.run', args: {} }], confidence: 1 } as unknown as Plan;
  const out = await new Executor(registry).run(plan, ctx, {});
  expect(out.ok).toBe(false);
  expect(said.join('\n')).toMatch(/nope\.run/);
});

const BOX = 'C:\\Box';

function createWith(existingDirs: string[]) {
  const made: string[] = [];
  const platform = {
    createFile: async (p: string) => (made.push(p), true),
    pathInfo: async (p: string) => {
      if (!existingDirs.includes(p)) throw new Error('No such folder');
      return { isDirectory: true };
    },
  };
  const registry = new SkillRegistry({ capabilities: () => ['fs'] });
  const skill = createCoreSkills(platform as never, new WorkingMemory() as never, registry).find((s) => s.id === 'files.create')!;
  return { made, run: (path: string) => skill.run({ path }, { say() {}, confirm: async () => true } as unknown as SkillContext) };
}

test('a slash in a new file name becomes "-" when the folder before it exists', async () => {
  const { made, run } = createWith([BOX]);
  const r = await run(`${BOX}\\PC Specs 12/3/26`);
  expect(made).toEqual([`${BOX}\\PC Specs 12-3-26`]);
  expect((r as { message: string }).message).toMatch(/Created PC Specs 12-3-26\..*“\/”/);
});

test('a plain path is left alone', async () => {
  const { made, run } = createWith([BOX]);
  await run(`${BOX}\\notes.txt`);
  expect(made).toEqual([`${BOX}\\notes.txt`]);
});

test('an all-forward-slash path is left alone', async () => {
  const { made, run } = createWith([BOX]);
  await run('C:/Box/sub/notes.txt');
  expect(made).toEqual(['C:/Box/sub/notes.txt']);
});
