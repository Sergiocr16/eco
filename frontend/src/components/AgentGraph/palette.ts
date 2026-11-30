// Colores propios del grafo de agentes, por modo. Salen del handoff de diseño;
// no derivan del acento del tema porque el grafo fija su propia jerarquía.

export type GraphMode = 'dark' | 'light';

export type GraphPalette = {
  bg: string;
  nodeBg: string;
  nodeBorder: string;
  cardBorder: string;
  text: string;
  strongLabel: string;
  /** Nombres de agentes y proyectos: el máximo contraste (blanco puro en oscuro). */
  label: string;
  textSecondary: string;
  textMuted: string;
  gridDot: string;
  edgeHub: string;
  edgeProject: string;
  /** Ícono de un grupo y la línea que lo une a su proyecto; el resto del nodo queda neutro. */
  group: string;
  edgeGroup: string;
  accent: string;
  hubBreathFrom: string;
  hubBreathTo: string;
  projects: readonly string[];
};

const DARK: GraphPalette = {
  bg: '#1C1B1A',
  nodeBg: '#262523',
  nodeBorder: '#363330',
  cardBorder: '#2E2C29',
  text: '#EDEBE6',
  strongLabel: '#E4E1DB',
  label: '#FFFFFF',
  textSecondary: '#B8B3AC',
  textMuted: '#9B968F',
  gridDot: 'rgba(255,255,255,.045)',
  edgeHub: '#8E5643',
  edgeProject: '#615B55',
  group: '#E8B48A',
  edgeGroup: '#9C7656',
  accent: '#E8795A',
  hubBreathFrom: '#7A3E2E',
  hubBreathTo: '#E8795A',
  // Misma luminosidad entre sí y lejos de los colores de estado.
  projects: ['#3FB8A8', '#A08CF2', '#6FA8E8', '#8DBF5A', '#C9A86B', '#5FB8D0'],
};

const LIGHT: GraphPalette = {
  bg: '#F6F4F0',
  nodeBg: '#FFFFFF',
  nodeBorder: '#E2DED7',
  cardBorder: '#E7E3DC',
  text: '#1F1D1B',
  strongLabel: '#2A2724',
  label: '#000000',
  textSecondary: '#4E4A45',
  textMuted: '#6A655F',
  gridDot: 'rgba(0,0,0,.07)',
  edgeHub: '#DE9F87',
  edgeProject: '#B9B1A5',
  group: '#A35F2B',
  edgeGroup: '#DDB894',
  accent: '#E8795A',
  hubBreathFrom: '#F0BEAC',
  hubBreathTo: '#D9623F',
  projects: ['#1F8C7E', '#6E57D6', '#2F6FBF', '#5C8A2E', '#8C6D2F', '#1E7F99'],
};

export function graphPalette(mode: GraphMode): GraphPalette {
  return mode === 'light' ? LIGHT : DARK;
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Color estable por proyecto: el mismo id cae siempre en el mismo tono. */
export function projectColor(p: GraphPalette, key: string): string {
  return p.projects[hashString(key) % p.projects.length]!;
}

/** Color de un nodo de proyecto: neutro si es un grupo de agentes (no llevan color), si no el de la carpeta. */
export function projectNodeColor(p: GraphPalette, pr: { key: string; isGroup?: boolean }): string {
  return pr.isGroup ? p.textSecondary : projectColor(p, pr.key);
}

// Estados de trabajo en curso: su punto parpadea. El color es siempre el de la categoría.
const BLINKING_STATES = /^(focus|focusing|production|prod|wip|work in progress)$/;

function normalizeName(name: string): string {
  return name.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
}

/** Color de una categoría en el grafo: el mismo que tiene en Ajustes, el menú de focus y el kanban. */
export function categoryStateColor(_mode: GraphMode, _name: string, own: string): string {
  return own;
}

/** Solo Focusing y Wip parpadean: son los estados de trabajo en curso. */
export function categoryBlinks(name: string): boolean {
  const n = normalizeName(name);
  return BLINKING_STATES.test(n);
}

// Satélites: lo que está haciendo o tiene abierto un agente.
export type SatKind = 'working' | 'waiting' | 'changes' | 'live' | 'browser' | 'remote';

type SatSpec = { fill: { dark: string; light: string }; label: { dark: string; light: string }; ring: boolean };
const SATS: Record<SatKind, SatSpec> = {
  working: { fill: { dark: '#F2C531', light: '#F2C531' }, label: { dark: '#F2C531', light: '#8F7000' }, ring: true },
  waiting: { fill: { dark: '#9AA3B2', light: '#9AA3B2' }, label: { dark: '#9AA3B2', light: '#5F6673' }, ring: false },
  changes: { fill: { dark: '#4CC3D9', light: '#4CC3D9' }, label: { dark: '#4CC3D9', light: '#1E8BA0' }, ring: false },
  live: { fill: { dark: '#6FBF84', light: '#6FBF84' }, label: { dark: '#6FBF84', light: '#3E8A55' }, ring: false },
  browser: { fill: { dark: '#C3CCDA', light: '#AEB8C8' }, label: { dark: '#C3CCDA', light: '#5E6B80' }, ring: false },
  remote: { fill: { dark: '#8B5CF6', light: '#8B5CF6' }, label: { dark: '#A78BFA', light: '#7048D6' }, ring: false },
};

export function satColors(mode: GraphMode, kind: SatKind): { fill: string; label: string; ring: boolean } {
  const s = SATS[kind];
  return { fill: s.fill[mode], label: s.label[mode], ring: s.ring };
}

/** Mezcla lineal entre dos hex (#RRGGBB); k en 0..1. */
export function mixHex(a: string, b: string, k: number): string {
  const x = parseInt(a.slice(1), 16);
  const y = parseInt(b.slice(1), 16);
  const ch = (shift: number) => {
    const p = (x >> shift) & 255;
    const q = (y >> shift) & 255;
    return Math.round(p + (q - p) * k);
  };
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
