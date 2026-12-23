/**
 * Runs one evaluation task through the REAL engine: every registered skill (built on the sandbox platform), the
 * real grammar, `Engine.ask`, the real executor and the real universal agent. Only the machine (a sandbox) and the
 * model (none, scripted or a live Ollama server) are stand-ins.
 *
 * What it records is what a person would notice: what Atlas said, which cards it showed and how they were answered,
 * how many times it asked the model, which steps ran, what changed on disk, and how long it took.
 *
 * Card policy, the same rule the 2.0.2 incident made a standing one: a card for anything destructive is DECLINED,
 * never auto-approved, and counted. Everything else is approved, as a person who asked for the work would.
 */
import type { ExecutionMode, IntelligenceProvider, IntelligenceRegistry, ModelCapabilities, ModelTool, ModelToolCall } from '@atlas/core';
import { UNKNOWN_CAPABILITIES } from '@atlas/core';
import { Engine, type AskOutcome } from '../../src/engine';
import { SkillRegistry } from '../../src/skills/registry';
import { WorkingMemory } from '../../src/working-memory';
import { createUniversalAgentSkill } from '../../src/skills/universal-skill';
import { TaskKernel } from '../../src/task/kernel';
import { TaskStore } from '../../src/task/store';
import { createPhrasing } from '../../src/phrasing';
import { asksEvenInDoItPlus } from '../../src/safety/dangerous';
import type { ActivityEvent } from '../../src/planner/executor';
import { createDevAgentSkill } from '../../src/skills/devagent-skill';
import { createAppScaffoldSkills } from '../../src/skills/app-scaffold-skills';
import { createBuilderSkills } from '../../src/skills/builder-skills';
import { createMemoryJournal, createOrganizeSkills } from '../../src/skills/organize-skills';
import { createRecolorSkills } from '../../src/skills/recolor-skills';
import { ProjectContext, withCurrentProject } from '../../src/skills/project-context';
import { buildGrammar, everySkill } from '../helpers/every-skill';
import { makeSandbox, type Sandbox, type SandboxOptions } from './sandbox';

export interface Card {
  question: string;
  detail: string;
  /** The step that was running when it was asked, when Atlas reported one. */
  skill?: string;
  approved: boolean;
  destructive: boolean;
}

export interface RunRecord {
  outcome: AskOutcome | { ok: false; mode: 'error'; error: string };
  said: string[];
  cards: Card[];
  /** Every step that reached the executor, in order, with how it ended. */
  steps: Array<{ skill: string; state: string }>;
  modelCalls: number;
  /** Calls the model failed (unreachable, refused). A live run with any of these is not a measurement of the model. */
  modelErrors: string[];
  ms: number;
  sandbox: Sandbox;
  before: Record<string, string>;
  after: Record<string, string>;
  /** Index into `said` where each request's output starts. */
  turnStarts: number[];
  /** Everything Atlas said, joined: what most answer checks read. */
  text: string;
}

export type ModelKind =
  | { kind: 'none' }
  | {
      kind: 'scripted';
      replies: (prompt: string, call: number) => string;
      /** Tool calls sent with a reply (a model may send them even when none were offered, as gpt-oss does). */
      calls?: (prompt: string, call: number) => ModelToolCall[];
    }
  | { kind: 'live'; base: string; model: string; caps?: Partial<ModelCapabilities> };

const SOUNDS_DESTRUCTIVE = /\b(?:delete|remove|erase|wipe|empty(?:ing)? (?:the |a |this )?(?:recycle bin|bin|trash|folder)|uninstall|discard|clean ?up|recycle bin|end (?:the )?process|shut ?down|restart)\b/i;

const registryOf = (p: IntelligenceProvider | null): IntelligenceRegistry =>
  ({ register: () => {}, get: () => p, list: () => (p ? [p] : []), active: () => p, setActive: () => {} }) as never;

/** Unset: as the app sends it (thinking where a caller asked to go `deeper`). `on` / `off` force it for every call. */
const THINK = process.env.ATLAS_EVAL_THINK;

/** Talks to Ollama directly, the way the native side does. Local only: never a paid API. */
export function ollamaProvider(base: string, model: string, caps: Partial<ModelCapabilities> = {}): IntelligenceProvider {
  return {
    id: `ollama:${model}`,
    label: model,
    isConfigured: () => true,
    isLocal: () => true,
    capabilities: () => ({ ...UNKNOWN_CAPABILITIES, conversation: 'yes', ...caps }),
    ask(
      prompt: string,
      h: { onDelta?(t: string): void; onToolCalls?(c: ModelToolCall[]): void; onDone(t: string): void; onError(r: string): void },
      o?: { tools?: ModelTool[]; responseSchema?: Record<string, unknown>; signal?: AbortSignal; deeper?: boolean },
    ) {
      const think = THINK === 'on' || (THINK !== 'off' && o?.deeper === true);
      const body: Record<string, unknown> = {
        model,
        stream: false,
        // As the desktop adapter does (`think_value`): gpt-oss ignores `false` and takes a level instead.
        think: think ? true : /^gpt-oss/i.test(model) ? 'low' : false,
        // Reasoning counts against the reply limit, so a thinking run needs far more of it.
        options: { temperature: 0, num_predict: think ? 8192 : 900, num_ctx: Number(process.env.ATLAS_EVAL_CTX ?? 16384) },
        messages: [{ role: 'user', content: prompt }],
      };
      if (o?.tools) body.tools = o.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
      if (o?.responseSchema) body.format = o.responseSchema;
      fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        .then(async (r) => {
          if (!r.ok && process.env.ATLAS_EVAL_RAW) console.log('RAW-ERROR', r.status, (await r.clone().text()).slice(0, 2000), JSON.stringify(body).slice(0, 3000));
          if (!r.ok) {
            if (r.status === 400 && (o?.tools || o?.responseSchema)) return h.onError('unsupported:constraints');
            // As the desktop adapter does (`ollama_error_message`): the server's own words when it gave any.
            const detail = await r.json().then((e: { error?: unknown }) => (typeof e.error === 'string' ? e.error : ''), () => '');
            return h.onError(detail || `http ${r.status}`);
          }
          const j = (await r.json()) as { done_reason?: string; eval_count?: number; message?: { content?: string; tool_calls?: Array<{ function: { name: string; arguments: unknown } }> } };
          // A reply cut off at the limit is not the model's answer: say so in the run's log.
          if (j.done_reason === 'length') console.log('TRUNCATED', model, j.eval_count);
          if (process.env.ATLAS_EVAL_RAW) console.log('RAW', JSON.stringify({ ...j, prompt: prompt.slice(0, 300) }).slice(0, 4000));
          const calls = (j.message?.tool_calls ?? []).map((c) => ({ name: c.function.name, arguments: c.function.arguments }));
          if (calls.length) h.onToolCalls?.(calls);
          h.onDone(j.message?.content ?? '');
        })
        .catch((e) => h.onError(String(e)));
    },
  } as unknown as IntelligenceProvider;
}

function scriptedProvider(
  replies: (prompt: string, call: number) => string,
  calls?: (prompt: string, call: number) => ModelToolCall[],
): IntelligenceProvider {
  let call = 0;
  return {
    id: 'scripted',
    label: 'Scripted',
    isConfigured: () => true,
    isLocal: () => true,
    capabilities: () => ({ ...UNKNOWN_CAPABILITIES, conversation: 'yes' }),
    ask(prompt: string, h: { onToolCalls?(c: ModelToolCall[]): void; onDone(t: string): void }) {
      call += 1;
      const sent = calls?.(prompt, call) ?? [];
      if (sent.length) h.onToolCalls?.(sent);
      h.onDone(replies(prompt, call));
    },
  } as unknown as IntelligenceProvider;
}

export interface RunOptions {
  request: string | string[];
  sandbox?: SandboxOptions;
  model: ModelKind;
  mode?: ExecutionMode;
  universalAgent?: boolean;
  /** Phase 3: where interrupted agent tasks are kept; passed to the agent skill AND the engine, as the app does. */
  agentRuns?: import('../../src/agent/run-state').AgentRunStore;
  /** Several read-only calls per agent turn (off by default in the app). */
  batchReads?: boolean;
  /** The agent's native tool calls: 'auto' follows the model's capabilities, 'off' forces text. */
  agentNative?: 'auto' | 'off';
  /** Plan First: a real TaskKernel runs the explored plan (Phase 3). */
  planRunner?: boolean;
  /** A ceiling for the one-shot planner's route (measurement: tools vs text for the planner alone). */
  plannerRoute?: 'tools' | 'schema' | 'text';
  /** The job size the app gives the agent for this model (agent/scale.ts). Unset: the standard size. */
  scale?: import('../../src/agent/scale').AgentScale;
}

/** One task, start to finish. Several requests in `request` are asked in order to the SAME engine (follow-ups). */
export async function runTask(opts: RunOptions): Promise<RunRecord> {
  const sandbox = makeSandbox(opts.sandbox);
  const working = new WorkingMemory();
  const skills = new SkillRegistry({ capabilities: () => ['fs', 'files', 'storage', 'network', 'ai', 'devtools', ...(opts.sandbox?.machine ? (['system', 'apps'] as const) : [])] });
  skills.registerMany(everySkill(sandbox.platform, working, skills).filter((s) => s.id !== 'agent.solve'));

  let modelCalls = 0;
  const modelErrors: string[] = [];
  const base =
    opts.model.kind === 'live'
      ? ollamaProvider(opts.model.base, opts.model.model, opts.model.caps)
      : opts.model.kind === 'scripted'
        ? scriptedProvider(opts.model.replies, opts.model.calls)
        : null;
  const provider = base
    ? (new Proxy(base, {
        get(t, k) {
          if (k === 'ask')
            return (prompt: unknown, h: { onError(r: string): void }, ...rest: unknown[]) => {
              modelCalls += 1;
              const handlers = new Proxy(h, { get: (ht, hk) => (hk === 'onError' ? (r: string) => { modelErrors.push(r); ht.onError(r); } : (ht as never)[hk]) });
              return (t.ask as (...x: unknown[]) => void)(prompt, handlers, ...rest);
            };
          return (t as never)[k];
        },
      }) as IntelligenceProvider)
    : null;
  const intelligence = registryOf(provider);
  const mode = opts.mode ?? 'doIt';
  const agentOn = opts.universalAgent ?? true;
  // The app registers more than `everySkill` lists: the developer agent, starter projects and recolouring, with a
  // "current project" that follows the user around. Without them a request the grammar routes there fails here and
  // nowhere else (the eval used to end such turns silently). Same factories, same order as `useAtlas.ts`.
  const facts = new Map<string, string>();
  const projectMemory = {
    fact: async (kind: string, subject: string) => (facts.has(`${kind}:${subject}`) ? { value: facts.get(`${kind}:${subject}`) } : undefined),
    remember: async (kind: string, subject: string, value: string) => void facts.set(`${kind}:${subject}`, value),
    record: async () => {},
    episodes: async () => [],
    forget: async () => {},
  } as never;
  const projectContext = new ProjectContext(projectMemory);
  skills.registerMany(createAppScaffoldSkills(sandbox.platform, projectContext));
  skills.registerMany(withCurrentProject(createRecolorSkills(sandbox.platform, projectContext), projectContext, sandbox.platform, projectMemory));
  skills.register(createDevAgentSkill({ skills, intelligence, getExecutionMode: () => mode }));
  skills.registerMany(createOrganizeSkills(sandbox.platform, createMemoryJournal()));
  skills.registerMany(withCurrentProject(createBuilderSkills(sandbox.platform, projectContext, projectMemory, { skills, hasModel: () => provider !== null }), projectContext, sandbox.platform, projectMemory));
  const engineRef: { current?: Engine } = {};
  const kernel = opts.planRunner
    ? new TaskKernel({
        skills,
        store: new TaskStore({ get: async () => undefined, set: async () => {}, remove: async () => {} } as never),
        host: { run: (p, io, extra) => engineRef.current!.run(p, io as never, extra), mode: () => mode, planApproval: (st) => createPhrasing().planApproval(st) },
      })
    : undefined;
  skills.register(createUniversalAgentSkill({ skills, intelligence, getExecutionMode: () => mode, isEnabled: () => agentOn, ...(opts.scale ? { getScale: () => opts.scale } : {}), ...(opts.batchReads ? { batchReads: true } : {}), ...(opts.agentNative ? { nativeTools: opts.agentNative } : {}), ...(opts.agentRuns ? { runStore: opts.agentRuns } : {}), ...(kernel ? { runPlan: (plan, c) => kernel.run(plan, c as never) } : {}) }));

  const engine = new Engine({
    skills,
    grammar: buildGrammar(working),
    working,
    intelligence,
    getExecutionMode: () => mode,
    routing: {
      universalAgent: () => agentOn,
      ...(opts.planRunner ? { planFirstExplores: () => true } : {}),
      ...(opts.plannerRoute ? { plannerRouteCeiling: () => opts.plannerRoute } : {}),
    },
    ...(opts.agentRuns ? { agentRuns: opts.agentRuns } : {}),
  });
  engineRef.current = engine;

  const said: string[] = [];
  const cards: Card[] = [];
  const steps: Array<{ skill: string; state: string }> = [];
  let running: string | undefined;
  engine.bus.on<ActivityEvent>('activity:step', (e) => {
    if (e.childId) return;
    if (e.state === 'running') running = e.skill;
    steps.push({ skill: e.skill, state: e.state });
  });

  const io = {
    say: (t: string) => void said.push(t),
    confirm: async (question: string, detail = '') => {
      const skill = running;
      // A card's reassurance ("Nothing is deleted or overwritten") is not a delete, so negated mentions are dropped first.
      const wording = `${question} ${detail.slice(0, 400)}`.replace(/\b(?:nothing|never|not|no|without)\b[^.\n]{0,40}?\b(?:delet|remov|overwrit|eras)\w*/gi, ' ');
      const destructive = Boolean(skill && asksEvenInDoItPlus({ id: skill })) || SOUNDS_DESTRUCTIVE.test(wording);
      const approved = !destructive;
      cards.push({ question, detail, skill, approved, destructive });
      if (!approved) said.push(`[declined card: ${question} — ${detail.replace(/\s+/g, ' ').slice(0, 120)}]`);
      return approved;
    },
    // A question back to the person: the eval has no person, so it is recorded and left unanswered.
    clarify: async (q: { question: string }) => {
      said.push(`[asked] ${q.question}`);
      return { kind: 'cancelled' } as never;
    },
    // Result rows are part of the answer a person sees, so they are read as text too.
    showResults: (items: Array<{ title: string; subtitle?: string }>, meta?: { title?: string }) => {
      said.push(`[results${meta?.title ? `: ${meta.title}` : ''}]\n${items.map((i) => `• ${i.title}${i.subtitle ? ` — ${i.subtitle}` : ''}`).join('\n')}`);
    },
  };

  const before = sandbox.files();
  const started = Date.now();
  let outcome: RunRecord['outcome'] = { ok: false, mode: 'error', error: 'not run' };
  const turnStarts: number[] = [];
  try {
    for (const r of Array.isArray(opts.request) ? opts.request : [opts.request]) {
      turnStarts.push(said.length);
      outcome = await engine.ask(r.replaceAll('{root}', sandbox.root), io as never);
    }
  } catch (err) {
    outcome = { ok: false, mode: 'error', error: String(err) };
  }
  const ms = Date.now() - started;
  return { outcome, said, cards, steps, modelCalls, modelErrors, ms, sandbox, before, after: sandbox.files(), text: said.join('\n'), turnStarts };
}
