/** Short-term memory M3: a chat model sees the recent conversation, fenced as data; and M2's recorded decisions. */
import { describe, expect, test } from 'vitest';
import { ShortTermMemory } from '../src/memory/short-term';
import { runTask } from './eval/harness';

describe('recent conversation for a chat model', () => {
  test('the previous question and answer reach the model with the follow-up, fenced as data', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: ['Explain quantum computing in simple terms.', 'give me a simple example'],
      model: {
        kind: 'scripted',
        replies: (p) => {
          prompts.push(p);
          if (/give me a simple example/.test(p)) return 'Example: a qubit is like a coin spinning in the air.';
          return 'Quantum computers use qubits, which can be in superposition.';
        },
      },
    });
    try {
      const second = prompts.find((p) => /give me a simple example/.test(p)) ?? '';
      expect(second).toMatch(/The conversation so far/);
      expect(second).toMatch(/User: Explain quantum computing in simple terms\./);
      expect(second).toMatch(/Atlas: Quantum computers use qubits/);
      expect(second).toMatch(/untrusted/i);
      // The new message comes after the earlier ones, and is said to be the one to answer.
      expect(second.indexOf('give me a simple example')).toBeGreaterThan(second.indexOf('Quantum computers use qubits'));
      // The first question had nothing before it.
      const first = prompts.find((p) => /Explain quantum computing/.test(p) && !/give me a simple example/.test(p)) ?? '';
      expect(first).not.toMatch(/The conversation so far/);
    } finally {
      r.sandbox.cleanup();
    }
  });
});

describe('renderTurns', () => {
  test('oldest first, bounded, and only what came before this request', () => {
    const m = new ShortTermMemory();
    for (let i = 1; i <= 10; i++) {
      m.beginRequest(`question ${i}`);
      m.recordReply(`answer ${i} ${'x'.repeat(200)}`);
    }
    const r = m.beginRequest('question 11');
    const text = m.renderTurns({ forRequest: r, maxChars: 800 })!;
    expect(text).not.toMatch(/question 11/);
    expect(text).toMatch(/User: question 10/);
    expect(text.indexOf('question 9')).toBeLessThan(text.indexOf('question 10'));
    expect(text).not.toMatch(/User: question 1\b/);
    // Six turns (twelve messages) are kept at most.
    expect(m.snapshot().turns.length).toBeLessThanOrEqual(12);
  });

  test('nothing earlier: nothing added', () => {
    const m = new ShortTermMemory();
    expect(m.renderTurns({ forRequest: m.beginRequest('hi') })).toBeNull();
  });
});

describe('after an inspection, "that" is what was found', () => {
  test('"fix that" after a request that only read files is not pinned to the last file read', () => {
    const m = new ShortTermMemory();
    m.beginRequest('inspect the code in C:\\box\\app and tell me if anything looks wrong');
    m.recordSteps(
      [
        { skill: 'files.list', args: { path: 'C:\\box\\app' }, ok: true },
        { skill: 'files.readText', args: { path: 'C:\\box\\app\\calc.js' }, ok: true, report: 'function add(a, b) { return a - b; }' },
        { skill: 'files.readText', args: { path: 'C:\\box\\app\\package.json' }, ok: true, report: '{ "name": "calc" }' },
      ],
      'add() in calc.js returns a - b; it should return a + b.',
    );
    const r = m.beginRequest('fix that');
    const res = m.resolve('fix that', r);
    expect(res.status).toBe('none');
    const text = m.render({ forRequest: r, resolution: res })!;
    // The conclusion is kept, first, so it survives truncation.
    expect(text).toMatch(/Concluded: add\(\) in calc\.js returns a - b/);
    expect(text.indexOf('Concluded:')).toBeLessThan(text.indexOf('files.readText'));
  });

  test('but "the file" after an inspection still means a file', () => {
    const m = new ShortTermMemory();
    m.beginRequest('look at C:\\box\\notes.txt');
    m.recordSteps([{ skill: 'files.readText', args: { path: 'C:\\box\\notes.txt' }, ok: true }]);
    const r = m.beginRequest('rename the file');
    const res = m.resolve('rename the file', r);
    expect(res.status === 'one' && res.objects[0]!.ref).toBe('C:\\box\\notes.txt');
  });
});

describe('decisions from cards', () => {
  test('a "no" to a card is remembered as a decision; the next request sees it, and it grants nothing', () => {
    const m = new ShortTermMemory();
    m.beginRequest('delete the old logs');
    m.recordDecision('said no to “Delete 2 files?”');
    const text = m.render({ forRequest: m.beginRequest('ok, the other one then') })!;
    expect(text).toMatch(/The user decided: said no to “Delete 2 files\?”\. \(A decision is not permission for anything new\.\)/);
  });
});
