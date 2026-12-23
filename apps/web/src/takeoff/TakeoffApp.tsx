/**
 * Atlas Takeoff: the compact flight window.
 *
 * A face for the main window's engine (see `protocol.ts`). Because it asks the same engine, every
 * setting applies without being copied here:
 *  - typing speed and reply animation: `RevealText` with the saved Text & colors style;
 *  - text color, theme, accent: the same providers, followed live across windows via `storage`;
 *  - emergency stop: the red Abort button calls the native halt directly (it works even if the main
 *    window is busy), and the global stop key still works from anywhere;
 *  - Full access and execution mode: the engine's own, shown here as chips.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icons, cn } from '@atlas/ui';
import { DEFAULT_HALT_SHORTCUT, type Platform } from '@atlas/core';
import { RevealText } from '../components/RevealText';
import { useTextStyle } from '../app/text-style';
import { loadFullAccess, useFullAccess } from '../atlas/fullAccess';
import { TAKEOFF_EVENT, type TakeoffEntry, type TakeoffSnapshot } from './protocol';

const EMPTY: TakeoffSnapshot = {
  entries: [],
  busy: false,
  awaitingAnswer: false,
  halted: false,
  hasModel: false,
  executionMode: 'doIt',
};
const FRESH_MS = 1500;
const MODE_LABEL: Record<string, string> = {
  doIt: 'Do it',
  doItPlus: 'Do it+',
  planFirst: 'Plan first',
  confirmActions: 'Confirm actions',
};

type Phase = 'standby' | 'airborne' | 'hold' | 'aborted';

export function TakeoffApp({ platform }: { platform: Platform }) {
  const [snap, setSnap] = useState<TakeoffSnapshot>(EMPTY);
  const [linked, setLinked] = useState(false);
  const [goal, setGoal] = useState('');
  const [stopKey, setStopKey] = useState<string>(DEFAULT_HALT_SHORTCUT);
  // A flight is what happened since this id; opening Takeoff does not replay the old chat.
  const [baseline, setBaseline] = useState<number | null>(null);
  const fullAccess = useFullAccess();
  const { style, reducedMotion } = useTextStyle();
  const feed = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadFullAccess(platform);
    void platform.halt
      ?.status()
      .then((s) => setStopKey(s.shortcut.active ?? s.defaultShortcut))
      .catch(() => {});
  }, [platform]);

  useEffect(() => {
    let dead = false;
    const undo: Array<() => void> = [];
    void (async () => {
      const { listen, emit } = await import('@tauri-apps/api/event');
      const stop = await listen<TakeoffSnapshot>(TAKEOFF_EVENT.state, (e) => {
        setSnap(e.payload);
        setLinked(true);
        setBaseline((b) => b ?? e.payload.entries.reduce((m, x) => Math.max(m, x.id), 0));
        void loadFullAccess(platform);
      });
      if (dead) stop();
      else undo.push(stop);
      await emit(TAKEOFF_EVENT.hello, {});
    })();
    return () => {
      dead = true;
      undo.forEach((f) => f());
    };
  }, [platform]);

  const flight = useMemo(
    () => snap.entries.filter((e) => baseline !== null && e.id > baseline),
    [snap.entries, baseline],
  );

  useEffect(() => {
    feed.current?.scrollTo({ top: feed.current.scrollHeight });
  }, [flight]);

  const phase: Phase = snap.halted ? 'aborted' : snap.awaitingAnswer ? 'hold' : snap.busy ? 'airborne' : 'standby';

  const send = useCallback(async (name: string, payload: unknown = {}) => {
    const { emit } = await import('@tauri-apps/api/event');
    await emit(name, payload);
  }, []);

  const launch = () => {
    const text = goal.trim();
    if (!text || snap.busy || snap.halted) return;
    setGoal('');
    void send(TAKEOFF_EVENT.ask, { text });
  };

  // Native stop: the same path as the stop key. Not routed through the main window.
  const abort = () => {
    if (platform.halt) void platform.halt.now().catch(() => {});
  };

  const close = async () => {
    await platform.takeoff?.close();
  };

  const open = flight.find((e) => e.kind === 'confirm' && !e.answered);

  return (
    <div className="bg-background text-foreground flex h-full flex-col overflow-hidden">
      <header className="border-border flex h-10 shrink-0 items-stretch border-b">
        <div data-tauri-drag-region className="flex flex-1 select-none items-center gap-2 px-3">
          <Icons.Rocket className="text-accent h-4 w-4" aria-hidden="true" />
          <span className="text-[13px] font-semibold tracking-tight">Takeoff</span>
          <PhaseChip phase={phase} />
        </div>
        <button
          type="button"
          onClick={() => void close()}
          aria-label="Close Takeoff"
          title="Close Takeoff"
          className="text-foreground-muted hover:bg-danger hover:text-white grid w-10 place-items-center transition"
        >
          <Icons.X className="h-3.5 w-3.5" />
        </button>
      </header>

      <div className="border-border flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-2 text-[11px]">
        <Chip on={fullAccess} title="Full access: set in Settings → General">
          {fullAccess ? 'Full access on' : 'Full access off'}
        </Chip>
        <Chip on title="Set in Settings → General">
          {MODE_LABEL[snap.executionMode] ?? snap.executionMode}
        </Chip>
        <Chip on={snap.hasModel} title="Set in Settings → Intelligence">
          {snap.hasModel ? 'Model connected' : 'No model'}
        </Chip>
        <span className="text-foreground-subtle ml-auto">Stop key: {stopKey}</span>
      </div>

      <div ref={feed} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {!linked ? (
          <p className="text-foreground-subtle text-xs">Linking to Atlas…</p>
        ) : flight.length === 0 ? (
          <p className="text-foreground-subtle text-xs">
            Standing by. Say what to do and Atlas will fly it. It works in the background, shows its own
            pointer, and stops the instant you press {stopKey}.
          </p>
        ) : (
          flight.map((e) => (
            <FlightLine
              key={e.id}
              entry={e}
              animate={!reducedMotion && style.animation !== 'off' && e.at !== undefined && Date.now() - e.at < FRESH_MS}
              onOpenMain={() => void send(TAKEOFF_EVENT.openMain)}
            />
          ))
        )}
      </div>

      {open && (
        <div className="border-border bg-surface shrink-0 border-t px-3 py-2">
          <p className="text-xs">{open.question}</p>
          {open.detail && <p className="text-foreground-subtle mt-0.5 line-clamp-3 text-[11px]">{open.detail}</p>}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => void send(TAKEOFF_EVENT.answer, { approved: true })}
              className="accent-surface text-primary-foreground rounded-md px-3 py-1 text-xs font-medium"
            >
              {open.yesLabel ?? 'Yes'}
            </button>
            <button
              type="button"
              onClick={() => void send(TAKEOFF_EVENT.answer, { approved: false })}
              className="border-border hover:bg-surface rounded-md border px-3 py-1 text-xs"
            >
              {open.noLabel ?? 'No'}
            </button>
          </div>
        </div>
      )}

      <footer className="border-border shrink-0 border-t p-2">
        {snap.halted ? (
          <button
            type="button"
            onClick={() => void send(TAKEOFF_EVENT.resume)}
            className="border-border hover:bg-surface w-full rounded-md border py-2 text-xs font-medium"
          >
            Stopped. Click to clear the stop and fly again
          </button>
        ) : (
          <form
            className="flex items-end gap-2"
            onSubmit={(ev) => {
              ev.preventDefault();
              launch();
            }}
          >
            <textarea
              value={goal}
              onChange={(ev) => setGoal(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' && !ev.shiftKey) {
                  ev.preventDefault();
                  launch();
                }
              }}
              rows={2}
              placeholder={snap.busy ? 'Flying… (Abort to stop)' : 'What should Atlas do?'}
              disabled={!linked || (snap.busy && !snap.awaitingAnswer)}
              className="border-border bg-surface atlas-reply min-h-0 flex-1 resize-none rounded-md border px-2.5 py-1.5 outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!goal.trim() || snap.busy}
              aria-label="Launch"
              title="Launch"
              className="accent-surface text-primary-foreground grid h-9 w-9 shrink-0 place-items-center rounded-md disabled:opacity-40"
            >
              <Icons.ArrowUp className="h-4 w-4" />
            </button>
          </form>
        )}
        <button
          type="button"
          onClick={abort}
          disabled={!platform.halt}
          title={`Emergency stop (${stopKey} works from anywhere)`}
          className={cn(
            'mt-2 flex w-full items-center justify-center gap-2 rounded-md py-1.5 text-xs font-semibold transition',
            snap.busy || snap.awaitingAnswer
              ? 'bg-danger text-white'
              : 'border-border text-foreground-muted border',
          )}
        >
          <Icons.Square className="h-3 w-3" />
          Abort ({stopKey})
        </button>
      </footer>
    </div>
  );
}

function PhaseChip({ phase }: { phase: Phase }) {
  const text = { standby: 'Standby', airborne: 'Airborne', hold: 'Needs you', aborted: 'Aborted' }[phase];
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-[10px] font-medium',
        phase === 'airborne' && 'bg-accent/20 text-accent animate-pulse',
        phase === 'hold' && 'bg-warning/20 text-warning',
        phase === 'aborted' && 'bg-danger/20 text-danger',
        phase === 'standby' && 'bg-surface text-foreground-subtle',
      )}
    >
      {text}
    </span>
  );
}

function Chip({ on, title, children }: { on?: boolean; title: string; children: React.ReactNode }) {
  return (
    <span
      title={title}
      className={cn(
        'rounded-md border px-1.5 py-0.5',
        on ? 'border-accent/40 text-foreground' : 'border-border text-foreground-subtle',
      )}
    >
      {children}
    </span>
  );
}

function FlightLine({
  entry,
  animate,
  onOpenMain,
}: {
  entry: TakeoffEntry;
  animate: boolean;
  onOpenMain(): void;
}) {
  const { style } = useTextStyle();
  const [fresh] = useState(animate);
  if (entry.kind === 'you') {
    return <p className="atlas-you bg-surface-raised rounded-md px-2.5 py-1.5">{entry.text}</p>;
  }
  if (entry.kind === 'steps') {
    return (
      <div className="text-xs">
        {entry.headline && <p className="atlas-reply mb-1">{entry.headline}</p>}
        <ul className="space-y-0.5">
          {entry.steps?.map((s, i) => (
            <li key={i} className="flex gap-1.5">
              <span className={s.state === 'done' ? 'text-success' : 'text-danger'}>
                {s.state === 'done' ? '✓' : '✕'}
              </span>
              <span className="text-foreground-muted">{s.label}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (entry.kind === 'clarify') {
    return (
      <p className="text-xs">
        <span className="atlas-reply">{entry.text ?? 'Atlas has a question.'}</span>{' '}
        {!entry.answered && (
          <button type="button" onClick={onOpenMain} className="text-accent underline">
            Answer in Atlas
          </button>
        )}
      </p>
    );
  }
  if (entry.kind === 'halted') {
    return <p className="text-danger text-xs">Stopped.</p>;
  }
  if (entry.kind === 'confirm') {
    return (
      <p className="text-foreground-muted text-xs">
        {entry.question} {entry.answered === 'yes' ? '· yes' : entry.answered ? '· no' : ''}
      </p>
    );
  }
  return (
    <div className="atlas-reply whitespace-pre-wrap">
      <RevealText text={entry.text ?? ''} animate={fresh} animation={style.animation} speed={style.speed} />
    </div>
  );
}
