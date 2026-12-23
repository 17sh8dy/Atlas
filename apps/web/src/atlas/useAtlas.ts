/**
 * The React binding for the engine.
 *
 * The engine renders nothing and knows nothing about React — it is handed an
 * `io` object and calls it. This hook is that io: it turns `say`, `confirm` and
 * `showResults` into transcript entries and component state, and hands `ask`
 * back to the UI.
 *
 * The interesting piece is `confirm`. The engine awaits a promise before
 * running anything risky, so the approval has to become UI and then resolve
 * back — which is done by parking the resolver in a ref while a card renders
 * in the transcript. That keeps the safety gate exactly where it belongs (in
 * the executor) rather than reimplemented per button.
 */

import { createKnowledgeDeps } from './knowledgeDeps';
import { CLIPBOARD_HISTORY_CHANGED, readClipboardHistoryEnabled } from './clipboardHistory';
import { appChecks } from './selfchecks';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CloudProviderConfig,
  ClarifyAnswer,
  ClarifyChoice,
  ExecutionMode,
  HaltEvent,
  HaltSource,
  PlanOutcome,
  Platform,
  ResultRow,
  Skill,
  SkillArgs,
  SpeechOptions,
  SpeechPreferences,
  Storage,
  VoiceProfile,
  Watch,
} from '@atlas/core';
import { DEFAULT_EXECUTION_MODE, DEFAULT_SPEECH, redactSecrets } from '@atlas/core';
import { isTauri, statsRecord } from '@atlas/platform';
import { metricsForAsk, metricsForPlan, taskMetrics, type Metric } from './statsRecord';
import { folderToOffer, isInsideAnyAllowedFolder } from './folderOffer';
import { MemoryStore, readCloudPlanning, readUniversalAgent } from '@atlas/data';
import { ROUTING_CHANGED } from './routingEvents';
import {
  buildIntelligence,
  DEFAULT_LOCAL_AI_RUNTIME,
  type LocalAiRuntime,
} from './buildIntelligence';
import { readClarifyReply } from './clarify-reply';
import {
  Engine,
  Grammar,
  SkillRegistry,
  WorkingMemory,
  createCoreGrammar,
  createExtraGrammar,
  createCoreSkills,
  createCalcSkills,
  createNotesSkills,
  createOsSkills,
  createReminderSkills,
  createSystemControlSkills,
  createFileToolsSkills,
  createSettingsSkills,
  createShellSkills,
  withSpokenPaths,
  createEverydaySkills,
  createCreatorSkills,
  createAppsSkills,
  createCoverageSkills,
  createCatalogSkills,
  createCatalogFileSkills,
  createCatalogGitSkills,
  createCatalogSystemSkills,
  createPcHealthSkills,
  createFileIntelSkills,
  createWorkflowSkills,
  createBuilderSkills,
  createAssistSkills,
  createTransactionSkills,
  createDocsSkills,
  ResearchContext,
  scaleFor,
  WorkflowLog,
  buildWorkflowReport,
  type WorkflowReport,
  createCatalogMediaSkills,
  createCatalogMakeSkills,
  createSelfTestSkills,
  createClipboardHistorySkills,
  createProbeRunner,
  TaskKernel,
  TaskStore,
  AgentRunStore,
  createTaskSkills,
  ClipboardHistory,
  ReminderScheduler,
  createNetworkSkills,
  createServiceSkills,
  createEnvironmentSkills,
  createStorageSkills,
  createFileFactSkills,
  createSketchSkills,
  createOrganizeSkills,
  withFileJournal,
  createDevToolsSkills,
  compactReview,
  createAppScaffoldSkills,
  createRecolorSkills,
  createProjectToolSkills,
  createPowerShellSkills,
  createFullAccessSkill,
  createTerminalSkills,
  createProjectServerSkill,
  createUniversalAgentSkill,
  createWorkflowMemorySkills,
  WorkflowMemory,
  createPluginSkills,
  loadPlugins,
  ProjectContext,
  withCurrentProject,
  createProjectSkills,
  createDevAgentSkill,
  createUiAgentSkill,
  createWindowSkills,
  createInputSkills,
  createUiaSkills,
  createKbmSkills,
  createScreenSkills,
  createTextSkills,
  createUtilitySkills,
  createWebSearchSkills,
  createSearchManager,
  createPhrasing,
  readAffirmation,
  recordEpisodes,
  createWatchSkills,
  RoutineScheduler,
  createRoutineSkills,
  watchRow,
  createSetupSkills,
  WatchManager,
  SetupStore,
  type EngineIO,
  type FileJournal,
  type JournalBatch,
} from '@atlas/engine';
import { isFullAccessOn, loadFullAccess } from './fullAccess';
import type { CapabilityName, ConfirmOptions, PlanBrief, PresencePreferences, ReviewPayload, SketchPayload } from '@atlas/core';
import { DEFAULT_PRESENCE, maySpeakUnprompted } from '@atlas/core';
import type { InterruptedRun } from '../components/resume-row';

const FILE_JOURNAL_KEY = 'atlas.file-journal';

export type EntryKind = 'you' | 'atlas' | 'results' | 'confirm' | 'clarify' | 'halted' | 'steps';

export type StepState = 'done' | 'failed' | 'declined' | 'halted' | 'skipped';

export interface Entry {
  id: number;
  kind: EntryKind;
  text?: string;
  rows?: ResultRow[];
  meta?: { title?: string; subtitle?: string; private?: boolean };
  /** Confirmation entries carry their own resolution state. */
  question?: string;
  detail?: string;
  /** `halted`: the emergency stop ended the plan while this card was open. */
  answered?: 'yes' | 'no' | 'halted';
  /**
   * What an edit changed (`@atlas/core` `ReviewPayload`). On a confirmation entry it is a PROPOSAL,
   * nothing written; on an `atlas` entry it is what WAS written. Saved in the conversation without
   * its lines (the lines are read back from the checkpoint).
   */
  review?: ReviewPayload;
  /** `atlas` entries: a drawing the connected model wrote as SVG (already sanitised; shown only as an image). */
  sketch?: SketchPayload;
  /** Confirmation entries: button wording and the note once answered (see `ConfirmOptions`). */
  yesLabel?: string;
  noLabel?: string;
  yesNote?: string;
  noNote?: string;
  /** Plan First approval cards: the exploration brief in parts, and the steps (see `ConfirmOptions`). */
  planBrief?: PlanBrief;
  planSteps?: string;
  /** `halted` entries: what stopped Atlas. */
  source?: HaltSource;
  /** `steps` entries: what a multi-step run actually did, one row per step. */
  steps?: { label: string; state: StepState; detail?: string }[];
  /** `steps` entries: the standard account of the run — what changed, what is left, where it is. */
  report?: Pick<WorkflowReport, 'headline' | 'changes' | 'remaining' | 'locations' | 'next'>;
  /** When the entry was added, for animating only what is new (restored entries have none). */
  at?: number;
  /** `atlas` entries: this reply arrived word by word, so it is drawn as it came and not re-animated. */
  streamed?: boolean;
  /** Still arriving. Never true for a restored entry. */
  streaming?: boolean;
  /** `clarify` entries: the options offered. */
  choices?: ClarifyChoice[];
  /** `clarify` entries: what was chosen or typed, once answered. */
  reply?: string;
}

/**
 * Atlas is halted: nothing runs until the person does something new.
 *
 * `epoch` is the native halt this corresponds to, and null for the moment
 * between pressing the on-screen button and the shell confirming it (or
 * forever, in the browser build, which has no native stop).
 */
/**
 * One row per step of a finished plan, for the transcript's collapsed
 * "Ran X actions" disclosure.
 *
 * Every field comes from the `PlanOutcome` the executor returned and nothing
 * else — there is no progress to animate here and no activity to stand in for
 * one. A row exists because a step existed; its state is what that step did.
 * The executor pads the steps a plan never reached (see its own doc comment),
 * so the count is out of what was *planned* rather than out of how far it got.
 *
 * Exported for `action-summary.test.ts`, which drives it from a real
 * `Executor` run rather than a hand-written outcome.
 */
export function stepRowsFrom(
  outcome: PlanOutcome,
  labelFor: (skillId: string) => string,
): { label: string; state: StepState; detail?: string }[] {
  return outcome.outcomes.map((o) => {
    const state: StepState = o.ok
      ? 'done'
      : o.error === 'Halted.'
        ? 'halted'
        : o.error === 'Cancelled.'
          ? 'declined'
          : o.skipped
            ? 'skipped'
            : 'failed';
    return { label: labelFor(o.skill), state, detail: o.ok ? undefined : o.error };
  });
}

export interface HaltState {
  epoch: number | null;
  source: HaltSource;
}

let nextId = 1;

/** Best-effort, fire-and-forget: counting must never slow or break what is being counted. */
function recordMetrics(metrics: Metric[]): void {
  if (!isTauri()) return;
  for (const [name, n] of metrics) void statsRecord(name, n);
}

/** Where the transcript persists — Phase 3's first piece, the same `Storage` port `MemoryStore` already proved this shape against. */
const TRANSCRIPT_KEY = 'atlas.transcript';

/** Entries, not turns — matches `MemoryStore`'s `EPISODIC_LIMIT` precedent for "capped rather than unbounded". */
const TRANSCRIPT_LIMIT = 200;
/** How long to wait after the last change before writing — a whole turn (the "you" entry, the "atlas" reply, maybe a results card) lands as one write instead of three. */
const TRANSCRIPT_SAVE_DELAY_MS = 500;

/**
 * A rows-only result, read aloud. Deliberately not the whole list — the same
 * reasoning `CapabilityBrowser`'s `teaser()` uses for the same shape of
 * problem, just spoken rather than printed: a hundred-odd rows read as "a lot
 * of things", not as a hundred-odd sentences.
 */
function summarizeForSpeech(rows: readonly ResultRow[], meta?: { title?: string }): string {
  if (!rows.length) return meta?.title ?? '';
  const names = rows.slice(0, 5).map((r) => r.title);
  const rest = rows.length - names.length;
  const listed = names.join(', ') + (rest > 0 ? `, and ${rest} more` : '');
  return [meta?.title, listed].filter(Boolean).join(' — ');
}

/**
 * Which of a file skill's own args hold a path worth checking against
 * Allowed Folders, for `isPreapproved` below.
 *
 * `files.rename`'s `newName` is a bare name, not a path (see the skill's own
 * params), so renaming never needs a second path checked — the file stays in
 * the folder it was already in. Every other skill here that isn't listed
 * (read, search, info, everything outside `files.*`) never reaches
 * `isPreapproved` at all, because it isn't `risk: 'confirm'` in the first
 * place — see `effectiveRisk` in `@atlas/engine`'s executor.
 *
 * `project.create` (`@atlas/engine`'s devtools skills) is listed alongside
 * its `files.*` siblings for the same reason: it is `platform.createFolder`
 * under a project-domain name, the identical call `files.createFolder` already
 * makes, so it earns the identical softening. `dependency.install` is
 * deliberately **not** here — it runs a project's own package-manager tooling
 * (network access, postinstall scripts), a materially bigger consequence than
 * writing an empty file, so it keeps asking every time regardless of how
 * trusted the folder is.
 *
 * `files.delete` is deliberately **not** here (1.0.5). It was, back when this
 * table only softened "one file at a time" — but Do It? is defined as
 * automatic for routine work and asking before anything destructive, and
 * removing someone's file is the clearest destructive step there is. Being
 * recoverable from the Recycle Bin does not make it routine.
 */
export const PREAPPROVABLE_PATH_ARGS: Readonly<Record<string, readonly string[]>> = {
  'files.create': ['path'],
  'files.createFolder': ['path'],
  'files.rename': ['path'],
  'files.move': ['path', 'destDir'],
  'files.copy': ['path', 'destDir'],
  'files.append': ['path'],
  'project.create': ['path'],
  'app.scaffold': ['path'],
};

/**
 * A best-effort match against the same list Settings → General's Allowed
 * Folders shows — good enough to decide whether to *ask*, never the security
 * boundary itself. That boundary is `allowed_folders::is_permitted` on the
 * Rust side, which canonicalizes (resolving `..` and symlinks) before every
 * real file operation regardless of what this function decides; the worst
 * this being wrong can do is an unnecessary confirm card (folder judged
 * outside when Rust would allow it) or one confirm card skipped for a path
 * Rust then refuses anyway with its own error — never a file touched this
 * didn't mean to allow.
 */
export { isInsideAnyAllowedFolder };

export function useAtlas(
  platform: Platform,
  capabilities: readonly CapabilityName[],
  storage: Storage,
  voiceProfile: VoiceProfile = {},
  localAi: LocalAiRuntime = DEFAULT_LOCAL_AI_RUNTIME,
  activeProviderId: string | null = null,
  /** Zero or more opt-in cloud providers — see `docs/ARCHITECTURE.md` §6.3. Never required. */
  cloudProviders: readonly CloudProviderConfig[] = [],
  /** How Atlas should speak. `VoiceProfile` above is a different thing entirely. */
  speech: SpeechPreferences = DEFAULT_SPEECH,
  /**
   * Supplied from the app's single `useSpeech` player, rather than created
   * here: the voice screen's visualiser has to read the same analyser that is
   * playing, and two players would mean two Atlases able to talk at once.
   */
  speak: (text: string, options?: SpeechOptions) => void = () => {},
  /** Speaks a reply while it is still streaming in; without it, speech waits for the end. */
  speakStream?: (options?: SpeechOptions) => { append(chunk: string): void; finish(): void },
  executionMode: ExecutionMode = DEFAULT_EXECUTION_MODE,
  /** Called on every halt, for what lives outside the engine — a voice mid-sentence. */
  onHalt: () => void = () => {},
  /** When Atlas may speak a reminder on its own (Settings → General → Background). */
  presence: PresencePreferences = DEFAULT_PRESENCE,
) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const pendingConfirm = useRef<((approved: boolean) => void) | null>(null);
  /** A question Atlas asked about a vague request, and the options it offered. */
  const pendingClarify = useRef<{
    resolve: (answer: ClarifyAnswer) => void;
    choices: ClarifyChoice[];
  } | null>(null);

  const push = useCallback((entry: Omit<Entry, 'id'>) => {
    setEntries((prev) => [...prev, { ...entry, id: nextId++, at: Date.now() }]);
  }, []);

  /**
   * The transcript across restarts — Phase 3's first piece.
   *
   * `Entry` is already a plain, JSON-safe shape (`rows[].payload` is always
   * data a `Platform` method already returned across the same IPC boundary;
   * a captured screenshot rides in a `SkillResult`'s own `data` field as a
   * data: URL string, never as binary in an `Entry`), so this writes the
   * array through as-is rather than needing a serialiser of its own.
   *
   * `loaded` gates the write effect below so a slow first read can never lose
   * a race with it: without this, mounting with `entries` still `[]` would
   * schedule a write of `[]` that could land *after* the real transcript comes
   * back, silently erasing it.
   */
  const loaded = useRef(false);
  /**
   * Set once the saved transcript is back. Watches are restored only after
   * that, because restoring the transcript *replaces* the entries — a
   * "picked up 2 watches" line pushed before it would vanish.
   */
  const [transcriptReady, setTranscriptReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    storage
      .get<Entry[]>(TRANSCRIPT_KEY)
      .then((saved) => {
        if (cancelled) return;
        if (saved?.length) {
          // New entries must never collide with a restored id — this hook can
          // run more than once across the app's lifetime (mode switches),
          // and `nextId` is process-wide by design (see its own declaration).
          const maxId = saved.reduce((m, e) => Math.max(m, e.id), 0);
          if (maxId >= nextId) nextId = maxId + 1;
          // A reply that was mid-stream when the app closed is not still arriving.
          setEntries(
            saved.map((e) => {
              if (e.streaming) return { ...e, streaming: false };
              // A question that was open when the app closed is not still
              // waiting on anyone.
              if (e.kind === 'clarify' && !e.answered) return { ...e, answered: 'halted' as const };
              return e;
            }),
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          loaded.current = true;
          setTranscriptReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // Runs once: `storage` is a stable instance for the app's lifetime, and
    // re-running this on every render would re-fight the write effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    const timer = setTimeout(() => {
      // A list marked private (clipboard history) is shown but never written to disk.
      const keep = entries
        .filter((e) => !(e.kind === 'results' && e.meta?.private))
        // A key pasted into the chat is shown to the person but not kept on disk.
        .map((e) => ({
          ...e,
          ...(e.text ? { text: redactSecrets(e.text) } : {}),
          ...(e.detail ? { detail: redactSecrets(e.detail) } : {}),
          ...(e.question ? { question: redactSecrets(e.question) } : {}),
          // The lines of a diff are not kept in the saved conversation: counts and status are, and
          // the lines come back from the checkpoint by id when someone opens it.
          ...(e.review ? { review: compactReview(e.review) } : {}),
        }));
      storage.set(TRANSCRIPT_KEY, keep.slice(-TRANSCRIPT_LIMIT)).catch(() => {});
    }, TRANSCRIPT_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [entries, storage]);

  /**
   * Read from a ref for the same reason `speechRef` is: cycling modes
   * (Shift+Tab) has to take effect on the very next thing Atlas does, and
   * rebuilding the engine mid-conversation to pick up a new dependency value
   * would cost far more (working memory, the skill registry) than a setting
   * that changed is worth.
   */
  const executionModeRef = useRef<ExecutionMode>(executionMode);
  executionModeRef.current = executionMode;

  const phrasing = useMemo(() => createPhrasing(voiceProfile), [voiceProfile]);
  const memory = useMemo(() => new MemoryStore(storage), [storage]);

  // The record of folder tidy-ups, in Atlas's own storage — what "undo that"
  // and "what did you change" read. Lowercase-and-hyphens on purpose: the
  // storage layer rejects any other spelling *silently* (see the sweep in
  // `storage.rs`), and a journal that never saved is worse than none.
  const fileJournal = useMemo<FileJournal>(
    () => ({
      read: async () => (await storage.get<JournalBatch[]>(FILE_JOURNAL_KEY)) ?? [],
      write: (batches) => storage.set(FILE_JOURNAL_KEY, batches),
    }),
    [storage],
  );

  /**
   * Do It's one "already permitted" exception — see the executor's own doc
   * comment in `@atlas/engine` for the policy and why it exists at all. This
   * is where the policy actually lives: the executor only knows *whether*
   * something answered yes, never *what* "already permitted" means.
   *
   * Reads the allowed-folders list fresh on every call rather than caching
   * it — this only ever runs immediately before what would otherwise be a
   * confirm card, so the extra round-trip is free next to a dialog the user
   * would have had to read and click anyway, and it means a folder added in
   * Settings a moment ago is honoured on the very next command.
   */
  const isPreapproved = useCallback(
    async (skill: Skill, args: SkillArgs): Promise<boolean> => {
      const pathArgs = PREAPPROVABLE_PATH_ARGS[skill.id];
      if (!pathArgs || !platform.allowedFolders) return false;
      const folders = await platform.allowedFolders().catch(() => []);
      if (!folders.length) return false;
      return pathArgs.every((key) => {
        const value = args[key];
        return typeof value === 'string' && isInsideAnyAllowedFolder(value, folders);
      });
    },
    [platform],
  );

  // One instance shared between the grammar (which reads it synchronously to
  // resolve "it"/"the second one") and the engine (which writes to it
  // whenever a skill renders a result list) — see WorkingMemory's doc comment.
  const working = useMemo(() => new WorkingMemory(), []);

  /**
   * Saved setups ("get my PC ready for recording"). Loaded straight away: the
   * "ready for what?" question offers saved names synchronously.
   */
  const setupStore = useMemo(() => new SetupStore(storage), [storage]);
  useEffect(() => {
    void setupStore.load();
  }, [setupStore]);

  /**
   * Atlas Watch. Lives as long as the window, not as long as one engine: the
   * engine is rebuilt whenever a provider or preference changes, and a watch
   * must not be dropped because someone changed their voice. So it reaches
   * the *current* engine through a ref, and says things through one too.
   */
  const engineRef = useRef<Engine | null>(null);
  // Tasks: the books are shared across engine rebuilds (the store), and the kernel currently
  // running work is reachable for Cancel through a ref, like the engine itself.
  const taskStore = useMemo(() => new TaskStore(storage), [storage]);
  // 2.10 Phase 3: where an interrupted agent task is kept (scrubbed; expires) so "resume my task" can pick it up.
  const agentRunStore = useMemo(() => new AgentRunStore(storage), [storage]);
  // The "Resume" row: the latest interrupted agent task, re-read whenever Atlas goes idle (a run that just stopped).
  const [interruptedRun, setInterruptedRun] = useState<InterruptedRun | null>(null);
  const refreshInterrupted = useCallback(() => {
    void agentRunStore
      .resumable()
      .then((r) =>
        setInterruptedRun(
          r ? { id: r.id, goal: r.goal, steps: r.steps.length, updatedAt: r.updatedAt, ...(r.stoppedBecause ? { stoppedBecause: r.stoppedBecause } : {}) } : null,
        ),
      )
      .catch(() => setInterruptedRun(null));
  }, [agentRunStore]);
  useEffect(() => {
    if (!busy) refreshInterrupted();
  }, [busy, refreshInterrupted]);
  const taskKernelRef = useRef<TaskKernel | null>(null);
  const taskHandle = useMemo(
    () => ({
      store: taskStore,
      cancel: (id: string) => taskKernelRef.current?.cancel(id) ?? false,
    }),
    [taskStore],
  );
  // Tasks that newly ended are counted for the Stats page (counts only; see statsRecord.ts).
  useEffect(() => {
    if (!isTauri()) return;
    let seen: Map<string, string> | null = null;
    let alive = true;
    const check = () =>
      void taskStore.list().then((all) => {
        if (!alive) return;
        const m = taskMetrics(seen as Map<string, never> | null, all);
        seen = new Map(all.map((t) => [t.id, t.status]));
        recordMetrics(m);
      });
    check();
    const off = taskStore.subscribe(check);
    return () => {
      alive = false;
      off();
    };
  }, [taskStore]);
  // Whether a cloud model may be asked to plan an action (Settings → Intelligence). Read at the
  // moment a model is about to be asked; on by default, as it has always been.
  const cloudPlanningRef = useRef(true);
  useEffect(() => {
    let alive = true;
    const load = () => void readCloudPlanning(storage).then((v) => alive && (cloudPlanningRef.current = v)).catch(() => {});
    load();
    window.addEventListener(ROUTING_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(ROUTING_CHANGED, load);
    };
  }, [storage]);
  // The Universal Agent switch (Settings → Intelligence). 2.10: ON unless the person switched it off (no saved
  // value reads as on). Read when a request arrives, via the ref. It starts false only until storage has been read
  // (a moment at start-up), and stays false if storage cannot be read at all: an unknown state does not start agents.
  const universalAgentRef = useRef(false);
  useEffect(() => {
    let alive = true;
    const load = () => void readUniversalAgent(storage).then((v) => alive && (universalAgentRef.current = v)).catch(() => {});
    load();
    window.addEventListener(ROUTING_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(ROUTING_CHANGED, load);
    };
  }, [storage]);
  const announceRef = useRef<(text: string) => void>(() => {});
  const needsYouRef = useRef<(watch: Watch) => void>(() => {});
  const watchManager = useMemo(
    () =>
      new WatchManager({
        storage,
        platform,
        host: {
          run: (plan, runIo, extra) =>
            engineRef.current
              ? engineRef.current.run(plan, runIo, extra)
              : Promise.resolve({
                  ok: false,
                  ran: 0,
                  aborted: true,
                  outcomes: [
                    {
                      skill: plan.steps[0]?.skill ?? '',
                      ok: false,
                      error: 'Atlas is still starting.',
                    },
                  ],
                }),
          announce: (text) => announceRef.current(text),
          needsYou: (watch) => needsYouRef.current(watch),
          notify: (title, body) => void platform.notify?.(title, body).catch(() => false),
        },
      }),
    [storage, platform],
  );
  useEffect(() => () => watchManager.dispose(), [watchManager]);

  // Reminders and alarms: kept in storage, checked against the clock every
  // second, and fired as a notification (and a line in the chat) — including
  // ones that came due while Atlas was closed, marked as missed.
  // Clipboard history: opt-in, memory only (see engine `clipboard/history.ts`). The poller below
  // reads the clipboard ONLY while the setting is on.
  const clipHistory = useMemo(() => new ClipboardHistory(), []);
  const clipEnabled = useRef(false);
  useEffect(() => {
    let alive = true;
    void readClipboardHistoryEnabled(storage).then((v) => {
      if (alive) clipEnabled.current = v;
    });
    const onChange = (e: Event) => {
      clipEnabled.current = (e as CustomEvent).detail === true;
      if (!clipEnabled.current) clipHistory.clear();
    };
    window.addEventListener(CLIPBOARD_HISTORY_CHANGED, onChange);
    const timer = window.setInterval(() => {
      if (!clipEnabled.current || !platform.readClipboard) return;
      platform
        .readClipboard()
        // Re-checked on arrival: a read already in flight when the setting was
        // switched off must not put its text back into a history just cleared.
        .then((text) => {
          if (clipEnabled.current) clipHistory.capture(text);
        })
        .catch(() => {});
    }, 1500);
    return () => {
      alive = false;
      window.removeEventListener(CLIPBOARD_HISTORY_CHANGED, onChange);
      window.clearInterval(timer);
      clipHistory.clear();
    };
  }, [storage, platform, clipHistory]);

  const reminders = useMemo(
    () =>
      new ReminderScheduler({
        storage,
        notify: (title, body) => void platform.notify?.(title, body).catch(() => false),
        announce: (text) => announceRef.current(text),
      }),
    [storage, platform],
  );
  useEffect(() => {
    void reminders.start();
    return () => reminders.dispose();
  }, [reminders]);

  // Routines: a recurring plan the person approved once. Runs through the same engine as
  // everything else, and the emergency stop pauses every one (see applyHalt).
  const routines = useMemo(
    () =>
      new RoutineScheduler({
        storage,
        run: (plan, runIo, extra) =>
          engineRef.current
            ? engineRef.current.run(plan, runIo, extra)
            : Promise.resolve({
                ok: false,
                ran: 0,
                aborted: true,
                outcomes: [{ skill: plan.steps[0]?.skill ?? '', ok: false, error: 'Atlas is still starting.' }],
              }),
        announce: (text) => announceRef.current(text),
        notify: (title, body) => void platform.notify?.(title, body).catch(() => false),
      }),
    [storage, platform],
  );
  useEffect(() => {
    void routines.start();
    return () => routines.dispose();
  }, [routines]);

  // Which search backends recently refused lives here, not inside the engine
  // memo below: the engine is rebuilt whenever a provider setting changes, and
  // a spent Tavily allowance should not be forgotten every time it is.
  const searchManager = useMemo(() => createSearchManager(platform), [platform]);

  // Saving or removing a search key is exactly when that memory is wrong.
  // The event's name is owned by Settings' WebSearch section (string, not an
  // import, so the hook does not depend on a settings page).
  useEffect(() => {
    const forget = () => searchManager.reset();
    window.addEventListener('atlas:search-key-changed', forget);
    return () => window.removeEventListener('atlas:search-key-changed', forget);
  }, [searchManager]);

  // Built once per change to the settings that shape it, outside the engine
  // memo, so the UI can also ask "is a model active?" without a second build.
  const builtIntelligence = useMemo(
    () => buildIntelligence({ localAi, activeProviderId, cloudProviders }),
    [localAi, activeProviderId, cloudProviders],
  );
  const hasModel = builtIntelligence.registry.active() !== null;

  // "Think longer": extended thinking and a fuller answer, for the messages
  // sent while it is on. Stays on until turned off — it is a mode, and a mode
  // that quietly reset after one message would be a surprise in the other
  // direction.
  const [thinkLonger, setThinkLonger] = useState(false);

  // What each run did, in one standard shape: feeds "what did you just do" and the steps disclosure.
  const workflowLog = useMemo(() => new WorkflowLog(), []);
  // What documentation research has read this session: the developer agent is shown it, fenced, on every step.
  const researchNotes = useMemo(() => new ResearchContext(), []);

  useEffect(() => void loadFullAccess(platform), [platform]);

  const engine = useMemo(() => {
    // Full access is a switch the person can flip at any time, so it is read on every use, not at start-up.
    const skills = new SkillRegistry({
      capabilities: () => (isFullAccessOn() ? [...capabilities, 'full-access' as const] : capabilities),
    });
    // Every single-file skill is journaled, so "undo that" and "what did you
    // change" cover all file work, not only the tidy-up.
    // Spoken names ("notes.txt in documents") are resolved outside the journal, so
    // the journal records the real path and "undo that" works on it.
    skills.registerMany(
      withSpokenPaths(
        withFileJournal(createCoreSkills(platform, memory, skills, phrasing), fileJournal),
        platform,
        memory,
      ),
    );
    skills.registerMany(createWebSearchSkills(platform, searchManager));
    skills.registerMany(createUtilitySkills());
    skills.registerMany(createTextSkills());
    skills.registerMany(createCalcSkills());
    skills.registerMany(createNotesSkills(memory));
    skills.registerMany(createOsSkills(platform));
    skills.registerMany(createSystemControlSkills(platform));
    skills.registerMany(createFileToolsSkills(platform, memory));
    skills.registerMany(createSettingsSkills(platform, memory));
    skills.registerMany(createShellSkills(platform, memory));
    skills.registerMany(createEverydaySkills(platform));
    skills.registerMany(createCreatorSkills(platform, memory));
    skills.registerMany(createAppsSkills(platform));
    skills.registerMany(createCoverageSkills(platform));
    skills.registerMany(createCatalogSkills(platform, skills));
    skills.registerMany(createCatalogFileSkills(platform, memory));
    skills.registerMany(createCatalogSystemSkills(platform));
    // 1.0.8: read-only PC health (metrics, errors, software, drivers, report) and file intelligence.
    skills.registerMany(createPcHealthSkills(platform));
    skills.registerMany(createFileIntelSkills(platform));
    skills.registerMany(createWorkflowSkills(workflowLog));
    // Tasks: a dependency-ordered set of steps, each one run through THIS engine's validated
    // executor. The kernel itself acts on nothing — it sequences, saves progress and recovers.
    const taskKernel = new TaskKernel({
      skills,
      store: taskStore,
      host: {
        run: (plan, runIo, extra) =>
          engineRef.current
            ? engineRef.current.run(plan, runIo, extra)
            : Promise.resolve({
                ok: false,
                ran: 0,
                aborted: true,
                outcomes: [{ skill: plan.steps[0]?.skill ?? '', ok: false, error: 'Atlas is still starting.' }],
              }),
        mode: () => executionModeRef.current,
        planApproval: (steps) => phrasing.planApproval(steps),
      },
    });
    skills.registerMany(createTaskSkills(taskKernel));
    taskKernelRef.current = taskKernel;
    // Research while building: read the documentation, keep notes with their sources.
    skills.registerMany(createDocsSkills({ platform, context: researchNotes, search: searchManager }));
    skills.registerMany(createCatalogMediaSkills(platform, memory));
    skills.registerMany(createCatalogMakeSkills(platform, memory));
    skills.registerMany(createClipboardHistorySkills({ platform, history: clipHistory, isEnabled: () => clipEnabled.current }));
    skills.registerMany(createReminderSkills(reminders));
    skills.registerMany(createNetworkSkills(platform));
    skills.registerMany(createServiceSkills(platform));
    skills.registerMany(createEnvironmentSkills(platform));
    skills.registerMany(createStorageSkills(platform));
    skills.registerMany(createFileFactSkills(platform));
    skills.registerMany(createSketchSkills(platform));
    skills.registerMany(createOrganizeSkills(platform, fileJournal));
    // The developer skills may leave the folder out (the current project fills in)
    // or speak it ("atlas"); a successful run makes its folder the current project.
    const projectContext = new ProjectContext(memory);
    skills.registerMany(withCurrentProject(createDevToolsSkills(platform), projectContext, platform, memory));
    skills.registerMany(withCurrentProject(createCatalogGitSkills(platform), projectContext, platform, memory));
    skills.registerMany(createProjectSkills(platform, projectContext, memory));
    // describe → build → check → open: the check, and "what did you build".
    skills.registerMany(withCurrentProject(createBuilderSkills(platform, projectContext, memory, { skills, hasModel: () => builtIntelligence.registry.active() !== null }), projectContext, platform, memory));
    // Starter projects written with no model (a clicker game, a desktop app, a site).
    skills.registerMany(createAppScaffoldSkills(platform, projectContext));
    // Recolour a project's whole look with no model: preview, backup, undo.
    skills.registerMany(withCurrentProject(createRecolorSkills(platform, projectContext), projectContext, platform, memory));
    // Replace across a project (backed up, undoable), code statistics, and a TODO finder.
    skills.registerMany(withCurrentProject(createProjectToolSkills(platform, projectContext), projectContext, platform, memory));
    // Commands (cmd, PowerShell, any CLI), with or without a model; the execution mode decides when to ask.
    const commandDeps = {
      mode: () => executionModeRef.current,
      readOutsideContent: () => skills.readOutsideContentRecently(),
      projectDir: () => new ProjectContext(memory).get(),
    };
    const fullAccess = createFullAccessSkill(platform, commandDeps);
    skills.register(fullAccess);
    skills.registerMany(createPowerShellSkills(platform, { isOn: isFullAccessOn, skill: fullAccess }, commandDeps));
    // The same fences, but a window the person can see and keep using, read back to confirm it started.
    skills.registerMany(createTerminalSkills(platform));
    skills.register(createProjectServerSkill(platform, () => projectContext.get()));
    // Plugins add project templates (data only, validated); engines are found, never started.
    skills.registerMany(createPluginSkills(platform));
    void loadPlugins(platform).catch(() => undefined);
    skills.registerMany(createWindowSkills(platform));
    skills.registerMany(createInputSkills(platform));
    skills.registerMany(createUiaSkills(platform));
    skills.registerMany(createKbmSkills(platform));
    skills.registerMany(createScreenSkills(platform));
    skills.registerMany(
      createSetupSkills({
        platform,
        skills,
        store: setupStore,
        phrasing,
        getExecutionMode: () => executionModeRef.current,
      }),
    );
    // `built` is assigned below; planFor is only ever called later, by a request.
    let built: Engine | null = null;
    // Read-only trust and debugging tools (1.0.9): audit my tools, dry run, explain an error,
    // change impact, config diff, evidence from files.
    skills.registerMany(
      createAssistSkills({
        platform,
        skills,
        memory,
        current: projectContext,
        planFor: (text) => (built ? built.planFor(text) : Promise.resolve(null)),
      }),
    );
    // Several steps as one unit: validated first, checkpointed, undone where the tools allow it.
    skills.registerMany(
      createTransactionSkills({
        skills,
        storage,
        getExecutionMode: () => executionModeRef.current,
        phrasing,
        planFor: (text) => (built ? built.planFor(text) : Promise.resolve(null)),
      }),
    );
    skills.registerMany(
      createWatchSkills({
        platform,
        skills,
        manager: () => watchManager,
        planFor: (text) => (built ? built.planFor(text) : Promise.resolve(null)),
      }),
    );
    skills.registerMany(
      createRoutineSkills({
        scheduler: routines,
        skills,
        planFor: (text) => (built ? built.planFor(text) : Promise.resolve(null)),
      }),
    );
    // Workflows the person approved and named; replayed through the ordinary executor, never pre-approved.
    const workflowMemory = new WorkflowMemory(storage);
    void workflowMemory.load();
    skills.registerMany(
      createWorkflowMemorySkills({
        memory: workflowMemory,
        skills,
        getExecutionMode: () => executionModeRef.current,
        planFor: (text) => (built ? built.planFor(text) : Promise.resolve(null)),
        lastPlan: () => (built ? built.lastPlanned() : null),
        phrasing,
      }),
    );

    const grammar = new Grammar();
    grammar.addMany(createCoreGrammar(working));
    grammar.addMany(createExtraGrammar());
    skills.registerMany(
      createSelfTestSkills({
        skills,
        platform,
        route: (text) => grammar.parse(text)?.steps[0]?.skill ?? null,
        extraChecks: () => appChecks({ storage, executionMode: () => executionModeRef.current, hasModel: () => builtIntelligence.registry.active() !== null }),
      }),
    );

    // The models Atlas can talk to, and which one is in use — see
    // `buildIntelligence`. This is the conversation and reasoning layer only:
    // skills, the executor and permissions are built around it and never
    // consult which provider is active. Everything is inert until the user
    // switches it on, and Atlas works completely with all of it off.
    const intelligence = builtIntelligence.registry;

    // A bigger model is given a longer job. `atlas.agent.context-tokens` pins the working memory (still held to the model's limit).
    const agentScale = async () => {
      const capacity = await intelligence.active()?.capacity?.().catch(() => null);
      const pinned = await storage.get<number>('atlas.agent.context-tokens').catch(() => undefined);
      return scaleFor(capacity, pinned);
    };

    // The developer agent needs `intelligence` (to ask the selected model itself) and
    // `skills` (to validate/run each step it proposes) both already built,
    // which is why this registration sits after them rather than beside the
    // other `createXSkills(platform)` calls above.
    skills.register(
      createDevAgentSkill({
        skills,
        intelligence,
        phrasing,
        getExecutionMode: () => executionModeRef.current,
        research: researchNotes,
        getScale: agentScale,
      }),
    );
    // Same reasoning, same shape, for the UI-driving agent — see
    // `packages/engine/src/uiagent/loop.ts`'s module doc.
    skills.register(
      createUiAgentSkill({
        skills,
        intelligence,
        phrasing,
        getExecutionMode: () => executionModeRef.current,
      }),
    );

    // Works a multi-step goal out across EVERY capability, only when asked ("figure out how to…").
    skills.register(
      createUniversalAgentSkill({
        skills,
        intelligence,
        phrasing,
        getScale: agentScale,
        runStore: agentRunStore,
        // Plan First: explore read-only, then ONE plan card; the task kernel runs only the approved plan and saves progress.
        runPlan: (plan, runCtx) => taskKernel.run(plan, runCtx as unknown as EngineIO),
        getExecutionMode: () => executionModeRef.current,
        isEnabled: () => universalAgentRef.current,
        verify: createProbeRunner(platform),
        isPreapproved,
        // Developer diagnostics only: set window.__ATLAS_TRACE = true in the console to keep the agent's prompts and replies in memory.
        trace: (e) => {
          const g = globalThis as unknown as { __ATLAS_TRACE?: boolean; __atlasAgentTrace?: unknown[] };
          if (g.__ATLAS_TRACE) (g.__atlasAgentTrace ??= []).push(e);
        },
      }),
    );

    built = new Engine({
      skills,
      grammar,
      voice: voiceProfile,
      working,
      intelligence,
      getExecutionMode: () => executionModeRef.current,
      isPreapproved,
      probes: createProbeRunner(platform),
      agentRuns: agentRunStore,
      routing: { cloudPlanning: () => cloudPlanningRef.current, universalAgent: () => universalAgentRef.current, planFirstExplores: () => true },
      // Built-in knowledge about Nova and Atlas (signed pack, verified natively). Desktop only: it needs the native side.
      ...(platform.id === 'tauri' ? { knowledge: createKnowledgeDeps({ capabilityCount: () => skills.available().length }) } : {}),
    });
    return built;
  }, [
    workflowLog,
    researchNotes,
    clipHistory,
    storage,
    setupStore,
    reminders,
    routines,
    watchManager,
    platform,
    searchManager,
    builtIntelligence,
    capabilities,
    memory,
    fileJournal,
    phrasing,
    voiceProfile,
    working,
    isPreapproved,
    taskStore,
    agentRunStore,
  ]);

  // Episodic memory doesn't touch the ask/io path at all — it just listens.
  // Which route a model-written plan took and how it ended: counts only, to the diagnostics file.
  useEffect(
    () =>
      engine.bus.on<{ route: string | null; attempts: number; result: string; steps: number }>('gateway:plan', (p) => {
        void platform.logDiagnostic?.(
          'gateway',
          `route=${p.route ?? 'none'} asks=${p.attempts} result=${p.result} steps=${p.steps}`,
        )?.catch(() => {});
      }),
    [engine, platform],
  );
  useEffect(() => recordEpisodes(engine.bus, memory, engine.skills), [engine, memory]);

  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);

  // Watches speak into the conversation; a restored one says so once, after
  // the saved transcript is back (see `transcriptReady`).
  // A reminder, timer or watch result is spoken only if the person switched that on and it is not a quiet moment.
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  announceRef.current = (text: string) => {
    push({ kind: 'atlas', text });
    if (maySpeakUnprompted(presenceRef.current, new Date())) speakIfEnabled(text);
  };
  // A watch that stopped to ask arrives as its question *with* the answers —
  // the same row "what are you watching?" shows — not a line to go and act on
  // somewhere else.
  needsYouRef.current = (watch: Watch) => {
    push({ kind: 'atlas', text: `✋ A watch needs you: ${watch.question?.question ?? ''}` });
    push({ kind: 'results', rows: [watchRow(watch)] });
  };
  useEffect(() => {
    if (transcriptReady) void watchManager.load();
  }, [transcriptReady, watchManager]);

  /**
   * A record of what a multi-step run did, as one collapsed row.
   *
   * Only for plans of two or more steps: a single action already says what
   * happened in its own reply, and a disclosure for one line is noise. After
   * a halt it is the answer to "what had Atlas already done?", so it lands
   * above the halt marker rather than below it.
   */
  useEffect(
    () =>
      engine.bus.on<{ mode: string; outcome?: PlanOutcome }>('engine:done', (payload) => {
        const outcome = payload.outcome;
        if (payload.mode !== 'command' || !outcome) return;
        // Every run is written down, so “what did you just do” can answer — except that question itself.
        const report = buildWorkflowReport(outcome, {
          labelFor: (id) => engine.skills.get(id)?.label ?? id,
          riskOf: (id) => engine.skills.get(id)?.risk,
        });
        if (!(outcome.outcomes.length === 1 && outcome.outcomes[0]!.skill === 'workflow.last')) workflowLog.record(report);
        if (outcome.outcomes.length < 2) return;
        const steps = stepRowsFrom(outcome, (id) => engine.skills.get(id)?.label ?? id);
        setEntries((prev) => {
          const { headline, changes, remaining, locations, next } = report;
          const entry: Entry = { id: nextId++, kind: 'steps', steps, report: { headline, changes, remaining, locations, next }, at: Date.now() };
          const last = prev[prev.length - 1];
          if (outcome.halted && last?.kind === 'halted') return [...prev.slice(0, -1), entry, last];
          return [...prev, entry];
        });
      }),
    [engine, workflowLog],
  );

  /**
   * Speak a reply, if speaking is on.
   *
   * Read from a ref rather than a dependency so that turning speech on or off
   * does not rebuild `io` — which would rebuild the engine's context in the
   * middle of a conversation. The setting is read at the moment of speaking,
   * which is also when it should be.
   */
  const speechRef = useRef<SpeechPreferences>(DEFAULT_SPEECH);
  speechRef.current = speech;

  const speakIfEnabled = useCallback(
    (text: string) => {
      const prefs = speechRef.current;
      if (!prefs.enabled) return;
      const spoken = text.trim();
      if (!spoken) return;
      // Fire and forget: the transcript is already on screen, and a failed
      // synthesis must never turn into an error in the conversation.
      void speak(spoken, { voiceId: prefs.voiceId, pace: prefs.pace });
    },
    [speak],
  );

  /** A confirmation card, and the promise the engine is parked on until it is answered. */
  const askConfirm = useCallback(
    (question: string, detail?: string, options?: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        pendingConfirm.current = resolve;
        push({ kind: 'confirm', question, detail, ...options });
        // Spoken as well as shown. A question that only exists on a card is
        // a question someone who is talking never hears, and they are left
        // waiting on an assistant that has quietly stopped.
        speakIfEnabled(detail ? `${question} ${detail}` : question);
      }),
    [push, speakIfEnabled],
  );

  const io = useMemo<EngineIO>(
    () => ({
      say: (text, options) => {
        push({
          kind: 'atlas',
          text,
          ...(options?.review ? { review: options.review } : {}),
          ...(options?.sketch ? { sketch: options.sketch } : {}),
        });
        // `aloud: false` is a skill saying its answer is for the eyes — a
        // password, a hash, a page of statistics. Still shown, still
        // copyable, just not read out.
        if (options?.aloud !== false) speakIfEnabled(text);
      },
      showResults: (rows, meta) => {
        push({ kind: 'results', rows, meta });
        // A rows-only answer carries no spoken message (see the executor's
        // "quiet when the skill rendered its own output" rule) because a card
        // on screen already answers the question — for whoever is looking at
        // the screen right now. The voice screen has no card to look at at
        // all, and even in chat a silent reply reads as broken rather than
        // answered, so this is the one place both surfaces get a sentence for
        // what would otherwise be nothing back.
        speakIfEnabled(meta?.private ? (meta.title ?? '') : summarizeForSpeech(rows, meta));
      },
      // Words as they are generated, not the whole answer at the end. The
      // engine asks for this only when a model is answering; everything else
      // still arrives through `say`. Speech waits for the finished text — a
      // voice reading half a sentence is worse than one that starts a moment
      // later.
      stream: () => {
        const id = nextId++;
        setEntries((prev) => [
          ...prev,
          { id, kind: 'atlas', text: '', at: Date.now(), streamed: true, streaming: true },
        ]);
        // Sentences are spoken as they finish, so the voice starts after the
        // first one rather than after the whole answer.
        const prefs = speechRef.current;
        const voice =
          prefs.enabled && speakStream
            ? speakStream({ voiceId: prefs.voiceId, pace: prefs.pace })
            : null;
        let streamedAny = false;
        return {
          append: (chunk: string) => {
            if (chunk.trim()) streamedAny = true;
            voice?.append(chunk);
            setEntries((prev) =>
              prev.map((e) => (e.id === id ? { ...e, text: (e.text ?? '') + chunk } : e)),
            );
          },
          finish: (full: string) => {
            setEntries((prev) =>
              prev.map((e) => (e.id === id ? { ...e, text: full, streaming: false } : e)),
            );
            // What was streamed has been spoken; `full` may carry a Sources
            // footer that is for the eyes. Nothing streamed (a reply that came
            // back whole) is spoken the ordinary way.
            if (voice && streamedAny) voice.finish();
            else {
              voice?.finish();
              if (full.trim()) speakIfEnabled(full);
            }
          },
        };
      },
      // Asking instead of guessing: a card in the transcript, options on it,
      // and the composer stays open for a typed answer. The engine is parked
      // on this promise exactly as it is on a confirmation.
      clarify: (question) =>
        new Promise<ClarifyAnswer>((resolve) => {
          pendingClarify.current = { resolve, choices: [...question.choices] };
          push({ kind: 'clarify', question: question.question, choices: [...question.choices] });
          speakIfEnabled(question.question);
        }),
      confirm: (question, detail, options) => askConfirm(question, detail, options),
      // Offered when a step was refused for naming a folder Atlas may not
      // touch. The card names the folder; "Add It?" is the grant, and nothing
      // is added on any other answer.
      offerFolder: async (args) => {
        // The offer is for a place that is not allowed yet, so it asks the probe (which works
        // there) rather than pathInfo (which refuses outside Allowed Folders by design).
        const probe = platform.probePath ?? platform.pathInfo;
        if (!probe || !platform.addAllowedFolder) return false;
        const allowed = (await platform.allowedFolders?.().catch(() => [])) ?? [];
        const folder = await folderToOffer(args, allowed, probe.bind(platform));
        if (!folder) return false;
        const yes = await askConfirm(
          'That folder is outside what Atlas is allowed to touch. Add it?',
          folder,
          {
            yesLabel: 'Add It?',
            noLabel: 'Not Now',
            yesNote: '✓ Added to your allowed folders.',
            noNote: 'Not added.',
          },
        );
        if (!yes) return false;
        try {
          await platform.addAllowedFolder(folder);
          return true;
        } catch {
          return false;
        }
      },
    }),
    [push, speakIfEnabled, speakStream, askConfirm, platform],
  );

  /** Answer the outstanding question, and mark its card as answered. */
  const answerClarify = useCallback((answer: ClarifyAnswer, label: string) => {
    const pending = pendingClarify.current;
    pendingClarify.current = null;
    setEntries((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i >= 0; i--) {
        const entry = next[i];
        if (entry && entry.kind === 'clarify' && !entry.answered) {
          next[i] = {
            ...entry,
            answered: answer.kind === 'cancelled' ? 'no' : 'yes',
            reply: answer.kind === 'cancelled' ? undefined : label,
          };
          break;
        }
      }
      return next;
    });
    pending?.resolve(answer);
  }, []);

  /** Said while a confirmation was open, and not an answer to it. */
  const queued = useRef<string | null>(null);

  /** Answer the outstanding confirmation, and mark its card as decided. */
  const answerConfirm = useCallback((approved: boolean) => {
    const resolve = pendingConfirm.current;
    pendingConfirm.current = null;
    // Mark the most recent unanswered card, searching backwards: the engine
    // only ever has one confirmation outstanding, and it is always the latest.
    setEntries((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i >= 0; i--) {
        const entry = next[i];
        if (entry && entry.kind === 'confirm' && !entry.answered) {
          next[i] = { ...entry, answered: approved ? 'yes' : 'no' };
          break;
        }
      }
      return next;
    });
    resolve?.(approved);
  }, []);

  // ── Emergency stop ──────────────────────────────────────────────────────
  //
  // The stop has already happened by the time anything here runs: the shell
  // latched every hand, killed running tools and dropped model requests
  // before it emitted the event (see halt.rs). This is the renderer catching
  // up — telling the engine to stop thinking about it, clearing what was
  // queued, and showing the state.
  const [halt, setHalt] = useState<HaltState | null>(null);
  const haltRef = useRef<HaltState | null>(null);
  haltRef.current = halt;
  /** The button's native call, so resuming can wait for an epoch it hasn't heard yet. */
  const nativeHalt = useRef<Promise<number> | null>(null);
  const onHaltRef = useRef(onHalt);
  onHaltRef.current = onHalt;

  const applyHalt = useCallback(
    (event: { epoch: number | null; source: HaltSource }) => {
      engine.halt();
      // Every watch pauses too, and stays paused until the person resumes it.
      void watchManager.haltAll();
      void routines.pauseAll();
      queued.current = null;
      onHaltRef.current();

      const already = haltRef.current;
      const next: HaltState = {
        epoch: event.epoch ?? already?.epoch ?? null,
        source: already?.source ?? event.source,
      };
      haltRef.current = next;
      setHalt(next);
      // One marker per halt the person caused, not one per native echo of it:
      // the button applies locally at once and then hears its own event.
      if (already) return;

      const resolve = pendingConfirm.current;
      pendingConfirm.current = null;
      resolve?.(false);
      const question = pendingClarify.current;
      pendingClarify.current = null;
      question?.resolve({ kind: 'cancelled' });
      setEntries((prev) => [
        ...prev.map((e) =>
          (e.kind === 'confirm' || e.kind === 'clarify') && !e.answered
            ? { ...e, answered: 'halted' as const }
            : e,
        ),
        { id: nextId++, kind: 'halted', source: event.source, at: Date.now() },
      ]);
    },
    [engine, watchManager, routines],
  );

  useEffect(() => {
    const native = platform.halt;
    if (!native) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    void native
      .onHalt((event: HaltEvent) => applyHalt(event))
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    // A reload while halted (or a halt from before this hook mounted) is
    // still a halt — pick the state up rather than show Atlas as ready.
    void native
      .status()
      .then((status) => {
        if (alive && status.halted && !haltRef.current) {
          const next: HaltState = { epoch: status.epoch, source: 'shortcut' };
          haltRef.current = next;
          setHalt(next);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [platform, applyHalt]);

  /** The on-screen stop button. */
  const requestHalt = useCallback(() => {
    applyHalt({ epoch: null, source: 'button' });
    if (platform.halt) {
      nativeHalt.current = platform.halt.now();
      nativeHalt.current.catch(() => {});
    }
  }, [applyHalt, platform]);

  /**
   * Leave the halted state. Only ever from something the person did — a new
   * message, a button — and only for the halt they saw: if a newer one
   * happened in the meantime, it stays in force.
   */
  const resume = useCallback(async (): Promise<boolean> => {
    const current = haltRef.current;
    if (!current) return true;
    const native = platform.halt;
    if (native) {
      let epoch = current.epoch;
      if (epoch === null) epoch = (await nativeHalt.current?.catch(() => null)) ?? null;
      if (epoch !== null && !(await native.reset(epoch).catch(() => false))) {
        const status = await native.status().catch(() => null);
        if (status?.halted) {
          const next: HaltState = { epoch: status.epoch, source: current.source };
          haltRef.current = next;
          setHalt(next);
          return false;
        }
      }
    }
    nativeHalt.current = null;
    haltRef.current = null;
    setHalt(null);
    return true;
  }, [platform]);

  const ask = useCallback(
    /**
     * `echo` is how a replayed instruction avoids appearing twice.
     *
     * Saying something that is neither yes nor no over a confirmation both
     * declines the card *and* is the next instruction, so the words are shown
     * where they were said and the replay below stays silent. Without it the
     * transcript claims you typed the same sentence twice.
     */
    async (text: string, options: { echo?: boolean } = {}) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      /**
       * An outstanding confirmation owns whatever you say next.
       *
       * Without this the answer is simply dropped: `busy` stays true for as
       * long as the executor is awaiting the card, so "yes" arrived, matched
       * the early return, and vanished — which from the outside looks like
       * Atlas getting stuck on his own question.
       */
      if (pendingClarify.current) {
        push({ kind: 'you', text: trimmed });
        const reading = readClarifyReply(trimmed, pendingClarify.current.choices);
        if (reading.kind === 'needs-text') {
          // Picked an option that wants typing, or a number that is not one:
          // say what is needed and keep waiting.
          push({ kind: 'atlas', text: reading.prompt });
        } else {
          answerClarify(reading.answer, reading.label);
        }
        return;
      }

      if (pendingConfirm.current) {
        push({ kind: 'you', text: trimmed });
        const answer = readAffirmation(trimmed);
        answerConfirm(answer === 'yes');
        // Something that is neither yes nor no is a new instruction, not an
        // answer. The pending action is declined rather than left hanging, and
        // what was actually said is queued for once the executor has unwound.
        if (answer === null) queued.current = trimmed;
        return;
      }

      if (busy) return;
      // Sending something new is the explicit act that ends a halt.
      if (haltRef.current && !(await resume())) return;
      if (options.echo !== false) push({ kind: 'you', text: trimmed });
      setBusy(true);
      try {
        const outcome = await engine.ask(trimmed, io, { thinkLonger: thinkLonger && hasModel });
        recordMetrics(metricsForAsk(outcome));
      } finally {
        setBusy(false);
      }
    },
    [busy, engine, io, push, answerConfirm, answerClarify, resume, thinkLonger, hasModel],
  );

  /**
   * Run whatever was said over a confirmation, once the engine is free.
   *
   * A ref rather than state: this is a handoff between two turns, not
   * something the screen renders, and putting it in state would re-render the
   * transcript to carry a string nobody can see.
   */
  const askRef = useRef(ask);
  askRef.current = ask;
  useEffect(() => {
    if (busy || !queued.current) return;
    const next = queued.current;
    queued.current = null;
    // Already shown, at the point where it declined the card.
    void askRef.current(next, { echo: false });
  }, [busy]);

  /** Run a row's action — the same executor path a typed command takes. */
  const runAction = useCallback(
    async (skill: string, args: Record<string, string | number | boolean>) => {
      if (haltRef.current && !(await resume())) return;
      setBusy(true);
      try {
        const outcome = await engine.run(
          { source: 'direct', intent: 'action', confidence: 1, steps: [{ skill, args }] },
          io,
        );
        if (outcome && typeof outcome === 'object' && 'outcomes' in outcome) {
          recordMetrics(metricsForPlan(outcome as Parameters<typeof metricsForPlan>[0]));
        }
      } finally {
        setBusy(false);
      }
    },
    [engine, io, resume],
  );

  // Clear conversation also clears what Atlas is keeping in mind about it (2.10 short-term memory): a follow-up after
  // clearing must not resolve "it" against something no longer on screen.
  const clear = useCallback(() => {
    setEntries([]);
    engine.clearShortTermMemory();
  }, [engine]);

  /**
   * Put text on the clipboard for the UI.
   *
   * Goes through the `Platform` port first, which is the same route the
   * `clipboard.copy` skill takes — one clipboard implementation, not a second
   * one living in a component. `navigator.clipboard` is the fallback for the
   * browser build, where the port has no clipboard to offer.
   */
  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      const value = String(text ?? '');
      if (!value.trim()) return false;

      if (platform.writeClipboard) {
        try {
          if (await platform.writeClipboard(value)) return true;
        } catch {
          // fall through — a failing port is a reason to try the other route,
          // not a reason to tell the user copying is broken
        }
      }
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        return false;
      }
    },
    [platform],
  );

  return {
    entries,
    busy,
    /**
     * Is a confirmation waiting on the user right now?
     *
     * Exported because `busy` is true throughout — the executor is parked on
     * the card — and every surface that gates input on `busy` would otherwise
     * refuse the very answer the engine is waiting for. `ask` already handles
     * a typed answer correctly; this is what lets one reach it.
     *
     * Derived from the transcript rather than from `pendingConfirm`, because
     * that is a ref: changing it would not re-render anything, and a gate that
     * only lifts on the next unrelated render is not a gate.
     */
    awaitingAnswer: entries.some(
      (e) => (e.kind === 'confirm' || e.kind === 'clarify') && !e.answered,
    ),
    /** Is a model connected and switched on? Nothing about thinking longer means anything without one. */
    hasModel,
    thinkLonger,
    toggleThinkLonger: () => setThinkLonger((on) => !on),
    ask,
    runAction,
    /** Null unless Atlas is halted. */
    halt,
    requestHalt,
    resume,
    answerConfirm,
    answerClarify,
    clear,
    copy,
    /** What Atlas is keeping in mind about this conversation (2.10 short-term memory), for the "Keeping in mind" panel. */
    shortTermSnapshot: () => engine.shortTermMemory(),
    /** Let go of it. Never touches a file or the transcript. */
    forgetShortTerm: () => engine.clearShortTermMemory(),
    /**
     * The engine's own bus, for a surface that wants to watch rather than
     * ask — the activity panel subscribes to `activity:step` on it. Handed
     * out rather than wrapped for the same reason `memory` is: anything
     * useful here already depends on the engine's event shapes.
     */
    engineBus: engine.bus,
    skillCount: engine.skills.available().length,
    skills: engine.skills,
    /** Atlas Watch — for Settings → Watches. */
    watches: watchManager,
    /** The task books and Cancel — for Settings → Tasks. */
    tasks: taskHandle,
    /** The latest agent task that stopped part-way, for the Resume row (null when there is none). */
    interruptedRun,
    /** Picks it up: the engine asks first, with its own card. */
    resumeInterrupted: () => void ask('resume my task'),
    /** Forgets the stored record (nothing on the machine is touched). */
    dismissInterrupted: () => {
      if (!interruptedRun) return;
      setInterruptedRun(null);
      void agentRunStore.remove(interruptedRun.id).finally(refreshInterrupted);
    },
    /** Saved setups — for Settings → Setups. */
    setups: setupStore,
    greeting: phrasing.greeting(),
    atlasName: voiceProfile.atlasName?.trim() || 'Atlas',
    /**
     * Handed straight out rather than wrapped in narrower callbacks. Home
     * reads `episodes()` for Recent Activity and Settings' Activity tab reads
     * and deletes from the same store — both already depend on the `Memory`
     * port shape, so there is nothing a wrapper here would hide.
     */
    memory,
  };
}
