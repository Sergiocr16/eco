import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

// Vista dividida del detalle de una bubble: hasta DOS paneles abiertos a la
// vez. El primero de `open` va a la izquierda (o arriba); `ratio` es su parte
// del espacio. Elegir un tab reemplaza el panel; el split se abre aparte.
// `group`: par unido con el candado. Sigue en la barra como un solo tab
// aunque se esté viendo otro panel; elegirlo vuelve a abrir los dos.
export type SplitState<T extends string> = { open: T[]; ratio: number; group: T[] | null };
export type SplitDir = 'row' | 'column';

export const SPLIT_MIN_RATIO = 0.2;
export const SPLIT_MAX_RATIO = 0.8;
const MAX_OPEN = 2;
const DIR_KEY = 'eco.detail.splitdir';

function clampRatio(v: number): number {
  return Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, v));
}

function splitKey(bubbleId: string): string { return `eco.detail.split.${bubbleId}`; }

function loadSplit<T extends string>(bubbleId: string, valid: ReadonlyArray<T>, fallback: T): SplitState<T> {
  const isValid = (x: unknown): x is T => typeof x === 'string' && (valid as ReadonlyArray<string>).includes(x);
  try {
    const raw = window.localStorage.getItem(splitKey(bubbleId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SplitState<string>>;
      const open = Array.isArray(parsed.open)
        ? [...new Set(parsed.open.filter(isValid))].slice(0, MAX_OPEN)
        : [];
      if (open.length > 0) {
        const group = Array.isArray(parsed.group) ? [...new Set(parsed.group.filter(isValid))] : [];
        const groupOk = group.length === 2 && (open.length === 1 ? !group.includes(open[0]) : open.every((x) => group.includes(x)));
        return {
          open,
          group: groupOk ? (open.length === 2 ? open : group) : null,
          ratio: typeof parsed.ratio === 'number' && Number.isFinite(parsed.ratio) ? clampRatio(parsed.ratio) : 0.5,
        };
      }
    }
    // Clave anterior a la vista dividida: un solo tab por bubble.
    const legacy = window.localStorage.getItem(`eco.detail.tab.${bubbleId}`);
    if (isValid(legacy)) return { open: [legacy], ratio: 0.5, group: null };
  } catch { /* noop */ }
  return { open: [fallback], ratio: 0.5, group: null };
}

// Muestra `id`. En un split sin candado reemplaza al segundo panel (el
// primero es el ancla). Uno con candado queda en la barra y `id` se ve solo;
// pedir uno de sus paneles lo vuelve a abrir entero.
function withPanelShown<T extends string>(s: SplitState<T>, id: T, maxOpen: number): SplitState<T> {
  if (s.open.includes(id)) return s;
  if (maxOpen > 1 && s.group?.includes(id)) return { ...s, open: s.group };
  if (maxOpen > 1 && s.open.length === 2 && !s.group) return { ...s, open: [s.open[0], id] };
  return { ...s, open: [id] };
}

export function useSplitPanels<T extends string>(
  bubbleId: string, valid: ReadonlyArray<T>, fallback: T, allowSplit: boolean,
) {
  const [state, setState] = useState<SplitState<T>>(() => loadSplit(bubbleId, valid, fallback));
  const maxOpen = allowSplit ? MAX_OPEN : 1;

  useEffect(() => {
    try { window.localStorage.setItem(splitKey(bubbleId), JSON.stringify(state)); } catch { /* noop */ }
  }, [bubbleId, state]);

  const show = useCallback((id: T) => {
    setState((s) => withPanelShown(s, id, maxOpen));
  }, [maxOpen]);

  // Abre `id` como segundo panel, al lado del primero.
  const splitWith = useCallback((id: T) => {
    setState((s) => (maxOpen < 2 || s.open.includes(id) ? s : { ...s, open: [s.open[0], id], group: null }));
  }, [maxOpen]);

  // Cierra el split y deja solo `id`.
  const only = useCallback((id: T) => {
    setState((s) => ({ ...s, open: [id], group: null }));
  }, []);

  const setLocked = useCallback((locked: boolean) => {
    setState((s) => {
      if (!locked) return { ...s, group: null };
      return s.open.length === 2 ? { ...s, group: s.open } : s;
    });
  }, []);

  const showGroup = useCallback(() => {
    setState((s) => (s.group && maxOpen > 1 ? { ...s, open: s.group } : s));
  }, [maxOpen]);

  const swap = useCallback(() => {
    setState((s) => (s.open.length < 2 ? s : { ...s, open: [...s.open].reverse(), group: s.group ? [...s.open].reverse() : null, ratio: 1 - s.ratio }));
  }, []);

  const setRatio = useCallback((v: number) => {
    setState((s) => ({ ...s, ratio: clampRatio(v) }));
  }, []);

  // Sin lugar para dos (teléfono) solo se muestra el primero; el estado
  // guardado se conserva para cuando vuelva a haber espacio.
  const open = allowSplit ? state.open : state.open.slice(0, 1);
  const group = allowSplit ? state.group : null;
  return { open, ratio: state.ratio, group, show, splitWith, only, setLocked, showGroup, swap, setRatio };
}

// Orientación del split, global para todas las bubbles. Store de módulo: hay
// varias AgentDetail montadas a la vez (keep-alive) y todas deben seguirla.
const dirListeners = new Set<() => void>();
let currentDir: SplitDir = (() => {
  try { return window.localStorage.getItem(DIR_KEY) === 'column' ? 'column' : 'row'; } catch { return 'row'; }
})();

function subscribeDir(fn: () => void): () => void {
  dirListeners.add(fn);
  return () => { dirListeners.delete(fn); };
}

export function setSplitDir(next: SplitDir): void {
  currentDir = next;
  try { window.localStorage.setItem(DIR_KEY, next); } catch { /* noop */ }
  dirListeners.forEach((fn) => fn());
}

export function useSplitDir(): SplitDir {
  return useSyncExternalStore(subscribeDir, () => currentDir);
}
