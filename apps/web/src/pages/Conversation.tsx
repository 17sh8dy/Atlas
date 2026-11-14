/**
 * The whole product, on one screen.
 *
 * There is no navigation here on purpose. An assistant's job is to remove the
 * need to go and find things, so a sidebar of places to go would be arguing
 * with its own premise. Everything happens in the transcript, and Settings is
 * one button away rather than a permanent fixture.
 *
 * ── Home: a companion, not a dashboard ───────────────────────────────────
 * The empty state used to lead with six capability cards — "here is a grid
 * of things I can do," the same shape every AI dashboard opens with. What it
 * leads with now is Atlas saying who it is (the mark, its name, a line that
 * states the relationship rather than a feature list) and Recent Activity —
 * what Atlas has actually done on this machine, which reads as "I have been
 * useful to you" in a way a static card grid cannot. The six cards still
 * exist — see `CapabilityCards` — reachable from the small "What can Atlas
 * do?" link rather than occupying the first thing you see.
 *
 * "160 capabilities · Local-first · No account required" used to sit right
 * under the name. It moved to Settings → About, where a person who wants
 * that reassurance goes looking for it — a fact worth stating once, in the
 * place that answers "can I trust this", rather than as permanent chrome on
 * the screen you open the most.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  ActivityRun,
  Attachment,
  ClarifyAnswer,
  EpisodicEvent,
  ExecutionMode,
  FileDragEvent,
  Memory,
} from '@atlas/core';
import { episodeOutcome } from '@atlas/core';
import { AtlasMark, Modal } from '@atlas/ui';
import { Composer } from '../components/Composer';
import { Transcript } from '../components/Transcript';
import { HomeBackdrop } from '../effects/HomeBackdrop';
import { CapabilityCards } from '../components/CapabilityCards';
import { RecentActivity } from '../components/RecentActivity';
import { ResumeRow } from '../components/ResumeRow';
import type { InterruptedRun } from '../components/resume-row';
import type { Entry } from '../atlas/useAtlas';
import { useWheelSpeed } from '../atlas/useWheelSpeed';

interface Props {
  /** Percent of normal wheel-scroll speed (Settings → General). */
  scrollSpeed?: number;
  entries: Entry[];
  busy: boolean;
  /** A confirmation is open, so the composer must stay usable. */
  awaitingAnswer: boolean;
  /** "Think longer" — absent when no model is connected, so the bubble never promises nothing. */
  thinkLonger?: { on: boolean; onToggle(): void };
  /** Where Recent Activity reads from, and nowhere else — see `EmptyState`. */
  memory: Memory;
  greeting: string;
  atlasName: string;
  onAsk(text: string): void;
  onRunAction(skill: string, args: Record<string, string | number | boolean>): void;
  onAnswerConfirm(approved: boolean): void;
  onAnswerClarify(answer: ClarifyAnswer, label: string): void;
  onCopy(text: string): Promise<boolean>;
  /** Re-ask one of your own messages. */
  onAskAgain?(text: string): void;
  executionMode: ExecutionMode;
  onCycleExecutionMode(): void;
  /** Passed through to the composer; absent when this build cannot listen. */
  dictation?: { active: boolean; transcribing: boolean; onToggle(): void };
  dictated?: { text: string; at: number } | null;
  /** The emergency stop — see `Composer`. */
  onStop?(): void;
  stopKey?: string | null;
  halted?: boolean;
  onResume?(): void;
  /** The "+" button, built by the shell where the platform and the share live. */
  contextButton?: ReactNode;
  attachments?: Attachment[];
  onRemoveAttachment?(id: string): void;
  onExtractAttachment?(id: string): void;
  /** The native file-drag feed and what to do with a drop on the chat bar — see `Composer`. */
  subscribeFileDrag?: (handler: (event: FileDragEvent) => void) => Promise<() => void>;
  onDropFiles?(paths: string[]): void;
  /**
   * The screen-share status bar.
   *
   * Above the transcript rather than inside the composer, and deliberately:
   * it has to stay in view while the conversation scrolls, because a share
   * you have scrolled past is a share you have forgotten is running.
   */
  shareBar?: ReactNode;
  /** The run in flight, for the live activity disclosure in the transcript. */
  activeRun?: ActivityRun | null;
  /** The unsent text, kept by the shell so a trip to Settings doesn't lose it — see `Composer`. */
  draft?: string;
  onDraftChange?(text: string): void;
  /** An agent task that stopped part-way (2.10): shown as a Resume row above the composer while Atlas is idle. */
  interruptedRun?: InterruptedRun | null;
  onResumeInterrupted?(): void;
  onDismissInterrupted?(): void;
}

export function Conversation({
  scrollSpeed,
  entries,
  busy,
  awaitingAnswer,
  thinkLonger,
  memory,
  greeting,
  atlasName,
  onAsk,
  onRunAction,
  onAnswerConfirm,
  onAnswerClarify,
  onCopy,
  onAskAgain,
  executionMode,
  onCycleExecutionMode,
  dictation,
  dictated,
  onStop,
  stopKey,
  halted,
  onResume,
  contextButton,
  attachments,
  onRemoveAttachment,
  onExtractAttachment,
  subscribeFileDrag,
  onDropFiles,
  shareBar,
  activeRun,
  draft,
  onDraftChange,
  interruptedRun,
  onResumeInterrupted,
  onDismissInterrupted,
}: Props) {
  // A Home card was clicked: its starter text (possibly '') goes into the
  // composer and takes focus. `at` forces the effect in `Composer` to fire
  // even when the same card is clicked twice in a row with nothing typed
  // in between — same pattern as `dictated` just below it.
  const [prefill, setPrefill] = useState<{ text: string; at: number } | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  useWheelSpeed(scrollerRef, scrollSpeed ?? 100);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollerRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {entries.length === 0 ? (
          <EmptyState
            memory={memory}
            greeting={greeting}
            atlasName={atlasName}
            onSelect={(starter) => setPrefill({ text: starter, at: Date.now() })}
          />
        ) : (
          <Transcript
            entries={entries}
            busy={busy}
            onAnswerConfirm={onAnswerConfirm}
            onAnswerClarify={onAnswerClarify}
            onRunAction={onRunAction}
            onCopy={onCopy}
            onAskAgain={onAskAgain}
            activeRun={activeRun}
          />
        )}
      </div>

      {shareBar}

      {interruptedRun && !busy && !halted && onResumeInterrupted && onDismissInterrupted && (
        <ResumeRow run={interruptedRun} onResume={onResumeInterrupted} onDismiss={onDismissInterrupted} />
      )}

      <Composer
        onSubmit={onAsk}
        busy={busy}
        awaitingAnswer={awaitingAnswer}
        thinkLonger={thinkLonger}
        executionMode={executionMode}
        onCycleExecutionMode={onCycleExecutionMode}
        dictation={dictation}
        dictated={dictated}
        prefill={prefill}
        draft={draft}
        onDraftChange={onDraftChange}
        onStop={onStop}
        stopKey={stopKey}
        halted={halted}
        onResume={onResume}
        contextButton={contextButton}
        attachments={attachments}
        onRemoveAttachment={onRemoveAttachment}
        onExtractAttachment={onExtractAttachment}
        subscribeFileDrag={subscribeFileDrag}
        onDropFiles={onDropFiles}
      />
      <p className="text-foreground-subtle px-4 pb-2 text-center text-[11px] leading-snug select-none">
        Atlas can make mistakes or provide inaccurate information. Verify important details before
        relying on them.
      </p>
    </div>
  );
}

function EmptyState({
  memory,
  greeting,
  atlasName,
  onSelect,
}: {
  memory: Memory;
  greeting: string;
  atlasName: string;
  /** A card was clicked, or the Recent Activity empty state's CTA — carries
   *  its starter text, or '' for an empty focus. */
  onSelect(starter: string): void;
}) {
  const [episodes, setEpisodes] = useState<EpisodicEvent[] | null>(null);
  const [browseOpen, setBrowseOpen] = useState(false);

  // Fetched fresh on every mount rather than kept live: this component only
  // ever mounts when Home becomes visible again (a fresh launch, or clearing
  // the conversation) — see `RecentActivity`'s doc comment for why there is
  // nothing to subscribe to in between.
  useEffect(() => {
    let alive = true;
    void memory.episodes().then((events) => {
      // Home lists what was done; the failed and declined ones live in Settings → Activity.
      if (alive) setEpisodes(events.filter((e) => episodeOutcome(e) === 'done'));
    });
    return () => {
      alive = false;
    };
  }, [memory]);

  return (
    <div className="relative my-auto flex w-full flex-col items-center px-6 py-8">
      {/*
        Behind everything below it, and unable to come forward: the backdrop is
        `z-0` and every child here sits in the `relative z-10` stack that
        follows. See `HomeBackdrop` for why it is this restrained, and for the
        three conditions under which it does not render at all.
      */}
      <HomeBackdrop />

      <div className="relative z-10 flex w-full flex-col items-center">
        <div className="accent-surface text-primary-foreground mb-4 grid h-11 w-11 place-items-center rounded-xl">
          <AtlasMark className="h-5 w-5" />
        </div>

        {/*
          The invitation ("What are you working on?") is the thing this screen
          is for — everything above it is supporting context, not competing
          for the eye. Identity and subtitle are one small, quiet line; the
          greeting itself carries the weight, in size and spacing rather than
          a border or a card.
        */}
        <h1 className="text-foreground-subtle text-xs font-medium tracking-wide">
          {atlasName} <span aria-hidden="true">·</span> Your personal computer companion
        </h1>
        <p className="text-foreground mt-3 max-w-lg text-center text-2xl font-semibold leading-snug tracking-tight">
          {greeting}
        </p>

        <div className="mt-8 w-full max-w-lg">
          {/* `null` while the first read is in flight — rendering nothing for
              that instant beats flashing the empty state and then replacing
              it with real rows a moment later. */}
          {episodes && <RecentActivity episodes={episodes} onDoSomething={() => onSelect('')} />}
        </div>

        <button
          type="button"
          onClick={() => setBrowseOpen(true)}
          className="text-foreground-subtle hover:text-foreground duration-fast mt-6 text-xs transition"
        >
          What can Atlas do?
        </button>
      </div>

      <Modal
        open={browseOpen}
        onOpenChange={setBrowseOpen}
        label="What Atlas can help with"
        className="max-w-3xl"
      >
        <div className="border-border bg-surface max-h-[80vh] overflow-y-auto rounded-2xl border p-6 shadow-lg">
          <h2 className="text-foreground text-sm font-semibold">What Atlas can help with</h2>
          <p className="text-foreground-subtle mt-1 text-xs leading-relaxed">
            Pick a category to start typing, or just say what you need.
          </p>
          <div className="mt-5">
            <CapabilityCards
              onSelect={(starter) => {
                setBrowseOpen(false);
                onSelect(starter);
              }}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
