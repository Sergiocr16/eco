import { useSyncExternalStore } from 'react';
import { firebaseConfigured } from '@/lib/firebase';
import { isMacHost } from '@/lib/platform';

// Preferencias por dispositivo del puente con la app del Apple Watch.

export type WatchFlag = 'publish' | 'commands';
const KEYS: Record<WatchFlag, string> = { publish: 'eco.watch.publish', commands: 'eco.watch.commands' };
const subs = new Set<() => void>();

export function watchFlag(flag: WatchFlag): boolean {
  try { return window.localStorage.getItem(KEYS[flag]) === '1'; } catch { return false; }
}

export function setWatchFlag(flag: WatchFlag, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(KEYS[flag], '1');
    else window.localStorage.removeItem(KEYS[flag]);
  } catch (err) {
    console.warn('[watch] no se pudo guardar la preferencia', err);
  }
  subs.forEach((fn) => fn());
}

export function useWatchFlag(flag: WatchFlag): boolean {
  return useSyncExternalStore(
    (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    () => watchFlag(flag),
    () => false,
  );
}

// Solo en Mac: el Apple Watch se empareja con un iPhone y quien lo usa trabaja
// desde la Mac; en Windows la opción no se muestra. Dos puentes a la vez escriben
// lo mismo y la transacción del relay evita entregar un dictado dos veces.
export const watchBridgeSupported = (): boolean =>
  typeof window !== 'undefined' && firebaseConfigured() && isMacHost();
