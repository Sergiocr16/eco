// Voz del Apple Watch: un servidor de texto a voz compatible con
// `/v1/audio/speech` de OpenAI (p.ej. Piper en una Raspberry de la tailnet). El
// reloj no llega a la tailnet, así que la app de escritorio pide el audio acá y
// se lo pasa por Firestore. URL + clave en ~/.eco/watch-tts.json (chmod 600);
// la clave nunca sale hacia el navegador.

import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type TtsConfig = { url: string; apiKey: string };
export type TtsStatus = { configured: boolean; url: string | null; maskedKey: string | null };
export class TtsError extends Error {
  constructor(public code: string, message: string, public status = 502) { super(message); }
}

const ECO_DIR = join(homedir(), '.eco');
const FILE = join(ECO_DIR, 'watch-tts.json');
const HEALTH_TIMEOUT_MS = 10_000;
// Corre en CPU y atiende de a una: 2000 caracteres tardan ~60 s.
const SPEECH_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 20_000;
export const TTS_MAX_CHARS = 2000;

function readConfig(): TtsConfig | null {
  try {
    if (!existsSync(FILE)) return null;
    const raw = JSON.parse(readFileSync(FILE, 'utf-8')) as Partial<TtsConfig>;
    if (typeof raw.url !== 'string' || typeof raw.apiKey !== 'string' || !raw.url || !raw.apiKey) return null;
    return { url: raw.url, apiKey: raw.apiKey };
  } catch { return null; }
}

function normalizeUrl(input: string): string {
  let u: URL;
  try { u = new URL(input.trim()); } catch { throw new TtsError('tts.bad_url', 'URL inválida', 400); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new TtsError('tts.bad_url', 'La URL tiene que ser http(s)', 400);
  return `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
}

export function ttsStatus(): TtsStatus {
  const c = readConfig();
  if (!c) return { configured: false, url: null, maskedKey: null };
  return { configured: true, url: c.url, maskedKey: c.apiKey.length > 4 ? `…${c.apiKey.slice(-4)}` : '…' };
}

async function checkHealth(url: string, apiKey: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch(`${url}/health`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
  } catch {
    throw new TtsError('tts.unreachable', 'No se pudo conectar con el servidor de voz');
  }
  if (r.status === 401 || r.status === 403) throw new TtsError('tts.bad_key', 'El servidor de voz rechazó la clave', 400);
  if (!r.ok) throw new TtsError('tts.unhealthy', `El servidor de voz respondió ${r.status}`);
}

// Sin clave nueva se conserva la guardada (para cambiar solo la URL).
export async function saveTts(urlInput: string, apiKeyInput?: string): Promise<TtsStatus> {
  const url = normalizeUrl(urlInput);
  const apiKey = apiKeyInput?.trim() || readConfig()?.apiKey;
  if (!apiKey) throw new TtsError('tts.no_key', 'Falta la clave', 400);
  await checkHealth(url, apiKey);
  if (!existsSync(ECO_DIR)) mkdirSync(ECO_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(FILE, JSON.stringify({ url, apiKey }), { mode: 0o600 });
  try { chmodSync(FILE, 0o600); } catch { /* no-op en NTFS */ }
  return ttsStatus();
}

export function clearTts(): void {
  try { if (existsSync(FILE)) unlinkSync(FILE); } catch { /* ya no está */ }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function synthesize(text: string, voice: string, speed: number): Promise<{ audio: Buffer; seconds: number | null }> {
  const c = readConfig();
  if (!c) throw new TtsError('tts.not_configured', 'La voz del reloj no está configurada', 409);
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch(`${c.url}/v1/audio/speech`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'piper', input: text, voice, response_format: 'mp3', speed }),
        signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
      });
    } catch {
      throw new TtsError('tts.unreachable', 'No se pudo conectar con el servidor de voz');
    }
    // 429 = más de 20 por minuto, 503 = cola llena: los dos dicen cuánto esperar.
    if ((r.status === 429 || r.status === 503) && attempt < MAX_RETRIES) {
      const wait = Number(r.headers.get('retry-after'));
      await sleep(Math.min(MAX_RETRY_WAIT_MS, Number.isFinite(wait) && wait > 0 ? wait * 1000 : 2000));
      continue;
    }
    if (r.status === 401 || r.status === 403) throw new TtsError('tts.bad_key', 'El servidor de voz rechazó la clave');
    if (r.status === 422) throw new TtsError('tts.rejected', 'El servidor de voz rechazó el pedido', 400);
    if (!r.ok) throw new TtsError('tts.failed', `El servidor de voz respondió ${r.status}`);
    const seconds = Number(r.headers.get('x-audio-seconds'));
    return { audio: Buffer.from(await r.arrayBuffer()), seconds: Number.isFinite(seconds) ? seconds : null };
  }
}
