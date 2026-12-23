/**
 * Main-window half of Takeoff: mirrors the engine to the Takeoff window and runs what it asks.
 *
 * Does nothing outside the desktop app, and nothing in the Takeoff window itself.
 */

import { useEffect, useRef } from 'react';
import { isTauri } from '@atlas/platform';
import { TAKEOFF_EVENT, snapshotOf, type TakeoffSnapshot } from './protocol';

interface HostAtlas {
  entries: Parameters<typeof snapshotOf>[0]['entries'];
  busy: boolean;
  awaitingAnswer: boolean;
  halt: unknown;
  hasModel: boolean;
  ask(text: string): Promise<void> | void;
  answerConfirm(approved: boolean): void;
  resume(): Promise<boolean>;
}

export function useTakeoffHost(atlas: HostAtlas, executionMode: string): void {
  const latest = useRef(atlas);
  latest.current = atlas;
  const mode = useRef(executionMode);
  mode.current = executionMode;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Send the snapshot, at most about twelve times a second while a reply streams in.
  const send = useRef<() => void>(() => {});
  send.current = () => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void import('@tauri-apps/api/event').then(({ emit }) =>
        emit(TAKEOFF_EVENT.state, snapshotOf(latest.current, mode.current) satisfies TakeoffSnapshot),
      );
    }, 80);
  };

  useEffect(() => {
    if (!isTauri()) return;
    send.current();
  }, [atlas.entries, atlas.busy, atlas.awaitingAnswer, atlas.halt, atlas.hasModel, executionMode]);

  useEffect(() => {
    if (!isTauri()) return;
    const undo: Array<() => void> = [];
    let dead = false;
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const on = async <T,>(name: string, fn: (payload: T) => void) => {
        const stop = await listen<T>(name, (e) => fn(e.payload));
        if (dead) stop();
        else undo.push(stop);
      };
      await on(TAKEOFF_EVENT.hello, () => send.current());
      await on<{ text: string }>(TAKEOFF_EVENT.ask, ({ text }) => {
        if (typeof text === 'string' && text.trim()) void latest.current.ask(text);
      });
      await on<{ approved: boolean }>(TAKEOFF_EVENT.answer, ({ approved }) =>
        latest.current.answerConfirm(approved === true),
      );
      await on(TAKEOFF_EVENT.resume, () => void latest.current.resume());
      await on(TAKEOFF_EVENT.openMain, async () => {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        await win.show();
        await win.unminimize();
        await win.setFocus();
      });
    })();
    return () => {
      dead = true;
      undo.forEach((f) => f());
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
}
