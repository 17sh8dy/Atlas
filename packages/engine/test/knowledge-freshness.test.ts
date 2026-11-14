/**
 * P4 (docs/PLAN-2.10.md): knowledge freshness. The pack's build date is known and said; a question about something
 * newer than the pack goes to the live release page when lookups are allowed; when the live page and the pack (or the
 * running app) disagree, the answer says so; and with no live page the reply says what the built-in documentation goes
 * up to instead of passing old text off as current. Pure: no model, no network.
 */
import { describe, expect, it } from 'vitest';
import {
  KnowledgeIndex,
  answerKnowledge,
  askedVersion,
  askedYear,
  classifyIntent,
  disagreementLine,
  faqEntries,
  freshnessOf,
  newestDocumentedRelease,
  parsePack,
  shortVersion,
  sourceLine,
  type KnowledgeChunk,
  type KnowledgeDeps,
  type LiveReading,
} from '../src/knowledge';

const base = (over: Partial<KnowledgeChunk>): KnowledgeChunk => ({
  id: 'x',
  product: 'atlas',
  title: 'T',
  headingPath: ['T'],
  text: 't',
  sourceUrl: 'https://github.com/17sh8dy/Atlas/blob/main/docs/INSTALL.md',
  sourcePath: 'p',
  updated: '2026-10-23',
  status: 'Released',
  origin: 'repo-docs',
  anchor: 'a',
  review: 'approved',
  audience: 'user',
  ...over,
});

const notes = (v: string, text: string) =>
  base({
    id: `atlas/release-notes/${v}.txt#0`,
    title: `Atlas ${v} release notes`,
    headingPath: [`Atlas ${v} release notes`],
    text,
    sourcePath: `17sh8dy/Atlas:release-notes/${v}.txt`,
    sourceUrl: `https://github.com/17sh8dy/Atlas/blob/main/release-notes/${v}.txt`,
  });

const CHUNKS: KnowledgeChunk[] = [
  notes('2.0.1', 'New: faster start.'),
  notes('2.0.2', 'New: Atlas can remember a workflow you did and replay it later.'),
  base({
    id: 'atlas/docs/INSTALL.md#1',
    title: 'Installing Atlas',
    headingPath: ['Installing Atlas', 'Installing on Windows'],
    text: 'Atlas installs on Windows with a signed installer. Run the installer and follow the steps; updates install themselves.',
    sourcePath: '17sh8dy/Atlas:docs/INSTALL.md',
  }),
];

const PACK = { schema: 1, seq: 9, builtAt: '2026-10-25T00:00:00.000Z', chunks: CHUNKS };
const INFO = { source: 'bundled' as const, seq: 9, builtAt: PACK.builtAt };
const parsed = parsePack(JSON.stringify(PACK))!;
const INDEX = new KnowledgeIndex(parsed);

function deps(over: Partial<KnowledgeDeps> = {}): KnowledgeDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    load: async () => ({ info: INFO, index: INDEX, faq: faqEntries(parsed.chunks) }),
    live: async (id) => {
      calls.push(id);
      return null;
    },
    liveAllowed: () => true,
    refreshing: () => true,
    runningVersion: '2.0.5',
    facts: () => ({}),
    now: () => Date.parse('2026-11-07T00:00:00Z'),
    ...over,
  };
}

const release = (title: string): LiveReading => ({
  label: 'the latest Atlas release',
  url: 'https://api.github.com/repos/17sh8dy/Atlas/releases/latest',
  fetchedAtMs: Date.parse('2026-11-07T12:00:00Z'),
  title,
  published: '2026-11-01T00:00:00Z',
  text: '- New: the agent works things out on its own.',
  thin: false,
  isRelease: true,
});

describe('reading versions and years out of a question', () => {
  it('reads a version after a product name, or any three-part version, and nothing that is just a number', () => {
    expect(askedVersion('what is in atlas 2.10')).toBe('2.10.0');
    expect(askedVersion('does v2.0.5 fix it')).toBe('2.0.5');
    expect(askedVersion('is 2.10.1 out')).toBe('2.10.1');
    expect(askedVersion('atlas uses 2.5 gb of memory?')).toBeNull(); // a word between: a quantity, not a version
    expect(askedVersion('how much is 2.5 gb of memory')).toBeNull();
    expect(askedVersion('does it take 1.5 seconds')).toBeNull();
    expect(askedYear('atlas features in 2027')).toBe(2027);
    expect(askedYear('how do i install atlas')).toBeNull();
  });
  it('shortens x.y.0 for display but keeps x.0.0 and patch versions', () => {
    expect(shortVersion('2.10.0')).toBe('2.10');
    expect(shortVersion('2.0.0')).toBe('2.0.0');
    expect(shortVersion('2.0.5')).toBe('2.0.5');
  });
  it("knows the newest release the pack documents", () => {
    expect(newestDocumentedRelease(INDEX, 'atlas')).toBe('2.0.2');
    expect(newestDocumentedRelease(INDEX, 'replay-gg')).toBeNull();
  });
});

describe('is the pack new enough for this question', () => {
  const f = (q: string, running = '2.0.5') => freshnessOf(classifyIntent(q), INDEX, INFO, running).stale;
  it('a version newer than the newest notes, or a year after the build, is newer than the pack', () => {
    expect(f('What is in Atlas 2.10?')).toBe('asked-version');
    expect(f('What did Atlas add in 2027?')).toBe('asked-year');
  });
  it('a version the pack has notes for, or an older one, is not', () => {
    expect(f('What changed in Atlas 2.0.2?')).toBeNull();
    expect(f('What was in Atlas 2.0.1?')).toBeNull();
    expect(f('How do I install Atlas?')).toBeNull();
  });
  it('"what is new" while running a newer Atlas than the pack documents', () => {
    expect(f("What's new in Atlas?")).toBe('running-version');
    expect(f("What's new in Atlas?", '2.0.2')).toBeNull();
  });
  it('a product the pack keeps no release notes for is never judged old by version', () => {
    expect(f('What is in Replay.GG 3.0?')).toBeNull();
  });
});

describe('the build date is always shown', () => {
  it('a bundled pack says when it was built', () => {
    const hit = { chunk: CHUNKS[2]!, score: 5 };
    expect(sourceLine({ hits: [hit], pack: INFO, now: Date.parse('2026-11-07T00:00:00Z') })).toMatch(/bundled, built Oct 2026$/);
  });
});

describe('a question newer than the pack', () => {
  it('reads the live release page when lookups are allowed, and labels it live', async () => {
    const d = deps({ live: async (id) => (d.calls.push(id), release('Atlas 2.10.0 (v2.10.0)')) });
    const r = await answerKnowledge('What is in Atlas 2.10?', d, { modelUsable: false });
    expect(d.calls).toEqual(['atlas-release']);
    expect(r.kind).toBe('say');
    const text = r.kind === 'say' ? r.text : '';
    expect(r.kind === 'say' && r.how).toBe('live');
    expect(text).toContain('Atlas 2.10.0 (v2.10.0), published 2026-11-01');
    expect(text).toMatch(/newer than my built-in documentation, which goes up to Atlas 2\.0\.2/);
    expect(text).toMatch(/Live from the latest Atlas release/);
  });

  it('when the live page has not got that version yet, says so instead of showing an older release as the answer', async () => {
    const d = deps({ live: async () => release('Atlas 2.0.5 (v2.0.5)') });
    const r = await answerKnowledge('What is in Atlas 2.10?', d, { modelUsable: false });
    const text = r.kind === 'say' ? r.text : '';
    expect(text).toMatch(/Atlas 2\.10 is not on the release page yet; the newest published release is 2\.0\.5/);
    expect(text).not.toMatch(/the agent works things out/);
    expect(text).toMatch(/Live from/);
  });

  it('with lookups off, never reads a page and says what the built-in documentation goes up to', async () => {
    const d = deps({ liveAllowed: () => false });
    const r = await answerKnowledge('What is in Atlas 2.10?', d, { modelUsable: false });
    expect(d.calls).toEqual([]);
    const text = r.kind === 'say' ? r.text : '';
    expect(text).toMatch(/My built-in documentation goes up to Atlas 2\.0\.2 and doesn't cover Atlas 2\.10 yet\. Live lookups are off/);
    expect(text).not.toMatch(/Live from/);
  });

  it('when the page cannot be read, says that too', async () => {
    const d = deps({ live: async () => { throw new Error('offline'); } });
    const r = await answerKnowledge('What is in Atlas 2.10?', d, { modelUsable: false });
    expect(r.kind === 'say' && r.text).toMatch(/doesn't cover Atlas 2\.10 yet\. I could not read the live page just now\./);
  });

  it('keeps what the pack does say, labelled as possibly changed, when it still applies', async () => {
    const d = deps({ liveAllowed: () => false });
    const r = await answerKnowledge('How do I install Atlas 2.10?', d, { modelUsable: false });
    const text = r.kind === 'say' ? r.text : '';
    expect(text).toMatch(/doesn't cover Atlas 2\.10 yet/);
    expect(text).toMatch(/What it does say, which may have changed since:/);
    expect(text).toMatch(/signed installer/);
    expect(text).toMatch(/Source: .*bundled, built Oct 2026/);
  });

  it('a model answering still gets the note in its footer and its fallback', async () => {
    const d = deps({ liveAllowed: () => false });
    const r = await answerKnowledge('Why should I install Atlas 2.10?', d, { modelUsable: true });
    expect(r.kind).toBe('ask-model');
    if (r.kind === 'ask-model') {
      expect(r.footer).toMatch(/doesn't cover Atlas 2\.10 yet/);
      expect(r.fallback).toMatch(/doesn't cover Atlas 2\.10 yet/);
    }
  });
});

describe('"what is new" when the pack, the release page and the running app disagree', () => {
  it('the live release is labelled as newer than the built-in notes', async () => {
    const d = deps({ live: async () => release('Atlas 2.0.5 (v2.0.5)') });
    const r = await answerKnowledge("What's new in Atlas?", d, { modelUsable: false });
    const text = r.kind === 'say' ? r.text : '';
    expect(text).toMatch(/This is newer than my built-in documentation, which goes up to Atlas 2\.0\.2\./);
    expect(text).not.toMatch(/You are running/);
  });

  it('a running build newer than the latest published release is called out', async () => {
    const d = deps({ runningVersion: '2.10.0', live: async () => release('Atlas 2.0.5 (v2.0.5)') });
    const r = await answerKnowledge("What's new in Atlas?", d, { modelUsable: false });
    expect(r.kind === 'say' && r.text).toMatch(/You are running 2\.10\.0, which is newer than the latest published release\./);
  });

  it('offline, the newest notes in the pack are shown, but not as "what is new" for a newer app', async () => {
    const d = deps({ live: async () => { throw new Error('offline'); } });
    const r = await answerKnowledge("What's new in Atlas?", d, { modelUsable: false });
    const text = r.kind === 'say' ? r.text : '';
    expect(text).toMatch(/My built-in documentation goes up to Atlas 2\.0\.2 and is older than the Atlas you are running \(2\.0\.5\)\./);
    expect(text).toMatch(/remember a workflow/);
    expect(text).toMatch(/may be out of date: I could not read the live page just now/);
  });

  it('agreeing sources add nothing', () => {
    const fr = freshnessOf(classifyIntent("What's new in Atlas?"), INDEX, INFO, '2.0.2');
    expect(disagreementLine('2.0.2', fr, 'atlas', '2.0.2')).toBe('');
  });
});
