import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { translateBackendError } from '@/lib/backend-errors';

export type WatchTtsStatus = { configured: boolean; url: string | null; maskedKey: string | null };

const EMPTY: WatchTtsStatus = { configured: false, url: null, maskedKey: null };

// Config del servidor de voz del reloj (`backend/src/watch-tts.ts`). La clave
// viaja solo al guardarla; el backend devuelve los últimos 4 caracteres.
export function useWatchTts() {
  const [status, setStatus] = useState<WatchTtsStatus>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await apiFetch('/config/watch-tts');
      if (r.ok) setStatus(await r.json() as WatchTtsStatus);
    } catch (err) {
      console.warn('[watch-tts] no se pudo leer la config', err);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const run = useCallback(async (init: RequestInit): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch('/config/watch-tts', init);
      const data = await r.json().catch(() => null);
      if (!r.ok) { setError(translateBackendError(data, `HTTP ${r.status}`)); return false; }
      setStatus(data as WatchTtsStatus);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const save = useCallback((url: string, apiKey: string) => run({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
  }), [run]);

  const clear = useCallback(() => run({ method: 'DELETE' }), [run]);

  return { status, busy, error, save, clear };
}
