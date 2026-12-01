import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useWorkspaceConfig, type ServerRoleName } from '@/lib/workspace-config';

// Qué línea de comando usa cada bubble cuando el workspace ofrece más de una por rol.
// Se guarda el texto del comando: si el admin lo quita de la lista, la bubble vuelve a la default.

type Choice = Partial<Record<ServerRoleName, string>>;
const ROLES: ServerRoleName[] = ['main', 'frontend', 'backend'];
const keyOf = (bubbleId: string) => `eco.dev.choice.${bubbleId}`;
const subs = new Set<() => void>();
const cache = new Map<string, string>();

function readRaw(bubbleId: string): string {
  let raw = cache.get(bubbleId);
  if (raw === undefined) {
    try { raw = window.localStorage.getItem(keyOf(bubbleId)) ?? ''; } catch { raw = ''; }
    cache.set(bubbleId, raw);
  }
  return raw;
}

function parse(raw: string): Choice {
  try {
    const v: unknown = raw ? JSON.parse(raw) : {};
    const out: Choice = {};
    if (v && typeof v === 'object') {
      for (const r of ROLES) { const c = (v as Record<string, unknown>)[r]; if (typeof c === 'string') out[r] = c; }
    }
    return out;
  } catch { return {}; }
}

function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

export function useServerCommands(workspace: string, bubbleId: string) {
  const server = useWorkspaceConfig(workspace).server;
  const raw = useSyncExternalStore(subscribe, () => readRaw(bubbleId), () => '');
  return useMemo(() => {
    const choice = parse(raw);
    const options = {} as Record<ServerRoleName, string[]>;
    const commands = {} as Record<ServerRoleName, string>;
    for (const r of ROLES) {
      options[r] = [server[r], ...server.alts[r]].filter((c) => c.trim());
      const picked = choice[r];
      commands[r] = picked && options[r].includes(picked) ? picked : server[r];
    }
    return { options, commands };
  }, [server, raw]);
}

export function usePickServerCommand(bubbleId: string) {
  return useCallback((role: ServerRoleName, command: string) => {
    const next = JSON.stringify({ ...parse(readRaw(bubbleId)), [role]: command });
    cache.set(bubbleId, next);
    try { window.localStorage.setItem(keyOf(bubbleId), next); } catch (err) { console.warn('[dev] no se pudo guardar la línea elegida', err); }
    subs.forEach((fn) => fn());
  }, [bubbleId]);
}
