import { useSyncExternalStore } from 'react';

// Proporción del panel de un cliente remoto que mira el navegador de una
// bubble por el espejo. La manda el main de Electron (browser-mirror.cjs);
// mientras está, el BrowserPanel del escritorio dibuja el <webview> con esa
// proporción para que los frames llenen el panel remoto sin franjas.
export type MirrorFit = { tabId: string; w: number; h: number };

const fits = new Map<string, MirrorFit>();
const listeners = new Set<() => void>();
let unbind: (() => void) | null = null;

function ensureBound(): void {
  if (unbind) return;
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.onMirrorFit) return;
  unbind = api.onMirrorFit((p) => {
    if (!p || typeof p.bubbleId !== 'string') return;
    const valid = typeof p.tabId === 'string' && p.w > 0 && p.h > 0;
    const prev = fits.get(p.bubbleId);
    if (valid) {
      if (prev && prev.tabId === p.tabId && prev.w === p.w && prev.h === p.h) return;
      fits.set(p.bubbleId, { tabId: p.tabId as string, w: p.w, h: p.h });
    } else {
      if (!prev) return;
      fits.delete(p.bubbleId);
    }
    for (const l of listeners) l();
  });
}

function subscribe(cb: () => void): () => void {
  ensureBound();
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Proporción alto/ancho a aplicar a esta pestaña, o null si nadie la mira. */
export function useMirrorFitRatio(bubbleId: string, tabId: string): number | null {
  return useSyncExternalStore(subscribe, () => {
    const f = fits.get(bubbleId);
    return f && f.tabId === tabId ? f.h / f.w : null;
  });
}
