import { useEffect, useState } from 'react';
import {
  collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, query, runTransaction, setDoc, updateDoc, where,
  type DocumentReference,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { apiFetch } from '@/lib/api';
import { getDb, getEcoAuth } from '@/lib/firebase';
import { useWatchFlag, watchBridgeSupported } from '@/lib/watch-prefs';

// El reloj pide leer un texto con la voz del servidor creando
// `watch/{uid}/speech/{id}` ('pending'). Esta app genera el audio con /watch/tts
// (servidor de la tailnet, `backend/src/watch-tts.ts`) por tramos y deja cada
// uno en `parts/{n}`: el reloj empieza a sonar con el primero mientras se
// generan los demás. Va con el interruptor de publicar, no con el de dictado,
// porque no escribe en ninguna terminal.

export const WATCH_DEFAULT_VOICE = 'es_MX-claude-high';
const MAX_AGE_MS = 2 * 60_000;
const KEEP_MS = 10 * 60_000;
const MAX_TEXT = 2000;
// El primer tramo corto para que el reloj empiece a hablar rápido (~1,5 s por frase
// corta en el servidor); los siguientes más largos, que se generan mientras suena.
const FIRST_CHUNK = 140;
const CHUNK = 260;
// Un doc de Firestore no pasa de 1 MiB.
const MAX_PART_B64 = 900_000;
const VOICE_RE = /^[A-Za-z0-9_-]{1,64}$/;

type SpeechDoc = { text?: unknown; voice?: unknown; speed?: unknown; createdAt?: unknown; status?: unknown };

export function useWatchSpeech(): void {
  const enabled = useWatchFlag('publish');
  const [uid, setUid] = useState<string | null>(null);

  useEffect(() => {
    if (!watchBridgeSupported()) return;
    return getEcoAuth().onAuthStateChanged((u: User | null) => setUid(u?.uid ?? null));
  }, []);

  useEffect(() => {
    if (!enabled || !uid || !watchBridgeSupported()) return;
    // El servidor genera de a uno: los pedidos van en fila.
    let chain: Promise<void> = Promise.resolve();
    void pruneOld(uid);
    return onSnapshot(
      query(collection(getDb(), 'watch', uid, 'speech'), where('status', '==', 'pending')),
      (snap) => {
        snap.docChanges().forEach((ch) => {
          if (ch.type !== 'added') return;
          const ref = ch.doc.ref;
          chain = chain.then(() => handle(ref)).then(() => pruneOld(uid));
        });
      },
      (err) => console.warn('[watch] no se pudo escuchar los pedidos de voz', err),
    );
  }, [enabled, uid]);
}

async function handle(ref: DocumentReference): Promise<void> {
  // Con Eco abierto en dos Macs, solo una toma cada pedido.
  let data: SpeechDoc | null = null;
  try {
    data = await runTransaction(getDb(), async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.data() as SpeechDoc | undefined;
      if (!d || d.status !== 'pending') return null;
      tx.update(ref, { status: 'working', parts: 0 });
      return d;
    });
  } catch (err) {
    console.warn('[watch] no se pudo tomar el pedido de voz', err);
    return;
  }
  if (!data) return;
  const error = await generate(ref, data);
  try {
    await updateDoc(ref, error ? { status: 'failed', error, doneAt: Date.now() } : { status: 'done', doneAt: Date.now() });
  } catch (err) {
    console.warn('[watch] no se pudo cerrar el pedido de voz', err);
  }
}

// Devuelve un código de error, o null si se generó todo (o el reloj lo canceló).
async function generate(ref: DocumentReference, d: SpeechDoc): Promise<string | null> {
  const text = typeof d.text === 'string' ? d.text.trim() : '';
  const voice = typeof d.voice === 'string' && VOICE_RE.test(d.voice) ? d.voice : WATCH_DEFAULT_VOICE;
  const speed = typeof d.speed === 'number' && d.speed >= 0.5 && d.speed <= 2 ? d.speed : 1;
  const createdAt = typeof d.createdAt === 'number' ? d.createdAt : 0;
  if (!text || text.length > MAX_TEXT) return 'invalid';
  if (Math.abs(Date.now() - createdAt) > MAX_AGE_MS) return 'expired';

  const chunks = splitForSpeech(text);
  for (let i = 0; i < chunks.length; i++) {
    // El reloj marca 'cancelled' si dejás de escuchar: no se gasta el servidor en el resto.
    if (i > 0 && (await getDoc(ref)).data()?.status === 'cancelled') return null;
    let audio: string;
    let seconds: number | null;
    try {
      const r = await apiFetch('/watch/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chunks[i], voice, speed }),
      });
      const res = await r.json().catch(() => null) as { audio?: string; seconds?: number | null; error?: string } | null;
      if (!r.ok || !res?.audio) return typeof res?.error === 'string' ? res.error : `http_${r.status}`;
      audio = res.audio;
      seconds = typeof res.seconds === 'number' ? res.seconds : null;
    } catch (err) {
      console.warn('[watch] no se pudo generar la voz', err);
      return 'tts_failed';
    }
    if (audio.length > MAX_PART_B64) return 'too_big';
    try {
      await setDoc(doc(ref, 'parts', String(i)), { audio, ...(seconds !== null ? { seconds } : {}) });
      await updateDoc(ref, { parts: i + 1, total: chunks.length });
    } catch (err) {
      console.warn('[watch] no se pudo guardar el audio', err);
      return 'write_failed';
    }
  }
  return null;
}

// Tramos por frases, sin cortar palabras. El servidor acepta hasta 2000 caracteres
// pero tarda ~60 s en esos; en frases el primero suena en un par de segundos.
export function splitForSpeech(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?…:;])\s+/)
    .flatMap((s) => splitLong(s.trim(), CHUNK))
    .filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    const limit = out.length === 0 ? FIRST_CHUNK : CHUNK;
    if (cur && cur.length + 1 + s.length > limit) { out.push(cur); cur = s; } else { cur = cur ? `${cur} ${s}` : s; }
  }
  if (cur) out.push(cur);
  return out;
}

function splitLong(s: string, max: number): string[] {
  if (s.length <= max) return [s];
  const parts: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf(' '));
    const at = cut > max / 3 ? cut + 1 : max;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function pruneOld(uid: string): Promise<void> {
  try {
    const db = getDb();
    const old = await getDocs(query(collection(db, 'watch', uid, 'speech'), where('createdAt', '<', Date.now() - KEEP_MS)));
    for (const d of old.docs) {
      const parts = await getDocs(collection(d.ref, 'parts'));
      await Promise.all(parts.docs.map((p) => deleteDoc(p.ref)));
      await deleteDoc(d.ref);
    }
  } catch (err) {
    console.warn('[watch] no se pudieron limpiar pedidos de voz viejos', err);
  }
}
