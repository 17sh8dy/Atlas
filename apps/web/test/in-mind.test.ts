import { describe, expect, test } from 'vitest';
import { inMindView } from '../src/components/in-mind';

const base = { request: 3, turns: [], objects: [], decisions: [], open: [] };

describe('the Keeping in mind panel', () => {
  test('empty when there is nothing', () => {
    expect(inMindView(base).empty).toBe(true);
  });

  test('shows what happened to each thing, by name, with the full path kept for the tooltip', () => {
    const v = inMindView({
      ...base,
      turns: [{ role: 'user', request: 1 }, { role: 'assistant', request: 1 }, { role: 'user', request: 2 }],
      objects: [
        { kind: 'file', ref: 'D:\\Work\\done\\report.txt', how: 'moved-to', ok: true, exists: true },
        { kind: 'folder', ref: 'D:\\Work\\done', how: 'used', ok: true, exists: true },
        { kind: 'file', ref: 'D:\\Work\\x.txt', how: 'created', ok: false },
        { kind: 'file', ref: 'D:\\Work\\plan.txt', how: 'created', ok: true, exists: true, verified: true },
      ],
      decisions: ['said no to “Delete 2 files?”'],
      open: ['run the tests'],
    });
    expect(v.empty).toBe(false);
    expect(v.rows).toEqual([
      { what: 'Moved here', ref: 'D:\\Work\\done\\report.txt', name: 'report.txt', state: 'there now' },
      { what: "Tried to create — didn't work", ref: 'D:\\Work\\x.txt', name: 'x.txt', state: '' },
      { what: 'Created', ref: 'D:\\Work\\plan.txt', name: 'plan.txt', state: 'checked' },
    ]);
    expect(v.decisions).toEqual(['You said no to “Delete 2 files?”']);
    expect(v.open).toEqual(['run the tests']);
    expect(v.turnsNote).toBe('Plus the last 2 things you asked, so a follow-up makes sense.');
  });
});
