import type { Category } from '@/hooks/useCategories';
import type { AgentNode } from './layout';
import { categoryBlinks, categoryStateColor, satColors, type GraphMode, type GraphPalette, type SatKind } from './palette';

// Lo que se pinta de cada agente, derivado de sus datos reales.

/** Selección del grafo: 'hub', 'owner:<id>', 'p:<proyecto>' o 'a:<bubbleId>'. */
export type Selection = string;
export const SEL_HUB: Selection = 'hub';
export const selProject = (key: string): Selection => 'p:' + key;
export const selAgent = (id: string): Selection => 'a:' + id;

export type Satellite = { kind: SatKind; fill: string; label: string; ring: boolean };

export type AgentLook = {
  initials: string;
  /** Color del estado (primera categoría) o el gris de "sin estado". */
  color: string;
  stateName: string | null;
  blink: boolean;
  categories: Category[];
  sats: Satellite[];
};

/** "Hotfix TAR-1316" → "HT"; "feature/TAR-12" → "F". */
export function initialsOf(title: string): string {
  const words = title.trim().split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  const letters = words.slice(0, 2).map((w) => w.charAt(0).toUpperCase());
  return letters.join('') || '·';
}

export function satelliteKinds(a: AgentNode): SatKind[] {
  const f = a.flags;
  const out: SatKind[] = [];
  if (f.ptyBusy) out.push('working');
  else if (f.hasPty) out.push('waiting');
  if (f.hasFiles) out.push('changes');
  if (f.hasServer) out.push('live');
  if (f.hasBrowser) out.push('browser');
  if (f.hasRemote) out.push('remote');
  return out;
}

export function buildAgentLook(
  a: AgentNode, mode: GraphMode, p: GraphPalette, categoryOf: (id: string) => Category | null,
): AgentLook {
  const categories = (a.bubble.categoryIds ?? [])
    .map(categoryOf)
    .filter((c): c is Category => c !== null);
  const first = categories[0] ?? null;
  return {
    initials: initialsOf(a.bubble.title),
    color: first ? categoryStateColor(mode, first.name, first.color) : p.textMuted,
    stateName: first?.name ?? null,
    blink: first ? categoryBlinks(first.name) : false,
    categories,
    sats: satelliteKinds(a).map((kind) => ({ kind, ...satColors(mode, kind) })),
  };
}
