import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { on as ecoOn } from '@/lib/eco-bus';

type Roles = Record<string, Record<string, boolean>>;

// Servers por (bubbleId, role): parar el frontend no apaga el indicador del backend.
function useServerRoles(): Roles {
  const [roles, setRoles] = useState<Roles>({});
  // Semilla: el WS pudo replicar el snapshot antes de que el grafo montara.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch('/dev/active');
        if (!r.ok || cancelled) return;
        const data = await r.json() as { sessions?: Array<{ bubbleId: string; role: string; status: string }> };
        if (!Array.isArray(data.sessions)) return;
        const seed: Roles = {};
        for (const s of data.sessions) {
          seed[s.bubbleId] = { ...(seed[s.bubbleId] ?? {}), [s.role]: s.status === 'running' || s.status === 'starting' };
        }
        setRoles((prev) => ({ ...prev, ...seed }));
      } catch (err) {
        console.warn('[graph] /dev/active falló', err);
      }
    })();
    return () => { cancelled = true; };
  }, []);
  useEffect(() => ecoOn('eco:dev_status', (d) => {
    const role = d.role ?? 'main';
    const running = d.status === 'running' || d.status === 'starting';
    setRoles((prev) => ({ ...prev, [d.bubbleId]: { ...(prev[d.bubbleId] ?? {}), [role]: running } }));
  }), []);
  return roles;
}

function scanStorage(prefix: string, test: (raw: string) => boolean): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const raw = window.localStorage.getItem(k);
      if (raw && test(raw)) out[k.slice(prefix.length)] = true;
    }
  } catch { /* storage bloqueado: sin semilla */ }
  return out;
}

function useRemoteControl(): Record<string, boolean> {
  const [state, setState] = useState(() => scanStorage('eco.remote.', () => true));
  useEffect(() => {
    function onChange(e: Event) {
      const detail = (e as CustomEvent<{ bubbleId: string; slug: string | null }>).detail;
      if (!detail?.bubbleId) return;
      setState((prev) => ({ ...prev, [detail.bubbleId]: !!detail.slug }));
    }
    window.addEventListener('eco:remote-changed', onChange);
    return () => window.removeEventListener('eco:remote-changed', onChange);
  }, []);
  return state;
}

// El navegador guarda sus pestañas en `eco.browser.tabs.<id>`; `eco.browser.url.<id>` es legacy.
function useBrowsers(): Record<string, boolean> {
  const [state, setState] = useState(() => ({
    ...scanStorage('eco.browser.url.', () => true),
    ...scanStorage('eco.browser.tabs.', (raw) => {
      try {
        const parsed = JSON.parse(raw) as { tabs?: Array<{ url?: string }> };
        return !!parsed.tabs?.some((tab) => !!tab.url && tab.url.trim() !== '');
      } catch { return false; }
    }),
  }));
  useEffect(() => ecoOn('eco:browser_url_changed', (e) => {
    setState((prev) => ({ ...prev, [e.bubbleId]: !!e.hasUrl }));
  }), []);
  return state;
}

export function useAgentSignals() {
  const serverRoles = useServerRoles();
  const remote = useRemoteControl();
  const browsers = useBrowsers();
  return {
    hasServer: (id: string) => Object.values(serverRoles[id] ?? {}).some(Boolean),
    hasRemote: (id: string) => !!remote[id],
    hasBrowser: (id: string) => !!browsers[id],
  };
}
