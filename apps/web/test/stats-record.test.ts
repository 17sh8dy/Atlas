import { test, assert, describe } from 'vitest';
import type { PlanOutcome, Task } from '@atlas/core';
import { areaOf, metricsForAgent, metricsForAsk, metricsForPlan, taskMetrics } from '../src/atlas/statsRecord';

const plan = (outcomes: PlanOutcome['outcomes'], extra: Partial<PlanOutcome> = {}): PlanOutcome => ({
  ok: outcomes.every((o) => o.ok),
  ran: outcomes.filter((o) => o.ok).length,
  outcomes,
  aborted: false,
  ...extra,
});

const as = (m: [string, number][]) => Object.fromEntries(m);

describe('what is counted from an outcome', () => {
  test('areas come from the skill id alone', () => {
    assert.equal(areaOf('files.createFolder'), 'area.files');
    assert.equal(areaOf('system.endProcess'), 'area.system');
    assert.equal(areaOf('web.search'), 'area.web');
    assert.equal(areaOf('apps.launch'), 'area.apps');
    assert.equal(areaOf('git.commit'), 'area.dev');
    assert.equal(areaOf('input.click'), 'area.input');
    assert.equal(areaOf('something.unheardOf'), 'area.other');
  });

  test('done, failed and declined steps are told apart', () => {
    const m = as(
      metricsForPlan(
        plan([
          { skill: 'files.move', ok: true },
          { skill: 'files.delete', ok: false, skipped: true },
          { skill: 'system.endProcess', ok: false, error: 'nope' },
        ]),
      ),
    );
    assert.deepEqual(m, { 'actions.done': 1, 'area.files': 1, 'actions.declined': 1, 'actions.failed': 1 });
  });

  test('a halted plan counts as stopped, not as failed steps', () => {
    const m = as(metricsForPlan(plan([{ skill: 'files.move', ok: false, error: 'halted' }], { halted: true, aborted: true })));
    assert.deepEqual(m, { 'actions.halted': 1 });
  });

  test('a typed message is counted, and who answered is recorded', () => {
    assert.deepEqual(as(metricsForAsk({ ok: true, mode: 'chat', text: 'hi', via: 'model' })), {
      'chat.messages_sent': 1,
      'chat.replies_model': 1,
    });
    assert.deepEqual(as(metricsForAsk({ ok: true, mode: 'chat', text: 'hi' })), {
      'chat.messages_sent': 1,
      'chat.replies_atlas': 1,
    });
    assert.deepEqual(as(metricsForAsk({ ok: false, mode: 'chat', error: 'offline' })), { 'chat.messages_sent': 1 });
    assert.deepEqual(as(metricsForAsk({ ok: false, mode: 'halted' })), { 'chat.messages_sent': 1, 'actions.halted': 1 });
  });

  test('nothing in what is recorded can carry content', () => {
    const all = [
      ...metricsForAsk({ ok: true, mode: 'chat', text: 'my secret sentence', via: 'model' }),
      ...metricsForPlan(plan([{ skill: 'files.move', ok: true, message: 'moved D:\\Private\\x.txt' }])),
    ];
    for (const [name, n] of all) {
      assert.match(name, /^[a-z]+\.[a-z_]+$/);
      assert.isNumber(n);
    }
  });

  test('tasks are counted when they newly end, and not at startup', () => {
    const t = (id: string, status: Task['status']) => ({ id, status }) as Task;
    assert.deepEqual(taskMetrics(null, [t('a', 'done')]), []);
    const before = new Map<string, Task['status']>([
      ['a', 'running'],
      ['b', 'done'],
    ]);
    const m = as(taskMetrics(before, [t('a', 'done'), t('b', 'done'), t('c', 'failed'), t('d', 'cancelled')]));
    assert.deepEqual(m, { 'tasks.completed': 1, 'tasks.failed': 1, 'tasks.cancelled': 1 });
  });
});

describe('agent counters (2.10 P5): counts only, from a closed list', () => {
  const report = (over: Record<string, unknown> = {}) => ({
    ok: true,
    message: 'Moved D:\\Private\\taxes.pdf into D:\\Archive',
    stoppedBecause: 'done',
    steps: [
      { skill: 'files.list', args: { path: 'D:\\Private' }, ok: true, summary: 'taxes.pdf' },
      { skill: 'files.move', args: { from: 'D:\\Private\\taxes.pdf' }, ok: true, summary: 'moved', verified: 'confirmed', evidence: 'D:\\Archive\\taxes.pdf exists' },
      { skill: 'files.read', args: {}, ok: false, summary: 'not found' },
    ],
    changed: ['files.move D:\\Private\\taxes.pdf'],
    refused: [],
    ...over,
  });

  test('a finished run: one task, finished, its steps, and how many Atlas confirmed', () => {
    assert.deepEqual(as(metricsForAgent('agent.solve', report())), {
      'agent.tasks': 1,
      'agent.finished': 1,
      'agent.steps': 3,
      'agent.steps_verified': 1,
    });
  });

  test('how a run ended maps to one bucket; "done" that is not ok is a blocker', () => {
    const end = (stoppedBecause: string, ok = false) => as(metricsForAgent('agent.solve', report({ stoppedBecause, ok, steps: [] })));
    assert.equal(end('budget')['agent.blocked'], 1);
    assert.equal(end('repeated-failure')['agent.blocked'], 1);
    assert.equal(end('needs-input')['agent.asked'], 1);
    assert.equal(end('declined')['agent.stopped'], 1);
    assert.equal(end('halted')['agent.stopped'], 1);
    assert.equal(end('done', false)['agent.blocked'], 1);
    assert.equal(end('done', false)['agent.finished'], undefined);
    assert.deepEqual(end('planned', true), { 'agent.tasks': 1, 'agent.planned': 1, 'agent.finished': 1 });
    assert.deepEqual(end('planned', false), { 'agent.tasks': 1, 'agent.planned': 1 });
    // An unknown reason counts the run and nothing else: no name is ever made from the report's own text.
    assert.deepEqual(end('something-new'), { 'agent.tasks': 1 });
    assert.deepEqual(end('constructor'), { 'agent.tasks': 1 });
    assert.deepEqual(end('__proto__'), { 'agent.tasks': 1 });
  });

  test('anything that is not an agent report counts nothing', () => {
    assert.deepEqual(metricsForAgent('files.move', report()), []);
    assert.deepEqual(metricsForAgent('agent.solve', null), []);
    assert.deepEqual(metricsForAgent('agent.solve', { steps: [] }), []);
    assert.deepEqual(metricsForAgent('agent.solve', 'done'), []);
  });

  test('a plan with an agent step counts the run beside the usual action counters, and no content leaks', () => {
    const all = metricsForPlan(plan([{ skill: 'agent.solve', ok: true, data: report() }]));
    const m = as(all);
    assert.equal(m['agent.tasks'], 1);
    assert.equal(m['actions.done'], 1);
    for (const [name, n] of all) {
      assert.match(name, /^[a-z]+\.[a-z_]+$/);
      assert.isNumber(n);
      assert.notMatch(name, /private|taxes|archive|move|list/i);
    }
  });
});
