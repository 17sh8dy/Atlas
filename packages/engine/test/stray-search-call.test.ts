/**
 * 2.10: a model that searches with a browsing tool of its own training (gpt-oss sends `web.run` with an empty reply,
 * although no tools were offered) is asking to check first, exactly like a `LOOKUP:` line. Found live on 2026-11-17:
 * gpt-oss:20b failed `u-kestrel` / `h-kestrel-prune` every run with an empty, silent reply.
 * And a reply that is entirely empty is never silent.
 */
import { describe, expect, test } from 'vitest';
import { runTask } from './eval/harness';
import { WEB } from './eval/checks';
import { EMPTY_MODEL_REPLY, lookupFromStrayCalls } from '../src/engine';

describe('lookupFromStrayCalls', () => {
  test('reads the query from the shapes models use', () => {
    expect(lookupFromStrayCalls([{ name: 'browser.search', arguments: { query: 'kestrel cli' } }], 'q')).toBe('kestrel cli');
    expect(lookupFromStrayCalls([{ name: 'web.run', arguments: { search_query: [{ q: 'kestrel dry run' }] } }], 'q')).toBe('kestrel dry run');
    expect(lookupFromStrayCalls([{ name: 'web_search', arguments: '{"q":"from a string"}' }], 'q')).toBe('from a string');
    expect(
      lookupFromStrayCalls([{ name: 'web.run', arguments: { id: 'web.run', commentary: "Searching for 'Kestrel CLI preview changes'" } }], 'q'),
    ).toBe('Kestrel CLI preview changes');
  });

  test('with no query in the call, the person’s own words are searched', () => {
    expect(lookupFromStrayCalls([{ name: 'web.run', arguments: { id: 'web.run' } }], 'How do I preview changes?')).toBe('How do I preview changes?');
  });

  test('a call that is not a search is not a lookup', () => {
    expect(lookupFromStrayCalls([{ name: 'python', arguments: { code: 'print(1)' } }], 'q')).toBeNull();
    expect(lookupFromStrayCalls([], 'q')).toBeNull();
  });
});

describe('through the engine', () => {
  test('an empty reply carrying a web.run call is followed as a lookup, and the question is answered from the sources', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: 'How do I preview changes with the Kestrel CLI?',
      sandbox: { web: WEB },
      model: {
        kind: 'scripted',
        replies: (p) => (prompts.push(p), /Kestrel CLI reference/.test(p) ? 'Run kestrel sync --dry-run to preview changes [1].' : ''),
        calls: (_p, n) => (n === 1 ? [{ name: 'web.run', arguments: { id: 'web.run', commentary: "Searching for 'Kestrel CLI preview changes'" } }] : []),
      },
    });
    try {
      expect(r.sandbox.searches).toEqual(['Kestrel CLI preview changes']);
      expect(r.text).toMatch(/--dry-run/);
      expect(prompts[1]).toMatch(/How do I preview changes with the Kestrel CLI\?/);
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('a reply with words is shown as it is, whatever calls came with it', async () => {
    const r = await runTask({
      request: 'How many legs does a spider have?',
      sandbox: { web: WEB },
      model: { kind: 'scripted', replies: () => 'Eight.', calls: () => [{ name: 'web.run', arguments: { query: 'spider legs' } }] },
    });
    try {
      expect(r.sandbox.searches).toEqual([]);
      expect(r.text).toBe('Eight.');
    } finally {
      r.sandbox.cleanup();
    }
  });

  test('an entirely empty reply is said plainly, never silence', async () => {
    const r = await runTask({
      request: 'How many legs does a spider have?',
      sandbox: { web: WEB },
      model: { kind: 'scripted', replies: () => '' },
    });
    try {
      expect(r.sandbox.searches).toEqual([]);
      expect(r.text).toContain(EMPTY_MODEL_REPLY);
    } finally {
      r.sandbox.cleanup();
    }
  });
});
