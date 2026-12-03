import { useSyncExternalStore } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { getDb, getEcoAuth } from '@/lib/firebase';
import { cleanForSpeech, looksSpanish, splitForSpeech, synthesizeChunk, WATCH_DEFAULT_VOICE, WATCH_TTS_MAX_TEXT } from '@/lib/watch-tts';

// Lee en voz alta la última respuesta de un agente desde el escritorio. Usa el
// audio que la Mac ya pregeneró para el reloj (`watch/{uid}/audio/{bubbleId}`); si
// no está, lo genera tramo por tramo y empieza a sonar con el primero. En inglés, o
// sin Piper instalado, lee la voz del sistema. Uno solo a la vez en toda la app.
//
// iOS solo deja sonar audio si `play()` ocurre dentro del toque, y el audio llega
// después de un `await`. Por eso hay UN elemento de audio que se habilita en el
// toque (`prime`, con un WAV vacío) y se reutiliza para cada tramo.

export type PlayerPhase = 'idle' | 'loading' | 'playing';
type PlayerState = { bubbleId: string | null; phase: PlayerPhase };

let state: PlayerState = { bubbleId: null, phase: 'idle' };
const listeners = new Set<() => void>();
let run = 0;
// Hay un tramo sonando en `el`.
let audio: HTMLAudioElement | null = null;
let el: HTMLAudioElement | null = null;
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
type Clip = { audio: string; mime: string };
let queue: Clip[] = [];
let producing = false;

function set(next: PlayerState): void {
  state = next;
  listeners.forEach((l) => l());
}

export function useReplyPlayer(bubbleId: string): PlayerPhase {
  const s = useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => state,
  );
  return s.bubbleId === bubbleId ? s.phase : 'idle';
}

export function stopReply(): void {
  run++;
  queue = [];
  producing = false;
  if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); audio = null; }
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  set({ bubbleId: null, phase: 'idle' });
}

// Sincrónica a propósito: tiene que correr entera dentro del toque (ver arriba).
export function playReply(bubbleId: string, raw: string, lastAt: string | null): void {
  stopReply();
  prime();
  void start(bubbleId, raw, lastAt, run);
}

function prime(): void {
  if (!el) el = new Audio();
  el.src = SILENT;
  el.play().catch(() => { /* sin gesto válido: se intenta igual al llegar el audio */ });
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.speak(new SpeechSynthesisUtterance(''));
}

async function start(bubbleId: string, raw: string, lastAt: string | null, my: number): Promise<void> {
  const text = cleanForSpeech(raw).slice(0, WATCH_TTS_MAX_TEXT);
  if (!text) return;
  set({ bubbleId, phase: 'loading' });
  if (!looksSpanish(text)) { speakLocal(bubbleId, text, 'en-US', my); return; }

  const cached = await cachedParts(bubbleId, lastAt);
  if (my !== run) return;
  if (cached) {
    queue = cached;
    next(bubbleId, my);
    return;
  }

  producing = true;
  const chunks = splitForSpeech(text);
  for (let i = 0; i < chunks.length; i++) {
    const part = await synthesizeChunk(chunks[i]!, WATCH_DEFAULT_VOICE, 'high');
    if (my !== run) return;
    if ('error' in part) {
      producing = false;
      // Sin Piper (o falló) desde el primer tramo: la voz del sistema.
      if (i === 0) speakLocal(bubbleId, text, 'es-ES', my);
      else if (!audio && queue.length === 0) set({ bubbleId: null, phase: 'idle' });
      return;
    }
    queue.push({ audio: part.audio, mime: part.mime });
    if (!audio) next(bubbleId, my);
  }
  producing = false;
  if (!audio && queue.length === 0) set({ bubbleId: null, phase: 'idle' });
}

async function cachedParts(bubbleId: string, lastAt: string | null): Promise<Clip[] | null> {
  const uid = getEcoAuth().currentUser?.uid;
  if (!uid || !lastAt) return null;
  try {
    const ref = doc(getDb(), 'watch', uid, 'audio', bubbleId);
    const d = (await getDoc(ref)).data();
    if (!d || d.lastAt !== lastAt || d.voice !== WATCH_DEFAULT_VOICE || d.status !== 'done') return null;
    const n = typeof d.parts === 'number' ? d.parts : 0;
    const parts = await Promise.all(Array.from({ length: n }, (_, i) => getDoc(doc(ref, 'parts', String(i)))));
    const audios = parts
      .map((p) => p.data())
      .filter((d): d is { audio: string; mime?: unknown } => typeof d?.audio === 'string')
      .map((d) => ({ audio: d.audio, mime: typeof d.mime === 'string' ? d.mime : 'audio/mpeg' }));
    return audios.length === n && n > 0 ? audios : null;
  } catch (err) {
    console.warn('[voz] no se pudo leer el audio pregenerado', err);
    return null;
  }
}

function next(bubbleId: string, my: number): void {
  if (my !== run) return;
  const clip = queue.shift();
  if (!clip) {
    audio = null;
    // Si todavía se están generando tramos, el siguiente llama a next() al llegar.
    if (!producing) set({ bubbleId: null, phase: 'idle' });
    return;
  }
  const a = el ?? (el = new Audio());
  a.src = `data:${clip.mime};base64,${clip.audio}`;
  audio = a;
  a.onended = () => next(bubbleId, my);
  a.onerror = () => next(bubbleId, my);
  a.play().then(
    () => { if (my === run) set({ bubbleId, phase: 'playing' }); },
    (err) => { console.warn('[voz] no se pudo reproducir', err); next(bubbleId, my); },
  );
}

function speakLocal(bubbleId: string, text: string, lang: string, my: number): void {
  if (typeof speechSynthesis === 'undefined') { set({ bubbleId: null, phase: 'idle' }); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.onstart = () => { if (my === run) set({ bubbleId, phase: 'playing' }); };
  u.onend = () => { if (my === run) set({ bubbleId: null, phase: 'idle' }); };
  u.onerror = u.onend;
  speechSynthesis.speak(u);
}
