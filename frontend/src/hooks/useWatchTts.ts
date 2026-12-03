import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { apiFetch } from '@/lib/api';

export type WatchTtsStatus = { installed: boolean; voices: string[] };

const EMPTY: WatchTtsStatus = { installed: false, voices: [] };

async function fetchStatus(): Promise<WatchTtsStatus | null> {
  try {
    const r = await apiFetch('/config/watch-tts');
    return r.ok ? await r.json() as WatchTtsStatus : null;
  } catch (err) {
    console.warn('[voz] no se pudo leer el estado', err);
    return null;
  }
}

// Voces de Piper instaladas en esta Mac (`backend/src/local-tts.ts`).
export function useWatchTts() {
  const [status, setStatus] = useState<WatchTtsStatus>(EMPTY);

  const refresh = useCallback(async () => {
    const s = await fetchStatus();
    if (s) setStatus(s);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return { status, refresh };
}

// ¿El backend puede leer en voz alta? Solo una Mac con Piper instalado; en Windows
// siempre es false. Se pregunta al backend y no al navegador porque un iPhone que
// entra a una Mac por la tailnet sí puede escuchar. Una sola consulta por sesión.
let available = false;
let asked = false;
const subs = new Set<() => void>();

function ask(): void {
  if (asked) return;
  asked = true;
  void fetchStatus().then((s) => {
    if (!s) { asked = false; return; }
    available = s.installed;
    subs.forEach((fn) => fn());
  });
}

export function useTtsAvailable(): boolean {
  return useSyncExternalStore(
    (fn) => { subs.add(fn); ask(); return () => { subs.delete(fn); }; },
    () => available,
    () => false,
  );
}
