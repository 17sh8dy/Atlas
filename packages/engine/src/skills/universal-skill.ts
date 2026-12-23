/**
 * `agent.solve` — the one door into the universal agent (`universal/loop.ts`).
 *
 * Reached when the person says so ("figure out how to…", "work out how to…") or, with the Settings switch on, when
 * the engine finds a job no rule or one-shot plan covered (`Engine.offerToSolve`). It is a skill like `ui.drive`:
 * registered, visible to the capability index, and every step it takes goes through the same executor and approvals.
 */

import type { ExecutionMode, IntelligenceRegistry, Skill, SkillContext, Task, TaskPlan } from '@atlas/core';
import type { SkillRegistry } from './registry';
import { Executor } from '../planner/executor';
import { createPhrasing, type Phrasing } from '../phrasing';
import { runUniversalTask } from '../universal/loop';
import type { AgentDeps, AgentRunSeed } from '../agent/loop';
import type { AgentScale } from '../agent/scale';
import { AgentRunRecorder, seedFrom, type AgentRunStore } from '../agent/run-state';
import { describeTask, PLAN_FIRST_LOOKED } from '../task/kernel';

/** A model's validated plan as a task the kernel can run (a linear chain: each step needs the one before). */
/** The values of a step that say WHAT it acts on, short enough for a card line: what a person needs to catch a wrong file. */
export function stepTarget(args: Record<string, unknown>): string {
  const keys = /^(?:path|file|folder|dir|directory|source|src|from|name|newName|to|destDir|dest|destination|query|url|text)$/i;
  const parts = Object.entries(args)
    .filter(([k, v]) => keys.test(k) && typeof v === 'string' && v.trim())
    .map(([, v]) => {
      const t = String(v).trim();
      return t.length > 64 ? `…${t.slice(-61)}` : t;
    });
  return parts.join(' → ');
}

export function taskPlanFromProposal(goal: string, plan: NonNullable<import('../agent/loop').AgentTaskReport['plan']>, looked: string[], labelOf: (skillId: string) => string | undefined = () => undefined): TaskPlan {
  const lines = [
    PLAN_FIRST_LOOKED,
    `Plan: ${plan.summary}`,
    ...(looked.length ? [`Looked at: ${looked.join('; ')}.`] : []),
    ...(plan.unknowns.length ? ['Not sure about:', ...plan.unknowns.map((u) => `  • ${u}`)] : []),
  ];
  return {
    goal,
    source: 'ai',
    onFailure: 'stop',
    briefing: lines.join('\n'),
    brief: { summary: plan.summary, looked: [...looked], unknowns: [...plan.unknowns] },
    steps: plan.steps.map((st, i) => {
      const target = stepTarget(st.args);
      return { id: `s${i + 1}`, skill: st.skill, args: st.args, label: `${labelOf(st.skill) ?? st.skill}${target ? ` — ${target}` : ''}`, dependsOn: i === 0 ? undefined : [`s${i}`] };
    }),
  };
}

export interface UniversalAgentSkillOptions {
  /**
   * Plan First (2.10 Phase 3): runs a validated plan as a persistent task (`TaskKernel.run`), which shows the ONE plan
   * card, runs only what it shows, saves progress and handles interruption. Absent: Plan First behaves as before
   * (the agent works step by step and every change asks).
   */
  runPlan?: (plan: TaskPlan, ctx: SkillContext) => Promise<Task>;
  /** Where an interrupted task is kept so it can be resumed. Absent: tasks are not persisted, as before. */
  runStore?: AgentRunStore;
  skills: SkillRegistry;
  intelligence?: IntelligenceRegistry;
  phrasing?: Phrasing;
  getExecutionMode: () => ExecutionMode;
  /** The Settings switch. Required, so a caller cannot forget it: when it says no, the skill refuses outright. */
  isEnabled: () => boolean;
  /** The machine read-back, so each step the agent takes can be CONFIRMED and not merely reported. */
  verify?: AgentDeps['verify'];
  /** The engine's Allowed-Folder pre-approval, so an agent step is judged like the same step typed by the person. */
  isPreapproved?: AgentDeps['isPreapproved'];
  trace?: AgentDeps['trace'];
  /** How big a job the connected model is given (agent/scale.ts), read per task. Absent: the standard size. */
  getScale?: () => Promise<AgentScale | undefined> | AgentScale | undefined;
}

export const UNIVERSAL_AGENT_OFF =
  'The Universal Agent is off. It is experimental, so it only runs when you turn it on: Settings → Intelligence → Universal Agent.';

export function createUniversalAgentSkill(options: UniversalAgentSkillOptions): Skill {
  const deps: AgentDeps = {
    skills: options.skills,
    intelligence: options.intelligence,
    executor: new Executor(options.skills, options.phrasing ?? createPhrasing()),
    getExecutionMode: options.getExecutionMode,
    verify: options.verify,
    isPreapproved: options.isPreapproved,
    trace: options.trace,
  };
  return {
    id: 'agent.solve',
    label: 'Figure out a multi-step task',
    icon: '🧩',
    domain: 'atlas',
    description:
      'Work out a goal that needs several different steps, one at a time, choosing each next tool from everything Atlas can do and deciding from what actually happened. Each step is checked and asked about exactly as if you had requested it. Needs an AI model; ends when done, blocked, declined, stopped, or out of steps.',
    risk: 'confirm',
    examples: ['figure out how to free up space on my D drive', 'work out how to see which program is slowing my PC'],
    params: {
      goal: { type: 'string', required: true, description: 'what to accomplish' },
      context: { type: 'string', required: false, description: 'what the previous request did, for a follow-up that refers back to it (set by Atlas)' },
      toolHint: { type: 'string', required: false, description: 'the tools and names an earlier request touched, used only to choose which tools to offer (set by Atlas)' },
      cautious: { type: 'boolean', required: false, description: 'ask before every action whatever the execution mode (optional: by default each action follows the execution mode)' },
      resume: { type: 'string', required: false, description: 'id of an interrupted task to pick up where it stopped (set by Atlas when the person says "resume")' },
    },
    summarize: (args) => `work out: ${String(args.goal ?? '').slice(0, 80)}`,
    // Refused before any card is drawn, so an explicit "figure out how to…" does nothing while the feature is off.
    guard: () => (options.isEnabled() ? null : UNIVERSAL_AGENT_OFF),
    async run(args, ctx) {
      // 2.10 (Brandon, 2026-10-28): the agent's steps follow the person's execution mode, exactly as the same steps
      // typed by them would. The boundaries are the executor's and are unchanged: the dangerous set asks in every
      // mode, refusals, the content policy, Allowed Folders, the UI-consequence check and F8 all apply, and the loop
      // still refuses tainted or ungrounded destructive actions. `cautious: true` keeps the old ask-before-every-
      // action behaviour for a caller that wants it.
      const scale = await Promise.resolve(options.getScale?.()).catch(() => undefined);
      if (scale) ctx.activity?.note('Working memory', scale.basis);
      const sized: AgentDeps = scale ? { ...deps, scale } : deps;
      const base: AgentDeps = args.cautious === true ? { ...sized, getExecutionMode: () => 'confirmActions' } : sized;
      let goal = String(args.goal ?? '');

      // Plan First: look first (read-only), then present ONE plan; only the approved plan runs, as a persistent task.
      if (options.runPlan && base.getExecutionMode() === 'planFirst' && typeof args.resume !== 'string') {
        const context = typeof args.context === 'string' ? args.context : undefined;
        const toolHint = typeof args.toolHint === 'string' ? args.toolHint : undefined;
        const explored = await runUniversalTask(goal, base, ctx, { explore: true, ...(context ? { context } : {}), ...(toolHint ? { toolHint } : {}) });
        if (explored.stoppedBecause !== 'planned' || !explored.plan) return { ok: explored.ok, message: explored.message, spoken: true, data: explored };
        const looked = [...new Set(explored.steps.filter((st) => st.ok).map((st) => st.skill))].slice(0, 8);
        const task = await options.runPlan(taskPlanFromProposal(goal, explored.plan, looked, (id) => options.skills.get(id)?.label), ctx);
        const message = describeTask(task);
        ctx.say(message);
        return { ok: task.status === 'done', message, spoken: true, data: { ...explored, ok: task.status === 'done', taskId: task.id, taskStatus: task.status } };
      }

      // Phase 3: progress is written down as the task goes (scrubbed; see agent/run-state.ts), and `resume` picks an
      // interrupted task up again. Resuming carries NO permission over: the mode selected now judges every step.
      const store = options.runStore;
      let recorder: AgentRunRecorder | undefined;
      let seed: AgentRunSeed | undefined;
      if (store) {
        const mode = base.getExecutionMode();
        const wanted = typeof args.resume === 'string' ? args.resume.trim() : '';
        if (wanted) {
          const earlier = await store.get(wanted);
          if (!earlier || earlier.status === 'finished') return { ok: false, error: 'There is no interrupted task to pick up: it may have finished or expired.' };
          goal = earlier.goal;
          seed = seedFrom(earlier);
          recorder = new AgentRunRecorder(store, goal, mode, earlier);
        } else {
          recorder = new AgentRunRecorder(store, goal, mode);
        }
      }
      const run: AgentDeps = recorder ? { ...base, run: recorder.hooks(seed) } : base;
      try {
        const report = await runUniversalTask(goal, run, ctx, typeof args.context === 'string' && !seed ? { context: args.context, ...(typeof args.toolHint === 'string' ? { toolHint: args.toolHint } : {}) } : {});
        return { ok: report.ok, message: report.message, spoken: true, data: { ...report, ...(recorder ? { runId: recorder.id } : {}) } };
      } catch (err) {
        // A task that threw (a stop signal, a crash) is interrupted, not lost: it stays resumable.
        run.run?.end?.({ reason: 'halted', ok: false });
        throw err;
      } finally {
        await recorder?.flush();
      }
    },
  };
}
