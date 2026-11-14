import { describe, expect, test } from 'vitest';
import { agoText, resumeRowText } from '../src/components/resume-row';

const NOW = Date.parse('2026-11-07T12:00:00Z');
const run = (over: Partial<Parameters<typeof resumeRowText>[0]> = {}) => ({
  id: 'r1',
  goal: 'move the largest file in D:\\Work into D:\\Work\\Big',
  steps: 3,
  stoppedBecause: 'halted',
  updatedAt: NOW - 5 * 60_000,
  ...over,
});

describe('the Resume row', () => {
  test('says what the task was, why and when it stopped, and how far it got', () => {
    expect(resumeRowText(run(), NOW)).toEqual({
      title: 'move the largest file in D:\\Work into D:\\Work\\Big',
      detail: 'Stopped 5 min ago · 3 steps done',
    });
    expect(resumeRowText(run({ stoppedBecause: 'budget', steps: 1 }), NOW).detail).toBe('Ran out of steps 5 min ago · 1 step done');
    expect(resumeRowText(run({ stoppedBecause: 'needs-input', steps: 0 }), NOW).detail).toBe('Waiting for an answer from you 5 min ago · no steps yet');
  });

  test('an unknown or missing reason reads as "interrupted", never as the raw value', () => {
    expect(resumeRowText(run({ stoppedBecause: 'weird<script>' }), NOW).detail).toMatch(/^Interrupted /);
    expect(resumeRowText(run({ stoppedBecause: undefined }), NOW).detail).toMatch(/^Interrupted /);
    expect(resumeRowText(run({ stoppedBecause: 'constructor' }), NOW).detail).toMatch(/^Interrupted /);
  });

  test('a long goal is shortened', () => {
    const t = resumeRowText(run({ goal: 'x'.repeat(200) }), NOW).title;
    expect(t.length).toBe(90);
    expect(t.endsWith('…')).toBe(true);
  });

  test('time ago', () => {
    expect(agoText(NOW - 10_000, NOW)).toBe('just now');
    expect(agoText(NOW - 3 * 3600_000, NOW)).toBe('3 h ago');
    expect(agoText(NOW - 26 * 3600_000, NOW)).toBe('yesterday');
    expect(agoText(NOW - 4 * 86400_000, NOW)).toBe('4 days ago');
  });
});
