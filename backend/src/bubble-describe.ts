// Descripción corta de qué trata una bubble, para la tarjeta del grafo. La escribe `claude -p`
// leyendo el transcript del agente (lo que se le pidió y lo último que hizo). Se guarda por
// bubble y se regenera recién cuando la anterior tiene más de STALE_MS.

import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readConversation, type ConversationTurn } from './claude-transcript.js';
import { config } from './config.js';
import { buildSafeEnv } from './security.js';

const TIMEOUT_MS = 60_000;
const STALE_MS = 30 * 60_000;
const MAX_DESCRIPTION = 170;
// Sube al cambiar el pedido: las descripciones guardadas con otra versión se regeneran.
const PROMPT_VERSION = 2;
const FIRST_TURNS = 2;
const LAST_TURNS = 3;
const TEXT_PER_TURN = 1500;
const STORE_PATH = join(homedir(), '.eco', 'bubble-descriptions.json');
const MAX_STORED = 2000;

export type DescribeLang = 'es' | 'en';
type Stored = { text: string; lang: DescribeLang; at: number; v?: number };
export type DescribeResult =
  | { ok: true; text: string; at: number; cached: boolean }
  | { ok: false; code: 'describe.no_context' | 'describe.failed'; message: string };

let store: Record<string, Stored> | null = null;
const inFlight = new Map<string, Promise<DescribeResult>>();

function loadStore(): Record<string, Stored> {
  if (store) return store;
  try {
    store = existsSync(STORE_PATH) ? (JSON.parse(readFileSync(STORE_PATH, 'utf-8')) as Record<string, Stored>) : {};
  } catch (err) {
    console.warn('[describe] no se pudo leer el cache de descripciones', err);
    store = {};
  }
  return store;
}

function saveStore() {
  const s = loadStore();
  const keys = Object.keys(s);
  if (keys.length > MAX_STORED) {
    keys.sort((a, b) => s[a]!.at - s[b]!.at).slice(0, keys.length - MAX_STORED).forEach((k) => delete s[k]);
  }
  try {
    mkdirSync(join(homedir(), '.eco'), { recursive: true });
    writeFileSync(STORE_PATH, JSON.stringify(s), 'utf-8');
    try { chmodSync(STORE_PATH, 0o600); } catch { /* NTFS: sin permisos POSIX */ }
  } catch (err) {
    console.warn('[describe] no se pudo guardar el cache de descripciones', err);
  }
}

/** Lo último guardado, sin generar nada (para pintar al instante). */
export function cachedDescription(bubbleId: string, lang: DescribeLang): { text: string; at: number } | null {
  const hit = loadStore()[bubbleId];
  return hit && hit.lang === lang && hit.v === PROMPT_VERSION ? { text: hit.text, at: hit.at } : null;
}

function turnText(t: ConversationTurn, who: 'user' | 'agent'): string {
  const text = who === 'user' ? t.userText : t.assistantTexts.join('\n');
  return text.trim().slice(0, TEXT_PER_TURN);
}

function buildPrompt(title: string, first: ConversationTurn[], last: ConversationTurn[], lang: DescribeLang): string {
  const block = (turns: ConversationTurn[]) => turns
    .map((t) => [`[usuario] ${turnText(t, 'user')}`, t.assistantTexts.length ? `[agente] ${turnText(t, 'agent')}` : '']
      .filter(Boolean).join('\n'))
    .join('\n\n');
  const language = lang === 'es' ? 'español' : 'inglés';
  return [
    `Este es un agente de programación llamado "${title}".`,
    '',
    '=== cómo empezó la conversación ===',
    block(first),
    '=== lo más reciente ===',
    block(last),
    '=== fin ===',
    '',
    `Escribí en ${language} un resumen de qué se trata este trabajo en UNA sola frase corta y completa, de máximo ${MAX_DESCRIPTION} caracteres:`,
    'qué se busca lograr y, si se nota, en qué punto va. Resumí, no enumeres detalles; la frase tiene que cerrar bien, nunca quedar cortada.',
    'Reglas: solo la descripción, sin preámbulo, sin comillas, sin markdown, sin nombrar al usuario. No inventes nada que no esté arriba.',
  ].join('\n');
}

function runClaude(prompt: string, cwd: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    // Asíncrono a propósito: un spawnSync de hasta un minuto congelaría PTYs y WebSockets.
    const child = spawn(config.claudeCliPath, ['-p', prompt], {
      cwd,
      env: buildSafeEnv(config.anthropicApiKey ? { ANTHROPIC_API_KEY: config.anthropicApiKey } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill(); }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf-8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf-8'); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ ok: false, error: (err || out).trim().slice(0, 400) || `claude -p salió con ${code}` });
      const text = out.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim();
      resolve(text ? { ok: true, text } : { ok: false, error: 'Respuesta vacía' });
    });
  });
}

export function describeBubble(args: {
  bubbleId: string; title: string; cwd: string; lang: DescribeLang; notBefore?: number; force?: boolean;
}): Promise<DescribeResult> {
  const key = `${args.bubbleId}:${args.lang}`;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const conversation = readConversation(args.cwd, { lastTurns: 400, includeTools: false, maxChars: 400_000, notBefore: args.notBefore });
  const turns = conversation?.turns.filter((t) => t.userText.trim() || t.assistantTexts.length) ?? [];
  if (!conversation || turns.length === 0) {
    return Promise.resolve({ ok: false, code: 'describe.no_context', message: 'Todavía no hay conversación para describir' });
  }
  const hit = loadStore()[args.bubbleId];
  if (!args.force && hit && hit.lang === args.lang && hit.v === PROMPT_VERSION && Date.now() - hit.at < STALE_MS) {
    return Promise.resolve({ ok: true, text: hit.text, at: hit.at, cached: true });
  }

  const first = turns.slice(0, FIRST_TURNS);
  const last = turns.length > FIRST_TURNS ? turns.slice(Math.max(FIRST_TURNS, turns.length - LAST_TURNS)) : [];
  const job = runClaude(buildPrompt(args.title, first, last, args.lang), args.cwd).then((r): DescribeResult => {
    if (!r.ok) {
      console.warn(`[describe] ${args.bubbleId}: ${r.error}`);
      return { ok: false, code: 'describe.failed', message: 'No se pudo generar la descripción' };
    }
    const at = Date.now();
    loadStore()[args.bubbleId] = { text: r.text, lang: args.lang, at, v: PROMPT_VERSION };
    saveStore();
    return { ok: true, text: r.text, at, cached: false };
  }).finally(() => { inFlight.delete(key); });
  inFlight.set(key, job);
  return job;
}
