// Geometría compartida de las aristas: la usan el render y el bucle de animación.

export function edgeEnds(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number) {
  const dx = x2 - x1, dy = y2 - y1;
  const d = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / d, uy = dy / d;
  return { ax: x1 + ux * (r1 + 2), ay: y1 + uy * (r1 + 2), bx: x2 - ux * (r2 + 2), by: y2 - uy * (r2 + 2), d };
}

/**
 * Arista entre niveles (eco → proyecto → agente): una curva suave que se arquea hacia arriba.
 * `bend` 0 la deja recta: proyecto → agente es recta en 2D y se curva en 3D.
 */
export function hubCurve(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number, bend = 1): string {
  const e = edgeEnds(x1, y1, r1, x2, y2, r2);
  let nx = -(e.by - e.ay) / e.d, ny = (e.bx - e.ax) / e.d;
  if (ny > 0) { nx = -nx; ny = -ny; }
  const k = e.d * 0.12 * bend;
  const qx = (e.ax + e.bx) / 2 + nx * k, qy = (e.ay + e.by) / 2 + ny * k;
  return `M ${e.ax.toFixed(1)} ${e.ay.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${e.bx.toFixed(1)} ${e.by.toFixed(1)}`;
}

/** Curvatura de la arista padre → agente: recta si el padre es un proyecto y la cámara está plana (`tilt` 0). */
export function agentBend(parentR: number, projectR: number, tilt: number): number {
  return parentR === projectR ? Math.max(0, Math.min(1, tilt)) : 1;
}
