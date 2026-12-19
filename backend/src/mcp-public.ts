// Conector público del MCP de Eco para claude.ai.
//
// Con el toggle activado, el backend lanza `mcp-server/dist/http.js` (servidor
// MCP HTTP con su propio OAuth) en 127.0.0.1:<puerto libre> y lo publica con
// Tailscale Funnel desde un NODO APARTE (`eco-mcp`, ts-mcp-node.ts) en
// https://eco-mcp.<tailnet>.ts.net. Lo único que queda en internet es ese
// proceso: /mcp + endpoints OAuth. La Mac no usa Funnel nunca: su nombre en la
// tailnet no se publica en el DNS público y Eco sigue igual en la tailnet.
//
// Autenticación: el login de la página de autorización llega acá
// (`verifyOwnerLogin`) y solo pasa la cuenta de Firebase del dueño de esta Mac
// (el "usuario de máquina"), que es a quien se atribuyen las tools.

import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { verifyFirebaseIdToken } from './firebase-auth.js';
import { getMachineUser } from './machine-user.js';
import { funnelOnNode, nodeState, startNode, stopNode } from './ts-mcp-node.js';

const CONFIG_PATH = path.join(homedir(), '.eco', 'mcp-public.json');
const OAUTH_STORE_PATH = path.join(homedir(), '.eco', 'mcp-oauth.json');
const API_KEY_RE = /^AIza[0-9A-Za-z_-]{35}$/;
const MAX_RESTARTS = 5;

export type McpPublicConfig = { enabled: boolean; firebaseApiKey?: string };

export type McpPublicStatus = {
  enabled: boolean;
  active: boolean;
  /** URL que se pega en claude.ai (…/mcp). */
  url?: string;
  error?: string;
  /** El nodo eco-mcp espera que el dueño lo autorice en Tailscale (solo la primera vez). */
  authUrl?: string;
  /** Clientes con un refresh token vivo (conexiones autorizadas). */
  authorizedClients: number;
};

export function isValidFirebaseApiKey(key: string): boolean {
  return API_KEY_RE.test(key);
}

export function readMcpPublicConfig(): McpPublicConfig {
  try {
    if (existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')) as Partial<McpPublicConfig>;
      const key = typeof raw.firebaseApiKey === 'string' && API_KEY_RE.test(raw.firebaseApiKey) ? raw.firebaseApiKey : undefined;
      return { enabled: !!raw.enabled, ...(key ? { firebaseApiKey: key } : {}) };
    }
  } catch { /* noop */ }
  return { enabled: false };
}

export function saveMcpPublicConfig(cfg: McpPublicConfig): void {
  writePrivateJson(CONFIG_PATH, cfg);
}

function writePrivateJson(file: string, value: unknown): void {
  const dir = path.dirname(file);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* no-op en NTFS */ }
}

function httpEntryPath(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir, '..', '..', 'mcp-server', 'dist', 'http.js');
}

let child: ChildProcess | null = null;
let activeUrl: string | null = null;
let lastError: string | undefined;
let stopping = false;
let restarts = 0;
let restartTimer: NodeJS.Timeout | null = null;
let authUrl: string | null = null;
let authWatch: NodeJS.Timeout | null = null;

function authorizedClients(): number {
  try {
    if (!existsSync(OAUTH_STORE_PATH)) return 0;
    const raw = JSON.parse(readFileSync(OAUTH_STORE_PATH, 'utf-8')) as { tokens?: Record<string, { kind?: string; clientId?: string; exp?: number }> };
    const now = Math.floor(Date.now() / 1000);
    const ids = new Set(Object.values(raw.tokens ?? {})
      .filter((t) => t.kind === 'refresh' && (t.exp ?? 0) > now)
      .map((t) => t.clientId));
    return ids.size;
  } catch {
    return 0;
  }
}

export function mcpPublicStatus(): McpPublicStatus {
  const { enabled } = readMcpPublicConfig();
  return {
    enabled,
    active: activeUrl !== null && child !== null,
    ...(activeUrl ? { url: activeUrl } : {}),
    ...(lastError ? { error: lastError } : {}),
    ...(authUrl && !activeUrl ? { authUrl } : {}),
    authorizedClients: authorizedClients(),
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('sin puerto libre'))));
    });
  });
}

function healthy(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function waitHealthy(port: number, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (!child) return false;
    if (await healthy(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function killChild(): void {
  const c = child;
  child = null;
  if (c && c.exitCode === null) {
    try { c.kill('SIGTERM'); } catch { /* noop */ }
  }
}

function fail(msg: string): McpPublicStatus {
  lastError = msg;
  activeUrl = null;
  killChild();
  console.warn(`[mcp-public] ${msg}`);
  return mcpPublicStatus();
}

export async function startMcpPublic(): Promise<McpPublicStatus> {
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  stopping = false;
  killChild();
  const cfg = readMcpPublicConfig();
  if (!cfg.firebaseApiKey) return fail('Falta la configuración de login (API key de Firebase). Desactivá y volvé a activar el conector.');
  if (!getMachineUser()) return fail('No hay un usuario dueño registrado en esta Mac. Iniciá sesión en Eco primero.');

  const entry = httpEntryPath();
  if (!existsSync(entry)) return fail(`No se encontró el servidor HTTP del MCP (${entry}). Compilá mcp-server.`);

  const node = await startNode();
  if (node.kind === 'needs_login') {
    authUrl = node.authUrl;
    lastError = undefined;
    watchNodeAuth();
    return mcpPublicStatus();
  }
  if (node.kind === 'starting') return fail('El nodo eco-mcp de Tailscale sigue arrancando; reintentá en unos segundos.');
  if (node.kind !== 'running') return fail(`Nodo eco-mcp de Tailscale: ${node.detail}`);
  authUrl = null;
  const host = node.host;

  const port = await freePort();
  const publicBase = `https://${host}`;
  const proc = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ECO_MCP_HTTP_PORT: String(port),
      ECO_MCP_PUBLIC_URL: publicBase,
      ECO_BACKEND_URL: `http://127.0.0.1:${config.port}`,
      ECO_MCP_PARENT_PIPE: '1',
    },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  child = proc;
  proc.stderr?.on('data', (c: Buffer) => { process.stderr.write(c); });
  proc.on('exit', (code, signal) => {
    if (child !== proc) return;
    child = null;
    activeUrl = null;
    if (stopping) return;
    lastError = `El servidor del conector se cerró (${signal ?? `exit ${code}`}).`;
    console.warn(`[mcp-public] ${lastError}`);
    if (readMcpPublicConfig().enabled && restarts < MAX_RESTARTS) {
      restarts += 1;
      restartTimer = setTimeout(() => { void startMcpPublic(); }, 5000 * restarts);
    }
  });

  if (!(await waitHealthy(port, 15_000))) return fail('El servidor del conector no respondió al arrancar.');

  const r = await funnelOnNode(port);
  if (!r.ok) return fail(`Tailscale Funnel no se pudo activar: ${r.out.slice(-400)}`);

  lastError = undefined;
  activeUrl = `${publicBase}/mcp`;
  // Un arranque sano limpia el contador; un proceso que muere en loop se rinde a los 5 reintentos.
  setTimeout(() => { if (child === proc) restarts = 0; }, 60_000).unref();
  console.log(`[mcp-public] conector público en ${activeUrl}`);
  return mcpPublicStatus();
}

export async function stopMcpPublic(): Promise<McpPublicStatus> {
  stopping = true;
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  if (authWatch) { clearInterval(authWatch); authWatch = null; }
  killChild();
  activeUrl = null;
  lastError = undefined;
  authUrl = null;
  await stopNode();
  return mcpPublicStatus();
}

// Mientras el dueño autoriza el nodo en el navegador: en cuanto queda Running, se publica.
function watchNodeAuth(): void {
  if (authWatch) return;
  const until = Date.now() + 15 * 60_000;
  authWatch = setInterval(() => {
    void (async () => {
      if (!readMcpPublicConfig().enabled || Date.now() > until) {
        if (authWatch) { clearInterval(authWatch); authWatch = null; }
        return;
      }
      const st = await nodeState();
      if (st.kind === 'running' && authWatch) {
        clearInterval(authWatch);
        authWatch = null;
        await startMcpPublic();
      } else if (st.kind === 'needs_login' && st.authUrl) {
        authUrl = st.authUrl;
      }
    })();
  }, 3000);
}

/** Invalida todos los tokens y clientes registrados. claude.ai tendrá que volver a autorizar. */
export async function revokeAllMcpPublic(): Promise<McpPublicStatus> {
  const wasRunning = child !== null;
  stopping = true;
  killChild();
  writePrivateJson(OAUTH_STORE_PATH, { clients: {}, tokens: {} });
  console.log('[mcp-public] accesos revocados');
  if (wasRunning && readMcpPublicConfig().enabled) return startMcpPublic();
  return mcpPublicStatus();
}

export async function restoreMcpPublic(): Promise<void> {
  if (!readMcpPublicConfig().enabled) return;
  const st = await startMcpPublic();
  if (!st.active) console.warn(`[mcp-public] no se pudo publicar: ${st.error ?? 'desconocido'}`);
}

export type OwnerLoginResult =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

/**
 * Email + contraseña de Firebase → solo pasa el dueño de esta Mac. Usa la API
 * REST de Firebase Auth con la API key web (pública: la seguridad es la
 * contraseña) y verifica el ID token resultante igual que cualquier request.
 */
export async function verifyOwnerLogin(email: string, password: string): Promise<OwnerLoginResult> {
  const { firebaseApiKey } = readMcpPublicConfig();
  if (!firebaseApiKey) return { ok: false, status: 503, code: 'login.unconfigured', message: 'Login del conector sin configurar' };
  const owner = getMachineUser();
  if (!owner) return { ok: false, status: 503, code: 'login.unconfigured', message: 'Sin usuario dueño en esta Mac' };

  let idToken: string | undefined;
  try {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(firebaseApiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await r.json().catch(() => ({})) as { idToken?: string; error?: { message?: string } };
    if (!r.ok) {
      const reason = body.error?.message ?? `http ${r.status}`;
      // 400 = credenciales malas / usuario deshabilitado / demasiados intentos; el resto es config o red.
      if (r.status === 400) return { ok: false, status: 401, code: 'login.invalid', message: 'Credenciales inválidas' };
      console.warn(`[mcp-public] Firebase signIn falló: ${reason}`);
      return { ok: false, status: 502, code: 'login.failed', message: 'No se pudo verificar con Firebase' };
    }
    idToken = body.idToken;
  } catch (e) {
    console.warn(`[mcp-public] Firebase signIn falló: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, status: 502, code: 'login.failed', message: 'No se pudo verificar con Firebase' };
  }

  const verified = await verifyFirebaseIdToken(idToken);
  if (!verified) return { ok: false, status: 401, code: 'login.invalid', message: 'Credenciales inválidas' };
  if (verified.uid !== owner) return { ok: false, status: 403, code: 'login.not_owner', message: 'La cuenta no es la dueña de esta Mac' };
  return { ok: true };
}
