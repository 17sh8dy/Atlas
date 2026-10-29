/**
 * Atlas 2.10 agent core (docs/PLAN-2.10.md, P1). What must hold:
 *   · the agent's steps follow the person's execution mode, like the same steps typed by them (Brandon, 2026-10-28);
 *   · the boundaries do not move: a delete asks in every mode, and Confirm Actions asks before any change;
 *   · `find_capabilities` makes a tool that was not on the shelf usable, and runs nothing itself;
 *   · `ask_user` puts the question to the person and carries their answer on, or stops honestly without one;
 *   · Allowed-Folder pre-approval reaches agent steps, and each step is shown in the activity panel.
 */
import { describe, expect, test } from 'vitest';
import type { ExecutionMode, IntelligenceProvider, IntelligenceRegistry, Skill, SkillContext } from '@atlas/core';
import { SkillRegistry } from '../src/skills/registry';
import { Executor } from '../src/planner/executor';
import { permissionsFor, runUniversalTask } from '../src/universal/loop';
import type { AgentDeps } from '../src/agent/loop';

const skill = (id: string, description: string, risk: 'safe' | 'confirm', ran: string[], params: Skill['params'] = {}): Skill => ({
  id, label: id, icon: '•', domain: id.split('.')[0]!, description, risk, params,
  summarize: () => id,
  async run() { ran.push(id); return { ok: true, message: `${id} finished` }; },
});

function rig(replies: string[], mode: ExecutionMode, opts: { answers?: boolean[]; clarify?: SkillContext['clarify']; preapproved?: boolean } = {}) {
  const ran: string[] = [];
  const registry = new SkillRegistry({ capabilities: () => [] });
  const path = { path: { type: 'string' as const, required: true, description: 'full path' } };
  registry.registerMany([
    skill('files.createFolder', 'Create a new folder at a full path.', 'confirm', ran, path),
    skill('files.delete', 'Delete a file (moves it to the recycle bin).', 'confirm', ran, path),
    skill('storage.largestFiles', 'List the largest files in a folder.', 'safe', ran, path),
    skill('media.convertVideo', 'Convert a video file to another format such as mp4 or webm.', 'safe', ran, path),
  ]);
  const prompts: string[] = [];
  const provider = {
    id: 't', label: 'T', isConfigured: () => true, isLocal: () => true,
    ask(prompt: string, h: { onDone: (s: string) => void }) { prompts.push(prompt); h.onDone(replies[Math.min(prompts.length - 1, replies.length - 1)]!); },
  } as unknown as IntelligenceProvider;
  const intelligence = { register: () => {}, get: () => provider, list: () => [provider], active: () => provider, setActive: () => {} } as unknown as IntelligenceRegistry;
  const deps: AgentDeps = {
    skills: registry, intelligence, executor: new Executor(registry), getExecutionMode: () => mode,
    ...(opts.preapproved ? { isPreapproved: async (k: Skill) => k.id === 'files.createFolder' } : {}),
  };
  const cards: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const activity: string[] = [];
  const ctx = {
    say: () => {},
    confirm: async (q: string) => { cards.push(q); return answers.length ? answers.shift()! : true; },
    clarify: opts.clarify,
    activity: { step: (label: string) => { activity.push(`start ${label}`); return { update() {}, done: () => void activity.push(`done ${label}`), failed: () => void activity.push(`failed ${label}`) }; }, note() {} },
  } as unknown as SkillContext;
  return { ran, cards, prompts, activity, run: (goal: string) => runUniversalTask(goal, deps, ctx) };
}

const MAKE = '{"skill":"files.createFolder","args":{"path":"D:\\\\Work\\\\new"}}';
const DONE = '{"done":true,"summary":"ok"}';

describe('steps follow the mode, inside the same boundaries', () => {
  test('Do It +: an ordinary change the agent chose runs without a card', async () => {
    const r = rig([MAKE, DONE], 'doItPlus');
    await r.run('make a folder called new in D:\\Work');
    expect(r.ran).toEqual(['files.createFolder']);
    expect(r.cards).toEqual([]);
  });

  test('Do It: the same change asks, as it would if typed', async () => {
    const r = rig([MAKE, DONE], 'doIt', { answers: [true] });
    await r.run('make a folder called new in D:\\Work');
    expect(r.cards.length).toBe(1);
    expect(r.ran).toEqual(['files.createFolder']);
  });

  test('Do It: inside an Allowed Folder (pre-approved) it runs without a card, like a typed request', async () => {
    const r = rig([MAKE, DONE], 'doIt', { preapproved: true });
    await r.run('make a folder called new in D:\\Work');
    expect(r.cards).toEqual([]);
    expect(r.ran).toEqual(['files.createFolder']);
  });

  test('Do It +: a delete still asks, and a no stops the task', async () => {
    const r = rig(['{"skill":"files.delete","args":{"path":"D:\\\\Work\\\\old.txt"}}', DONE], 'doItPlus', { answers: [false] });
    const report = await r.run('delete D:\\Work\\old.txt');
    expect(r.cards.length).toBe(1);
    expect(r.ran).toEqual([]);
    expect(report.stoppedBecause).toBe('declined');
  });

  test('Confirm Actions: every change asks', async () => {
    const r = rig([MAKE, DONE], 'confirmActions', { answers: [true], preapproved: true });
    await r.run('make a folder called new in D:\\Work');
    expect(r.cards.length).toBe(1);
  });

  test('the model is told what the mode allows, so it does not ask "may I?" itself', async () => {
    const r = rig([DONE], 'doItPlus');
    await r.run('make a folder called new in D:\\Work');
    expect(r.prompts[0]).toContain(permissionsFor('doItPlus'));
    expect(permissionsFor('doIt')).toMatch(/do not need to ask the user for permission/);
  });

  test('each step is shown in the activity panel', async () => {
    const r = rig([MAKE, DONE], 'doItPlus');
    await r.run('make a folder called new in D:\\Work');
    expect(r.activity).toEqual(['start files.createFolder', 'done files.createFolder']);
  });
});

describe('find_capabilities', () => {
  test('a tool not on the first shelf can be found and then used', async () => {
    const r = rig([
      '{"skill":"find_capabilities","args":{"need":"convert a video to webm"}}',
      '{"skill":"media.convertVideo","args":{"path":"D:\\\\clip.mov"}}',
      DONE,
    ], 'doIt');
    const report = await r.run('make a folder for my clips');
    expect(r.prompts[1]).toMatch(/Atlas found these for “convert a video to webm”[\s\S]*media\.convertVideo/);
    expect(r.ran).toEqual(['media.convertVideo']);
    expect(report.steps.map((s) => s.skill)).toEqual(['media.convertVideo']);
  });

  test('it is bounded: after four searches it is no longer offered', async () => {
    const r = rig(['{"skill":"find_capabilities","args":{"need":"something"}}'], 'doIt');
    await r.run('make a folder for my clips');
    const offeredAfter = r.prompts.findIndex((p) => !p.includes('"skill":"find_capabilities"'));
    expect(offeredAfter).toBe(4);
  });
});

describe('ask_user', () => {
  test('the question reaches the person and the answer carries on', async () => {
    let asked = '';
    const r = rig([
      '{"skill":"ask_user","args":{"question":"Which folder?","options":["D:\\\\Work","D:\\\\Home"]}}',
      MAKE,
      DONE,
    ], 'doItPlus', { clarify: async (q) => { asked = q.question; return { kind: 'choice', id: 'o0' }; } });
    await r.run('make a folder called new');
    expect(asked).toBe('Which folder?');
    expect(r.prompts[1]).toMatch(/They answered: “D:\\Work”/);
    expect(r.ran).toEqual(['files.createFolder']);
  });

  test('with no answer (or no way to ask) it stops and says what it needed, running nothing', async () => {
    const none = rig(['{"skill":"ask_user","args":{"question":"Which folder?"}}'], 'doItPlus');
    const report = await none.run('make a folder called new');
    expect(report.stoppedBecause).toBe('needs-input');
    expect(none.ran).toEqual([]);
    const walked = rig(['{"skill":"ask_user","args":{"question":"Which folder?"}}'], 'doItPlus', { clarify: async () => ({ kind: 'cancelled' }) });
    expect((await walked.run('make a folder called new')).stoppedBecause).toBe('needs-input');
  });
});
