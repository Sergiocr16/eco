import { WebSocketServer, type WebSocket } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import { spawn as ptySpawn, type IPty } from 'node-pty';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { config, isAllowedWorkspace, hostAllowed } from './config.js';
import { buildSafeEnv } from './security.js';
import { broadcastServerMessage, registerSnapshotProvider, startHeartbeat, trackAlive, logUpgradeRejected } from './ws-server.js';
import { ensureWorktree, getWorktree } from './worktree-manager.js';
import { githubEnvOverrides } from './github-runtime.js';
import { verifyFirebaseIdToken } from './firebase-auth.js';
import { setMachineUser } from './machine-user.js';
import { openaiEnvOverrides } from './codex-auth.js';
import { defaultShell } from './platform.js';
import { resumableCodexId } from './codex-transcript.js';
import { getClaudeTranscriptState } from './claude-transcript.js';
import { stripAnsi } from './strip-ansi.js';
import { CODEX_LAUNCH, CodexPrompt, type CodexState } from './codex-prompt.js';

// uid resuelto en verifyClient (verificación async del ID token de Firebase).
type ReqWithUid = IncomingMessage & { ecoUid?: string };

// Qué CLI de agente auto-arranca el PTY. 'none' = shell pelado (terminales
// extra del user). El gate global sigue siendo ECO_PTY_AUTOCLAUDE=0.
export type AgentCli = 'claude' | 'codex' | 'none';

const LAUNCH_COMMAND: Record<AgentCli, string | null> = {
  claude: 'claude',
  codex: CODEX_LAUNCH,
  none: null,
};

function sanitizeAgent(raw: string | null, legacyNoClaude: boolean): AgentCli {
  if (legacyNoClaude) return 'none';
  if (raw === 'claude' || raw === 'codex' || raw === 'none') return raw;
  return 'claude';
}

// Env del spawn. La OPENAI_API_KEY solo viaja al PTY que corre `codex` — no a
// shells planos, ni al PTY de Claude (que es OAuth-only), ni a los dev servers.
function ptyEnv(agent: AgentCli, ownerId?: string): Record<string, string> {
  return buildSafeEnv({
    TERM: 'xterm-256color',
    ...githubEnvOverrides(ownerId),
    ...(agent === 'codex' ? openaiEnvOverrides() : {}),
  }) as Record<string, string>;
}

// Al reabrir una burbuja (tras reiniciar Eco o cerrar la terminal) Claude retoma la última
// conversación de su worktree en vez de arrancar vacío. Solo en el worktree propio: un cwd
// compartido (workspace sin git) podría retomar la conversación de otra burbuja. Se exige que
// el transcript tenga un turno real: `--continue` sin nada que retomar sale con error.
function shouldResumeClaude(session: PtySession): boolean {
  if (session.agent !== 'claude' || !session.bubbleId) return false;
  if (resolve(session.cwd) !== resolve(homedir(), '.eco', 'worktrees', session.bubbleId)) return false;
  try {
    const st = getClaudeTranscriptState(session.cwd);
    return !!st && (!!st.lastUserAt || !!st.lastAssistantAt);
  } catch { return false; }
}

// Escribe el comando de arranque tras un delay corto: sin él, zsh todavía está
// imprimiendo su prompt inicial y se come la entrada.
function scheduleAgentLaunch(session: PtySession): void {
  if (process.env.ECO_PTY_AUTOCLAUDE === '0') return;
  const base = LAUNCH_COMMAND[session.agent];
  if (!base) return;
  // `--continue` sale con error si el CLI no encuentra qué retomar (el transcript existe pero
  // no es retomable): el `||` arranca entonces una sesión nueva. PowerShell 5 no tiene `||`.
  const canChain = !/powershell|pwsh/i.test(defaultShell());
  const id = session.agent === 'codex' ? resumableCodexId(session.bubbleId, session.cwd) : null;
  session.codexResumed = !!id;
  const command = id ? `${base} resume ${id}` + (canChain ? ` || ${base}` : '')
    : canChain && shouldResumeClaude(session) ? `${base} --continue || ${base}` : base;
  setTimeout(() => {
    if (session.exited) return;
    try { session.pty.write(`${command}\r`); } catch { /* noop */ }
    session.launchedAt = Date.now();
  }, 350);
}

type PtyInput =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'ping' };

const RING_BUFFER_MAX = 128 * 1024; // 128KB de output replayable al reconectar

type PtySession = {
  pty: IPty;
  bubbleId: string;
  // Identificador del terminal dentro de la burbuja. "main" = el terminal
  // por defecto donde auto-arranca Claude CLI; "codex" = el CLI de OpenAI.
  // Cualquier otro id = terminales extra abiertos por el user (shells planos).
  ptyId: string;
  // Qué CLI se auto-arrancó en este PTY (o 'none' para un shell pelado).
  agent: AgentCli;
  // Dueño de la bubble (userId). Determina la identidad de git inyectada al
  // PTY y a quién se le emiten los pty_status (filtrado por usuario en F2).
  ownerId?: string;
  cwd: string;
  buffer: string;
  exited: boolean;
  // Set de WS clients atachados — multicast. Antes había un solo `activeWs`
  // que expulsaba al anterior al conectar uno nuevo, lo que rompía el flujo
  // de "skill click" cuando RealTerminal ya tenía su WS abierta: writeToBubblePty
  // abría otra y la primera se cerraba sin recibir más output. Ahora ambas
  // reciben el stream a la vez.
  clients: Set<WebSocket>;
  // Legacy/compat — el último WS en conectarse. Algunos lugares todavía
  // lo consultan; lo conservamos pero ya no es exclusivo.
  activeWs: WebSocket | null;
  // Listeners de node-pty, registrados una sola vez por sesión.
  unsubData?: { dispose: () => void };
  unsubExit?: { dispose: () => void };
  // Detección de "Claude está trabajando vs idle" — basada en inactividad
  // del output del PTY. Cuando hay output reciente → busy. Cuando pasa
  // BUSY_IDLE_MS sin output → idle, broadcast event para notificar al user.
  lastOutputAt: number;
  busy: boolean;
  startedAt: number;
  // Cuándo se escribió el comando del CLI (`claude`/`codex`) y si hubo output
  // desde entonces — base de la detección de "CLI listo" tras un cold start.
  launchedAt: number | null;
  outputSinceLaunch: boolean;
  codexPrompt?: CodexPrompt;
  codexResumed?: boolean;
};

// Key compuesto: `${bubbleId}:${ptyId}` — permite varios terminales por burbuja
// (uno "main" con Claude + N extras sin Claude). Para reattach, el WS pasa el
// `pty` query param; por compat, default = "main".
const sessions = new Map<string, PtySession>();
const sessionKey = (bubbleId: string, ptyId: string) => `${bubbleId}:${ptyId}`;

function hasRunningPtyForBubble(bubbleId: string): boolean {
  for (const s of sessions.values()) {
    if (s.bubbleId === bubbleId && !s.exited) return true;
  }
  return false;
}

// Threshold de inactividad para considerar que Claude terminó. Trade-off:
// muy corto = falsos positivos durante streaming lento; muy largo = la
// notificación tarda. 1.5 s en práctica funciona bien para Claude CLI.
const BUSY_IDLE_MS = 1500;

function broadcastPtyStatus(bubbleId: string, running: boolean) {
  if (!bubbleId) return;
  try {
    broadcastServerMessage({ type: 'pty_status', bubbleId, running });
  } catch { /* noop */ }
}

function broadcastPtyBusy(bubbleId: string, busy: boolean) {
  if (!bubbleId) return;
  try {
    broadcastServerMessage({ type: 'pty_busy_change', bubbleId, busy });
  } catch { /* noop */ }
}

function markBusy(s: PtySession) {
  s.lastOutputAt = Date.now();
  if (s.launchedAt !== null) s.outputSinceLaunch = true;
  if (!s.busy) {
    s.busy = true;
    broadcastPtyBusy(s.bubbleId, true);
  }
}

// Poller global: cada 500 ms revisa todas las sessions y transiciona
// busy → idle si pasó BUSY_IDLE_MS sin output nuevo. Único timer para
// no spamear setTimeout por sesión.
let idleTimer: NodeJS.Timeout | null = null;
function startIdleScanner() {
  if (idleTimer) return;
  idleTimer = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      if (!s.busy || s.exited) continue;
      if (now - s.lastOutputAt >= BUSY_IDLE_MS) {
        s.busy = false;
        broadcastPtyBusy(s.bubbleId, false);
      }
    }
  }, 500);
  idleTimer.unref?.();
}

function appendBuffer(s: PtySession, data: string) {
  s.codexPrompt?.output(data);
  s.buffer = (s.buffer + data).slice(-RING_BUFFER_MAX);
}

function sendJson(ws: WebSocket | null, obj: unknown) {
  if (!ws || ws.readyState !== ws.OPEN) return;
  try { ws.send(JSON.stringify(obj)); } catch { /* noop */ }
}

// Mata TODAS las sesiones PTY de una burbuja (uso externo: al eliminar burbuja).
// Itera porque ahora puede haber varias (main + extras).
export function killBubblePty(bubbleId: string): boolean {
  let killed = false;
  for (const s of sessions.values()) {
    if (s.bubbleId !== bubbleId) continue;
    try { s.pty.kill(); killed = true; } catch { /* noop */ }
  }
  return killed;
}

// Mata UN terminal específico de una burbuja (cerrar pestaña extra).
export function killBubbleTerminal(bubbleId: string, ptyId: string): boolean {
  const s = sessions.get(sessionKey(bubbleId, ptyId));
  if (!s) return false;
  try { s.pty.kill(); } catch { /* noop */ }
  return true;
}

// El PTY headless de cada agente comparte `ptyId` con la pestaña que la UI
// le dedica. Si Codex naciera en 'main', el usuario lo vería corriendo dentro
// de la pestaña rotulada "Claude"; así, al abrir la burbuja, cada pestaña
// reengancha (reattach) a la sesión que le corresponde.
export function ptyIdForAgent(agent: AgentCli): string {
  return agent === 'codex' ? 'codex' : 'main';
}

// Spawn server-side de un PTY para una burbuja sin necesitar cliente WS.
// Idempotente: si ya existe sesión activa para ese (bubbleId, ptyId), la
// reutiliza. Lo usa /bubble/create cuando viene `initialPrompt` para tener
// el PTY listo en background y dejar que el user descubra la sesión
// ya en marcha al clickear la bubble. broadcastPtyStatus avisa al frontend
// para que el dot de "PTY activo" se prenda en dock/dashboard.
export function ensureBubblePty(
  bubbleId: string,
  workspace: string,
  ownerId?: string,
  agent: AgentCli = 'claude',
): PtySession {
  const ptyId = ptyIdForAgent(agent);
  const key = sessionKey(bubbleId, ptyId);
  const existing = sessions.get(key);
  if (existing && !existing.exited) return existing;

  const isolated = (bubbleId && workspace && isAllowedWorkspace(workspace, ownerId))
    ? ensureWorktree(bubbleId, workspace)
    : '';
  const candidateCwd = isolated
    || (workspace && isAllowedWorkspace(workspace, ownerId) ? workspace : (config.workspaces[0] ?? homedir()));
  const cwd = existsSync(candidateCwd) ? candidateCwd : homedir();

  const pty = ptySpawn(defaultShell(), [], {
    name: 'xterm-256color', cols: 120, rows: 30, cwd,
    // Inyectamos la identidad de git del DUEÑO de la bubble → commits/push
    // desde el terminal usan su PAT/nombre/email (no el del admin).
    env: ptyEnv(agent, ownerId),
  });

  const session: PtySession = {
    pty, bubbleId, ptyId, agent, ownerId, cwd, buffer: '', exited: false,
    codexPrompt: agent === 'codex' ? new CodexPrompt(pty.cols, pty.rows) : undefined,
    activeWs: null, clients: new Set(),
    lastOutputAt: Date.now(), busy: false,
    startedAt: Date.now(), launchedAt: null, outputSinceLaunch: false,
  };
  sessions.set(key, session);

  const broadcastToClients = (msg: Record<string, unknown>) => {
    for (const c of session.clients) {
      try { sendJson(c, msg); } catch { /* noop */ }
    }
  };

  session.unsubData = pty.onData((data) => {
    appendBuffer(session, data);
    markBusy(session);
    broadcastToClients({ type: 'data', data });
  });
  startIdleScanner();
  session.unsubExit = pty.onExit(({ exitCode, signal }) => {
    session.exited = true;
    session.codexPrompt?.dispose();
    broadcastToClients({ type: 'exit', code: exitCode, signal });
    for (const c of session.clients) { try { c.close(1000, 'pty_exited'); } catch { /* noop */ } }
    sessions.delete(key);
    if (!hasRunningPtyForBubble(bubbleId)) broadcastPtyStatus(bubbleId, false);
  });

  broadcastPtyStatus(bubbleId, true);
  scheduleAgentLaunch(session);

  return session;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Tope del cold start de un CLI de agente (zsh exec + init + primer dibujo).
const READY_TIMEOUT_MS = 15_000;

// Espera a que un PTY recién spawneado tenga el CLI listo para recibir input:
// hubo output DESPUÉS de escribir el comando de arranque y luego BUSY_IDLE_MS
// de silencio. La primera transición a idle no sirve sola: puede ser el prompt
// de zsh antes de que el CLI empiece a dibujar. Con el tope vencido se escribe
// igual (el CLI encola el input).
async function waitForPtyReady(session: PtySession, timeoutMs = READY_TIMEOUT_MS): Promise<boolean> {
  const t0 = Date.now();
  if (!LAUNCH_COMMAND[session.agent] || process.env.ECO_PTY_AUTOCLAUDE === '0') {
    await sleep(400);
    return true;
  }
  while (Date.now() - t0 < timeoutMs) {
    if (session.exited) return false;
    if (session.outputSinceLaunch && !session.busy && Date.now() - session.lastOutputAt >= BUSY_IDLE_MS) return true;
    await sleep(100);
  }
  return false;
}

export type InjectResult = {
  spawned: boolean;
  ptyId: string;
  agentWasBusy: boolean;
  readyAfterMs: number;
  ready: boolean;
  blockedReason?: string;
};

// Spawnea (o reusa) el PTY del agente pedido y le inyecta `text` como prompt.
// El texto va envuelto en bracketed paste (`ESC[200~ … ESC[201~`), que es lo
// mismo que hace el driver del propio Claude CLI: así un prompt multilínea
// entra como UN mensaje (cada `\r` suelto submitearía una línea). El Enter va
// en un write aparte con un gap para que no se pegue al paste.
export async function injectPromptToBubble(
  bubbleId: string,
  ownerId: string | undefined,
  workspace: string,
  text: string,
  agent: AgentCli = 'claude',
): Promise<InjectResult> {
  const beforeKey = sessionKey(bubbleId, ptyIdForAgent(agent));
  const before = sessions.get(beforeKey);
  const wasExisting = !!before && !before.exited;
  const session = ensureBubblePty(bubbleId, workspace, ownerId, agent);
  const t0 = Date.now();
  if (agent === 'codex' || session.agent === 'codex') {
    const agentWasBusy = wasExisting && session.busy;
    const target = getWorktree(bubbleId);
    if (!target || resolve(session.cwd) !== resolve(target) || !existsSync(resolve(target, '.git'))) {
      return { spawned: !wasExisting, ptyId: session.ptyId, agentWasBusy, readyAfterMs: 0,
        ready: false, blockedReason: 'No se verificó el worktree de Codex. No se envió el mensaje.' };
    }
    const result = agent === 'codex' && session.codexPrompt && process.env.ECO_PTY_AUTOCLAUDE !== '0'
      ? await session.codexPrompt.send(text, (data) => session.pty.write(data), READY_TIMEOUT_MS)
      : { ready: false, blockedReason: 'La terminal no tiene el agente Codex habilitado.' };
    return { spawned: !wasExisting, ptyId: session.ptyId, agentWasBusy, readyAfterMs: Date.now() - t0, ...result };
  }
  let ready = true;
  if (wasExisting) await sleep(200);
  else ready = await waitForPtyReady(session);
  const agentWasBusy = wasExisting && session.busy;
  if (session.exited) {
    return { spawned: !wasExisting, ptyId: session.ptyId, agentWasBusy, readyAfterMs: Date.now() - t0, ready: false };
  }
  const payload = session.agent === 'none'
    ? text.replace(/\n/g, '\r')
    : `\x1b[200~${text}\x1b[201~`;
  try { session.pty.write(payload); } catch { /* noop */ }
  await sleep(250);
  if (!session.exited) { try { session.pty.write('\r'); } catch { /* noop */ } }
  return { spawned: !wasExisting, ptyId: session.ptyId, agentWasBusy, readyAfterMs: Date.now() - t0, ready };
}

export type PtySessionInfo = {
  codexState?: CodexState;
  codexResumed?: boolean;
  ptyId: string;
  agent: AgentCli;
  busy: boolean;
  idleForMs: number;
  startedAt: number;
  cwd: string;
};

export function listPtySessions(bubbleId: string): PtySessionInfo[] {
  const now = Date.now();
  const out: PtySessionInfo[] = [];
  for (const s of sessions.values()) {
    if (s.bubbleId !== bubbleId || s.exited) continue;
    out.push({ codexResumed: s.codexResumed, codexState: s.codexPrompt?.state(), ptyId: s.ptyId, agent: s.agent, busy: s.busy, idleForMs: now - s.lastOutputAt, startedAt: s.startedAt, cwd: s.cwd });
  }
  return out.sort((a, b) => a.ptyId.localeCompare(b.ptyId));
}

export function getPtySession(bubbleId: string, ptyId: string): PtySessionInfo | null {
  const s = sessions.get(sessionKey(bubbleId, ptyId));
  if (!s || s.exited) return null;
  return { codexResumed: s.codexResumed, codexState: s.codexPrompt?.state(), ptyId: s.ptyId, agent: s.agent, busy: s.busy, idleForMs: Date.now() - s.lastOutputAt, startedAt: s.startedAt, cwd: s.cwd };
}

// Últimos `maxBytes` del ring buffer crudo (con ANSI) de un terminal.
export function getPtyTail(bubbleId: string, ptyId: string, maxBytes = 32 * 1024): string | null {
  const s = sessions.get(sessionKey(bubbleId, ptyId));
  if (!s) return null;
  return s.buffer.slice(-maxBytes);
}

export function writeToPty(bubbleId: string, ptyId: string, data: string): boolean {
  const s = sessions.get(sessionKey(bubbleId, ptyId));
  if (!s || s.exited) return false;
  s.codexPrompt?.otherInput(data);
  try { s.pty.write(data); } catch { return false; }
  return true;
}

// Teclas con nombre que un caller externo puede mandar al CLI (prompts de
// permiso, cancelar, navegar opciones). Cualquier otro string es texto literal
// seguido de Enter.
const NAMED_KEYS: Record<string, string> = {
  enter: '\r', esc: '\x1b', escape: '\x1b', up: '\x1b[A', down: '\x1b[B',
  left: '\x1b[D', right: '\x1b[C', tab: '\t', ctrl_c: '\x03', ctrl_d: '\x04', backspace: '\x7f',
};

export async function sendKeysToPty(bubbleId: string, ptyId: string, keys: string[]): Promise<{ ok: boolean; sent: string[] }> {
  const sent: string[] = [];
  for (const key of keys) {
    const named = NAMED_KEYS[key.toLowerCase()];
    if (named !== undefined) {
      if (!writeToPty(bubbleId, ptyId, named)) return { ok: false, sent };
      sent.push(key.toLowerCase());
    } else {
      if (!writeToPty(bubbleId, ptyId, key)) return { ok: false, sent };
      await sleep(200);
      if (!writeToPty(bubbleId, ptyId, '\r')) return { ok: false, sent };
      sent.push(`"${key}"+enter`);
    }
    await sleep(150);
  }
  return { ok: true, sent };
}

export type WaitIdleResult = { idle: boolean; busy: boolean; sawOutput: boolean; waitedMs: number; running: boolean };

// Espera a que el terminal quede quieto (`settleMs` sin output). Con
// `requireActivity`, primero exige ver output nuevo desde que empezó la espera:
// tras un send, el idle previo al prompt no cuenta como "terminó".
export async function waitForPtyIdle(
  bubbleId: string,
  ptyId: string,
  opts: { timeoutMs: number; settleMs?: number; requireActivity?: boolean },
): Promise<WaitIdleResult> {
  const t0 = Date.now();
  const settle = Math.max(BUSY_IDLE_MS, opts.settleMs ?? BUSY_IDLE_MS);
  let sawOutput = false;
  for (;;) {
    const s = sessions.get(sessionKey(bubbleId, ptyId));
    if (!s || s.exited) return { idle: true, busy: false, sawOutput, waitedMs: Date.now() - t0, running: false };
    if (s.lastOutputAt >= t0) sawOutput = true;
    const quiet = Date.now() - s.lastOutputAt >= settle;
    const working = s.codexPrompt?.state() === 'working';
    if (quiet && !working && (!opts.requireActivity || sawOutput)) {
      return { idle: true, busy: s.busy, sawOutput, waitedMs: Date.now() - t0, running: true };
    }
    if (Date.now() - t0 >= opts.timeoutMs) {
      return { idle: false, busy: s.busy || working, sawOutput, waitedMs: Date.now() - t0, running: true };
    }
    await sleep(250);
  }
}

// Lista de bubbleIds con PTY corriendo — para snapshot al conectar.
// Devuelve únicos: una burbuja con 3 terminales aparece una sola vez.
export function runningPtyBubbleIds(): string[] {
  const out = new Set<string>();
  for (const s of sessions.values()) {
    if (!s.exited) out.add(s.bubbleId);
  }
  return [...out];
}

// Lista de bubbleIds cuyo PTY está ocupado AHORA. Espeja a
// runningPtyBubbleIds: una burbuja con varios terminales cuenta una vez, y
// alcanza con que uno esté ocupado (el busy es por-burbuja, no por-terminal).
export function busyPtyBubbleIds(): string[] {
  const out = new Set<string>();
  for (const s of sessions.values()) {
    if (!s.exited && s.busy) out.add(s.bubbleId);
  }
  return [...out];
}

// Devuelve el snapshot acumulado del ring buffer del PTY de una burbuja.
// Si la burbuja tiene varios terminales (default 'main' + extras), los
// concatena en orden de ptyId. Cap implícito en RING_BUFFER_MAX por
// sesión, así que el total acumulado es N * 128 KB.
export function getBubblePtyBuffer(bubbleId: string): string {
  const parts: Array<{ ptyId: string; buffer: string }> = [];
  for (const s of sessions.values()) {
    if (s.bubbleId !== bubbleId) continue;
    if (!s.buffer) continue;
    parts.push({ ptyId: s.ptyId, buffer: s.buffer });
  }
  if (parts.length === 0) return '';
  parts.sort((a, b) => a.ptyId.localeCompare(b.ptyId));
  if (parts.length === 1) return parts[0]!.buffer;
  return parts.map((p) => `=== terminal ${p.ptyId} ===\n${p.buffer}`).join('\n\n');
}

export function attachPtyServer(httpServer: Server, _authToken: string) {
  // Snapshot: cuando un cliente nuevo se conecta al /ws principal, recibe
  // un pty_status=true por cada PTY corriendo. Así sobrevive reload de UI.
  //
  // El busy va TAMBIÉN en el snapshot. Sin esto un cliente recién conectado
  // solo se entera de las TRANSICIONES futuras, y una sesión que ya está
  // trabajando puede no transicionar por minutos: el agente se veía "idle"
  // en el Dashboard mientras ejecutaba. Se notaba sobre todo desde el
  // celular, donde cada visita abre una conexión nueva.
  registerSnapshotProvider(() => [
    ...runningPtyBubbleIds().map((bubbleId) => ({
      type: 'pty_status' as const,
      bubbleId,
      running: true,
    })),
    ...busyPtyBubbleIds().map((bubbleId) => ({
      type: 'pty_busy_change' as const,
      bubbleId,
      busy: true,
    })),
  ]);

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    handleProtocols: (protocols) => {
      const tokenProto = [...protocols].find((p) => p.startsWith('eco.idtoken.'));
      return tokenProto ?? false;
    },
    verifyClient: (info, callback) => {
      if (!hostAllowed(info.req.headers.host)) {
        return callback(false, 403, 'Host no permitido');
      }
      const origin = info.req.headers.origin;
      if (origin && !config.allowedOrigins.includes(origin)) {
        return callback(false, 403, 'Origin no permitido');
      }
      if (wss.clients.size >= config.maxOpenConnections) {
        logUpgradeRejected('/ws/pty', 503, `${wss.clients.size} conexiones (tope ${config.maxOpenConnections})`);
        return callback(false, 503, 'ws.too_many_connections');
      }
      void verifyFirebaseIdToken(extractIdTokenFromProtocols(info.req.headers['sec-websocket-protocol'])).then((verified) => {
        if (!verified) {
          logUpgradeRejected('/ws/pty', 401, 'token inválido o sin red para verificarlo');
          return callback(false, 401, 'http.unauthorized');
        }
        setMachineUser(verified.uid);
        (info.req as ReqWithUid).ecoUid = verified.uid;
        callback(true);
      }).catch(() => callback(false, 401, 'http.unauthorized'));
    },
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const path = (req.url || '').split('?')[0];
    if (path !== '/ws/pty') return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  startHeartbeat(wss);

  wss.on('connection', (ws: WebSocket, req) => {
    trackAlive(ws);
    const url = new URL(req.url || '/ws/pty', 'http://localhost');
    const bubbleId = url.searchParams.get('bubble') ?? '';
    // ptyId default = "main" para compat con writeToBubblePty (skill click,
    // remote control, etc.) que no especifica `pty` y esperan hablarle al
    // shell donde corre Claude.
    const rawPtyId = url.searchParams.get('pty') ?? '';
    const ptyId = sanitizePtyId(rawPtyId) || 'main';
    // `noClaude=1` es el alias legacy de `agent=none`.
    const agent = sanitizeAgent(url.searchParams.get('agent'), url.searchParams.get('noClaude') === '1');
    const requestedWs = url.searchParams.get('workspace') ?? '';
    // userId dueño de esta conexión (uid de Firebase, resuelto en verifyClient).
    const ownerId = (req as ReqWithUid).ecoUid;
    // Si la burbuja tiene workspace git, su shell vive dentro del worktree.
    const isolated = (bubbleId && requestedWs && isAllowedWorkspace(requestedWs, ownerId))
      ? ensureWorktree(bubbleId, requestedWs)
      : '';
    const candidateCwd =
      isolated
        ? isolated
        : (requestedWs && isAllowedWorkspace(requestedWs, ownerId))
          ? requestedWs
          : (config.workspaces[0] ?? homedir());
    // Garantía: si el cwd no existe en disco, caemos a $HOME. Sin esto, el
    // shell sale inmediatamente con code=1 (zsh: chdir failed).
    const cwd = existsSync(candidateCwd) ? candidateCwd : homedir();

    const cols = clampInt(url.searchParams.get('cols'), 24, 400, 100);
    const rows = clampInt(url.searchParams.get('rows'), 6, 200, 30);

    // ─── Reattach a una sesión existente ───────────────────────────────
    const existing = bubbleId ? sessions.get(sessionKey(bubbleId, ptyId)) : undefined;
    if (existing && !existing.exited) {
      // Multicast: agregamos el WS al set de clients. NO expulsamos al
      // anterior — varios clients pueden recibir el stream a la vez (ej.
      // RealTerminal + writeToBubblePty que dispara un skill).
      existing.clients.add(ws);
      existing.activeWs = ws;  // legacy ref — último que se conectó

      // Ajustar dimensiones al cliente actual, pero SOLO si de verdad cambian:
      // un resize dispara SIGWINCH y la TUI del agente responde redibujando,
      // muchas veces con un clear (\x1b[3J borra el scrollback en xterm). Ese
      // redibujo llega DESPUÉS del replay de acá abajo y se lo come — el
      // cliente queda sin historial previo a la conexión.
      // Un PTY tiene UN tamaño y puede haber varios clientes mirándolo (la
      // app de escritorio y un iPad, o un socket efímero de pty-bridge). Solo
      // lo fija quien lo está usando; el resto (`follow`) dibuja a ese tamaño.
      // Antes cada attach lo pisaba y la TUI quedaba descalzada en los demás.
      const follow = url.searchParams.get('follow') === '1' && existing.clients.size > 1;
      if (!follow && (existing.pty.cols !== cols || existing.pty.rows !== rows)) {
        try { existing.pty.resize(cols, rows); } catch { /* noop */ }
        notifySize(existing, ws);
      }

      sendJson(ws, { type: 'ready', cwd: existing.cwd, shell: defaultShell(), cols, rows, reattached: true });
      if (follow) sendJson(ws, { type: 'size', cols: existing.pty.cols, rows: existing.pty.rows, follow: true });
      // Replay del buffer acumulado mientras estuviste fuera.
      if (existing.buffer) {
        sendJson(ws, { type: 'data', data: existing.buffer });
      }
      // Re-broadcast del status: si el frontend perdió el evento original
      // (reload, navegación), esto le devuelve la verdad.
      broadcastPtyStatus(bubbleId, true);

      attachWsHandlers(ws, existing);
      return;
    }

    // ─── Spawn nuevo ───────────────────────────────────────────────────
    let pty: IPty;
    try {
      pty = ptySpawn(defaultShell(), [], {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: ptyEnv(agent, ownerId),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'pty spawn failed';
      sendJson(ws, { type: 'error', message: msg });
      ws.close(1011, 'pty_spawn_failed');
      return;
    }

    const session: PtySession = {
      pty,
      bubbleId,
      ptyId,
      agent,
      ownerId,
      cwd,
      buffer: '',
      exited: false,
      codexPrompt: agent === 'codex' ? new CodexPrompt(pty.cols, pty.rows) : undefined,
      activeWs: ws,
      clients: new Set([ws]),
      lastOutputAt: Date.now(),
      busy: false,
      startedAt: Date.now(),
      launchedAt: null,
      outputSinceLaunch: false,
    };
    if (bubbleId) {
      const wasFirst = !hasRunningPtyForBubble(bubbleId);
      sessions.set(sessionKey(bubbleId, ptyId), session);
      // pty_status es por-burbuja (no por-terminal): solo broadcast true en
      // el primer spawn; los terminales extra no cambian el estado del dot.
      if (wasFirst) broadcastPtyStatus(bubbleId, true);
    }

    // Multicast helpers: enviar a TODOS los clients atachados a la session.
    const broadcastToClients = (msg: Record<string, unknown>) => {
      for (const c of session.clients) {
        try { sendJson(c, msg); } catch { /* noop */ }
      }
    };

    // node-pty listeners (registrados una sola vez, no se desuscriben al cambiar de WS).
    session.unsubData = pty.onData((data) => {
      appendBuffer(session, data);
      markBusy(session);
      broadcastToClients({ type: 'data', data });
    });
    startIdleScanner();
    session.unsubExit = pty.onExit(({ exitCode, signal }) => {
      session.exited = true;
      session.codexPrompt?.dispose();
      broadcastToClients({ type: 'exit', code: exitCode, signal });
      for (const c of session.clients) {
        try { c.close(1000, 'pty_exited'); } catch { /* noop */ }
      }
      if (bubbleId) {
        sessions.delete(sessionKey(bubbleId, ptyId));
        // Solo broadcast false cuando se cierra el ÚLTIMO terminal de la
        // burbuja (los extras saliendo no apagan el indicador de Claude).
        if (!hasRunningPtyForBubble(bubbleId)) {
          broadcastPtyStatus(bubbleId, false);
        }
      }
    });

    sendJson(ws, { type: 'ready', cwd, shell: defaultShell(), cols, rows, reattached: false });
    attachWsHandlers(ws, session);

    // Auto-launch del CLI de agente en cada PTY nuevo (no en reattaches).
    // El usuario puede salir con `exit` o Ctrl-D y vuelve al shell normal.
    scheduleAgentLaunch(session);
  });

  function notifySize(session: PtySession, except: WebSocket) {
    session.codexPrompt?.resize(session.pty.cols, session.pty.rows);
    const msg = { type: 'size', cols: session.pty.cols, rows: session.pty.rows };
    for (const c of session.clients) {
      if (c !== except) { try { sendJson(c, msg); } catch { /* noop */ } }
    }
  }

  function attachWsHandlers(ws: WebSocket, session: PtySession) {
    ws.on('message', (raw) => {
      let msg: PtyInput;
      try { msg = JSON.parse(raw.toString()) as PtyInput; } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'input' && typeof msg.data === 'string') {
        session.codexPrompt?.otherInput(msg.data);
        try { session.pty.write(msg.data); } catch { /* noop */ }
      } else if (msg.type === 'resize') {
        const c = clampInt(msg.cols, 24, 400, 100);
        const r = clampInt(msg.rows, 6, 200, 30);
        if (session.pty.cols === c && session.pty.rows === r) return;
        try { session.pty.resize(c, r); } catch { /* noop */ }
        notifySize(session, ws);
      } else if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong' });
      }
    });

    const detach = () => {
      // No matamos el PTY: queda corriendo y vamos buffereando el output.
      session.clients.delete(ws);
      if (session.activeWs === ws) session.activeWs = null;
    };
    ws.on('close', detach);
    ws.on('error', detach);
  }

  return wss;
}

// Solo letras, números, guiones y guiones bajos. Evita que un ptyId malicioso
// rompa el key compuesto (`:`) o el log. Trunca a 32 chars.
function sanitizePtyId(raw: string): string {
  return (raw || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

// El ID token de Firebase viaja como subprotocolo `eco.idtoken.<jwt>`.
function extractIdTokenFromProtocols(header: string | string[] | undefined): string | null {
  if (!header) return null;
  const raw = Array.isArray(header) ? header.join(',') : header;
  for (const p of raw.split(',').map((s) => s.trim())) {
    if (p.startsWith('eco.idtoken.')) return p.slice('eco.idtoken.'.length);
  }
  return null;
}
