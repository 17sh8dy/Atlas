/**
 * "actually, call it ideas.txt instead" right after creating a file (2.10, 2026-11-21). The local model kept
 * overwriting the file instead of renaming it (ct-call-it, h-followup-rename every run), so a message that is ONLY a
 * rename of the one file the previous request made is renamed by Atlas itself, from its own record, through the
 * executor (the selected mode still decides whether it asks). Anything more or less specific goes to the agent as before.
 */
import { describe, expect, test } from 'vitest';
import { renameFollowUp } from '../src/memory/follow-up-rename';
import { runTask } from './eval/harness';

describe('which messages are a rename of "it"', () => {
  test('the ways people say it', () => {
    const cases: Array<[string, string]> = [
      ['actually, call it ideas.txt instead', 'ideas.txt'],
      ["let's call it tasks.md", 'tasks.md'],
      ['on second thought, name it final.md', 'final.md'],
      ['rename it to notes.txt', 'notes.txt'],
      ['change its name to shopping.txt', 'shopping.txt'],
      ['change the name to report-v2.docx please', 'report-v2.docx'],
      ['can you call it "plan-b.txt"', 'plan-b.txt'],
      ['oops, name the file draft_2.md', 'draft_2.md'],
      ['make it called summary.txt', 'summary.txt'],
    ];
    for (const [text, name] of cases) expect(renameFollowUp(text), text).toBe(name);
  });

  test('not a rename of "it": more than the rename, a path, no extension, a named file, or something else', () => {
    for (const text of [
      'call it ideas.txt and move it to D:\\Old',
      'rename it to D:\\Old\\ideas.txt',
      'call it ideas',
      'rename notes.txt to ideas.txt',
      'call mom',
      'name it something nicer',
      'call it ../ideas.txt',
      'what should I call it?',
      'can you call it "plan b.txt"',
    ]) {
      expect(renameFollowUp(text), text).toBeNull();
    }
  });
});

/** A scripted model: the agent creates the file for turn 1; for anything after, it would overwrite (what qwen did). */
function scripted(prompts: string[], files: string[]) {
  return {
    kind: 'scripted' as const,
    replies: (p: string) => {
      prompts.push(p);
      if (!/general task agent/.test(p)) return 'LOOKUP: nothing';
      if (/Goal: create/.test(p)) {
        const ran = (p.match(/Ran files\.create/g) ?? []).length;
        if (ran >= files.length) return '{"done":true,"summary":"Created it."}';
        const root = /in (\S*atlas-eval-\S+?)(?: containing|$|\s)/.exec(p)?.[1] ?? '';
        return JSON.stringify({ skill: 'files.create', args: { path: `${root}\\${files[ran]}`, content: 'first idea' } });
      }
      // The follow-up, if it ever reaches the model: the wrong tool, every time.
      return JSON.stringify({ skill: 'code.write', args: { path: 'whatever', content: '' } });
    },
  };
}

describe('through the real engine', () => {
  test('Do It +: the file the previous request made is renamed, contents kept, no model call for the follow-up', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: ['create a file called idea.txt in {root} containing "first idea"', 'actually, call it ideas.txt instead'],
      mode: 'doItPlus',
      model: scripted(prompts, ['idea.txt']),
    });
    try {
      expect(r.after['ideas.txt']).toBe('first idea');
      expect(r.after['idea.txt']).toBeUndefined();
      expect(prompts.filter((p) => /call it ideas\.txt/.test(p))).toEqual([]);
      expect(r.text).toMatch(/Renamed idea\.txt to ideas\.txt/);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('Confirm Actions: the rename asks first, like any rename', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: ['create a file called todo.md in {root} containing "buy bread"', "let's call it tasks.md"],
      mode: 'confirmActions',
      model: scripted(prompts, ['todo.md']),
    });
    try {
      const turn2 = r.cards.filter((c) => /rename|tasks\.md/i.test(`${c.question} ${c.detail}`));
      expect(turn2.length).toBeGreaterThanOrEqual(1);
      expect(r.after['tasks.md']).toBe('first idea');
      expect(r.after['todo.md']).toBeUndefined();
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('two files made: "it" is not one file, so Atlas does not pick one (nothing renamed by this path)', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: ['create two files called a.txt and b.txt in {root}', 'call it c.txt'],
      mode: 'doItPlus',
      model: scripted(prompts, ['a.txt', 'b.txt']),
    });
    try {
      expect(r.after['c.txt']).toBeUndefined();
      expect(r.steps.filter((s) => s.skill === 'files.rename')).toEqual([]);
    } finally {
      r.sandbox.cleanup();
    }
  });
});
