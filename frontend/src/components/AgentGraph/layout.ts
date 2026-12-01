import type { Bubble } from '@/lib/types';
import { categoryRank, sortByCategory } from '@/hooks/useCategories';
import { getBubbleGroupById } from '@/hooks/useBubbleGroups';

// Posiciones del grafo. Es el mismo motor de órbitas de antes (arco horizontal
// de carpetas bajo el núcleo, abanico de agentes hacia afuera, plano inclinado
// por `TILT`); solo las distancias se multiplican por `LAYOUT_K` porque los
// nodos del rediseño son ~1.7x más grandes.

export const HUB_R = 70;
export const PROJECT_R = 48;
export const OWNER_R = 40;
/** Un grupo: más chico que su proyecto, más grande que un agente. */
export const GROUP_R = 41;
export const projectR = (pr: { isGroup?: boolean }) => (pr.isGroup ? GROUP_R : PROJECT_R);
export const AGENT_R = 34;
/** Las herramientas de un agente (terminal, navegador, …) son lunas: puntos de color en un anillo fino. */
export const MOON_R = 4.5;
export const MOON_ORBIT = AGENT_R + 14;
/** De cerca, las lunas crecen hasta este factor: lo justo para leer su ícono sin tapar al agente. */
export const MOON_ZOOM = 1.5;

const LAYOUT_K = 1.7;
const TILT = 0.62;

export type Offset = { dx: number; dy: number };

export type AgentFlags = {
  hasPty: boolean; ptyBusy: boolean; hasServer: boolean;
  hasBrowser: boolean; hasRemote: boolean; hasFiles: boolean; isActive: boolean;
};

export type OwnerNode = {
  id: string; key: string; label: string; items: Bubble[];
  angleDeg: number; x: number; y: number; active: boolean;
};

export type ProjectNode = {
  key: string; label: string; items: Bubble[]; ownerId?: string;
  angleDeg: number; x: number; y: number;
  parentX: number; parentY: number; parentR: number; parentKey: string;
  active: boolean; activeCount: number;
  /** Nodo de un grupo de agentes: cuelga de su proyecto (`parentKey`) y sus agentes cuelgan de él. */
  isGroup?: boolean;
};

export type AgentNode = {
  bubble: Bubble; flags: AgentFlags; group: string;
  x: number; y: number; parentX: number; parentY: number; parentR: number;
};

export type GraphLayout = {
  hierarchical: boolean;
  owners: OwnerNode[];
  projects: ProjectNode[];
  agents: AgentNode[];
};

export type LayoutInput = {
  bubbles: Bubble[];
  groupMode: 'workspace' | 'owner';
  ownerNames?: Record<string, string>;
  noFolderLabel: string;
  W: number; H: number;
  spreadNodes: number; spreadWs: number;
  wsOffsets: Record<string, Offset>;
  agentOffsets: Record<string, Offset>;
  /** Todos los agentes de un proyecto a la misma distancia (un solo anillo), en vez de escalonados. */
  singleLevel?: boolean;
  flagsOf: (b: Bubble) => AgentFlags;
};

/** Grupo del fundido para lo que cuelga del núcleo (eco, usuarios, modo plano). */
export const HUB_GROUP = 'hub';

const SEP = '\u0001';
const GROUP_PREFIX = 'grp:';
const byRecent = (items: Bubble[]) =>
  sortByCategory([...items].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)));

function groupByWorkspace(input: LayoutInput) {
  const owner = input.groupMode === 'owner';
  const map = new Map<string, Bubble[]>();
  for (const b of input.bubbles) {
    const ws = b.workspace || '__none__';
    const key = owner ? `${b.ownerId || '__none__'}${SEP}${ws}` : ws;
    const arr = map.get(key);
    if (arr) arr.push(b); else map.set(key, [b]);
  }
  return [...map.entries()].map(([key, items]) => {
    const ws = owner ? (key.split(SEP)[1] ?? '__none__') : key;
    return {
      key,
      label: ws === '__none__' ? input.noFolderLabel : (ws.split('/').filter(Boolean).pop() || ws),
      items: byRecent(items),
      ownerId: owner ? (key.split(SEP)[0] ?? '__none__') : undefined,
    };
  });
}

/** Proyecto del que cuelga el grupo `key`, o null si `key` no es un grupo. */
export function groupParentKey(key: string): string | null {
  const i = key.lastIndexOf(SEP + GROUP_PREFIX);
  return i < 0 ? null : key.slice(0, i);
}

/** El nodo `key` es `parent` o un grupo de agentes que cuelga de él. */
export function belongsTo(key: string, parent: string): boolean {
  return key === parent || key.startsWith(parent + SEP + GROUP_PREFIX);
}

function arcAngle(i: number, n: number): number {
  const aStart = Math.PI * (175 / 180);
  const aEnd = Math.PI * (5 / 180);
  return n === 1 ? Math.PI / 2 : aStart + (i / (n - 1)) * (aEnd - aStart);
}

function layoutOwners(input: LayoutInput, cx: number, cy: number): OwnerNode[] {
  if (input.groupMode !== 'owner') return [];
  const m = new Map<string, Bubble[]>();
  for (const b of input.bubbles) {
    const k = b.ownerId || '__none__';
    const a = m.get(k);
    if (a) a.push(b); else m.set(k, [b]);
  }
  const groups = [...m.entries()];
  const orbitR = Math.min(Math.min(input.W, input.H) * 0.46, Math.max(180, 120 + groups.length * 46))
    * input.spreadWs * LAYOUT_K;
  return groups.map(([id, items], i) => {
    const angle = arcAngle(i, groups.length);
    const off = input.wsOffsets['owner:' + id] ?? { dx: 0, dy: 0 };
    return {
      id, key: 'owner:' + id, label: input.ownerNames?.[id] ?? '—', items,
      angleDeg: (angle * 180) / Math.PI,
      x: cx + Math.cos(angle) * orbitR + off.dx,
      y: cy + Math.sin(angle) * orbitR * TILT + off.dy,
      active: items.some((b) => input.flagsOf(b).isActive),
    };
  });
}

function projectActivity(input: LayoutInput, items: Bubble[]) {
  const activeCount = items.filter((b) => input.flagsOf(b).isActive).length;
  return { active: activeCount > 0, activeCount };
}

function layoutProjects(
  input: LayoutInput, groups: ReturnType<typeof groupByWorkspace>, owners: OwnerNode[], cx: number, cy: number,
): ProjectNode[] {
  if (input.groupMode === 'owner') {
    const aroundR = 110 * input.spreadNodes * LAYOUT_K;
    return owners.flatMap((o) => {
      const own = groups.filter((g) => g.ownerId === o.id);
      const k = own.length;
      const span = Math.min(280, 60 + k * 40);
      return own.map((g, j) => {
        const deg = k === 1 ? o.angleDeg : o.angleDeg - span / 2 + (j / (k - 1)) * span;
        const ph = (deg * Math.PI) / 180;
        const off = input.wsOffsets[g.key] ?? { dx: 0, dy: 0 };
        return {
          ...g, angleDeg: deg,
          x: o.x + Math.cos(ph) * aroundR + off.dx,
          y: o.y + Math.sin(ph) * aroundR * TILT + off.dy,
          parentX: o.x, parentY: o.y, parentR: OWNER_R, parentKey: HUB_GROUP,
          ...projectActivity(input, g.items),
        };
      });
    });
  }
  const orbitR = Math.min(Math.min(input.W, input.H) * 0.46, Math.max(170, 110 + groups.length * 42))
    * input.spreadWs * LAYOUT_K;
  return groups.map((g, i) => {
    const angle = arcAngle(i, groups.length);
    const off = input.wsOffsets[g.key] ?? { dx: 0, dy: 0 };
    return {
      ...g, angleDeg: (angle * 180) / Math.PI,
      x: cx + Math.cos(angle) * orbitR + off.dx,
      y: cy + Math.sin(angle) * orbitR * TILT + off.dy,
      parentX: cx, parentY: cy, parentR: HUB_R, parentKey: HUB_GROUP,
      ...projectActivity(input, g.items),
    };
  });
}

function layoutFlatAgents(input: LayoutInput, cx: number, cy: number): AgentNode[] {
  const cnt = Math.max(1, input.bubbles.length);
  const baseR = Math.max(88, 165 - cnt * 14) * LAYOUT_K;
  const spacing = Math.max(34, 60 - cnt * 5) * LAYOUT_K;
  return byRecent(input.bubbles).map((b, i) => {
    const r = (baseR + i * spacing) * input.spreadNodes;
    const ph = (((i * 67) % 360) * Math.PI) / 180;
    const off = input.agentOffsets[b.id] ?? { dx: 0, dy: 0 };
    return {
      bubble: b, flags: input.flagsOf(b), group: HUB_GROUP,
      parentX: cx, parentY: cy, parentR: HUB_R,
      x: cx + Math.cos(ph) * r + off.dx,
      y: cy + Math.sin(ph) * r * TILT + off.dy,
    };
  });
}

// Agentes de un proyecto. Pocos: un abanico que mira lejos de eco. Muchos: anillos
// concéntricos con separación mínima entre vecinos (nombre + satélites), dejando libre
// la cuña por donde llega la línea de eco.
const FAN_MAX = 7;
const RING_R0 = 210;
const RING_GAP = 165;
const RING_SPACING = 185;
const RING_ARC_DEG = 320;

/** Hueco extra (en lugares) entre agentes vecinos de categorías distintas: cada categoría queda en su tramo. */
const CATEGORY_GAP = 0.7;
const categoryOf = (b: Bubble) => categoryRank(b.categoryIds);

/** Lugares que entran en el anillo de radio `r` respetando la separación mínima. */
const ringCap = (r: number, spacing: number) => Math.max(1, Math.floor(((RING_ARC_DEG * Math.PI) / 180 * r) / spacing));

/** Grados que quedan libres entre el tramo de una categoría y el de la siguiente. */
const SECTOR_GAP_DEG = 9;

// Escalonado: cada categoría ocupa su propio tramo angular (proporcional a cuántos agentes
// tiene) y dentro de ese tramo sus agentes se reparten en los anillos, más en los de afuera
// porque ahí entran más. Así las categorías se leen como gajos, no mezcladas entre anillos.
function sectorSlots(counts: number[], centerDeg: number, spread: number): Array<{ deg: number; r: number }> {
  const m = counts.reduce((a, b) => a + b, 0);
  const usable = RING_ARC_DEG - SECTOR_GAP_DEG * (counts.length - 1);
  const caps: number[] = [];
  for (let sum = 0; sum * (usable / RING_ARC_DEG) < m;) {
    const cap = ringCap(RING_R0 + caps.length * RING_GAP, RING_SPACING);
    caps.push(cap);
    sum += cap;
  }
  const capSum = caps.reduce((a, b) => a + b, 0);
  const slots: Array<{ deg: number; r: number }> = [];
  let from = centerDeg - RING_ARC_DEG / 2;
  for (const n of counts) {
    const width = (usable * n) / m;
    // Reparto del tramo entre anillos: parte entera y el resto a los de mayor fracción.
    const quota = caps.map((c) => (n * c) / capSum);
    const take = quota.map(Math.floor);
    const rest = quota.map((q, r) => ({ r, f: q - Math.floor(q) })).sort((a, b) => b.f - a.f || a.r - b.r);
    for (let left = n - take.reduce((a, b) => a + b, 0), k = 0; left > 0; left--, k++) take[rest[k % rest.length]!.r]!++;
    take.forEach((k, ring) => {
      for (let i = 0; i < k; i++) {
        slots.push({ deg: from + ((i + 0.5) / k) * width, r: (RING_R0 + ring * RING_GAP) * spread });
      }
    });
    from += width + SECTOR_GAP_DEG;
  }
  return slots;
}

/** Separación entre vecinos cuando todos van en un solo anillo. */
const LEVEL_SPACING = 150;

// Un solo nivel: todos a la misma distancia, en orden de categoría, con un hueco entre categorías.
// `breaks[j]`: el agente `j` abre una categoría nueva respecto del anterior.
function levelSlots(breaks: boolean[], centerDeg: number, spread: number): Array<{ deg: number; r: number }> {
  let units = 0;
  const pos = breaks.map((br, j) => { units += j === 0 ? 0.5 : 1 + (br ? CATEGORY_GAP : 0); return units; });
  units += 0.5;
  const arc = (RING_ARC_DEG * Math.PI) / 180;
  const r = Math.max(RING_R0, (units * LEVEL_SPACING) / arc) * spread;
  return pos.map((q) => ({ deg: centerDeg - RING_ARC_DEG / 2 + (q / units) * RING_ARC_DEG, r }));
}

/** Un grupo se aleja del proyecto este tanto más que un agente: deja lugar al abanico de los suyos. */
const GROUP_OUT = 150;

type Child = { bubble: Bubble; sub?: undefined } | { bubble?: undefined; sub: { id: string; name: string; items: Bubble[] } };

// Hijos de un proyecto: sus grupos (cada uno ocupa un lugar del abanico, como un agente) y los
// agentes sueltos. Los agentes de un grupo se reparten alrededor del nodo del grupo.
function childrenOf(p: ProjectNode): Child[] {
  if (p.isGroup) return p.items.map((bubble) => ({ bubble }));
  const subs = new Map<string, { id: string; name: string; items: Bubble[] }>();
  const loose: Child[] = [];
  for (const b of p.items) {
    const g = getBubbleGroupById(b.groupId);
    if (!g) { loose.push({ bubble: b }); continue; }
    const sub = subs.get(g.id);
    if (sub) sub.items.push(b); else subs.set(g.id, { id: g.id, name: g.name, items: [b] });
  }
  // Los grupos van al medio del abanico: es el lado que mira lejos de eco, donde hay lugar para los suyos.
  const half = Math.ceil(loose.length / 2);
  return [...loose.slice(0, half), ...[...subs.values()].map((sub) => ({ sub })), ...loose.slice(half)];
}

function layoutProjectAgents(input: LayoutInput, projects: ProjectNode[]): { agents: AgentNode[]; groups: ProjectNode[] } {
  const agents: AgentNode[] = [];
  const groups: ProjectNode[] = [];
  for (const p of projects) {
    const kids = childrenOf(p);
    const m = kids.length;
    // Los agentes ya vienen por categoría: el hueco separa un tramo del siguiente (y a los grupos).
    const rank = (c: Child) => (c.sub ? -1 : categoryOf(c.bubble));
    const breaks = kids.map((c, j) => j > 0 && rank(c) !== rank(kids[j - 1]!));
    const counts: number[] = [];
    breaks.forEach((br, j) => { if (j === 0 || br) counts.push(1); else counts[counts.length - 1]!++; });
    const slots = m <= FAN_MAX ? null
      : input.singleLevel ? levelSlots(breaks, p.angleDeg, input.spreadNodes)
      : sectorSlots(counts, p.angleDeg, input.spreadNodes);
    const baseR = Math.max(86, 58 + m * 17) * LAYOUT_K;
    let units = 0;
    const fanPos = breaks.map((br, j) => { units += j === 0 ? 0 : 1 + (br ? CATEGORY_GAP : 0); return units; });
    const arcSpan = Math.min(300, 70 + (units + 1) * 38);
    kids.forEach((c, j) => {
      const slot = slots?.[j];
      const deg = slot ? slot.deg : m === 1 ? p.angleDeg : p.angleDeg - arcSpan / 2 + (fanPos[j]! / units) * arcSpan;
      const stagger = input.singleLevel ? 0 : (j % 2) * 28 * LAYOUT_K;
      const out = c.sub ? GROUP_OUT * LAYOUT_K * input.spreadNodes : 0;
      const r = (slot ? slot.r : (baseR + stagger) * input.spreadNodes) + out;
      // Los anillos no se aplastan: con muchos agentes el achatado los encimaba.
      const squash = slot ? 1 : TILT;
      const ph = (deg * Math.PI) / 180;
      if (c.sub) {
        const key = `${p.key}${SEP}${GROUP_PREFIX}${c.sub.id}`;
        const off = input.wsOffsets[key] ?? { dx: 0, dy: 0 };
        groups.push({
          key, label: c.sub.name, items: c.sub.items, ownerId: p.ownerId, isGroup: true,
          angleDeg: deg,
          x: p.x + Math.cos(ph) * r + off.dx,
          y: p.y + Math.sin(ph) * r * squash + off.dy,
          parentX: p.x, parentY: p.y, parentR: PROJECT_R, parentKey: p.key,
          ...projectActivity(input, c.sub.items),
        });
        return;
      }
      const off = input.agentOffsets[c.bubble.id] ?? { dx: 0, dy: 0 };
      agents.push({
        bubble: c.bubble, flags: input.flagsOf(c.bubble), group: p.key,
        parentX: p.x, parentY: p.y, parentR: projectR(p),
        x: p.x + Math.cos(ph) * r + off.dx,
        y: p.y + Math.sin(ph) * r * squash + off.dy,
      });
    });
  }
  if (groups.length > 0) agents.push(...layoutProjectAgents(input, groups).agents);
  return { agents, groups };
}

export function computeLayout(input: LayoutInput): GraphLayout {
  const cx = input.W / 2, cy = input.H / 2;
  const groups = groupByWorkspace(input);
  // En modo owner siempre jerárquico: cada usuario tiene su nodo aunque haya uno solo.
  // Con algún grupo también: el grupo cuelga del nodo de su proyecto.
  const hierarchical = input.groupMode === 'owner' || groups.length > 1
    || input.bubbles.some((b) => !!getBubbleGroupById(b.groupId));
  if (!hierarchical) {
    return { hierarchical, owners: [], projects: [], agents: layoutFlatAgents(input, cx, cy) };
  }
  const owners = layoutOwners(input, cx, cy);
  const projects = layoutProjects(input, groups, owners, cx, cy);
  const children = layoutProjectAgents(input, projects);
  return { hierarchical, owners, projects: [...projects, ...children.groups], agents: children.agents };
}

/** Ángulos de las lunas: abanico de 50° por ítem. Con las órbitas en marcha parte de un ángulo
 *  fijo: si mirara lejos del padre, las lunas saltarían cada vez que el agente cambia de lugar
 *  (al fijarse el giro al salir del 3D). Sin movimiento, el abanico mira lejos del padre. */
export function satelliteAngles(a: AgentNode, count: number, still = false): number[] {
  const base = still ? Math.atan2(a.y - a.parentY, a.x - a.parentX) : -Math.PI / 2;
  const step = (50 * Math.PI) / 180;
  return Array.from({ length: count }, (_, i) => base + (i - (count - 1) / 2) * step);
}

export type Box = { x0: number; y0: number; x1: number; y1: number };

function grow(box: Box, x: number, y: number, r: number): Box {
  return { x0: Math.min(box.x0, x - r), y0: Math.min(box.y0, y - r), x1: Math.max(box.x1, x + r), y1: Math.max(box.y1, y + r) };
}

const EMPTY: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
// Margen de un agente: sus satélites, etiquetas y su nombre.
const AGENT_REACH = MOON_ORBIT + MOON_R + 70;

export function layoutBox(l: GraphLayout, cx: number, cy: number): Box {
  let b = grow(EMPTY, cx, cy, HUB_R + 20);
  for (const o of l.owners) b = grow(b, o.x, o.y, OWNER_R + 40);
  for (const p of l.projects) b = grow(b, p.x, p.y, PROJECT_R + 50);
  for (const a of l.agents) b = grow(b, a.x, a.y, AGENT_REACH);
  return b;
}

export function projectBox(l: GraphLayout, key: string): Box | null {
  const p = l.projects.find((x) => x.key === key);
  if (!p) return null;
  let b = grow(EMPTY, p.x, p.y, PROJECT_R + 60);
  for (const g of l.projects) if (g.key !== key && belongsTo(g.key, key)) b = grow(b, g.x, g.y, PROJECT_R + 60);
  for (const a of l.agents) if (belongsTo(a.group, key)) b = grow(b, a.x, a.y, AGENT_REACH);
  return b;
}

/** Escala para que la caja ocupe `fill` de la vista. */
export function fitScale(box: Box, W: number, H: number, fill: number): number {
  const bw = Math.max(1, box.x1 - box.x0);
  const bh = Math.max(1, box.y1 - box.y0);
  return Math.min((W * fill) / bw, (H * fill) / bh);
}
