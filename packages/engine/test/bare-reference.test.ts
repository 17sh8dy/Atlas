/** An instruction that is only a pronoun, with nothing for it to mean, is asked about, not guessed (2.10). */
import { describe, expect, test } from 'vitest';
import { runTask } from './eval/harness';

describe('bare-pronoun instructions', () => {
  test('"clean it up" with no earlier request asks which thing, and runs nothing', async () => {
    const r = await runTask({ request: 'clean it up', model: { kind: 'scripted', replies: () => '{"done":true,"summary":"x"}' }, sandbox: { files: { 'a.tmp': 'a', 'b.txt': 'b' } } });
    expect(r.text + r.said.join('\n')).toMatch(/which file, folder or thing/i);
    expect(r.after['a.tmp']).toBe('a');
    expect(r.after['b.txt']).toBe('b');
  });
});
