/** Short-term memory M5: the person can see what Atlas is keeping in mind, and clear it. */
import { describe, expect, test } from 'vitest';
import { runTask } from './eval/harness';

/** An agent that creates the file it is asked for, then says done; anything else is not a planner's job here. */
const SCRIPTED = {
  kind: 'scripted' as const,
  replies: (p: string) => {
    if (!/general task agent/.test(p)) return 'LOOKUP: nothing';
    if (/Ran files\.create/.test(p)) return '{"done":true,"summary":"Created plan.txt."}';
    const root = /([A-Za-z]:\\\S*?atlas-eval-[A-Za-z0-9]+)/.exec(p)?.[1] ?? '';
    return JSON.stringify({ skill: 'files.create', args: { path: `${root}\\plan.txt`, content: 'step one' } });
  },
};

describe('"what are you keeping in mind?" and "forget that"', () => {
  test('lists what was done, in plain words, and says it is not saved to disk', async () => {
    const r = await runTask({ request: ['create a file called plan.txt in {root} containing "step one"', 'what are you keeping in mind?'], model: SCRIPTED });
    try {
      const text = r.said.join('\n');
      expect(text).toMatch(/Here's what I'm keeping in mind from this conversation/);
      expect(text).toMatch(/never saved to disk/);
      expect(text).toMatch(/Created \S+plan\.txt \(there now\)/);
      expect(text).toMatch(/the last 1 thing you asked/);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('"forget that" clears it: afterwards nothing is kept in mind', async () => {
    const r = await runTask({ request: ['create a file called plan.txt in {root} containing "step one"', 'forget that', 'what are you keeping in mind?'], model: SCRIPTED });
    try {
      const text = r.said.join('\n');
      expect(text).toMatch(/I've let go of what we were just doing/);
      expect(text).toMatch(/Nothing right now/);
      // Forgetting the conversation never touches the machine: the file stays.
      expect(r.after['plan.txt']).toBe('step one');
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('nothing yet: says so', async () => {
    const r = await runTask({ request: 'what are you keeping in mind?', model: SCRIPTED });
    try {
      expect(r.said.join('\n')).toMatch(/Nothing right now/);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('long-term memory phrases are not taken: "forget that my work folder …" and "what do you remember" keep their rules', async () => {
    const { CLEAR_SHORT_TERM: CLEAR, SHOW_SHORT_TERM: SHOW } = await import('../src/engine');
    expect(CLEAR.test('forget that my work folder is D:\\Dev')).toBe(false);
    expect(SHOW.test('what do you remember')).toBe(false);
    expect(CLEAR.test('forget that')).toBe(true);
    expect(CLEAR.test('okay, forget it')).toBe(true);
    expect(SHOW.test("what's on your mind?")).toBe(true);
    expect(SHOW.test('what do you remember about this conversation?')).toBe(true);
  });
});
