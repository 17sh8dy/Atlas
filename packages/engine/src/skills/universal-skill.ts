/**
 * `agent.solve` — the one door into the universal agent (`universal/loop.ts`).
 *
 * Reached when the person says so ("figure out how to…", "work out how to…") or, with the Settings switch on, when
 * the engine finds a job no rule or one-shot plan covered (`Engine.offerToSolve`). It is a skill like `ui.drive`:
 * registered, visible to the capability index, and every step it takes goes through the same executor and approvals.
 */

import type { ExecutionMode, IntelligenceRegistry, Skill } from '@atlas/core';
import type { SkillRegistry } from './registry';
import { Executor } from '../planner/executor';
import { createPhrasing, type Phrasing } from '../phrasing';
import { runUniversalTask } from '../universal/loop';
import type { AgentDeps } from '../agent/loop';

export interface UniversalAgentSkillOptions {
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
      cautious: { type: 'boolean', required: false, description: 'ask before every action whatever the execution mode (optional: by default each action follows the execution mode)' },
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
      const run: AgentDeps = args.cautious === true ? { ...deps, getExecutionMode: () => 'confirmActions' } : deps;
      const report = await runUniversalTask(String(args.goal ?? ''), run, ctx, typeof args.context === 'string' ? { context: args.context } : {});
      return { ok: report.ok, message: report.message, spoken: true, data: report };
    },
  };
}
