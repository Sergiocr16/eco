import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { getDb } from '@/lib/firebase';
import { cleanForSpeech, looksSpanish, splitForSpeech, synthesizeChunk, WATCH_DEFAULT_VOICE, WATCH_TTS_MAX_TEXT } from '@/lib/watch-tts';

// Apenas un agente termina una respuesta, se genera su audio y queda en
// `watch/{uid}/audio/{bubbleId}` (+ `parts/{n}`): al tocar Escuchar el reloj ya
// lo tiene. Un solo audio por agente (la respuesta nueva pisa a la anterior) y se
// borra a las 24 h. Lo llama el publicador con cada resumen.

// Solo respuestas recientes: al activar el reloj no se generan las de todos los agentes.
const FRESH_MS = 30 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;
const PRUNE_EVERY_MS = 30 * 60_000;
// Sin servidor configurado o con la clave mala no tiene sentido reintentar cada 10 s.
const PERMANENT = new Set(['tts.not_configured', 'tts.bad_key', 'tts.rejected', 'too_big']);

type SummaryAgent = { id?: unknown; state?: unknown; reply?: unknown; lastAt?: unknown };

// bubbleId → lastAt del audio ya generado (o en curso).
const ready = new Map<string, string>();
const queue: Array<{ uid: string; id: string; lastAt: string; text: string }> = [];
let running = false;
let lastPrune = 0;

export function prefetchReplies(uid: string, agents: unknown[]): void {
  for (const raw of agents) {
    const a = raw as SummaryAgent;
    if (typeof a.id !== 'string' || typeof a.reply !== 'string' || typeof a.lastAt !== 'string') continue;
    if (a.state === 'working' || ready.get(a.id) === a.lastAt) continue;
    if (Date.now() - Date.parse(a.lastAt) > FRESH_MS) continue;
    ready.set(a.id, a.lastAt);
    const pending = queue.findIndex((q) => q.id === a.id);
    if (pending >= 0) queue.splice(pending, 1);
    queue.push({ uid, id: a.id, lastAt: a.lastAt, text: a.reply });
  }
  if (Date.now() - lastPrune > PRUNE_EVERY_MS) { lastPrune = Date.now(); void pruneOld(uid); }
  void drain();
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const ok = await generate(job.uid, job.id, job.lastAt, job.text);
      if (!ok && ready.get(job.id) === job.lastAt) ready.delete(job.id);
    }
  } finally {
    running = false;
  }
}

async function generate(uid: string, id: string, lastAt: string, reply: string): Promise<boolean> {
  const text = cleanForSpeech(reply).slice(-WATCH_TTS_MAX_TEXT);
  if (!text || !looksSpanish(text)) return true;
  const ref = doc(getDb(), 'watch', uid, 'audio', id);
  try {
    // Si otra Mac (o una corrida anterior) ya lo dejó hecho, no se repite.
    const existing = (await getDoc(ref)).data();
    if (existing?.lastAt === lastAt && existing.voice === WATCH_DEFAULT_VOICE && existing.status === 'done') return true;
    const chunks = splitForSpeech(text);
    for (let i = 0; i < chunks.length; i++) {
      // Llegó otra respuesta del mismo agente: esta ya no sirve.
      if (ready.get(id) !== lastAt) return true;
      const part = await synthesizeChunk(chunks[i]!, WATCH_DEFAULT_VOICE, 'low');
      if ('error' in part) {
        if (i > 0) await updateDoc(ref, { status: 'failed', error: part.error });
        return PERMANENT.has(part.error);
      }
      // El doc se escribe recién con el primer tramo listo: sin servidor no se toca Firestore.
      if (i === 0) await setDoc(ref, { lastAt, voice: WATCH_DEFAULT_VOICE, status: 'working', parts: 0, total: chunks.length, createdAt: Date.now() });
      await setDoc(doc(ref, 'parts', String(i)), { audio: part.audio, ...(part.seconds !== null ? { seconds: part.seconds } : {}) });
      await updateDoc(ref, { parts: i + 1 });
    }
    await updateDoc(ref, { status: 'done' });
    // Tramos sobrantes de la respuesta anterior, si era más larga.
    const parts = await getDocs(collection(ref, 'parts'));
    await Promise.all(parts.docs.filter((p) => Number(p.id) >= chunks.length).map((p) => deleteDoc(p.ref)));
    return true;
  } catch (err) {
    console.warn('[watch] no se pudo pregenerar el audio', err);
    return false;
  }
}

async function pruneOld(uid: string): Promise<void> {
  try {
    const old = await getDocs(query(collection(getDb(), 'watch', uid, 'audio'), where('createdAt', '<', Date.now() - KEEP_MS)));
    for (const d of old.docs) {
      const parts = await getDocs(collection(d.ref, 'parts'));
      await Promise.all(parts.docs.map((p) => deleteDoc(p.ref)));
      await deleteDoc(d.ref);
      ready.delete(d.id);
    }
  } catch (err) {
    console.warn('[watch] no se pudieron limpiar audios viejos', err);
  }
}
