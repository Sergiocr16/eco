import { useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import { cssZoom } from '@/lib/ui-zoom';
import type { Offset } from './layout';

// Pan del lienzo y arrastre de nodos con Pointer Events (mouse y dedo).
// Los deltas del puntero llegan en px visuales: se dividen por el zoom CSS
// para el pan y además por la escala de la cámara para mover nodos.

type Offsets = Record<string, Offset>;
type SetOffsets = (fn: (prev: Offsets) => Offsets) => void;

type NodeDrag = { kind: 'ws' | 'agent'; key: string; sx: number; sy: number; dx0: number; dy0: number; moved: boolean };

export function useGraphDrag(opts: {
  scaleRef: MutableRefObject<number>;
  pan: { x: number; y: number };
  setPan: (p: { x: number; y: number }) => void;
  wsOffsets: Offsets; agentOffsets: Offsets;
  setWsOffsets: SetOffsets; setAgentOffsets: SetOffsets;
}) {
  const [dragging, setDragging] = useState(false);
  const panRef = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null);
  const nodeRef = useRef<NodeDrag | null>(null);
  const swallowRef = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    function onMove(e: PointerEvent) {
      const o = optsRef.current;
      const z = cssZoom();
      const p = panRef.current;
      if (p) {
        o.setPan({ x: p.px + (e.clientX - p.sx) / z, y: p.py + (e.clientY - p.sy) / z });
        return;
      }
      const n = nodeRef.current;
      if (!n) return;
      // El dedo tiembla más que el mouse: un toque no tiene que contar como arrastre.
      if (Math.hypot(e.clientX - n.sx, e.clientY - n.sy) > (e.pointerType === 'touch' ? 12 : 4)) n.moved = true;
      if (!n.moved) return;
      const s = (o.scaleRef.current || 1) * z;
      const next = { dx: n.dx0 + (e.clientX - n.sx) / s, dy: n.dy0 + (e.clientY - n.sy) / s };
      const set = n.kind === 'ws' ? o.setWsOffsets : o.setAgentOffsets;
      set((prev) => ({ ...prev, [n.key]: next }));
    }
    function onUp() {
      if (panRef.current) { panRef.current = null; setDragging(false); }
      const n = nodeRef.current;
      if (n) {
        nodeRef.current = null;
        setDragging(false);
        if (n.moved) swallowRef.current = true;
      }
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  return {
    dragging,
    startPan(e: ReactPointerEvent) {
      const { pan } = optsRef.current;
      panRef.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y };
      setDragging(true);
    },
    startDrag(kind: 'ws' | 'agent', key: string, e: ReactPointerEvent) {
      e.stopPropagation();
      swallowRef.current = false;
      if (e.button !== 0) return;
      const o = optsRef.current;
      const cur = (kind === 'ws' ? o.wsOffsets : o.agentOffsets)[key] ?? { dx: 0, dy: 0 };
      nodeRef.current = { kind, key, sx: e.clientX, sy: e.clientY, dx0: cur.dx, dy0: cur.dy, moved: false };
      setDragging(true);
    },
    swallowClick() {
      if (!swallowRef.current) return false;
      swallowRef.current = false;
      return true;
    },
  };
}
