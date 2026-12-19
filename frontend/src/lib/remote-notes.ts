// Pedidos de notas del MCP (client_action `notes_request`). Las notas viven en
// Firestore vía esta UI, así que la respuesta vuelve al backend por /ui/reply.

import { apiFetch } from '@/lib/api';
import { emit } from '@/lib/eco-bus';
import { applyRemoteNotesOp } from '@/components/NotesPanel/types';
import type { ClientAction } from '@/hooks/useEcoSocket';

type NotesRequest = Extract<ClientAction, { kind: 'notes_request' }>;

export function replyNotesRequest(action: NotesRequest): void {
  let body: { requestId: string; ok: boolean; data?: unknown; error?: string };
  try {
    const r = applyRemoteNotesOp(action.id, action.op, action.note);
    if (r.op === 'add') emit('eco:notes_external', { bubbleId: action.id });
    body = { requestId: action.requestId, ok: true, data: r.op === 'list' ? r.notes : r.note };
  } catch (e) {
    body = { requestId: action.requestId, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  void apiFetch('/ui/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch((e) => console.warn('[remote-notes] no se pudo responder', e));
}
