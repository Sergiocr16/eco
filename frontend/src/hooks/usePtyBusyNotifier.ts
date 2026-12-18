import { useSyncExternalStore } from 'react';
import type { Bubble } from '../lib/types';

export type BusyAgent = NonNullable<Bubble['agent']>;
export type PtyActivity = { busy: boolean; busyAgents: readonly BusyAgent[] };
export type PtyActivityEvent = { bubbleId: string; busy: boolean; busyAgents?: BusyAgent[] };

const idle: PtyActivity = { busy: false, busyAgents: [] };
const byBubble = new Map<string, PtyActivity>();
let busyIds = new Set<string>();
const subs = new Set<() => void>();

function subscribe(fn: () => void) {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

function notify() {
  // Si solo cambió el agente, el menú y el grafo conservan su animación.
  if (busyIds.size !== byBubble.size) busyIds = new Set(byBubble.keys());
  subs.forEach(fn => fn());
}

// El snapshot inicial de /ws sustituye al anterior. Una terminal que salió
// mientras el cliente estaba desconectado ya no aparecerá en él.
export function resetPtyActivity() {
  if (!byBubble.size) return;
  byBubble.clear();
  notify();
}

export function getPtyActivity(id: string): PtyActivity {
  return byBubble.get(id) ?? idle;
}

// Cada mensaje contiene el estado completo de UNA burbuja. También funciona
// con servidores anteriores, que solo enviaban el indicador agregado.
export function updatePtyActivity({ bubbleId, busy, busyAgents = [] }: PtyActivityEvent) {
  const prev = getPtyActivity(bubbleId);
  if (!busy) {
    if (!byBubble.delete(bubbleId)) return;
  } else {
    if (prev.busy && prev.busyAgents.length === busyAgents.length &&
        prev.busyAgents.every((a, i) => a === busyAgents[i])) return;
    byBubble.set(bubbleId, { busy, busyAgents });
  }
  notify();
}

export function useBubbleActivity(id: string): PtyActivity {
  return useSyncExternalStore(subscribe, () => getPtyActivity(id));
}

export function useBubbleBusy(id: string): boolean {
  return useSyncExternalStore(subscribe, () => getPtyActivity(id).busy);
}

export function useBusyBubbleIds(): Set<string> {
  return useSyncExternalStore(subscribe, () => busyIds);
}
