/**
 * Detailed prompts (Brandon, 2026-12-20). Three long, numbered requests each became one or more unrelated ready-made
 * actions, because anything over 600 characters was kept from the agent. These are those three messages as sent.
 */
import { afterEach, describe, expect, test } from 'vitest';
import type { Skill } from '@atlas/core';
import { aboutThisMachine, isDetailedBrief, shouldRouteToAgent } from '../src/universal/router';
import { assess, shelfFor, vetDestructive } from '../src/universal/loop';
import { CapabilityIndex } from '../src/capabilities';
import { SkillRegistry } from '../src/skills/registry';
import { everySkill } from './helpers/every-skill';
import { runTask, type RunRecord } from './eval/harness';

const INVESTIGATE = `You are operating inside D:\\Dev\\Atlas - test - stuff.

Your task is to investigate this directory and determine what it contains, what its purpose appears to be, and whether anything could be improved.

Requirements:

1. Inspect the directory and its contents.
2. Identify the project's structure and explain what the files appear to do.
3. Look for inconsistencies, missing components, bugs, or unnecessary complexity.
4. Identify the 3 most valuable improvements.
5. Implement the single most valuable improvement you can safely make.
6. Do not delete files, overwrite user work, or make destructive changes.
7. Verify your changes actually work.
8. Report what you discovered, what you changed, what you tested, and what remains uncertain.

Important:
- Do not pretend you inspected something you did not.
- Do not invent functionality or test results.
- If the directory is empty or you cannot access it, explain that honestly.
- Work independently and use your reasoning to decide what matters most.`;

const TASKBOARD = `You are working in D:\\Dev\\Atlas - test - stuff.

The directory is currently empty.

Your task is to CREATE a complete, functional application from scratch.

Build a polished, interactive desktop-style web application called Nova Taskboard.

Requirements:
- Create all necessary project files yourself.
- Use HTML, CSS, and JavaScript. No frameworks or package installation required.
- Users must be able to create tasks, edit them, delete them, and mark them as completed.
- Include task categories, priority levels, and a working search function.
- Persist tasks using localStorage so they survive page refreshes.

Execution rules:
1. Do not just describe what you plan to do.
2. Actually create the files in the specified directory.
3. Implement the complete application.
4. Test the JavaScript for syntax errors and verify the main functionality.
5. If you can launch a browser, open the application and inspect it.
6. Do not claim tests passed unless you actually ran them.
7. Report the exact files created and how I can run the application.`;

const WHY_FAILED = `Investigate why you failed to create the directory D:\\Dev\\Atlas - test - stuff.

Do not simply retry the same operation.

1. Inspect your filesystem tools and determine how directory creation is actually performed.
2. Identify the exact error or failure mechanism.
3. Check whether the path exists, whether its parent exists, and whether your execution environment has filesystem access.
4. Verify that you can create and write a test file in the target directory.
5. Once verified, create a small Python project in that directory and run it.

Do not invent an error message or claim success without verification.`;

const reg = new SkillRegistry({ capabilities: () => ['fs', 'files', 'storage', 'network', 'ai', 'devtools', 'system', 'apps'] as never });
reg.registerMany(everySkill(undefined, undefined, reg));
const index = new CapabilityIndex(reg);

describe('which messages are a detailed brief', () => {
  test.each([['investigate', INVESTIGATE], ['taskboard', TASKBOARD], ['why it failed', WHY_FAILED]])('%s goes to the agent', (_n, text) => {
    expect(isDetailedBrief(text)).toBe(true);
    expect(shouldRouteToAgent(text, index).route).toBe(true);
  });

  test('a short list counts, with or without a path', () => {
    expect(isDetailedBrief('Build a web app called Notes.\n1. Use HTML\n2. Add search\n3. Save to localStorage')).toBe(true);
    expect(isDetailedBrief('Create these in D:\\Dev\\x:\n- a.txt\n- b.txt\n- c.txt')).toBe(true);
  });

  test.each([
    ['ordinary requests', 'open steam and then play some music'],
    ['a short request with a path', 'create a folder called notes in D:\\Dev'],
    ['writing, however it is listed', 'Write a poem about the sea:\n1. four verses\n2. no rhymes\n3. mention a file'],
    ['a question with a list', 'Find which is better for a website?\n1. red\n2. blue\n3. green, or is there another option?'],
    ['a pasted article', `Here is something I read today. ${'The harbour was quiet and the boats did not move. '.repeat(20)}`],
    ['a pasted log', `npm ERR! code ELIFECYCLE at C:\\Users\\me\\app ${'npm ERR! errno 1 and nothing else of note here '.repeat(20)}`],
  ])('not a brief: %s', (_n, text) => {
    expect(isDetailedBrief(text)).toBe(false);
  });

  test('a long message that is not a job is still not routed', () => {
    const article = `My project at home. ${'The harbour was quiet and the boats did not move. '.repeat(20)}`;
    expect(shouldRouteToAgent(article, index).route).toBe(false);
    expect(aboutThisMachine(article)).toBe(false);
  });
});

describe('what the agent is given for a brief', () => {
  test('building something new has the tools that create files', () => {
    const shelf = shelfFor(TASKBOARD, { skills: reg });
    expect(shelf).toContain('files.create');
    expect(shelf).toContain('files.createFolder');
    expect(shelfFor(INVESTIGATE, { skills: reg })).toContain('files.list');
    expect(shelfFor('fix the bug in D:\\Dev\\app', { skills: reg })).not.toContain('files.create');
  });

  test('a choice about HOW to build is not refused; one about WHAT to remove still is', () => {
    expect(vetDestructive(reg.get('project.scaffold'), { template: 'vanilla' }, TASKBOARD)).toBeNull();
    expect(vetDestructive(reg.get('build.run'), { system: 'npm' }, TASKBOARD)).toBeNull();
    expect(vetDestructive(reg.get('system.power'), { action: 'shutdown' }, TASKBOARD)).toMatch(/never mentions/);
    expect(vetDestructive(reg.get('project.deploy'), { target: 'vercel' }, TASKBOARD)).toMatch(/never mentions/);
  });

  test('a brief is never reported as confirmed, nor quoted back whole as "not done"', () => {
    const wrote = { skill: 'files.create', args: { path: 'D:\\Dev\\Atlas - test - stuff\\index.html' }, ok: true, summary: '', verified: 'confirmed' } as never;
    expect(assess(TASKBOARD, [wrote], index, { skills: reg })).toEqual({ completion: 'reported', unmet: [] });
    expect(assess(TASKBOARD, [], index, { skills: reg })).toEqual({ completion: 'nothing', unmet: ['what you asked for'] });
    const elsewhere = { skill: 'files.create', args: { path: 'C:\\x\\index.html' }, ok: true, summary: '' } as never;
    expect(assess(TASKBOARD, [elsewhere], index, { skills: reg }).completion).toBe('partial');
  });
});

describe('through the real engine', () => {
  let r: RunRecord | undefined;
  afterEach(() => r?.sandbox.cleanup());
  const here = (t: string) => t.replaceAll('D:\\Dev', '{root}');
  const folder = { 'Atlas - test - stuff/.gitkeep': '' };

  test('the taskboard brief: no one-shot plan, new files are written, and "done" is questioned once', async () => {
    const prompts: string[] = [];
    r = await runTask({
      request: here(TASKBOARD),
      sandbox: { files: folder },
      mode: 'doItPlus',
      model: {
        kind: 'scripted',
        replies: (prompt, call) => {
          prompts.push(prompt);
          const dir = /[A-Za-z]:\\[^\n]*?atlas-eval-[^\\\s]+/.exec(prompt)![0].replace(/\\/g, '\\\\') + '\\\\Atlas - test - stuff';
          if (call === 1) return `{"skill":"code.write","args":{"path":"${dir}\\\\index.html","content":"<h1>Nova Taskboard</h1>"}}`;
          if (call === 2) return `{"skill":"files.create","args":{"path":"${dir}\\\\app.js","content":"console.log(1)"}}`;
          if (call === 3) return `{"skill":"project.check","args":{"path":"${dir}"}}`;
          return '{"done":true,"summary":"Created index.html and app.js."}';
        },
      },
    });
    expect(prompts[0]).not.toContain('Turn the user request into');
    expect(r.steps[0]!.skill).toBe('agent.solve');
    expect(r.after['Atlas - test - stuff/index.html']).toBe('<h1>Nova Taskboard</h1>');
    expect(r.after['Atlas - test - stuff/app.js']).toContain('console.log(1)');
    expect(prompts.filter((p) => p.includes("go through the goal's requirements one by one")).length).toBeGreaterThan(0);
    expect(r.text).not.toContain('Not done');
  });

  test('a step that keeps failing: warned once, and the report it had already written is not lost', async () => {
    const prompts: string[] = [];
    r = await runTask({
      request: here(WHY_FAILED),
      sandbox: { files: folder },
      mode: 'doItPlus',
      model: {
        kind: 'scripted',
        replies: (prompt, call) => {
          prompts.push(prompt);
          const dir = /[A-Za-z]:\\[^\n]*?atlas-eval-[^\\\s]+/.exec(prompt)![0].replace(/\\/g, '\\\\') + '\\\\Atlas - test - stuff';
          if (call === 1) return `{"skill":"files.list","args":{"path":"${dir}"}}`;
          if (call === 3) return '{"done":true,"summary":"The folder was already there."}';
          return `{"skill":"script.python","args":{"path":"${dir}","file":"main.py"}}`;
        },
      },
    });
    expect(prompts.some((p) => p.includes('already failed, so it was not run again'))).toBe(true);
    expect(r.text).toContain('already failed — stopping');
    expect(r.text).toContain('The folder was already there.');
  });

  test('re-reading in circles instead of saying "done" still gets the requirements check, once', async () => {
    const prompts: string[] = [];
    r = await runTask({
      request: here(TASKBOARD),
      sandbox: { files: folder },
      mode: 'doItPlus',
      model: {
        kind: 'scripted',
        replies: (prompt, call) => {
          prompts.push(prompt);
          const dir = /[A-Za-z]:\\[^\n]*?atlas-eval-[^\\\s]+/.exec(prompt)![0].replace(/\\/g, '\\\\') + '\\\\Atlas - test - stuff';
          if (call === 1) return `{"skill":"files.create","args":{"path":"${dir}\\\\index.html","content":"<h1>x</h1>"}}`;
          return `{"skill":"files.list","args":{"path":"${dir}"}}`;
        },
      },
    });
    expect(prompts.some((p) => p.includes('You keep looking at things you have already seen'))).toBe(true);
    expect(prompts.length).toBeLessThan(12);
  });

  test('with the Universal Agent off, nothing about a brief changes', async () => {
    const prompts: string[] = [];
    r = await runTask({ request: here(TASKBOARD), sandbox: { files: folder }, universalAgent: false, model: { kind: 'scripted', replies: (p) => (prompts.push(p), '{"steps":[]}') } });
    expect(prompts[0]).toContain('Turn the user request into');
  });
});

test('code.write: creates a missing file, and passes on why it could not', async () => {
  const make = (createFile: unknown): Skill =>
    everySkill({ readTextFile: async () => { throw new Error('gone'); }, writeTextFile: async () => { throw new Error("That file doesn't exist yet — create it first."); }, createFile } as never).find((s) => s.id === 'code.write')!;
  const args = { path: 'D:\\x\\new.js', content: 'a' };
  expect(await make(async () => true).run(args, {} as never)).toMatchObject({ ok: true, message: expect.stringContaining('Created new.js') });
  const refused = await make(async () => { throw new Error('That path is outside the folders Atlas can touch.'); }).run(args, {} as never);
  expect(refused).toMatchObject({ ok: false, error: 'That path is outside the folders Atlas can touch.' });
});
