// Grupos de agentes: varios agentes que trabajan sobre lo mismo (p.ej. la
// revisión de una tarea). A diferencia de las categorías (etiquetas, varias por
// agente), un agente pertenece a UN grupo como máximo (`bubble.groupId`) y el
// grupo se archiva entero. Mismo patrón store + subscribers que useCategories.

import { useEffect, useState } from 'react';
import { saveDoc, shouldApplyRemote, markSeen } from '@/lib/user-sync';
import { on as ecoOn } from '@/lib/eco-bus';

const DOC_KEY = 'groups';
const STORAGE_KEY = 'eco.groups';

export type BubbleGroup = {
  id: string;
  name: string;
  archived?: boolean;
  archivedAt?: number;
};

function clean(value: unknown): BubbleGroup[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((g): g is BubbleGroup =>
      !!g && typeof g === 'object'
      && typeof (g as BubbleGroup).id === 'string'
      && typeof (g as BubbleGroup).name === 'string')
    .map((g) => ({
      id: g.id, name: g.name,
      ...(g.archived ? { archived: true, archivedAt: typeof g.archivedAt === 'number' ? g.archivedAt : Date.now() } : {}),
    }));
}

function load(): BubbleGroup[] {
  try { return clean(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')); }
  catch { return []; }
}

function persist(list: BubbleGroup[]): void {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch { /* noop */ }
}

let groups: BubbleGroup[] = load();
const subs = new Set<() => void>();
function notify() { for (const fn of subs) { try { fn(); } catch { /* noop */ } } }

function setGroups(next: BubbleGroup[]): void {
  groups = next;
  persist(next);
  saveDoc(DOC_KEY, next);
  notify();
}

function applyFromServer(value: unknown): void {
  groups = clean(value);
  persist(groups);
  notify();
}

/** Hidratación al loguear: aplica el doc `groups` del servidor (vacío si no existe). */
export function hydrateBubbleGroups(value: unknown, updatedAt: number): void {
  markSeen(DOC_KEY, updatedAt);
  applyFromServer(value);
}

ecoOn('eco:doc_updated', ({ key, value, updatedAt }) => {
  if (key !== DOC_KEY) return;
  if (!shouldApplyRemote(key, updatedAt)) return;
  applyFromServer(value);
});

function newId(): string {
  return `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function getBubbleGroups(): BubbleGroup[] { return groups; }

export function getBubbleGroupById(id: string | undefined): BubbleGroup | null {
  if (!id) return null;
  return groups.find((g) => g.id === id) ?? null;
}

export function subscribeBubbleGroups(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

/** Crea el grupo, o lo actualiza si el id ya existe (acciones del MCP server). */
export function upsertBubbleGroup(input: { id?: string; name: string }): BubbleGroup {
  const name = input.name.trim();
  const existing = input.id ? groups.find((g) => g.id === input.id) : undefined;
  if (existing) {
    const next = { ...existing, name: name || existing.name };
    setGroups(groups.map((g) => (g.id === existing.id ? next : g)));
    return next;
  }
  const created: BubbleGroup = { id: input.id ?? newId(), name: name || 'Grupo' };
  setGroups([...groups, created]);
  return created;
}

export function removeBubbleGroup(id: string): void {
  setGroups(groups.filter((g) => g.id !== id));
}

export function setBubbleGroupArchived(id: string, archived: boolean): void {
  setGroups(groups.map((g) => {
    if (g.id !== id) return g;
    const { archived: _a, archivedAt: _at, ...rest } = g;
    return archived ? { ...rest, archived: true, archivedAt: Date.now() } : rest;
  }));
}

/** Posición del grupo en la lista (el orden en que se crearon). Sin grupo → al final. */
export function groupRank(groupId: string | undefined): number {
  if (!groupId) return Number.MAX_SAFE_INTEGER;
  const i = groups.findIndex((g) => g.id === groupId);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}

/** Orden estable que deja juntos a los agentes del mismo grupo (los sueltos al final). */
export function sortByGroup<T extends { groupId?: string }>(items: T[]): T[] {
  return items
    .map((it, i) => ({ it, i, rank: groupRank(it.groupId) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.it);
}

export type UseBubbleGroupsResult = {
  /** Todos, archivados incluidos. */
  groups: BubbleGroup[];
  /** Los que se pueden asignar (sin archivar). */
  active: BubbleGroup[];
  add: (name: string) => BubbleGroup;
  update: (id: string, patch: { name?: string }) => void;
  remove: (id: string) => void;
  setArchived: (id: string, archived: boolean) => void;
  byId: (id: string | undefined) => BubbleGroup | null;
};

export function useBubbleGroups(): UseBubbleGroupsResult {
  const [, setTick] = useState(0);
  useEffect(() => subscribeBubbleGroups(() => setTick((n) => n + 1)), []);
  return {
    groups,
    active: groups.filter((g) => !g.archived),
    add: (name) => upsertBubbleGroup({ name }),
    update: (id, patch) => {
      setGroups(groups.map((g) => (g.id === id
        ? { ...g, ...(patch.name !== undefined ? { name: patch.name } : {}) }
        : g)));
    },
    remove: removeBubbleGroup,
    setArchived: setBubbleGroupArchived,
    byId: getBubbleGroupById,
  };
}

// Operaciones que tocan agentes además del grupo. Las registra App (dueño del
// estado de los agentes) para que menú lateral, inicio, detalle, archivados y
// ajustes las usen sin pasarlas por props.
export type GroupOps = {
  /** Mueve un agente a un grupo (`undefined` lo saca del que tenga). */
  assign: (bubbleId: string, groupId: string | undefined) => void;
  /** Archiva el grupo con todos sus agentes, que siguen dentro. */
  archive: (groupId: string) => void;
  /** Desarchiva el grupo y sus agentes. */
  restore: (groupId: string) => void;
  /** Elimina el grupo; sus agentes quedan sueltos. */
  dissolve: (groupId: string) => void;
};

const NOOP_OPS: GroupOps = { assign: () => {}, archive: () => {}, restore: () => {}, dissolve: () => {} };
let ops: GroupOps = NOOP_OPS;
export function setGroupOps(next: GroupOps | null): void { ops = next ?? NOOP_OPS; }
export function groupOps(): GroupOps { return ops; }
