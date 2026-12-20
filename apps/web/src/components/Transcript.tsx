/**
 * The conversation.
 *
 * Four entry shapes, because an assistant that can act needs to show more than
 * two colours of speech bubble: what you said, what Atlas said, rows you can
 * act on, and the approval gate that stands in front of anything risky.
 *
 * The confirmation card is the one worth looking at twice. It renders inline in
 * the transcript rather than as a modal, so the request stays in the context
 * that produced it — and once answered it stays visible, showing what you
 * decided. An approval that vanishes leaves no record of having been given.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Icons, cn } from '@atlas/ui';
import type { Entry, StepState } from '../atlas/useAtlas';
import { useTextStyle } from '../app/text-style';
import { CapabilityBrowser } from './CapabilityBrowser';
import { RevealText } from './RevealText';
import type { ActivityRun, ClarifyAnswer } from '@atlas/core';
import { LatticeRow } from './LatticeRow';
import { ReviewBlock } from './review/ReviewBlock';
import { SketchBlock } from './SketchBlock';

/** An entry this new was just said; anything older was already read. */
const FRESH_MS = 1500;

import { CitedReply } from './CitedReply';
import { ClarifyCard } from './ClarifyCard';
import { hasSources } from './citations';

interface Props {
  entries: Entry[];
  busy: boolean;
  onAnswerConfirm(approved: boolean): void;
  /** Answer a question Atlas asked about a vague request. */
  onAnswerClarify(answer: ClarifyAnswer, label: string): void;
  onRunAction(skill: string, args: Record<string, string | number | boolean>): void;
  onCopy(text: string): Promise<boolean>;
  /**
   * Ask one of your own messages again.
   *
   * Worth having because a lot of what Atlas answers is a *reading* rather
   * than a fact — "what's running", disk space, the battery — and the honest
   * way to refresh one is to ask again, not to invent a cache to invalidate.
   */
  onAskAgain?(text: string): void;
  /**
   * The run happening right now, if there is one.
   *
   * Drives `LatticeRow` end to end — "Thinking" while it has no steps yet
   * (the grammar is still deciding, or nothing will ever need a step at all,
   * as with a plain question), each real step appearing beneath the header
   * as it runs, settling into one line once the run really ends. See
   * `LatticeRow`'s own doc comment for why the old separate `ActivityPanel`
   * render is gone from here — it would now be showing the same steps twice.
   */
  activeRun?: ActivityRun | null;
}

export function Transcript({
  entries,
  busy,
  onAnswerConfirm,
  onAnswerClarify,
  onRunAction,
  onCopy,
  onAskAgain,
  activeRun,
}: Props) {
  const endRef = useRef<HTMLDivElement>(null);

  /** Keep a reply being written in view — unless you have scrolled up to read something else. */
  const followReveal = useCallback(() => {
    const end = endRef.current;
    const scroller = end?.closest<HTMLElement>('.overflow-y-auto');
    if (!end || !scroller) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120) {
      end.scrollIntoView({ block: 'end' });
    }
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [entries.length, busy]);

  // Words are arriving: the answer is the thing to be looking at, so follow it
  // (unless the person has scrolled up to read something else).
  const last = entries[entries.length - 1];
  const streamingNow = last?.streaming === true;
  const awaitingYou = entries.some(
    (e) => (e.kind === 'confirm' || e.kind === 'clarify') && !e.answered,
  );
  useEffect(() => {
    if (streamingNow) followReveal();
  }, [streamingNow, last?.text, followReveal]);

  return (
    <div className="flex flex-col gap-3 px-6 py-5">
      {entries.map((entry) => (
        <EntryView
          key={entry.id}
          entry={entry}
          onAnswerConfirm={onAnswerConfirm}
          onAnswerClarify={onAnswerClarify}
          onRunAction={onRunAction}
          busy={busy}
          onCopy={onCopy}
          onAskAgain={onAskAgain}
          onReveal={followReveal}
        />
      ))}

      {/* Sized and placed like an assistant message, because that is what is
          about to replace it — the text lands where the lattice was and
          nothing below it moves. A centred spinner would have to be pushed
          out of the way by the answer it was waiting for. */}
      {/* Not while a card is waiting on you: then Atlas is not thinking, it is
          waiting, and a running "Thinking" clock beside a question is a
          small lie. The card is the status. */}
      {busy && !streamingNow && !awaitingYou && (
        <div className="max-w-[85%]">
          <LatticeRow run={activeRun} />
        </div>
      )}

      <div ref={endRef} />
    </div>
  );
}

/**
 * The action rail under an assistant message. Copy is the only action so far,
 * and it is built as a rail rather than a lone button so the next one (retry,
 * speak, save as note) lands here instead of inventing a second pattern.
 *
 * What it copies is exactly `entry.text` — the string already on screen.
 * There is no hidden metadata to strip because the transcript never holds
 * any: skill ids, arguments and outcomes live on the engine's own entries,
 * and results rows are a different entry kind that has no rail at all.
 */
function MessageActions({
  text,
  onCopy,
}: {
  text: string;
  onCopy(text: string): Promise<boolean>;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A message can be copied, then copied again before the confirmation has
  // faded. Without clearing, the first timer resets the label while the
  // second copy is still fresh.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const handle = useCallback(async () => {
    const ok = await onCopy(text);
    setState(ok ? 'copied' : 'failed');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1600);
  }, [onCopy, text]);

  if (!text.trim()) return null;

  return (
    <div className="mt-1.5 flex items-center gap-1">
      <button
        type="button"
        onClick={handle}
        // Visible on hover and on keyboard focus, and always visible once
        // pressed so the confirmation cannot be missed by moving the mouse.
        className={cn(
          'text-foreground-subtle hover:text-foreground hover:bg-surface duration-fast',
          'flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition',
          'focus-visible:opacity-100',
          state === 'idle' ? 'opacity-0 group-hover:opacity-100' : 'opacity-100',
        )}
        aria-label={state === 'copied' ? 'Copied to clipboard' : 'Copy this message'}
      >
        {state === 'copied' ? (
          <Icons.Check className="h-3.5 w-3.5" />
        ) : (
          <Icons.Clipboard className="h-3.5 w-3.5" />
        )}
        {state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : 'Copy'}
      </button>
    </div>
  );
}

function EntryView({
  entry,
  busy,
  onAnswerConfirm,
  onAnswerClarify,
  onRunAction,
  onCopy,
  onAskAgain,
  onReveal,
}: {
  onReveal?(): void;
  entry: Entry;
  busy: boolean;
  onAnswerConfirm(approved: boolean): void;
  onAnswerClarify(answer: ClarifyAnswer, label: string): void;
  onRunAction(skill: string, args: Record<string, string | number | boolean>): void;
  onCopy(text: string): Promise<boolean>;
  onAskAgain?(text: string): void;
}) {
  if (entry.kind === 'you') {
    // The rail hangs under your own message, aligned right with it, and the
    // wrapper is what `group-hover` keys on — the same pattern the assistant's
    // copy button uses rather than a second one invented for this.
    return (
      <div className="group flex max-w-[80%] flex-col items-end self-end">
        <div className="accent-surface text-primary-foreground atlas-you whitespace-pre-wrap rounded-2xl rounded-br-md px-4 py-2.5">
          {entry.text}
        </div>
        {entry.text?.trim() && onAskAgain && (
          <button
            type="button"
            onClick={() => onAskAgain(entry.text ?? '')}
            disabled={busy}
            className={cn(
              'text-foreground-subtle hover:text-foreground hover:bg-surface duration-fast',
              'mt-1.5 flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition',
              'opacity-0 focus-visible:opacity-100 group-hover:opacity-100',
              'disabled:pointer-events-none disabled:opacity-0',
            )}
            aria-label="Ask this again"
            title="Ask this again"
          >
            <Icons.RotateCcw className="h-3.5 w-3.5" />
            Again
          </button>
        )}
      </div>
    );
  }

  if (entry.kind === 'atlas') {
    // The action rail sits in a group wrapper rather than inside the message,
    // so the button never reflows the text it belongs to.
    return (
      <div className="group max-w-[85%]">
        <div className="atlas-reply whitespace-pre-wrap leading-relaxed">
          {entry.streamed || hasSources(entry.text ?? '') ? (
            <CitedReply
              text={entry.text ?? ''}
              streaming={entry.streaming}
              onOpen={(url) => onRunAction('web.open', { url })}
            />
          ) : (
            <Reply entry={entry} onProgress={onReveal} />
          )}
        </div>
        {/* An edit that was WRITTEN: what changed, whether it is still in place, review and undo. */}
        {entry.review && <ReviewBlock review={entry.review} context="result" />}
        {entry.sketch && (
          <SketchBlock
            sketch={entry.sketch}
            onCopy={onCopy}
            onSave={(svg, name) => onRunAction('sketch.save', { svg, name })}
          />
        )}
        {!entry.streaming && <MessageActions text={entry.text ?? ''} onCopy={onCopy} />}
      </div>
    );
  }

  if (entry.kind === 'steps' && entry.steps) {
    return <StepsDisclosure steps={entry.steps} report={entry.report} />;
  }

  if (entry.kind === 'halted') {
    // A marker in the record, not a message: Atlas did not say anything, it
    // was stopped. It stays after the halt is over, so reading back shows
    // where a run was cut off and by what.
    return (
      <div role="note" className="text-foreground-subtle flex items-center gap-3 py-1 text-xs">
        <span className="bg-border h-px flex-1" />
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="bg-danger h-2 w-2 rounded-[2px]" />
          Halted {entry.source === 'button' ? 'with the stop button' : 'with the stop key'}
        </span>
        <span className="bg-border h-px flex-1" />
      </div>
    );
  }

  if (entry.kind === 'clarify') {
    return (
      <ClarifyCard
        question={entry.question ?? ''}
        choices={entry.choices ?? []}
        answered={entry.answered}
        reply={entry.reply}
        onAnswer={onAnswerClarify}
      />
    );
  }

  if (entry.kind === 'confirm') {
    const answered = entry.answered;
    return (
      <div
        className={cn(
          'duration-fast max-w-[85%] rounded-xl border p-4 transition',
          answered === 'yes' && 'border-border bg-surface/50 opacity-70',
          answered === 'no' && 'border-border bg-surface/50 opacity-70',
          answered === 'halted' && 'border-border bg-surface/50 opacity-70',
          !answered && 'border-primary/40 bg-primary/5',
        )}
      >
        <div className="flex items-start gap-2.5">
          <Icons.Shield className="text-primary mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-foreground text-sm font-medium">{entry.question}</p>
            {entry.planBrief ? (
              <PlanBriefBlock brief={entry.planBrief} steps={entry.planSteps ?? ''} />
            ) : entry.detail && (
              // `whitespace-pre-wrap` alongside `break-all`: a single-step
              // confirmation is one long line that may need breaking mid-word
              // (a path), while a Plan First approval is a newline-joined
              // numbered list that has to keep its line breaks to read as one.
              <p className="text-foreground-subtle mt-1 whitespace-pre-wrap break-all text-xs">
                {entry.detail}
              </p>
            )}

            {/* An edit that has NOT been written: the diff, so the answer is an informed one. */}
            {entry.review && <ReviewBlock review={entry.review} context="proposal" answered={answered} />}

            {answered ? (
              <p className="text-foreground-subtle mt-2 text-xs">
                {answered === 'yes'
                  ? (entry.yesNote ?? '✓ You approved this.')
                  : answered === 'halted'
                    ? 'Halted before this ran.'
                    : (entry.noNote ?? '✕ You declined this.')}
              </p>
            ) : (
              <div className="mt-3 flex gap-2">
                <Button size="sm" onClick={() => onAnswerConfirm(true)}>
                  {entry.yesLabel ?? 'Yes, do it'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onAnswerConfirm(false)}>
                  {entry.noLabel ?? 'Cancel'}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Results rows have their own actions already, and a result list is not
  // prose — copying it would produce a wall of titles nobody asked for. So
  // only spoken messages get the rail.

  // Results that arrived with a grouping get the browser: sections with
  // counts, collapsed, so a hundred-odd rows read as "a lot of things" rather
  // than as a wall. A flat result set — a file search, a process list — is
  // still a flat list, because grouping it would be inventing structure the
  // skill did not report.
  if (entry.rows?.some((row) => row.group)) {
    return (
      <CapabilityBrowser
        rows={entry.rows}
        title={entry.meta?.title}
        subtitle={entry.meta?.subtitle}
      />
    );
  }

  // Results.
  return (
    <div className="border-border bg-surface/40 max-w-[92%] overflow-hidden rounded-xl border">
      {entry.meta?.title && (
        <div className="border-border flex items-baseline justify-between border-b px-4 py-2.5">
          <span className="text-foreground text-xs font-medium">{entry.meta.title}</span>
          {entry.meta.subtitle && (
            <span className="text-foreground-subtle text-xs">{entry.meta.subtitle}</span>
          )}
        </div>
      )}

      <ul className="divide-border divide-y">
        {entry.rows?.map((row, i) => (
          <li key={i} className="flex items-center gap-3 px-4 py-2.5">
            <span className="text-base leading-none">{row.icon ?? '•'}</span>
            <div className="min-w-0 flex-1">
              <p className="text-foreground truncate text-sm">{row.title}</p>
              {row.subtitle && (
                <p className="text-foreground-subtle truncate text-xs">{row.subtitle}</p>
              )}
            </div>
            <div className="flex shrink-0 gap-1.5">
              {row.actions?.map((action) => (
                <Button
                  key={action.label}
                  size="sm"
                  variant="ghost"
                  onClick={() => onRunAction(action.skill, action.args)}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** An assistant message, revealed per Personalization → Text & colors when it is new. */
/**
 * A Plan First approval laid out (2.10): what the plan is, what Atlas looked at (read-only, nothing changed), what it
 * is not sure about, then the steps. The unknowns are what the person approves along with the plan, so they stand out.
 */
function PlanBriefBlock({ brief, steps }: { brief: NonNullable<Entry['planBrief']>; steps: string }) {
  return (
    <div className="mt-2 space-y-2 text-xs">
      <p className="text-foreground-subtle">
        {brief.resumed
          ? 'Picking this plan up where it stopped. Steps that already finished are not run again; the steps below are what is left.'
          : 'I looked around first, reading only. Nothing has been changed yet.'}
      </p>
      {brief.summary && <p className="text-foreground">{brief.summary}</p>}
      {brief.looked.length > 0 && (
        <details className="text-foreground-subtle">
          <summary className="cursor-pointer select-none">
            Looked at {brief.looked.length === 1 ? '1 thing' : `${brief.looked.length} things`}
          </summary>
          <ul className="mt-1 list-disc space-y-0.5 break-all pl-4">
            {brief.looked.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </details>
      )}
      {brief.unknowns.length > 0 && (
        <div className="border-warning/40 bg-warning/5 rounded-lg border px-2.5 py-1.5">
          <p className="text-warning font-medium">Not sure about</p>
          <ul className="text-foreground mt-0.5 list-disc space-y-0.5 pl-4">
            {brief.unknowns.map((u, i) => (
              <li key={i}>{u}</li>
            ))}
          </ul>
        </div>
      )}
      {steps && <p className="text-foreground-subtle whitespace-pre-wrap break-all">{steps}</p>}
    </div>
  );
}

function Reply({ entry, onProgress }: { entry: Entry; onProgress?(): void }) {
  const { style, reducedMotion } = useTextStyle();
  // Decided once, on mount: a reply that finished animating must not animate
  // again when something else in the transcript re-renders it.
  const [animate] = useState(
    () =>
      !reducedMotion &&
      style.animation !== 'off' &&
      entry.at !== undefined &&
      Date.now() - entry.at < FRESH_MS,
  );
  return (
    <RevealText
      text={entry.text ?? ''}
      animate={animate}
      animation={style.animation}
      speed={style.speed}
      onProgress={onProgress}
    />
  );
}

const STEP_ICON: Record<StepState, { glyph: string; className: string; label: string }> = {
  done: { glyph: '✓', className: 'text-success', label: 'Done' },
  failed: { glyph: '✕', className: 'text-danger', label: 'Failed' },
  declined: { glyph: '–', className: 'text-foreground-subtle', label: 'Declined' },
  halted: { glyph: '■', className: 'text-danger', label: 'Halted' },
  skipped: { glyph: '–', className: 'text-foreground-subtle', label: 'Skipped' },
};

/**
 * The one line the disclosure shows collapsed.
 *
 * Counted from the rows, which come from the executor's own outcomes — so
 * "Ran 4 actions" means four steps returned `ok`, and "Stopped after 1 of 5"
 * means the stop landed with four still to go. Nothing here is estimated from
 * elapsed time or from how busy Atlas looked.
 *
 * Exported for `action-summary.test.ts`.
 */
export function summarizeSteps(steps: { state: StepState }[]): string {
  const done = steps.filter((s) => s.state === 'done').length;
  if (steps.some((s) => s.state === 'halted')) {
    return `Stopped after ${done} of ${steps.length} actions`;
  }
  return done === steps.length
    ? `Ran ${steps.length} actions`
    : `${done} of ${steps.length} actions completed`;
}

/**
 * What a multi-step run did, collapsed to one line until asked — the same
 * disclosure Claude uses for its own tool calls. The replies each step gave
 * stay where they were said; this is the index to them, not a second copy.
 */
function StepsDisclosure({ steps, report }: { steps: NonNullable<Entry['steps']>; report?: Entry['report'] }) {
  const [open, setOpen] = useState(false);
  const summary = summarizeSteps(steps);

  return (
    <div className="max-w-[85%]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'text-foreground-subtle hover:text-foreground duration-fast -ml-1.5 flex items-center gap-1.5',
          'rounded-md px-1.5 py-1 text-xs transition',
          'focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2',
        )}
      >
        <Icons.ChevronRight
          className={cn('duration-fast h-3.5 w-3.5 transition-transform', open && 'rotate-90')}
        />
        {summary}
      </button>
      {open && (
        <ol className="border-border atlas-reply-in ml-[5px] mt-1 border-l pl-3.5">
          {steps.map((step, i) => {
            const icon = STEP_ICON[step.state];
            return (
              <li key={i} className="flex items-baseline gap-2 py-1 text-xs">
                <span
                  aria-label={icon.label}
                  className={cn('w-3 shrink-0 text-center', icon.className)}
                >
                  {icon.glyph}
                </span>
                <span className="text-foreground">{step.label}</span>
                {step.detail && step.state === 'failed' && (
                  <span className="text-foreground-subtle truncate">{step.detail}</span>
                )}
                {step.state !== 'done' && step.state !== 'failed' && (
                  <span className="text-foreground-subtle">{icon.label.toLowerCase()}</span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {open && report && <RunReport report={report} />}
    </div>
  );
}

/** The standard account of a run, under its steps: what changed, what is left, where it is. */
function RunReport({ report }: { report: NonNullable<Entry['report']> }) {
  const sections: Array<[string, string[]]> = [
    ['What changed', report.changes],
    ['Still to do', report.remaining],
    ['Where to find it', report.locations],
  ];
  return (
    <div className="border-border atlas-reply-in ml-[5px] mt-2 border-l pl-3.5 text-xs">
      <p className="text-foreground">{report.headline}</p>
      {sections
        .filter(([, items]) => items.length > 0)
        .map(([title, items]) => (
          <div key={title} className="mt-1.5">
            <p className="text-foreground-subtle">{title}</p>
            <ul className="mt-0.5">
              {items.slice(0, 6).map((item, i) => (
                <li key={i} className="text-foreground break-words py-0.5">
                  {item}
                </li>
              ))}
            </ul>
          </div>
        ))}
      {report.next && <p className="text-foreground-subtle mt-1.5">{report.next}</p>}
    </div>
  );
}
