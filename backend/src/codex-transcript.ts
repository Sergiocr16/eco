// Rollouts JSONL de Codex TUI. El caller resuelve la burbuja del usuario.
// Si el formato o la identidad del worktree no coinciden, Eco usa el PTY.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Conversation, ConversationTurn, TranscriptState } from './claude-transcript.js';

const START_MARGIN_MS = 2_000;
const HEADER_BYTES = 64 * 1024;
const TAIL_BYTES = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];
const MAX_FILES = 128;

type Session = { path: string; cwd: string; sessionId: string; startedAt: number; gitBranch: string | null };
type Day = { mtimeMs: number; paths: string[] };
const days = new Map<string, Day>();
// No cachear texto, credenciales ni instrucciones. Revalidar archivos modificados.
const headers = new Map<string, { ctimeMs: number; ino: number; session: Session | null }>();

function owned(uid: number): boolean {
  return !process.getuid || uid === process.getuid();
}

function isWorktree(cwd: string): boolean {
  const name = basename(cwd);
  return /^b_[a-zA-Z0-9_-]+$/.test(name) && cwd === join(homedir(), '.eco', 'worktrees', name);
}

function safeDirectory(path: string): boolean {
  const stat = lstatSync(path);
  return stat.isDirectory() && owned(stat.uid);
}

function withFile<T>(path: string, read: (fd: number, size: number, mtimeMs: number) => T): T | null {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !owned(stat.uid) || stat.nlink !== 1) return null;
    return read(fd, stat.size, stat.mtimeMs);
  } finally {
    closeSync(fd);
  }
}

function chunk(fd: number, start: number, length: number): string {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, start);
  return buf.toString('utf8', 0, n);
}

function header(fd: number, size: number, path: string): Session | null {
  const line = chunk(fd, 0, Math.min(size, HEADER_BYTES)).split('\n', 1)[0];
  const entry = JSON.parse(line);
  const p = entry?.payload;
  if (entry?.type !== 'session_meta' || p?.originator !== 'codex-tui' ||
      !['vscode', 'cli'].includes(p.source) || (p.thread_source != null && p.thread_source !== 'user') ||
      p.agent_nickname || p.agent_role || p.parent_thread_id || p.forked_from_id ||
      typeof p.id !== 'string' || !p.id || typeof p.cwd !== 'string' || !isWorktree(p.cwd)) return null;
  const startedAt = Date.parse(p.timestamp ?? entry.timestamp);
  if (!Number.isFinite(startedAt)) return null;
  return { path, cwd: p.cwd, sessionId: p.id, startedAt, gitBranch: typeof p.git?.branch === 'string' ? p.git.branch : null };
}

// Codex organiza los archivos por fecha local de arranque, no por último uso.
// Se incluyen los días del PTY para sesiones que llevan más de una semana.
function dates(notBefore?: number): Date[] {
  const now = new Date();
  const dates: Date[] = [];
  for (let i = 0; i < 7; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    dates.push(day);
    if (notBefore !== undefined && day.getTime() <= notBefore - START_MARGIN_MS) break;
  }
  if (notBefore !== undefined && notBefore < dates.at(-1)!.getTime()) {
    dates.push(new Date(notBefore), new Date(notBefore - START_MARGIN_MS));
  }
  return dates;
}

function dayPaths(base: string, date: Date): string[] {
  const year = join(base, String(date.getFullYear()));
  const month = join(year, String(date.getMonth() + 1).padStart(2, '0'));
  const dir = join(month, String(date.getDate()).padStart(2, '0'));
  if (!safeDirectory(year) || !safeDirectory(month)) return [];
  const st = lstatSync(dir);
  if (!st.isDirectory() || !owned(st.uid)) return [];
  const cached = days.get(dir);
  if (cached?.mtimeMs === st.mtimeMs) return cached.paths;
  const paths = readdirSync(dir).filter(name => /^rollout-[\w-]+\.jsonl$/.test(name))
    .sort().reverse().slice(0, MAX_FILES).map(name => join(dir, name));
  if (days.size >= 32) days.clear();
  days.set(dir, { mtimeMs: st.mtimeMs, paths });
  return paths;
}

function latest(cwd: string, notBefore?: number): Session | null {
  if (!isWorktree(cwd) || (notBefore !== undefined && !Number.isFinite(notBefore))) return null;
  const eco = join(homedir(), '.eco');
  if (!safeDirectory(eco) || !safeDirectory(join(eco, 'worktrees')) || !safeDirectory(cwd)) return null;
  const home = resolve(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'));
  const base = join(home, 'sessions');
  if (!safeDirectory(home) || !safeDirectory(base)) return null;
  const after = notBefore === undefined ? 0 : notBefore - START_MARGIN_MS;
  let best: Session | null = null;
  let remaining = MAX_FILES;
  for (const day of dates(notBefore)) {
    let paths: string[];
    try { paths = dayPaths(base, day); } catch { continue; }
    for (const path of paths) {
      if (remaining === 0) return best;
      remaining--;
      try {
        const st = lstatSync(path);
        if (!st.isFile() || !owned(st.uid) || st.nlink !== 1 || st.mtimeMs < after) continue;
        let cached = headers.get(path);
        if (cached?.ctimeMs !== st.ctimeMs || cached.ino !== st.ino) {
          const session = withFile(path, (fd, size) => header(fd, size, path));
          cached = { ctimeMs: st.ctimeMs, ino: st.ino, session };
          if (headers.size >= MAX_FILES * 2) headers.clear();
          headers.set(path, cached);
        }
        const session = cached.session;
        if (session?.cwd === cwd && session.startedAt >= after && (!best || session.startedAt > best.startedAt)) best = session;
      } catch { /* Archivo todavía incompleto o eliminado durante el recorrido. */ }
    }
    if (best) break;
  }
  return best;
}

type Snapshot = { state: TranscriptState; turns: ConversationTurn[]; partial: boolean };

function parse(text: string, session: Session, mtimeMs: number, partial: boolean): Snapshot | null {
  const { sessionId, gitBranch, path } = session;
  const state: TranscriptState = {
    path, sessionId, gitBranch, mtimeMs, turnState: 'unknown', lastAssistantText: null, lastAssistantAt: null,
    lastUserAt: null, pendingToolNames: [], contextTokens: null, model: null,
  };
  const turns: ConversationTurn[] = [];
  let current: ConversationTurn | undefined;
  let turnId: string | undefined;

  for (const line of text.split('\n')) {
    if (!line) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const p = entry?.payload;
    if (!p || (p.thread_id && p.thread_id !== sessionId)) continue;
    const at = typeof entry.timestamp === 'string' && Number.isFinite(Date.parse(entry.timestamp)) ? entry.timestamp : null;
    if (entry.type === 'turn_context') {
      if (p.cwd && p.cwd !== session.cwd) return null;
      if (typeof p.model === 'string') state.model = p.model;
      continue;
    }

    const event = entry.type === 'event_msg';
    if (event && p.type === 'task_started') {
      current = undefined;
      turnId = p.turn_id;
      state.turnState = 'in_progress';
      continue;
    }
    if (turnId && p.turn_id && p.turn_id !== turnId) continue;
    if (event && p.type === 'token_count') {
      const tokens = p.info?.last_token_usage?.input_tokens;
      if (Number.isSafeInteger(tokens) && tokens > 0) state.contextTokens = tokens;
      continue;
    }
    // Los response_item role=user incluyen AGENTS.md y el entorno. El único
    // texto escrito por la persona viene del item UserMessage completado.
    if (event && p.type === 'item_completed' && p.item?.type === 'UserMessage') {
      const userText = textBlocks(p.item.content, 'text');
      if (!userText) continue;
      current = { userText, userAt: at, assistantTexts: [], tools: [], endedAt: null };
      turns.push(current);
      state.lastUserAt = at;
      state.turnState = 'user_prompted';
      continue;
    }

    const final = entry.type === 'response_item' && p.type === 'message' && p.role === 'assistant' && p.phase === 'final_answer';
    const complete = event && (p.type === 'task_complete' || p.type === 'turn_aborted');
    if (!final && !complete) continue;
    // task_complete suele repetir el final_answer. Es una sola respuesta.
    const answer = final ? textBlocks(p.content, 'output_text')
      : p.type === 'task_complete' && typeof p.last_agent_message === 'string' ? p.last_agent_message.trim() : '';
    if (answer) {
      if (!current) {
        current = { userText: '', userAt: null, assistantTexts: [], tools: [], endedAt: null };
        turns.push(current);
      }
      current.assistantTexts = [answer];
      state.lastAssistantText = answer.slice(-2000);
      state.lastAssistantAt = at;
    }
    if (current) current.endedAt = at;
    state.turnState = 'end_turn';
  }
  return { state, turns, partial };
}

function textBlocks(content: unknown, type: string): string {
  if (!Array.isArray(content)) return '';
  return content.filter(b => b?.type === type && typeof b.text === 'string').map(b => b.text).join('\n').trim();
}

function read(cwd: string, lastTurns: number, notBefore?: number): Snapshot | null {
  try {
    const found = latest(cwd, notBefore);
    if (!found) return null;
    return withFile(found.path, (fd, size, mtimeMs) => {
      // Verificar el archivo abierto, incluso en un acierto de caché.
      const meta = header(fd, size, found.path);
      if (meta?.cwd !== cwd || meta.sessionId !== found.sessionId || meta.startedAt !== found.startedAt) return null;
      let result: Snapshot | null = null;
      for (const bytes of TAIL_BYTES) {
        const start = Math.max(0, size - bytes);
        let tail = chunk(fd, start, size - start);
        if (start) {
          const newline = tail.indexOf('\n');
          tail = newline < 0 ? '' : tail.slice(newline + 1);
        }
        result = parse(tail, meta, mtimeMs, start > 0);
        if (!result || !start || result.turns.filter(t => t.userAt).length >= lastTurns) break;
      }
      return result;
    });
  } catch {
    return null;
  }
}

export function getCodexTranscriptState(cwd: string, notBefore?: number): TranscriptState | null {
  return read(cwd, 1, notBefore)?.state ?? null;
}

export function readCodexConversation(
  cwd: string,
  opts: { lastTurns: number; maxChars: number; notBefore?: number },
): Conversation | null {
  const { lastTurns, maxChars, notBefore } = opts;
  if (!Number.isSafeInteger(lastTurns) || lastTurns < 1 || !Number.isSafeInteger(maxChars) || maxChars < 1) return null;
  const result = read(cwd, lastTurns, notBefore);
  if (!result) return null;
  const { state, turns, partial } = result;
  const kept = turns.slice(-lastTurns);
  let truncated = partial || turns.length > kept.length;
  const length = (t: ConversationTurn) => t.userText.length + (t.assistantTexts[0]?.length ?? 0);
  let chars = kept.reduce((sum, t) => sum + length(t), 0);
  while (kept.length > 1 && chars > maxChars) {
    chars -= length(kept.shift()!);
    truncated = true;
  }
  if (kept.length && chars > maxChars) {
    const t = kept[0];
    t.userText = t.userText.slice(0, maxChars);
    const budget = maxChars - t.userText.length;
    t.assistantTexts = budget && t.assistantTexts.length ? [t.assistantTexts[0].slice(-budget)] : [];
    truncated = true;
  }
  return { sessionId: state.sessionId, path: state.path, turns: kept, truncated };
}

// Retomar únicamente una sesión interactiva terminada del worktree propio.
// El id se interpola en un comando de shell, por eso debe ser un UUID estricto.
export function resumableCodexId(bubbleId: string, cwd: string): string | null {
  if (!isWorktree(cwd) || basename(cwd) !== bubbleId) return null;
  const state = getCodexTranscriptState(cwd);
  if (state?.turnState !== 'end_turn' || !state.lastUserAt || !state.lastAssistantAt) return null;
  const id = state.sessionId;
  return id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}
