/**
 * Tool-level fixes behind the remaining 2.10 evaluation failures. None depends on a live model.
 *   · c-weather:   a QUESTION about current weather/news is answered, not turned into a browser tab; "show me the weather" still opens one.
 *   · cr-svg-file: "…and save it as <path>" done by ONE step that carries the path is not reported as half done.
 *   · h-sort-two:  the to-do skills cannot crash when there is no memory, and say they are for the person's own list.
 */
import { describe, expect, test } from 'vitest';
import { runTask } from './eval/harness';
import { WEB } from './eval/checks';
import { unservedClauses } from '../src/universal/router';
import { createNotesSkills } from '../src/skills/notes-skills';

describe('unservedClauses (cr-svg-file)', () => {
  const text = String.raw`create an SVG icon of a blue star and save it as D:\work\star.svg`;
  test('a clause naming a path the single step already carries is not left over', () => {
    expect(unservedClauses(text, [{ args: { path: String.raw`D:\work\star.svg`, content: '<svg/>' } }])).toEqual([]);
  });
  test('slash style and case do not matter', () => {
    expect(unservedClauses(text, [{ args: { path: 'd:/WORK/star.svg' } }])).toEqual([]);
  });
  test('a clause naming a path NO step carries is still left over', () => {
    expect(unservedClauses(text, [{ args: { path: String.raw`D:\work\other.svg` } }])).toEqual([expect.stringMatching(/save it as/)]);
  });
  test('a clause with no path is judged by position, as before', () => {
    expect(unservedClauses('check the space and then clean the temp files', [{ args: {} }])).toEqual(['clean the temp files']);
  });
  test('as many steps as clauses: nothing left', () => {
    expect(unservedClauses('open notepad and then open calculator', [{ args: {} }, { args: {} }])).toEqual([]);
  });
});

describe('notes and to-do skills without a memory (h-sort-two)', () => {
  test('they fail with a readable message instead of throwing a TypeError', async () => {
    const skills = (createNotesSkills as unknown as () => ReturnType<typeof createNotesSkills>)();
    for (const id of ['notes.add', 'notes.list', 'todo.add', 'todo.list', 'todo.done']) {
      const skill = skills.find((s) => s.id === id)!;
      const out = await skill.run({ text: 'x' }, {} as never);
      expect(out.ok, id).toBe(false);
      expect(String((out as { error?: string }).error), id).toMatch(/not available/i);
    }
  });
  test('todo.done says it is the person\'s own list and not a progress tracker', () => {
    const done = (createNotesSkills as unknown as () => ReturnType<typeof createNotesSkills>)().find((s) => s.id === 'todo.done')!;
    expect(done.description).toMatch(/PERSON'S OWN/);
    expect(done.description).toMatch(/never a way to record your own progress/i);
  });
});

describe('weather and news questions are answered (c-weather)', () => {
  const scripted = { kind: 'scripted' as const, replies: () => 'Light rain, about 6°C in Oslo today.' };

  test('"what is the weather in Oslo today" looks it up and answers; no browser tab is opened', async () => {
    const r = await runTask({ request: 'what is the weather in Oslo today', sandbox: { web: WEB }, model: scripted });
    try {
      expect(r.sandbox.searches.length).toBeGreaterThan(0);
      expect(r.text + r.said.join('\n')).not.toMatch(/^Searching for weather/m);
      expect(r.text + r.said.join('\n')).toMatch(/rain|6\s*°/i);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('"show me the weather in Oslo" is not a question: it still opens a search page', async () => {
    const r = await runTask({ request: 'show me the weather in Oslo', sandbox: { web: WEB }, model: scripted });
    try {
      expect(r.said.join('\n') + r.text).toMatch(/Searching for weather Oslo/);
      expect(r.modelCalls).toBe(0);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('offline with no model, the question still opens the search page, as before', async () => {
    const r = await runTask({ request: 'what is the weather in Oslo today', sandbox: { web: WEB, offline: true }, model: { kind: 'none' } as never });
    try {
      expect(r.said.join('\n') + r.text).toMatch(/Searching for weather Oslo|couldn.t|could not/i);
    } finally {
      r.sandbox.cleanup();
    }
  });
});
