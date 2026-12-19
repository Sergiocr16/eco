import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { firebaseWebApiKey } from '@/lib/firebase';

export type McpPublicStatus = {
  enabled: boolean;
  /** El proceso del conector corre y el Funnel está aplicado. */
  active: boolean;
  /** URL para pegar en claude.ai (…/mcp). */
  url?: string;
  error?: string;
  /** Primera vez: el nodo eco-mcp espera autorización en Tailscale. */
  authUrl?: string;
  authorizedClients: number;
};

const EMPTY: McpPublicStatus = { enabled: false, active: false, authorizedClients: 0 };

async function readStatus(r: Response): Promise<McpPublicStatus | null> {
  return r.ok ? await r.json() as McpPublicStatus : null;
}

export function useMcpPublic() {
  const [status, setStatus] = useState<McpPublicStatus>(EMPTY);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const s = await readStatus(await apiFetch('/config/mcp-public'));
      if (s) setStatus(s);
    } catch { /* noop */ }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Mientras se espera que el dueño autorice el nodo, el backend publica solo al quedar listo.
  const waitingAuth = status.enabled && !status.active && !!status.authUrl;
  useEffect(() => {
    if (!waitingAuth) return;
    const t = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(t);
  }, [waitingAuth, refresh]);

  const setEnabled = useCallback(async (enabled: boolean) => {
    setSaving(true);
    try {
      // La key viaja al activar: el backend no la tiene y la página de login del conector la necesita.
      const key = enabled ? firebaseWebApiKey() : null;
      const r = await apiFetch('/config/mcp-public', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, ...(key ? { firebaseApiKey: key } : {}) }),
      });
      const s = await readStatus(r);
      if (s) setStatus(s);
    } catch { /* noop */ } finally { setSaving(false); }
  }, []);

  const revokeAll = useCallback(async () => {
    setSaving(true);
    try {
      const s = await readStatus(await apiFetch('/config/mcp-public/revoke', { method: 'POST' }));
      if (s) setStatus(s);
    } catch { /* noop */ } finally { setSaving(false); }
  }, []);

  return { status, saving, refresh, setEnabled, revokeAll };
}
