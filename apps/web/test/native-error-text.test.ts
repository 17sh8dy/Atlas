import { expect, test, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {}, convertFileSrc: (p: string) => p }));

import { createTauriPlatform } from '@atlas/platform';

/** The native side refuses with a bare string; callers only show `.message` of an Error (2026-12-20). */
test('a native refusal arrives as an Error with its own words', async () => {
  invoke.mockRejectedValueOnce('Something is already there.');
  const failed = await createTauriPlatform().createFolder!('D:\\Dev\\x').catch((e: unknown) => e);
  expect(failed).toBeInstanceOf(Error);
  expect((failed as Error).message).toBe('Something is already there.');
  expect(invoke).toHaveBeenCalledWith('create_folder', { path: 'D:\\Dev\\x' });
});
