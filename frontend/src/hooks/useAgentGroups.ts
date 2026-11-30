import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { Bubble } from '@/lib/types';
import { workspaceName } from '@/lib/workspace-name';
import { getBubbleGroups, type BubbleGroup } from '@/hooks/useBubbleGroups';

// Agrupado y orden de los agentes por proyecto: lo comparten el menú lateral y la grilla
// del inicio, así las dos listas se ven en el mismo orden.

export const NO_WORKSPACE = '';

/** Agentes de un mismo grupo dentro de un proyecto. */
export type Subgroup = { group: BubbleGroup; agents: Bubble[] };
/** Sección de la lista: un proyecto, con sus grupos y sus agentes sueltos. */
export type Group = { key: string; name: string; agents: Bubble[]; subgroups: Subgroup[]; loose: Bubble[] };

// Orden de los proyectos elegido por el usuario (claves de workspace). Los que
// no están en la lista van después, alfabéticos.
const ORDER_KEY = 'eco.sidebar.group_order';
const ORDER_EVENT = 'eco:sidebar-group-order';

function loadGroupOrder(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(ORDER_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

export function useGroupOrder(): [string[], (next: string[]) => void] {
  const [order, setOrder] = useState<string[]>(loadGroupOrder);
  useEffect(() => {
    const fn = () => setOrder(loadGroupOrder());
    window.addEventListener(ORDER_EVENT, fn);
    return () => window.removeEventListener(ORDER_EVENT, fn);
  }, []);
  const save = (next: string[]) => {
    try { window.localStorage.setItem(ORDER_KEY, JSON.stringify(next)); } catch { /* noop */ }
    window.dispatchEvent(new Event(ORDER_EVENT));
  };
  return [order, save];
}

// Orden manual de los agentes (ids), elegido arrastrándolos en el menú. Solo cuenta entre
// agentes de la misma categoría; los que nunca se movieron van arriba, por recientes.
const AGENT_ORDER_KEY = 'eco.sidebar.agent_order';
const AGENT_ORDER_EVENT = 'eco:sidebar-agent-order';
const AGENT_ORDER_MAX = 2000;

function loadAgentOrder(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(AGENT_ORDER_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

export function useAgentOrder(): [string[], (next: string[]) => void] {
  const [order, setOrder] = useState<string[]>(loadAgentOrder);
  useEffect(() => {
    const fn = () => setOrder(loadAgentOrder());
    window.addEventListener(AGENT_ORDER_EVENT, fn);
    return () => window.removeEventListener(AGENT_ORDER_EVENT, fn);
  }, []);
  const save = (next: string[]) => {
    try { window.localStorage.setItem(AGENT_ORDER_KEY, JSON.stringify(next.slice(-AGENT_ORDER_MAX))); } catch { /* noop */ }
    window.dispatchEvent(new Event(AGENT_ORDER_EVENT));
  };
  return [order, save];
}

const firstCategoryRank = (b: Bubble, categoryIds: string[]) => {
  const i = categoryIds.indexOf(b.categoryIds?.[0] ?? '');
  return i < 0 ? categoryIds.length : i;
};

type DropMark = { id: string; pos: 'before' | 'after' };

/** Arrastrar y soltar para reordenar agentes dentro de su categoría (menú abierto y comprimido). */
export function useAgentReorder(groups: Group[], categoryIds: string[], enabled: boolean) {
  const [order, save] = useAgentOrder();
  const dragRef = useRef<string | null>(null);
  const [mark, setMark] = useState<DropMark | null>(null);
  // Los agentes que comparten proyecto y categoría con `id`, en el orden en que se ven.
  const peersOf = (id: string): Bubble[] => {
    for (const g of groups) {
      const me = g.agents.find((b) => b.id === id);
      if (me) {
        const rank = firstCategoryRank(me, categoryIds);
        return g.agents.filter((b) => firstCategoryRank(b, categoryIds) === rank);
      }
    }
    return [];
  };
  const posOf = (e: DragEvent<HTMLElement>): DropMark['pos'] => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
  };
  const canDrop = (id: string) => {
    const from = dragRef.current;
    return !!from && from !== id && peersOf(from).some((b) => b.id === id);
  };
  return {
    markOf: (id: string) => (mark?.id === id ? mark.pos : null),
    dragProps: (id: string) => (!enabled ? {} : {
      draggable: true,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        dragRef.current = id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      },
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!canDrop(id)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const pos = posOf(e);
        setMark((m) => (m && m.id === id && m.pos === pos ? m : { id, pos }));
      },
      onDragLeave: () => setMark((m) => (m?.id === id ? null : m)),
      onDrop: (e: DragEvent<HTMLElement>) => {
        const from = dragRef.current;
        if (!from || !canDrop(id)) return;
        e.preventDefault();
        const ids = peersOf(from).map((b) => b.id).filter((x) => x !== from);
        ids.splice(ids.indexOf(id) + (posOf(e) === 'after' ? 1 : 0), 0, from);
        // El bloque de la categoría se guarda entero: su orden relativo es lo único que importa.
        save([...order.filter((x) => !ids.includes(x)), ...ids]);
        dragRef.current = null;
        setMark(null);
      },
      onDragEnd: () => { dragRef.current = null; setMark(null); },
    }),
  };
}

// Dentro de cada proyecto los agentes van por categoría (en el orden de las categorías; sin
// categoría al final) y, dentro de la misma, en el orden que el usuario les dio arrastrando; los
// que nunca movió quedan arriba, el más reciente primero.
// Dentro del proyecto, los agentes de un mismo grupo van juntos y primero (`subgroups`);
// `loose` son los sueltos y `agents` todos, en el orden en que se ven.
export function groupByWorkspace(bubbles: Bubble[], categoryIds: string[], order: string[], agentOrder: string[] = []): Group[] {
  const bubbleGroups = getBubbleGroups();
  const known = new Map(bubbleGroups.map((g, i) => [g.id, { g, i }]));
  const map = new Map<string, Bubble[]>();
  for (const b of bubbles) {
    const key = b.workspace ?? NO_WORKSPACE;
    const list = map.get(key);
    if (list) list.push(b); else map.set(key, [b]);
  }
  const catRank = (b: Bubble) => firstCategoryRank(b, categoryIds);
  const manual = new Map(agentOrder.map((id, i) => [id, i]));
  const manualRank = (b: Bubble) => manual.get(b.id) ?? -1;
  const recency = (b: Bubble) => b.lastOpenedAt ?? b.updatedAt;
  const groupRank = (key: string) => {
    const i = order.indexOf(key);
    return i < 0 ? order.length : i;
  };
  return Array.from(map.entries())
    .map(([key, agents]): Group => {
      const sorted = [...agents].sort((a, b) => catRank(a) - catRank(b) || manualRank(a) - manualRank(b) || recency(b) - recency(a));
      const subgroups = bubbleGroups
        .map((group) => ({ group, agents: sorted.filter((b) => b.groupId === group.id) }))
        .filter((sg) => sg.agents.length > 0);
      const loose = sorted.filter((b) => !b.groupId || !known.has(b.groupId));
      return { key, name: key ? workspaceName(key) : '', agents: [...subgroups.flatMap((sg) => sg.agents), ...loose], subgroups, loose };
    })
    .sort((a, b) => (
      a.key === NO_WORKSPACE ? 1 : b.key === NO_WORKSPACE ? -1
        : groupRank(a.key) - groupRank(b.key) || a.name.localeCompare(b.name)
    ));
}
