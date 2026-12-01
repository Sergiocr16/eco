// Categorías configurables para etiquetar agentes (burbujas). Cada categoría
// tiene un nombre + color. El color se usa para teñir el nodo en la vista de
// grafo del Dashboard y como chip en las cards.
//
// Persistido en localStorage `eco.categories`. Patrón store + subscribers:
// cualquier componente que use el hook se re-renderiza cuando la lista cambia,
// sin importar quién hizo el cambio (Settings, menú de la burbuja, etc.).

import { useEffect, useState } from 'react';
import { saveDoc, shouldApplyRemote, markSeen } from '@/lib/user-sync';
import { on as ecoOn } from '@/lib/eco-bus';

const DOC_KEY = 'categories';

export type Category = {
  id: string;
  name: string;
  color: string;  // hex o token CSS
  archived?: boolean;
  archivedAt?: number;
};

const STORAGE_KEY = 'eco.categories';

// Paleta sugerida para el color picker — colores distinguibles entre sí.
export const CATEGORY_PALETTE = [
  // Saturados — espectro completo
  '#ef4444', // rojo
  '#f97316', // naranja
  '#f59e0b', // ámbar
  '#eab308', // amarillo
  '#84cc16', // lima
  '#22c55e', // verde
  '#10b981', // esmeralda
  '#14b8a6', // teal
  '#06b6d4', // cian
  '#0ea5e9', // celeste
  '#3b82f6', // azul
  '#6366f1', // índigo
  '#8b5cf6', // violeta
  '#a855f7', // púrpura
  '#d946ef', // fucsia
  '#ec4899', // rosa
  '#f43f5e', // rosado
  // Tonos suaves
  '#fca5a5', // rojo claro
  '#fdba74', // naranja claro
  '#fde047', // amarillo claro
  '#86efac', // verde claro
  '#5eead4', // teal claro
  '#7dd3fc', // celeste claro
  '#93c5fd', // azul claro
  '#c4b5fd', // violeta claro
  '#f9a8d4', // rosa claro
  // Neutros
  '#78716c', // piedra
  '#a3a3a3', // gris
  '#64748b', // pizarra
  '#475569', // pizarra oscuro
];

function clean(value: unknown): Category[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((c): c is Category =>
      !!c && typeof c === 'object'
      && typeof (c as Category).id === 'string'
      && typeof (c as Category).name === 'string'
      && typeof (c as Category).color === 'string')
    .map((c) => ({
      id: c.id, name: c.name, color: c.color,
      ...(c.archived ? { archived: true, archivedAt: typeof c.archivedAt === 'number' ? c.archivedAt : Date.now() } : {}),
    }));
}

function load(): Category[] {
  try { return clean(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')); }
  catch { return []; }
}

function persist(cats: Category[]): void {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cats)); }
  catch { /* noop */ }
}

// Store en memoria + subscribers — una sola fuente de verdad para toda la app.
let categories: Category[] = load();
const subs = new Set<() => void>();
function notify() { for (const fn of subs) { try { fn(); } catch { /* noop */ } } }

// Cambio local del usuario → persiste a localStorage (cache) + sube al server.
function setCategories(next: Category[]): void {
  categories = next;
  persist(next);
  saveDoc(DOC_KEY, next);
  notify();
}

// Aplica un valor que vino del servidor (hidratación o push de otro dispositivo)
// — sin re-subirlo.
function applyCategoriesFromServer(value: unknown): void {
  if (!Array.isArray(value)) return;
  categories = clean(value);
  persist(categories);
  notify();
}

/** Hidratación al loguear: aplica el doc `categories` del servidor si existe. */
export function hydrateCategories(value: unknown, updatedAt: number): void {
  markSeen(DOC_KEY, updatedAt);
  applyCategoriesFromServer(value);
}

// Push en vivo de otros dispositivos del mismo usuario.
ecoOn('eco:doc_updated', ({ key, value, updatedAt }) => {
  if (key !== DOC_KEY) return;
  if (!shouldApplyRemote(key, updatedAt)) return;
  applyCategoriesFromServer(value);
});

function newId(): string {
  return `cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

// Acceso fuera de React (el sync a /bubbles/sync corre en un efecto y necesita
// la lista actual sin suscribirse como componente). Solo las que están en uso.
export function getCategories(): Category[] {
  return categories.filter((c) => !c.archived);
}

export function getArchivedCategoryById(id: string): Category | null {
  return categories.find((c) => c.id === id && c.archived) ?? null;
}

export function setCategoryArchived(id: string, archived: boolean): void {
  setCategories(categories.map((c) => {
    if (c.id !== id) return c;
    const { archived: _a, archivedAt: _at, ...rest } = c;
    return archived ? { ...rest, archived: true, archivedAt: Date.now() } : rest;
  }));
}

/** Agentes que se archivaron junto con la categoría (no los que ya lo estaban de antes). */
export function archivedWithCategory<T extends { categoryIds?: string[]; archived?: boolean; archivedAt?: number }>(
  cat: Category, list: T[],
): T[] {
  const since = cat.archivedAt ?? 0;
  return list.filter((b) => b.archived && (b.categoryIds ?? []).includes(cat.id) && (b.archivedAt ?? 0) >= since);
}

export function subscribeCategories(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

export type UseCategoriesResult = {
  /** Las que están en uso (sin archivar). */
  categories: Category[];
  archived: Category[];
  add: (name: string, color: string) => Category;
  update: (id: string, patch: Partial<Omit<Category, 'id'>>) => void;
  remove: (id: string) => void;
  /** Mueve `id` a la posición de `targetId` (o al final si es null). */
  move: (id: string, targetId: string | null) => void;
  byId: (id: string | undefined) => Category | null;
};

export function useCategories(): UseCategoriesResult {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    subs.add(fn);
    return () => { subs.delete(fn); };
  }, []);

  return {
    categories: categories.filter((c) => !c.archived),
    archived: categories.filter((c) => c.archived),
    add: (name: string, color: string) => {
      const cat: Category = { id: newId(), name: name.trim() || 'Categoría', color };
      setCategories([...categories, cat]);
      return cat;
    },
    update: (id: string, patch: Partial<Omit<Category, 'id'>>) => {
      setCategories(categories.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    },
    remove: (id: string) => {
      setCategories(categories.filter((c) => c.id !== id));
    },
    move: (id: string, targetId: string | null) => {
      const from = categories.findIndex((c) => c.id === id);
      if (from === -1 || id === targetId) return;
      const next = [...categories];
      const [cat] = next.splice(from, 1);
      const to = targetId === null ? next.length : next.findIndex((c) => c.id === targetId);
      if (to === -1) return;
      // Hacia la derecha queda después del destino; hacia la izquierda, antes.
      const target = targetId === null ? to : categories.findIndex((c) => c.id === targetId);
      next.splice(from < target ? to + 1 : to, 0, cat!);
      setCategories(next);
    },
    byId: getCategoryById,
  };
}

/** Lectura sincrónica fuera de React (ej. para colorear nodos en un map). Una archivada no cuenta. */
export function getCategoryById(id: string | undefined): Category | null {
  if (!id) return null;
  return categories.find((c) => c.id === id && !c.archived) ?? null;
}

// Operaciones que tocan agentes además de la categoría; las registra App, igual
// que las de grupo.
export type CategoryOps = {
  /** Archiva la categoría y sus agentes sin archivar. */
  archive: (categoryId: string) => void;
  /** Desarchiva la categoría y los agentes que se archivaron con ella. */
  restore: (categoryId: string) => void;
  /** Agentes sin archivar que tiene la categoría. */
  activeCount: (categoryId: string) => number;
};

const NOOP_OPS: CategoryOps = { archive: () => {}, restore: () => {}, activeCount: () => 0 };
let ops: CategoryOps = NOOP_OPS;
export function setCategoryOps(next: CategoryOps | null): void { ops = next ?? NOOP_OPS; }
export function categoryOps(): CategoryOps { return ops; }

/** Posición de la primera categoría del agente en la lista de categorías
 *  (el orden en que el user las creó). Sin categoría → al final. */
export function categoryRank(categoryIds: string[] | undefined): number {
  for (const id of categoryIds ?? []) {
    const i = categories.findIndex((c) => c.id === id);
    if (i !== -1) return i;
  }
  return Number.MAX_SAFE_INTEGER;
}

/** Orden por categoría, estable: empata → se respeta el orden de entrada.
 *  Lo usan el dock y el grafo para que los agentes de una misma categoría
 *  queden juntos dentro de su carpeta. */
export function sortByCategory<T extends { categoryIds?: string[] }>(items: T[]): T[] {
  return items
    .map((it, i) => ({ it, i, rank: categoryRank(it.categoryIds) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.it);
}
