/**
 * The renderer's copy of the Full access switch. The native side holds the real one and enforces it;
 * this only decides whether the command skill is offered and whether the chip is shown.
 */

import { useSyncExternalStore } from 'react';
import type { Platform } from '@atlas/core';

let on = false;
const listeners = new Set<() => void>();

function publish(value: boolean): void {
  if (value === on) return;
  on = value;
  listeners.forEach((l) => l());
}

export function isFullAccessOn(): boolean {
  return on;
}

export function useFullAccess(): boolean {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, isFullAccessOn, isFullAccessOn);
}

export async function loadFullAccess(platform: Platform): Promise<void> {
  publish((await platform.fullAccess?.status().catch(() => false)) ?? false);
}

/** Turning it on raises a Windows question; a "no" rejects and the switch stays as it was. */
export async function setFullAccess(platform: Platform, enabled: boolean): Promise<void> {
  if (!platform.fullAccess) return;
  publish(await platform.fullAccess.set(enabled));
}
