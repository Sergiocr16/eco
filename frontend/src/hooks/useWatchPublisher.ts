import { useEffect } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { apiFetch } from '@/lib/api';
import { getDb, getEcoAuth } from '@/lib/firebase';
import { useWatchFlag, watchBridgeSupported } from '@/lib/watch-prefs';
import { prefetchReplies } from '@/lib/watch-audio-prefetch';

// Publica en Firestore (`watch/{uid}`) el estado de los agentes para la app del
// Apple Watch. El reloj no puede llegar al backend local (no hay Tailscale en
// watchOS), así que la app de escritorio hace de puente. Opt-in por dispositivo
// (`lib/watch-prefs.ts`).

const POLL_MS = 10_000;
// Aunque nada cambie se reescribe cada tanto: el reloj usa `updatedAt` para saber
// si Eco sigue vivo.
const HEARTBEAT_MS = 60_000;
const BUSY_DEBOUNCE_MS = 1_500;

export function useWatchPublisher(): void {
  const enabled = useWatchFlag('publish');
  useEffect(() => {
    if (!enabled || !watchBridgeSupported()) return;
    let stopped = false;
    let inFlight = false;
    let again = false;
    let lastJson = '';
    let lastWrite = 0;
    let debounce: ReturnType<typeof setTimeout> | undefined;

    const publish = async () => {
      if (inFlight) { again = true; return; }
      const uid = getEcoAuth().currentUser?.uid;
      if (!uid) return;
      inFlight = true;
      try {
        const r = await apiFetch('/watch/summary');
        if (!r.ok) { console.warn('[watch] /watch/summary respondió', r.status); return; }
        const data = await r.json() as { agents?: unknown[]; groups?: unknown[] };
        const json = JSON.stringify({ agents: data.agents ?? [], groups: data.groups ?? [] });
        if (!stopped) prefetchReplies(uid, data.agents ?? []);
        const now = Date.now();
        if (stopped || (json === lastJson && now - lastWrite < HEARTBEAT_MS)) return;
        await setDoc(doc(getDb(), 'watch', uid), { ownerId: uid, json, updatedAt: now });
        lastJson = json;
        lastWrite = now;
      } catch (err) {
        console.warn('[watch] no se pudo publicar el estado', err);
      } finally {
        inFlight = false;
        if (again && !stopped) { again = false; void publish(); }
      }
    };

    const onBusy = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => { void publish(); }, BUSY_DEBOUNCE_MS);
    };
    void publish();
    const interval = setInterval(() => { void publish(); }, POLL_MS);
    window.addEventListener('eco:pty_busy_change', onBusy);
    return () => {
      stopped = true;
      clearTimeout(debounce);
      clearInterval(interval);
      window.removeEventListener('eco:pty_busy_change', onBusy);
    };
  }, [enabled]);
}
