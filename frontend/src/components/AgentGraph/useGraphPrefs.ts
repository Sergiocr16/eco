import { useEffect, useState } from 'react';
import type { Offset } from './layout';

// Preferencias de la vista de grafo, persistidas con las mismas claves de
// siempre: separaciones, zoom visual, posiciones manuales y pantalla completa.

const SPREAD_NODES_KEY = 'eco.graph.spread_nodes';
const SPREAD_WS_KEY = 'eco.graph.spread_ws';
const SCALE_KEY = 'eco.graph.scale';
const WS_OFFSETS_KEY = 'eco.graph.ws_offsets';
const AGENT_OFFSETS_KEY = 'eco.graph.agent_offsets';
const FULL_KEY = 'eco.graph.fullscreen';
const PROJECT_3D_KEY = 'eco.graph.project_3d';
const SINGLE_LEVEL_KEY = 'eco.graph.single_level';
const ZOOM_MIN = 0.2;
const SPREAD_MIN = 0.1;
const SPREAD_MAX = 12;
// Con decenas de agentes hace falta acercarse mucho para distinguirlos.
const SCALE_MAX = 8;

const clamp = (v: number, max: number, min = ZOOM_MIN) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));

function write(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch (err) { console.warn('[graph] no se pudo guardar', key, err); }
}

function readNumber(key: string, max: number, min: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    const v = raw ? parseFloat(raw) : 1;
    return Number.isFinite(v) ? clamp(v, max, min) : 1;
  } catch { return 1; }
}

function readOffsets(key: string): Record<string, Offset> {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed as Record<string, Offset> : {};
  } catch { return {}; }
}

function useZoomValue(key: string, max: number, min = ZOOM_MIN) {
  const [value, setValue] = useState(() => readNumber(key, max, min));
  // Escritura inline (no en un efecto), igual que el zoom del navegador embebido.
  const set = (fn: (v: number) => number) => setValue((prev) => {
    const v = clamp(fn(prev), max, min);
    write(key, String(v));
    return v;
  });
  return [value, set] as const;
}

export function useGraphPrefs() {
  const [spreadNodes, setSpreadNodes] = useZoomValue(SPREAD_NODES_KEY, SPREAD_MAX, SPREAD_MIN);
  const [spreadWs, setSpreadWs] = useZoomValue(SPREAD_WS_KEY, SPREAD_MAX, SPREAD_MIN);
  const [viewScale, setViewScale] = useZoomValue(SCALE_KEY, SCALE_MAX);
  const [wsOffsets, setWsOffsets] = useState(() => readOffsets(WS_OFFSETS_KEY));
  const [agentOffsets, setAgentOffsets] = useState(() => readOffsets(AGENT_OFFSETS_KEY));
  const [isFull, setIsFull] = useState(() => {
    try { return window.localStorage.getItem(FULL_KEY) === '1'; } catch { return false; }
  });
  useEffect(() => { write(FULL_KEY, isFull ? '1' : '0'); }, [isFull]);
  const [project3d, setProject3dState] = useState(() => {
    try { return window.localStorage.getItem(PROJECT_3D_KEY) !== '0'; } catch { return true; }
  });
  const setProject3d = (v: boolean) => { setProject3dState(v); write(PROJECT_3D_KEY, v ? '1' : '0'); };

  const [singleLevel, setSingleLevelState] = useState(() => {
    try { return window.localStorage.getItem(SINGLE_LEVEL_KEY) === '1'; } catch { return false; }
  });
  const setSingleLevel = (v: boolean) => { setSingleLevelState(v); write(SINGLE_LEVEL_KEY, v ? '1' : '0'); };

  return {
    spreadNodes, setSpreadNodes, spreadWs, setSpreadWs, viewScale, setViewScale,
    wsOffsets, setWsOffsets, agentOffsets, setAgentOffsets, isFull, setIsFull,
    project3d, setProject3d, singleLevel, setSingleLevel,
    // Se guardan al soltar el arrastre, no en cada movimiento.
    persistOffsets: (ws: Record<string, Offset>, agents: Record<string, Offset>) => {
      write(WS_OFFSETS_KEY, JSON.stringify(ws));
      write(AGENT_OFFSETS_KEY, JSON.stringify(agents));
    },
  };
}
