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
export type Group = { key: string; name: string; agents: Bubble[]; subgroups: Subgroup[]; loose: Bubble[]; blocks: Block[] };
/** Un renglón de la lista de un proyecto: un grupo entero o un agente suelto, en el orden en que se ven. */
export type Block = { sub: Subgroup; agent?: undefined } | { agent: Bubble; sub?: undefined };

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

// Lugar de cada grupo dentro de su proyecto, elegido arrastrándolo en el menú: `anchors[grupo]`
// es el agente suelto que le sigue (o END); `order` desempata a los grupos con el mismo lugar.
// Un grupo sin lugar válido (nunca movido, o su agente ya no está) va arriba.
const PLACE_KEY = 'eco.sidebar.group_place';
const PLACE_EVENT = 'eco:sidebar-group-place';
const END = '__end__';
export type GroupPlacement = { anchors: Record<string, string>; order: string[] };

function loadGroupPlacement(): GroupPlacement {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PLACE_KEY) ?? '{}') as Partial<GroupPlacement> | null;
    const anchors: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw?.anchors ?? {})) if (typeof v === 'string') anchors[k] = v;
    const order = Array.isArray(raw?.order) ? raw.order.filter((x): x is string => typeof x === 'string') : [];
    return { anchors, order };
  } catch { return { anchors: {}, order: [] }; }
}

export function useGroupPlacement(): [GroupPlacement, (next: GroupPlacement) => void] {
  const [place, setPlace] = useState<GroupPlacement>(loadGroupPlacement);
  useEffect(() => {
    const fn = () => setPlace(loadGroupPlacement());
    window.addEventListener(PLACE_EVENT, fn);
    return () => window.removeEventListener(PLACE_EVENT, fn);
  }, []);
  const save = (next: GroupPlacement) => {
    try { window.localStorage.setItem(PLACE_KEY, JSON.stringify(next)); } catch { /* noop */ }
    window.dispatchEvent(new Event(PLACE_EVENT));
  };
  return [place, save];
}

function buildBlocks(subgroups: Subgroup[], loose: Bubble[], place: GroupPlacement): Block[] {
  const rank = (sg: Subgroup) => { const i = place.order.indexOf(sg.group.id); return i < 0 ? place.order.length : i; };
  const sorted = [...subgroups].sort((a, b) => rank(a) - rank(b));
  const looseIds = new Set(loose.map((b) => b.id));
  const at = (anchor: string) => sorted.filter((sg) => place.anchors[sg.group.id] === anchor).map((sub): Block => ({ sub }));
  const top = sorted
    .filter((sg) => { const a = place.anchors[sg.group.id]; return !a || (a !== END && !looseIds.has(a)); })
    .map((sub): Block => ({ sub }));
  return [...top, ...loose.flatMap((agent): Block[] => [...at(agent.id), { agent }]), ...at(END)];
}

const blockAgents = (blocks: Block[]) => blocks.flatMap((bl) => (bl.sub ? bl.sub.agents : [bl.agent]));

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
// Dentro del proyecto, los agentes de un mismo grupo van juntos (`subgroups`), arriba salvo que
// el usuario haya movido el grupo; `loose` son los sueltos, `blocks` la lista tal como se ve y
// `agents` todos en ese orden.
export function groupByWorkspace(
  bubbles: Bubble[], categoryIds: string[], order: string[], agentOrder: string[] = [],
  place: GroupPlacement = loadGroupPlacement(),
): Group[] {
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
      const blocks = buildBlocks(subgroups, loose, place);
      return { key, name: key ? workspaceName(key) : '', agents: blockAgents(blocks), subgroups, loose, blocks };
    })
    .sort((a, b) => (
      a.key === NO_WORKSPACE ? 1 : b.key === NO_WORKSPACE ? -1
        : groupRank(a.key) - groupRank(b.key) || a.name.localeCompare(b.name)
    ));
}

/** Deja en cada proyecto solo los agentes cuyo título, proyecto o grupo contiene `query`. */
export function filterGroups(groups: Group[], query: string): Group[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  return groups
    .map((g): Group => {
      const hit = (b: Bubble, groupName = '') => `${b.title} ${g.name} ${groupName}`.toLowerCase().includes(q);
      const subgroups = g.subgroups
        .map((sg) => ({ ...sg, agents: sg.agents.filter((b) => hit(b, sg.group.name)) }))
        .filter((sg) => sg.agents.length > 0);
      const loose = g.loose.filter((b) => hit(b));
      const blocks = g.blocks.flatMap((bl): Block[] => {
        if (!bl.sub) return hit(bl.agent) ? [bl] : [];
        const sub = subgroups.find((sg) => sg.group.id === bl.sub.group.id);
        return sub ? [{ sub }] : [];
      });
      return { ...g, subgroups, loose, blocks, agents: blockAgents(blocks) };
    })
    .filter((g) => g.agents.length > 0);
}

const midPos = (e: DragEvent<HTMLElement>): DropMark['pos'] => {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
};

type DropTarget = { group: string; agent?: undefined } | { agent: string; group?: undefined };

/** Arrastrar un grupo por su encabezado y soltarlo sobre otro grupo o un agente suelto de su proyecto. */
export function useSubgroupReorder(groups: Group[], enabled: boolean) {
  const [place, save] = useGroupPlacement();
  const dragRef = useRef<string | null>(null);
  const [mark, setMark] = useState<DropMark | null>(null);
  const keyOf = (t: DropTarget) => (t.group ? `g:${t.group}` : t.agent!);
  const projectOf = (groupId: string) => groups.find((g) => g.subgroups.some((sg) => sg.group.id === groupId));
  const canDrop = (t: DropTarget) => {
    const from = dragRef.current;
    const p = from ? projectOf(from) : undefined;
    if (!from || !p) return false;
    return t.group ? t.group !== from && p.subgroups.some((sg) => sg.group.id === t.group) : p.loose.some((b) => b.id === t.agent);
  };
  // El lugar donde se ve hoy un grupo: el agente suelto que le sigue.
  const anchorOf = (p: Group, groupId: string) => {
    const i = p.blocks.findIndex((bl) => bl.sub?.group.id === groupId);
    return p.blocks.slice(i + 1).find((bl) => !bl.sub)?.agent?.id ?? END;
  };
  const drop = (t: DropTarget, pos: DropMark['pos']) => {
    const from = dragRef.current;
    const p = from ? projectOf(from) : undefined;
    if (!from || !p) return;
    const ids = p.blocks.flatMap((bl) => (bl.sub ? [bl.sub.group.id] : []));
    // Se fija el lugar de todos los grupos del proyecto: el orden entre ellos deja de depender del default.
    const anchors = { ...place.anchors };
    for (const id of ids) anchors[id] = anchorOf(p, id);
    const order = ids.filter((id) => id !== from);
    if (t.group) {
      anchors[from] = anchors[t.group]!;
      order.splice(order.indexOf(t.group) + (pos === 'after' ? 1 : 0), 0, from);
    } else if (pos === 'before') {
      anchors[from] = t.agent!;
      order.push(from);
    } else {
      anchors[from] = p.loose[p.loose.findIndex((b) => b.id === t.agent) + 1]?.id ?? END;
      order.unshift(from);
    }
    save({ anchors, order: [...place.order.filter((id) => !ids.includes(id)), ...order] });
  };
  const end = () => { dragRef.current = null; setMark(null); };
  return {
    markOf: (t: DropTarget) => (mark?.id === keyOf(t) ? mark.pos : null),
    /** Encabezado del grupo: de ahí se arrastra. */
    sourceProps: (groupId: string) => (!enabled ? {} : {
      draggable: true,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        dragRef.current = groupId;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', groupId);
      },
      onDragEnd: end,
    }),
    /** Bloque de un grupo o renglón de un agente suelto: ahí se suelta. */
    targetProps: (t: DropTarget) => (!enabled ? {} : {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!canDrop(t)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const pos = midPos(e);
        const id = keyOf(t);
        setMark((m) => (m && m.id === id && m.pos === pos ? m : { id, pos }));
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        setMark((m) => (m?.id === keyOf(t) ? null : m));
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        if (!canDrop(t)) return;
        e.preventDefault();
        drop(t, midPos(e));
        end();
      },
    }),
  };
}

type Handlers = Record<string, unknown>;
/** Une dos juegos de props de arrastre: si ambos traen el mismo handler, corren los dos. */
export function mergeDragProps(a: Handlers, b: Handlers): Handlers {
  const out: Handlers = { ...b, ...a };
  for (const k of Object.keys(b)) {
    const fa = a[k], fb = b[k];
    if (typeof fa === 'function' && typeof fb === 'function') out[k] = (e: unknown) => { fa(e); fb(e); };
  }
  return out;
}
