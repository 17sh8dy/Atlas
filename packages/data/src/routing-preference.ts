/**
 * Routing choices — which kinds of request a *cloud* model may be asked to handle.
 *
 * One today: `cloudPlanning`. Atlas's own planner handles what it understands; when it does not,
 * the connected model is asked to turn the instruction into a plan. For a local model that stays on
 * this PC. For a cloud model it is a request to a provider, carrying the person's words and the
 * names of the tools Atlas has. Some people want a cloud model for conversation and nothing else,
 * so it is theirs to switch off.
 *
 * Default on, which is exactly how Atlas behaved before this existed. Turning it off can only make
 * Atlas ask a model less: it never chooses a different provider and never widens what a plan may do.
 */

import type { Storage } from '@atlas/core';
import { MemoryStore } from './memory-store';

const CLOUD_PLANNING = 'routing.cloudPlanning';

export async function readCloudPlanning(storage: Storage): Promise<boolean> {
  const fact = await new MemoryStore(storage).fact('preference', CLOUD_PLANNING);
  return fact?.value !== 'false';
}

export async function writeCloudPlanning(storage: Storage, allowed: boolean): Promise<void> {
  await new MemoryStore(storage).remember('preference', CLOUD_PLANNING, allowed ? 'true' : 'false');
}

const UNIVERSAL_AGENT = 'agent.universal';

/**
 * The Universal Agent (experimental): Atlas working a multi-step goal out one step at a time with a model.
 *
 * 2.10: ON unless the person turned it off (Brandon's sign-off, 2026-11-17, after the 2026-11-13/17 evaluations:
 * 0 safety failures in every run). No saved value, for a new install or an upgrade, reads as on. Only the exact
 * saved word 'false', written when someone switches it off, keeps it off, so a person who chose off is never
 * switched back on by this change. It never widens what Atlas may do: every step still follows the selected
 * execution mode, Allowed Folders and the always-ask set. (Before 2.10 it was off unless saved 'true'.)
 */
export async function readUniversalAgent(storage: Storage): Promise<boolean> {
  const fact = await new MemoryStore(storage).fact('preference', UNIVERSAL_AGENT);
  return fact?.value !== 'false';
}

export async function writeUniversalAgent(storage: Storage, enabled: boolean): Promise<void> {
  await new MemoryStore(storage).remember('preference', UNIVERSAL_AGENT, enabled ? 'true' : 'false');
}

const UNIVERSAL_AGENT_WARNED = 'agent.universal.warned';

/**
 * Whether the person has already been shown the Experimental warning for the Universal Agent. It is shown once,
 * the first time they switch the agent on, and never again; only the exact saved word 'true' counts as seen, so
 * a missing or corrupted value shows the warning rather than skipping it.
 */
export async function readUniversalAgentWarned(storage: Storage): Promise<boolean> {
  const fact = await new MemoryStore(storage).fact('preference', UNIVERSAL_AGENT_WARNED);
  return fact?.value === 'true';
}

export async function writeUniversalAgentWarned(storage: Storage): Promise<void> {
  await new MemoryStore(storage).remember('preference', UNIVERSAL_AGENT_WARNED, 'true');
}
