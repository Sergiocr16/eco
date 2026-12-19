// Pedidos con respuesta a la UI del dueño. Parte del estado (las notas) vive
// solo en Firestore, que el backend no lee: el MCP manda un client_action con
// requestId, la UI lo resuelve y contesta en POST /ui/reply. Gana la primera
// respuesta (el dueño puede tener Eco abierto en varios dispositivos).

import { randomBytes } from 'node:crypto';
import type { ClientAction } from './protocol.js';
import { broadcastClientActionToUser } from './ws-server.js';

export type UiReply = { ok: true; data: unknown } | { ok: false; error: string };

type Pending = { uid: string; resolve: (r: UiReply) => void; timer: NodeJS.Timeout };

const pending = new Map<string, Pending>();

export function requestFromUi(uid: string, build: (requestId: string) => ClientAction, timeoutMs: number): Promise<UiReply> {
  const requestId = randomBytes(12).toString('hex');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      resolve({ ok: false, error: 'La UI de Eco no respondió a tiempo' });
    }, timeoutMs);
    pending.set(requestId, { uid, resolve, timer });
    broadcastClientActionToUser(uid, build(requestId));
  });
}

/** false si el pedido no existe, ya se respondió o es de otro usuario. */
export function resolveUiReply(uid: string, requestId: string, reply: UiReply): boolean {
  const p = pending.get(requestId);
  if (!p || p.uid !== uid) return false;
  pending.delete(requestId);
  clearTimeout(p.timer);
  p.resolve(reply);
  return true;
}
