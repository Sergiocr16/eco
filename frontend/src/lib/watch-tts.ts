import { apiFetch } from '@/lib/api';

// Generación de voz para el reloj (`POST /watch/tts`, un tramo por llamada). La
// comparten la lectura a pedido (`hooks/useWatchSpeech.ts`) y la pregeneración de
// respuestas (`lib/watch-audio-prefetch.ts`). Piper genera de a uno, así que cada
// tramo pasa por una fila donde lo que pide el reloj va antes que lo pregenerado.

export const WATCH_DEFAULT_VOICE = 'es_MX-claude-high';
// Tope de un mensaje entero; cada llamada a `/watch/tts` lleva un tramo de <= CHUNK.
export const WATCH_TTS_MAX_TEXT = 20_000;
// Generar es casi instantáneo (Piper en la Mac: ~0,2 s por 200 caracteres); lo que
// cuesta es bajar cada tramo al reloj, que pasa por el iPhone. El primero (~10 s de
// audio) arranca a sonar enseguida y cada uno de los demás (~33 s, ~190 KB en base64)
// tiene que bajar antes de que termine el que suena, o queda un silencio.
const FIRST_CHUNK = 150;
const CHUNK = 500;
// Un doc de Firestore no pasa de 1 MiB.
export const MAX_PART_B64 = 900_000;

type Priority = 'high' | 'low';
let busy = false;
const waiting: Record<Priority, Array<() => void>> = { high: [], low: [] };

function acquire(priority: Priority): Promise<void> {
  return new Promise((resolve) => {
    const grant = () => { busy = true; resolve(); };
    if (!busy) grant(); else waiting[priority].push(grant);
  });
}

function release(): void {
  busy = false;
  (waiting.high.shift() ?? waiting.low.shift())?.();
}

// `mime`: audio/mp4 (AAC).
export type TtsPart = { audio: string; seconds: number | null; mime: string };

// Un tramo; devuelve el audio o un código de error.
export async function synthesizeChunk(text: string, voice: string, priority: Priority): Promise<TtsPart | { error: string }> {
  await acquire(priority);
  try {
    const r = await apiFetch('/watch/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, speed: 1 }),
    });
    const res = await r.json().catch(() => null) as { audio?: string; seconds?: number | null; mime?: string; error?: string } | null;
    if (!r.ok || !res?.audio) return { error: typeof res?.error === 'string' ? res.error : `http_${r.status}` };
    if (res.audio.length > MAX_PART_B64) return { error: 'too_big' };
    return { audio: res.audio, seconds: typeof res.seconds === 'number' ? res.seconds : null, mime: res.mime ?? 'audio/mpeg' };
  } catch (err) {
    console.warn('[watch] no se pudo generar la voz', err);
    return { error: 'tts_failed' };
  } finally {
    release();
  }
}

// Tramos por frases, sin cortar palabras.
export function splitForSpeech(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?…:;])\s+/)
    .flatMap((s) => splitLong(s.trim(), CHUNK))
    .filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (let s of sentences) {
    if (out.length === 0 && !cur && s.length > FIRST_CHUNK) {
      const [head, ...tail] = splitLong(s, FIRST_CHUNK);
      out.push(head!);
      s = tail.join(' ');
    }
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

// Mismo limpiado que `SpeechText.clean` del reloj: leído tal cual, la voz deletrea
// asteriscos, rutas y bloques de código enteros.
export function cleanForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' Bloque de código. ')
    .replace(/```[\s\S]*$/g, ' Bloque de código. ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'enlace')
    .replace(/^\s*\|?[-:\s|]+\|[-:\s|]*$/gm, '')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\|/g, ', ')
    .replace(/[*_`~>]+/g, '')
    .replace(/\n{2,}/g, '.\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

// Las voces de Piper instaladas son en español: una respuesta en inglés la lee el reloj.
export function looksSpanish(text: string): boolean {
  const t = ` ${text.toLowerCase()} `;
  const count = (words: string[]) => words.reduce((n, w) => n + (t.split(` ${w} `).length - 1), 0);
  const es = count(['el', 'la', 'los', 'las', 'que', 'de', 'para', 'con', 'una', 'está', 'quedó', 'por']) + (/[ñ¿¡áéíóú]/.test(t) ? 3 : 0);
  const en = count(['the', 'and', 'is', 'to', 'of', 'you', 'with', 'for', 'this', 'that', 'was']);
  return es >= en;
}
