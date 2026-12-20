/**
 * Atlas 2.10 conversation (docs/PLAN-2.10.md, P2), through the real engine and the evaluation sandbox. What must hold:
 *   · the model decides when to check: a `LOOKUP:` reply is never shown, the sources are read, and the ORIGINAL
 *     question is answered from them;
 *   · a question the model simply answers costs no search and no extra model call;
 *   · when the lookup finds nothing, the answer says it could not check (and the model is told not to invent);
 *   · a question about something on this PC goes to the agent, which reads it with Atlas's tools and answers first.
 */
import { describe, expect, test } from 'vitest';
import { runTask } from './eval/harness';
import { WEB } from './eval/checks';

describe('the model decides when to look something up', () => {
  test('LOOKUP is followed, and the question is answered from the sources', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: 'How do I preview changes with the Kestrel CLI?',
      sandbox: { web: WEB },
      model: {
        kind: 'scripted',
        replies: (p) => {
          prompts.push(p);
          return /Kestrel CLI reference/.test(p) ? 'Run kestrel sync --dry-run to preview changes [1].' : 'LOOKUP: kestrel cli preview changes';
        },
      },
    });
    try {
      expect(r.sandbox.searches).toEqual(['kestrel cli preview changes']);
      expect(r.text).toMatch(/--dry-run/);
      expect(r.text).not.toMatch(/LOOKUP/);
      // The evidence prompt asks the person's own question, not the model's search words.
      expect(prompts[1]).toMatch(/How do I preview changes with the Kestrel CLI\?/);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('a question the model knows is answered at once: no search, one model call', async () => {
    const r = await runTask({
      request: 'How many legs does a spider have?',
      sandbox: { web: WEB },
      model: { kind: 'scripted', replies: () => 'Eight.' },
    });
    try {
      expect(r.sandbox.searches).toEqual([]);
      expect(r.modelCalls).toBe(1);
      expect(r.text).toBe('Eight.');
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('offline: the model is told it could not check and must not invent specifics', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: 'How do I preview changes with the Kestrel CLI?',
      sandbox: { web: WEB, offline: true },
      model: { kind: 'scripted', replies: (p) => (prompts.push(p), prompts.length === 1 ? 'LOOKUP: kestrel cli preview' : "I couldn't check that just now.") },
    });
    try {
      expect(prompts[1]).toMatch(/could not reach a web search[\s\S]*Do not invent specific facts/);
      expect(r.text).toMatch(/couldn't check/);
    } finally {
      r.sandbox.cleanup();
    }
  });
});

describe('task continuity', () => {
  test('"what does it say?" after creating a file reaches the agent with the previous request as context', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: ['create a file called plan.txt in {root} containing "step one"', 'what does it say?'],
      mode: 'doItPlus',
      model: {
        kind: 'scripted',
        replies: (p) => {
          prompts.push(p);
          if (!/general task agent/.test(p)) return 'LOOKUP: nothing';
          if (/Goal: create a file/.test(p)) {
            if (/Ran files\.create/.test(p)) return '{"done":true,"summary":"Created plan.txt."}';
            const root = /in (\S*atlas-eval-\S+) containing/.exec(p)?.[1] ?? '';
            return JSON.stringify({ skill: 'files.create', args: { path: `${root}\\plan.txt`, content: 'step one' } });
          }
          if (/Ran files\.readText/.test(p)) return '{"done":true,"summary":"It says: step one."}';
          const path = /“it” means the file (\S+plan\.txt)/.exec(p)?.[1] ?? '';
          return JSON.stringify({ skill: 'files.readText', args: { path } });
        },
      },
    });
    try {
      expect(r.after['plan.txt']).toBe('step one');
      const agent = prompts.find((p) => /Goal: what does it say/.test(p)) ?? '';
      expect(agent).toMatch(/Goal: what does it say\?/);
      // 2.10 short-term memory: state, not a replay — what "it" means (resolved by Atlas, M2), and that creating it is
      // already done.
      expect(agent).toMatch(/Earlier in this conversation: \(Atlas's own record/);
      expect(agent).toMatch(/In the user's request, “it” means the file \S+plan\.txt \(Atlas created 1 request ago; it exists\)/);
      expect(agent).toMatch(/Already done, do not repeat it: Atlas created \S+plan\.txt/);
      expect(agent).toMatch(/The previous request was: “create a file called plan\.txt/);
      expect(r.text).toMatch(/It says: step one/);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('with no previous request, a vague follow-up is not sent to the agent with made-up context', async () => {
    const prompts: string[] = [];
    const r = await runTask({ request: 'fix that', model: { kind: 'scripted', replies: (p) => (prompts.push(p), 'What would you like me to fix?') } });
    try {
      expect(prompts.some((p) => /Earlier in this conversation/.test(p))).toBe(false);
    } finally {
      r.sandbox.cleanup();
    }
  });
});

describe('a question about something on this PC goes to the agent', () => {
  test('it reads the file with Atlas’s own tools and answers with what it read', async () => {
    const r = await runTask({
      request: 'what does {root}\\notes.txt say',
      sandbox: { files: { 'notes.txt': 'Buy milk and call Sam at 5.' } },
      model: {
        kind: 'scripted',
        replies: (p) => {
          if (!/general task agent/.test(p)) return 'I cannot read files on your PC.';
          if (/Ran files\.readText/.test(p)) return '{"done":true,"summary":"It says: buy milk and call Sam at 5."}';
          const path = /Goal: what does (\S+notes\.txt)/.exec(p)?.[1] ?? '';
          return JSON.stringify({ skill: 'files.readText', args: { path } });
        },
      },
    });
    try {
      expect(r.text).toMatch(/^It says: buy milk/m);
      expect(r.text).toMatch(/Based on what I looked at/);
      expect(r.text).not.toMatch(/cannot read files/);
      expect(r.cards).toEqual([]);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('with the Universal Agent off, nothing changes: it is conversation, as before', async () => {
    const r = await runTask({
      request: 'what does {root}\\notes.txt say',
      sandbox: { files: { 'notes.txt': 'x' } },
      universalAgent: false,
      model: { kind: 'scripted', replies: (p) => (/general task agent/.test(p) ? '{"done":true,"summary":"x"}' : 'plain chat reply') },
    });
    try {
      expect(r.text).toBe('plain chat reply');
    } finally {
      r.sandbox.cleanup();
    }
  });
});

describe('short-term memory: ambiguous "it" (2.10 M2)', () => {
  test('two files were just made: "what does it say?" asks which one, and the agent is not started on a guess', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: ['create two files a.txt and b.txt in {root}', 'what does it say?'],
      mode: 'doItPlus',
      model: {
        kind: 'scripted',
        replies: (p) => {
          prompts.push(p);
          if (!/general task agent/.test(p)) return 'LOOKUP: nothing';
          if (/Goal: create two files/.test(p)) {
            const root = /([A-Za-z]:\\\S*?atlas-eval-[A-Za-z0-9]+)/.exec(p)?.[1] ?? '';
            if (/Ran files\.create.*b\.txt/s.test(p)) return '{"done":true,"summary":"Made both."}';
            if (/Ran files\.create/.test(p)) return JSON.stringify({ skill: 'files.create', args: { path: `${root}\\b.txt`, content: 'bee' } });
            return JSON.stringify({ skill: 'files.create', args: { path: `${root}\\a.txt`, content: 'ay' } });
          }
          return '{"done":true,"summary":"guessed"}';
        },
      },
    });
    try {
      expect(r.after['a.txt']).toBe('ay');
      expect(r.after['b.txt']).toBe('bee');
      expect(r.said.join('\n')).toMatch(/\[asked\] Which one do you mean by “it”\?/);
      expect(prompts.some((p) => /Goal: what does it say/.test(p))).toBe(false);
    } finally {
      r.sandbox.cleanup();
    }
  });
});
