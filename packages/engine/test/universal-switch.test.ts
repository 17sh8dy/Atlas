/** The saved switch: ON by default since 2.10 (Brandon, 2026-11-17); only an explicit off keeps it off. */
import { expect, test } from 'vitest';
import type { Storage } from '@atlas/core';
import { readUniversalAgent, writeUniversalAgent, readUniversalAgentWarned, writeUniversalAgentWarned } from '../../data/src/routing-preference';

const mem = (): Storage & { data: Map<string, unknown> } => {
  const data = new Map<string, unknown>();
  return { data, get: async <T,>(k: string) => data.get(k) as T | undefined, set: async (k: string, v: unknown) => void data.set(k, JSON.parse(JSON.stringify(v))), remove: async (k: string) => void data.delete(k) };
};

test('nothing saved (a fresh install, or an upgrade) reads as ON', async () => {
  expect(await readUniversalAgent(mem())).toBe(true);
});

test('an existing user whose storage already has other preferences, and no choice for this, is ON', async () => {
  const s = mem();
  await s.set('atlas.memory', { facts: [{ kind: 'preference', key: 'routing.cloudPlanning', value: 'true' }] });
  expect(await readUniversalAgent(s)).toBe(true);
});

test('a person who switched it off stays off; on and off both stick', async () => {
  const s = mem();
  await writeUniversalAgent(s, false);
  expect(await readUniversalAgent(s)).toBe(false);
  await writeUniversalAgent(s, true);
  expect(await readUniversalAgent(s)).toBe(true);
  await writeUniversalAgent(s, false);
  expect(await readUniversalAgent(s)).toBe(false);
});

test('the experimental warning is unseen until shown, then stays seen, and does not change the switch', async () => {
  const s = mem();
  await writeUniversalAgent(s, false);
  expect(await readUniversalAgentWarned(s)).toBe(false);
  await writeUniversalAgentWarned(s);
  expect(await readUniversalAgentWarned(s)).toBe(true);
  expect(await readUniversalAgent(s)).toBe(false);
});
