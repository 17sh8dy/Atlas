/**
 * From a real session, 2026-12-13: "Type "…" into my open Notepad++ window." was not understood, and the phrase
 * Atlas then suggested failed too, because it was copied with the “ ” Atlas prints around it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Skill } from '@atlas/core';
import { Engine } from '../src/engine';
import { Grammar } from '../src/planner/grammar';
import { createCoreGrammar } from '../src/planner/core-grammar';
import { createExtraGrammar } from '../src/planner/extra-grammar';
import { SkillRegistry } from '../src/skills/registry';
import { WorkingMemory } from '../src/working-memory';
import { unwrapQuoted } from '../src/text/normalize';

function setup(options: { focusWorks?: boolean } = {}) {
  const working = new WorkingMemory();
  const grammar = new Grammar();
  grammar.addMany(createCoreGrammar(working));
  grammar.addMany(createExtraGrammar());
  const focus = vi.fn(async () =>
    options.focusWorks === false ? { ok: false, error: 'No window called that.' } : { ok: true },
  );
  const type = vi.fn(async () => ({ ok: true }));
  const fake = (id: string, run: Skill['run']): Skill => ({
    id, label: id, domain: 'system', description: id, risk: 'safe', params: {}, run,
  });
  const skills = new SkillRegistry({ capabilities: () => [] });
  skills.register(fake('window.focus', focus));
  skills.register(fake('input.typeText', type));
  const engine = new Engine({ skills, grammar, working });
  const io = { say: () => {}, confirm: async () => true, clarify: async () => null } as never;
  const said: string[] = [];
  (io as { say: (m: unknown) => void }).say = (m) => void said.push(JSON.stringify(m));
  return { grammar, engine, io, focus, type, said };
}

const steps = (text: string) => setup().grammar.parse(text)?.steps.map((s) => [s.skill, s.args]);

describe('typing into a window', () => {
  it('focuses the named window, then types', () => {
    expect(steps('Type "Hello, my name is bob and i LOVE pancakes!" into my open Notepad++ window.')).toEqual([
      ['window.focus', { name: 'Notepad++' }],
      ['input.typeText', { text: 'Hello, my name is bob and i LOVE pancakes!' }],
    ]);
    expect(steps('type "hi" in discord')?.[0]).toEqual(['window.focus', { name: 'discord' }]);
  });

  it('leaves a named field to the field rule', () => {
    expect(steps('type "hello" into the search field in the notepad window')?.[0]?.[0]).toBe('uia.typeInto');
    expect(steps('type "hello" into the search field')?.[0]?.[0]).not.toBe('window.focus');
  });

  it('types nothing when the window cannot be found', async () => {
    const s = setup({ focusWorks: false });
    await s.engine.ask('type "hi" into my notepad window', s.io);
    expect(s.focus).toHaveBeenCalled();
    expect(s.type).not.toHaveBeenCalled();
  });
});

describe('a phrase copied with the quotes Atlas prints around it', () => {
  it('is read as the sentence inside', async () => {
    const s = setup();
    await s.engine.ask('“type "hi" into my notepad window”', s.io);
    expect(s.type).toHaveBeenCalled();
  });

  it('only loses a pair that wraps the whole message', () => {
    expect(unwrapQuoted('“open notepad”')).toBe('open notepad');
    expect(unwrapQuoted('“type “hi” into notepad”')).toBe('type “hi” into notepad');
    expect(unwrapQuoted('“hello” and “bye”')).toBe('“hello” and “bye”');
    expect(unwrapQuoted('say “hello”')).toBe('say “hello”');
  });
});
