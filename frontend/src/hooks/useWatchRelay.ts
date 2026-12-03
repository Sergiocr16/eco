import { useEffect, useState } from 'react';
import {
  addDoc, collection, deleteDoc, doc, getDocs, onSnapshot, query, runTransaction, updateDoc, where,
  type DocumentReference,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { apiFetch } from '@/lib/api';
import { getDb, getEcoAuth } from '@/lib/firebase';
import { cols } from '@/lib/firestore-model';
import { useWatchFlag, watchBridgeSupported } from '@/lib/watch-prefs';

// Lo que se dicta en el reloj llega como `watch/{uid}/commands/{id}` (status
// 'pending') y esta app lo tipea en la terminal del agente con /bubble/send.
// Opt-in aparte del publicador: abre una vía para escribir en terminales desde
// fuera de la tailnet, así que se acota a texto, a bubbles propias, a agentes
// que esperan y a pedidos recientes.

const MAX_AGE_MS = 60_000;
const MAX_TEXT = 4_000;
const KEEP_MS = 24 * 60 * 60_000;
const SENDABLE = new Set(['waiting_input', 'idle', 'offline']);

type CommandDoc = { bubbleId?: unknown; text?: unknown; createdAt?: unknown; status?: unknown };
type Outcome = { status: 'delivered' | 'failed' | 'expired'; code?: string };

export function useWatchRelay(): void {
  const enabled = useWatchFlag('commands');
  const [uid, setUid] = useState<string | null>(null);

  useEffect(() => {
    if (!watchBridgeSupported()) return;
    return getEcoAuth().onAuthStateChanged((u: User | null) => setUid(u?.uid ?? null));
  }, []);

  useEffect(() => {
    if (!enabled || !uid || !watchBridgeSupported()) return;
    const db = getDb();
    const commands = collection(db, 'watch', uid, 'commands');
    void pruneOld(uid);
    return onSnapshot(
      query(commands, where('status', '==', 'pending')),
      (snap) => {
        snap.docChanges().forEach((ch) => {
          if (ch.type === 'added') void handle(uid, ch.doc.ref);
        });
      },
      (err) => console.warn('[watch] no se pudo escuchar los pedidos del reloj', err),
    );
  }, [enabled, uid]);
}

async function handle(uid: string, ref: DocumentReference): Promise<void> {
  // Con Eco abierto en dos Macs, solo una toma cada pedido.
  let data: CommandDoc | null = null;
  try {
    data = await runTransaction(getDb(), async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.data() as CommandDoc | undefined;
      if (!d || d.status !== 'pending') return null;
      tx.update(ref, { status: 'sending' });
      return d;
    });
  } catch (err) {
    console.warn('[watch] no se pudo tomar el pedido', err);
    return;
  }
  if (!data) return;
  const outcome = await deliver(data);
  try {
    await updateDoc(ref, { status: outcome.status, ...(outcome.code ? { error: outcome.code } : {}), doneAt: Date.now() });
  } catch (err) {
    console.warn('[watch] no se pudo marcar el pedido', err);
  }
  if (outcome.status === 'delivered' && typeof data.bubbleId === 'string') {
    const text = typeof data.text === 'string' ? data.text : '';
    void audit(uid, data.bubbleId, text.length);
  }
}

async function deliver(d: CommandDoc): Promise<Outcome> {
  const bubbleId = typeof d.bubbleId === 'string' ? d.bubbleId : '';
  const text = typeof d.text === 'string' ? d.text.trim() : '';
  const createdAt = typeof d.createdAt === 'number' ? d.createdAt : 0;
  if (!bubbleId || !text || text.length > MAX_TEXT) return { status: 'failed', code: 'invalid' };
  if (Math.abs(Date.now() - createdAt) > MAX_AGE_MS) return { status: 'expired' };
  try {
    const st = await apiFetch(`/bubble/status?bubbleId=${encodeURIComponent(bubbleId)}&git=0&lines=1`);
    if (!st.ok) return { status: 'failed', code: st.status === 404 ? 'not_found' : 'status_failed' };
    const state = ((await st.json()) as { state?: string }).state ?? '';
    // Un Enter en un diálogo de permiso lo confirmaría: solo se tipea a un agente que espera.
    if (!SENDABLE.has(state)) return { status: 'failed', code: state === 'archived' ? 'archived' : 'busy' };
    const r = await apiFetch('/bubble/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bubbleId, text }),
    });
    if (!r.ok) return { status: 'failed', code: 'send_failed' };
    const res = await r.json() as { delivered?: boolean | null };
    return res.delivered === false ? { status: 'failed', code: 'not_delivered' } : { status: 'delivered' };
  } catch (err) {
    console.warn('[watch] no se pudo entregar el dictado', err);
    return { status: 'failed', code: 'send_failed' };
  }
}

async function audit(uid: string, bubbleId: string, chars: number): Promise<void> {
  try {
    await addDoc(cols.auditLog(), {
      ownerId: uid,
      actorName: getEcoAuth().currentUser?.email ?? uid,
      type: 'watch.send',
      ts: Date.now(),
      bubbleId,
      meta: { chars },
    });
  } catch (err) {
    console.warn('[watch] no se pudo registrar el envío en la bitácora', err);
  }
}

async function pruneOld(uid: string): Promise<void> {
  try {
    const old = await getDocs(query(collection(getDb(), 'watch', uid, 'commands'), where('createdAt', '<', Date.now() - KEEP_MS)));
    await Promise.all(old.docs.map((d) => deleteDoc(doc(getDb(), 'watch', uid, 'commands', d.id))));
  } catch (err) {
    console.warn('[watch] no se pudieron limpiar pedidos viejos', err);
  }
}
