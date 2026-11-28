import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useI18n } from '@/hooks/useI18n';

// Descripción corta de un agente (la escribe el backend con `claude -p` a partir de su
// conversación). Primero se pinta lo guardado y en paralelo se pide una nueva si hace falta.
// Cache de módulo: volver a seleccionar el mismo agente no repite el pedido.

export type BubbleDescription = { text: string | null; loading: boolean };

const cache = new Map<string, string>();
const fetched = new Set<string>();

async function getDescription(bubbleId: string, lang: string, cachedOnly: boolean): Promise<string | null> {
  const q = `/bubble/describe?bubbleId=${encodeURIComponent(bubbleId)}&lang=${lang}${cachedOnly ? '&cached=1' : ''}`;
  const r = await apiFetch(q);
  if (!r.ok) {
    // Sin conversación todavía (409) no es un error: el agente aún no hizo nada.
    if (r.status !== 409) console.warn('[graph] /bubble/describe', r.status);
    return null;
  }
  const d = await r.json() as { text?: string | null };
  return typeof d.text === 'string' && d.text.trim() ? d.text.trim() : null;
}

export function useBubbleDescription(bubbleId: string | null): BubbleDescription {
  const { lang } = useI18n();
  const key = bubbleId ? `${bubbleId}:${lang}` : null;
  const [state, setState] = useState<BubbleDescription>(() => ({ text: key ? cache.get(key) ?? null : null, loading: false }));

  useEffect(() => {
    if (!bubbleId || !key) { setState({ text: null, loading: false }); return; }
    let cancelled = false;
    const known = cache.get(key) ?? null;
    const needsFetch = !fetched.has(key);
    setState({ text: known, loading: needsFetch });
    if (!needsFetch) return;
    fetched.add(key);
    void (async () => {
      try {
        if (!known) {
          const stored = await getDescription(bubbleId, lang, true);
          if (stored) { cache.set(key, stored); if (!cancelled) setState({ text: stored, loading: true }); }
        }
        const fresh = await getDescription(bubbleId, lang, false);
        if (fresh) cache.set(key, fresh);
        if (!cancelled) setState({ text: fresh ?? cache.get(key) ?? null, loading: false });
      } catch (err) {
        console.warn('[graph] descripción del agente', err);
        fetched.delete(key);
        if (!cancelled) setState((s) => ({ ...s, loading: false }));
      }
    })();
    return () => { cancelled = true; };
  }, [bubbleId, key, lang]);

  return state;
}
