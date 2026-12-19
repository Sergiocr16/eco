import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createServer } from 'node:http';
import { existsSync as fsExistsSync, existsSync, writeFileSync, unlinkSync, statSync, mkdirSync, createReadStream } from 'node:fs';
import { join as pathJoin } from 'node:path';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { config, isAllowedWorkspace, hostAllowed, workspacesForUser } from './config.js';
import { attachWebSocket, broadcastClientAction, broadcastClientActionToUser, broadcastToUser, wsClientCount, wsClientCountForUser } from './ws-server.js';
import type { ClientAction } from './protocol.js';
import { listDocs, writeDoc, deleteDoc } from './user-docs.js';
import { newBubbleId, isValidBubbleId } from './bubble-ids.js';
import {
  setBubblesSnapshot, getBubblesSnapshot, findBubble, getAllSnapshots, type BubbleSummary,
  noteSyncFailure, getSyncFailure,
  setCategoriesSnapshot, getCategories, resolveCategory, waitForBubble,
  setGroupsSnapshot, getGroups, resolveGroup, waitForSnapshot, type BubbleGroup,
} from './bubbles-index.js';
import { logEvent, queryEvents, AUDIT_EVENT_TYPES, type AuditEventType } from './audit-log.js';
import {
  attachPtyServer, killBubblePty, killBubbleTerminal, getBubblePtyBuffer, ensureBubblePty, injectPromptToBubble, runningPtyBubbleIds,
  busyPtyBubbleIds, listPtySessions, getPtySession, getPtyTail, sendKeysToPty, waitForPtyIdle, ptyIdForAgent, type AgentCli,
} from './pty-server.js';
import { findLatestTranscript, getClaudeTranscriptState, readConversation } from './claude-transcript.js';
import { getCodexTranscriptState, readCodexConversation } from './codex-transcript.js';
import { ptyTailToText } from './strip-ansi.js';
import { getWorktree, removeWorktree, ensureWorktree, pruneCleanWorktrees, worktreeBranchName } from './worktree-manager.js';
import * as gitOps from './git-ops.js';
import * as gitHistory from './git-history.js';
import * as gitAdv from './git-ops-advanced.js';
import * as devServer from './dev-server.js';
import * as obsidian from './obsidian.js';
import * as tailnet from './tailnet.js';
import * as mcpPublic from './mcp-public.js';
import { registerMcpRoutes } from './mcp-routes.js';
import * as localTts from './local-tts.js';
import * as nosleep from './nosleep.js';
import { getClaudeAuthStatus } from './claude-auth.js';
import { applyClaudeTheme, currentClaudeTheme, startClaudeThemeWatch } from './claude-theme.js';
import { getCodexAuthStatus, invalidateCodexAuthCache } from './codex-auth.js';
import { extractBearer, getOrCreateToken, tokensMatch } from './auth.js';
import { listSkills } from './skills.js';
import { addWorkspace, readStore as readWorkspaceStore, removeWorkspace } from './workspaces-store.js';
import { runShell, ShellRequestSchema } from './shell.js';
import { fileDiff, DiffRequestSchema } from './file-diff.js';
import {
  writeApiKey, deleteApiKey, hasApiKey, maskedApiKey, validateApiKey,
  writeKey, deleteKey, hasKey, maskedKey, validateKey,
} from './api-key-store.js';
import {
  hasGithubCredentials, readGithubCredentials, writeGithubCredentials,
  deleteGithubCredentials, maskedPat as maskedGithubPat, validateGithubPat,
} from './github-credentials-store.js';
import {
  hasAnyUser, statusInfo, registerFirstUser, verifyPin,
  recover as recoverUser, deleteUser, getUser, getUserByUsername,
  listUsers, createMember, setRole, setWorkspaceGrants,
  issueClaim, claimAccount, setDisabled,
  mintRefresh, verifyRefresh, migrateLegacyUserIfNeeded,
  type Role,
} from './users-store.js';
import { createSession, destroySession, getSession } from './sessions.js';
import { runWithUser } from './request-context.js';
import { verifyFirebaseIdToken } from './firebase-auth.js';
import { getMachineUser, setMachineUser } from './machine-user.js';
import { isAppError } from './app-error.js';
import { resolveSafePath } from './fs-paths.js';
import { saveDroppedFile, DROP_MAX_BYTES } from './terminal-drops.js';
import { attachBrowserBridge, browserBridgeConnected, browserCall, BrowserBridgeError } from './browser-bridge.js';
import { attachBrowserMirror, mirrorViewerCount } from './browser-mirror.js';
import { randomBytes } from 'node:crypto';
import { listTree } from './fs-tree.js';
import { searchInWorkspace } from './fs-search.js';
import { summarizeBubble } from './notes-summary.js';
import { cachedDescription, describeBubble } from './bubble-describe.js';
import * as backupMod from './backup.js';
import * as mcpConfig from './mcp-config.js';
import * as workspaceConfig from './workspace-config.js';
import { z } from 'zod';

function errResponse(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: code, message });
}

function fromException(res: Response, e: unknown, fallbackCode: string, fallbackMsg: string) {
  if (isAppError(e)) return res.status(e.status).json({ error: e.code, message: e.message });
  const msg = e instanceof Error ? e.message : fallbackMsg;
  return res.status(400).json({ error: fallbackCode, message: msg });
}

const authToken = getOrCreateToken();

const app = express();
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: false,
  // CORP/COOP por default son `same-origin` en helmet. En dev el frontend
  // vive en :5173 y el backend en :7000 (mismos host, distintos puertos =
  // distintos orígenes) — el browser rechaza la respuesta antes de leerla
  // aunque CORS sí pase. Permitimos cross-origin acá; la seguridad real
  // viene del CORS allowlist + Bearer token + host check, no de CORP.
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  crossOriginOpenerPolicy: false,
  crossOriginEmbedderPolicy: false,
  // helmet pone X-Frame-Options: SAMEORIGIN por default, que bloquearía iframes
  // cross-origin contra respuestas del backend (frontend dev en :5174 vs backend
  // :7000). Como el backend no sirve contenido sensible navegable, apagar el
  // header global es seguro.
  frameguard: false,
}));
app.use(
  cors({
    // En empaquetado Electron, el renderer carga desde el mismo origen
    // (http://127.0.0.1:7000) así que CORS no se activa. Igual mantenemos
    // la whitelist explícita por si alguien hace cross-origin.
    origin: config.allowedOrigins,
    methods: ['GET', 'POST', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Eco-Client', 'X-Eco-Session'],
    credentials: false,
    maxAge: 600,
  }),
);
// 5mb: el sync cross-device (PUT /user/doc) manda la bubble completa con sus
// mensajes (ya vienen "thinned"); 128kb se quedaba corto. El resto de endpoints
// usa cuerpos chicos igual.
app.use(express.json({ limit: '5mb' }));

app.use((req: Request, res: Response, next: NextFunction) => {
  const host = req.headers.host;
  if (!host) return errResponse(res, 403, 'http.host_required', 'Host header requerido');
  if (!hostAllowed(host)) {
    return errResponse(res, 403, 'http.host_forbidden', 'Host no permitido');
  }
  next();
});

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

const SESSION_HEADER = 'x-eco-session';
// `/auth/session` no requiere sesión interactiva, pero SÍ pasa por la guardia
// de Bearer (se registra después de ese middleware). Permite al frontend
// re-mintar una sesión desde el bearer token permanente cuando la suya expiró
// por inactividad, sin volver a pedir PIN. El lock manual no se ve afectado:
// el frontend solo dispara la renovación si todavía tenía una sesión guardada.
// Con Firebase Auth, la identidad sale del ID token verificado en cada request.
// Los /auth/* legacy (PIN/sesión) quedan inertes — no se exponen sin token.
const AUTH_FREE_PATHS = new Set(['/auth/status']);
// Endpoints adicionales que NO requieren sesión interactiva — solo Bearer +
// X-Eco-Client. Consumidos por clientes "bot" como el MCP server stdio (en
// mcp-server/), que viven en otro proceso y no tienen UI de login. La
// seguridad efectiva sigue siendo Bearer + host check 127.0.0.1. Se restringe
// por método para no exponer mutaciones (POST/DELETE) de endpoints
// compartidos como /workspaces.
const MCP_FREE: Array<{ method: string; path: string }> = [
  { method: 'POST', path: '/bubble/create' },
  { method: 'POST', path: '/bubble/send' },
  { method: 'GET', path: '/bubbles' },
  { method: 'GET', path: '/workspaces' },
  // Tools MCP v2 — todos validan id + dueño (`resolveOwnedBubble`) y los que
  // cambian estado lo delegan a la UI del dueño vía client_action.
  { method: 'GET', path: '/bubble/status' },
  { method: 'GET', path: '/bubble/transcript' },
  { method: 'POST', path: '/bubble/wait' },
  { method: 'POST', path: '/bubble/keys' },
  { method: 'POST', path: '/bubble/request-close' },
  { method: 'POST', path: '/bubble/rename' },
  { method: 'POST', path: '/bubble/focus' },
  { method: 'POST', path: '/ui/navigate' },
  { method: 'POST', path: '/bubble/categories' },
  { method: 'GET', path: '/categories' },
  { method: 'GET', path: '/groups' },
  { method: 'POST', path: '/group/save' },
  { method: 'POST', path: '/group/delete' },
  { method: 'POST', path: '/group/archive' },
  { method: 'POST', path: '/bubble/group' },
  { method: 'POST', path: '/bubble/dev' },
  { method: 'POST', path: '/bubble/diff' },
  { method: 'POST', path: '/bubble/browser' },
  // mcp-routes.ts: control de Eco desde afuera (cada handler valida id + dueño).
  { method: 'GET', path: '/mcp/workspaces' },
  { method: 'POST', path: '/mcp/workspace-env' },
  { method: 'POST', path: '/mcp/workspace-server' },
  { method: 'GET', path: '/mcp/attention' },
  { method: 'POST', path: '/bubble/restore' },
  { method: 'POST', path: '/bubble/git' },
  { method: 'POST', path: '/bubble/files' },
  { method: 'POST', path: '/bubble/exec' },
  { method: 'POST', path: '/bubble/notes' },
  { method: 'POST', path: '/bubble/dev-logs' },
  // Login del conector público (mcp-server/src/http.ts): solo verifica credenciales del dueño.
  { method: 'POST', path: '/mcp-public/login' },
];
function isMcpFreePath(method: string, path: string): boolean {
  return MCP_FREE.some((r) => r.method === method && r.path === path);
}

const RegisterSchema = z.object({
  username: z.string().min(1).max(80),
  pin: z.string().regex(/^\d{4,8}$/, 'El PIN debe tener entre 4 y 8 dígitos'),
});
const LoginSchema = z.object({
  username: z.string().min(1).max(80),
  pin: z.string().min(1).max(20),
});
const RecoverSchema = z.object({
  username: z.string().min(1).max(80),
  recoveryPhrase: z.string().min(20).max(400),
  newPin: z.string().regex(/^\d{4,8}$/),
});
const PinOnlySchema = z.object({ pin: z.string().min(1).max(20) });
const REFRESH_HEADER = 'x-eco-refresh';

app.get('/auth/status', (_req: Request, res: Response) => {
  res.json(statusInfo());
});

// Registro PÚBLICO solo para el PRIMER usuario (que queda como admin). Una vez
// que existe al menos un usuario, los demás los crea el admin (registro cerrado).
app.post('/auth/register', async (req: Request, res: Response) => {
  const parsed = RegisterSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Datos inválidos');
  try {
    const { user, recoveryPhrase } = await registerFirstUser(parsed.data.username, parsed.data.pin);
    const session = createSession(user.id, user.role, user.username);
    const refresh = await mintRefresh(user.id);
    logEvent({ actorId: user.id, actorName: user.username, type: 'auth.login' });
    res.json({ ok: true, username: user.username, role: user.role, recoveryPhrase, session, refresh });
  } catch (e) {
    fromException(res, e, 'auth.register_failed', 'Error al registrar');
  }
});

app.post('/auth/login', async (req: Request, res: Response) => {
  const parsed = LoginSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'auth.login_required', 'Usuario y PIN requeridos');
  if (!hasAnyUser()) return errResponse(res, 400, 'auth.no_user', 'No hay usuario registrado');
  const user = getUserByUsername(parsed.data.username);
  if (!user) return errResponse(res, 401, 'auth.login_wrong', 'Usuario o PIN incorrectos');
  const ok = await verifyPin(user.id, parsed.data.pin);
  if (!ok) return errResponse(res, 401, 'auth.login_wrong', 'Usuario o PIN incorrectos');
  const session = createSession(user.id, user.role, user.username);
  const refresh = await mintRefresh(user.id);
  logEvent({ actorId: user.id, actorName: user.username, type: 'auth.login' });
  res.json({ ok: true, username: user.username, role: user.role, session, refresh });
});

app.post('/auth/recover', async (req: Request, res: Response) => {
  const parsed = RecoverSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Datos inválidos');
  try {
    const { user, newRecoveryPhrase } = await recoverUser(parsed.data.username, parsed.data.recoveryPhrase, parsed.data.newPin);
    const session = createSession(user.id, user.role, user.username);
    const refresh = await mintRefresh(user.id);
    res.json({ ok: true, username: user.username, role: user.role, newRecoveryPhrase, session, refresh });
  } catch (e) {
    fromException(res, e, 'auth.recover_failed', 'No se pudo recuperar');
  }
});

// Activación de cuenta con token (claim): el usuario define su PIN. Bearer-exempt
// como login/recover. Mintea sesión igual que login.
app.post('/auth/claim', async (req: Request, res: Response) => {
  const parsed = ClaimSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Código y PIN requeridos');
  try {
    const { user } = await claimAccount(parsed.data.claimToken, parsed.data.pin);
    const session = createSession(user.id, user.role, user.username);
    const refresh = await mintRefresh(user.id);
    logEvent({ actorId: user.id, actorName: user.username, type: 'auth.claim' });
    res.json({ ok: true, username: user.username, role: user.role, session, refresh });
  } catch (e) {
    fromException(res, e, 'auth.claim_failed', 'No se pudo activar la cuenta');
  }
});

app.post('/auth/logout', (req: Request, res: Response) => {
  const session = req.headers[SESSION_HEADER] as string | undefined;
  if (req.ecoUser) logEvent({ actorId: req.ecoUser.id, actorName: req.ecoUser.username, type: 'auth.logout' });
  destroySession(session);
  res.json({ ok: true });
});

// Borrar la PROPIA cuenta (requiere PIN). El admin borra otras vía /admin/users.
app.delete('/auth/user', async (req: Request, res: Response) => {
  const parsed = PinOnlySchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'auth.pin_required_delete', 'PIN requerido para borrar usuario');
  const me = req.ecoUser;
  if (!me) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  const ok = await verifyPin(me.id, parsed.data.pin);
  if (!ok) return errResponse(res, 401, 'auth.pin_wrong', 'PIN incorrecto');
  deleteUser(me.id);
  destroySession(req.headers[SESSION_HEADER] as string | undefined);
  res.json({ ok: true });
});

// Static del frontend cuando corre adentro de Electron empaquetado. Lo
// montamos ANTES de los middlewares de auth para que sirva el index.html y
// los assets (que GET sin headers especiales) sin pasar por la guardia de
// X-Eco-Client. Index automático para `/`.
const frontendDistEarly = process.env.ECO_FRONTEND_DIST;
const servesFrontend = !!frontendDistEarly && fsExistsSync(frontendDistEarly);
if (frontendDistEarly && fsExistsSync(frontendDistEarly)) {
  console.log(`[static] sirviendo frontend desde ${frontendDistEarly}`);
  app.use(express.static(frontendDistEarly, {
    index: 'index.html',
    // Assets con hash de contenido (App-XXXX.js, index-XXXX.css) son inmutables
    // → caché agresiva. Pero `index.html` NO debe cachearse: es quien apunta al
    // bundle actual, y si el browser lo retiene, un rebuild no llega nunca al
    // cliente (quedaba pegado en un bundle viejo → bugs ya arreglados persistían).
    // `sw.js` y `manifest.webmanifest` NO llevan hash en el nombre, así que
    // caen en la misma trampa que index.html: con `immutable` de un año el
    // service worker quedaría clavado para siempre y no habría forma de
    // publicarle una corrección a un cliente que ya lo instaló.
    setHeaders: (res, filePath) => {
      const base = filePath.replace(/\\/g, '/').split('/').pop() ?? '';
      if (base === 'index.html' || base === 'sw.js' || base === 'manifest.webmanifest') {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));
}

app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.headers['x-eco-client'] !== '1') {
    return errResponse(res, 400, 'http.client_header_required', 'Header X-Eco-Client requerido');
  }
  next();
});

// Identidad por request. Dos credenciales válidas (multi-tenant en la nube,
// backend local single-user):
//  1) ID token de Firebase (Authorization: Bearer <jwt>) → identidad del usuario
//     de la app. Se verifica contra las claves públicas de Google (sin
//     service-account). El uid resultante es la identidad; el rol admin/member es
//     un asunto del frontend (enforced por las Security Rules de Firestore).
//  2) Token de máquina (~/.eco/token) → transporte local de confianza para los
//     procesos sin login interactivo (MCP server stdio). Solo habilita los paths
//     MCP_FREE; el dueño se resuelve al "usuario de máquina" (último login).
// NUNCA se confía en un userId que mande el cliente.
app.use((req: Request, res: Response, next: NextFunction) => {
  if (AUTH_FREE_PATHS.has(req.path)) return next();
  const token = extractBearer(req.headers.authorization);

  // 1) Token de máquina (MCP / procesos locales).
  if (token && tokensMatch(authToken, token)) {
    if (isMcpFreePath(req.method, req.path)) {
      const uid = getMachineUser();
      if (uid) req.ecoUser = { id: uid, role: 'member', username: '' };
      return next();
    }
    return errResponse(res, 401, 'http.unauthorized', 'No autorizado');
  }

  // 2) ID token de Firebase (identidad de usuario de la app). Verificación async.
  void verifyFirebaseIdToken(token).then((verified) => {
    if (!verified) {
      // Paths MCP_FREE pueden entrar con el token de máquina; sin credencial válida, 401.
      return errResponse(res, 401, 'http.unauthorized', 'No autorizado');
    }
    setMachineUser(verified.uid);
    req.ecoUser = { id: verified.uid, role: 'member', username: verified.email ?? '' };
    next();
  }).catch(() => errResponse(res, 401, 'http.unauthorized', 'No autorizado'));
});

// Contexto por-request: corre el resto de la cadena dentro de un store con el
// userId de la sesión, para que los spawns de git (git-ops) usen la identidad
// de GitHub del usuario correcto sin threadear el userId por todos lados.
app.use((req: Request, _res: Response, next: NextFunction) => {
  runWithUser(req.ecoUser?.id, () => next());
});

// Guarda para endpoints "de host" (backup, workspace-config, admin legacy). En
// el backend local single-user basta con estar autenticado: la máquina sirve a
// UNA persona y el rol admin/member para datos compartidos lo enforce Firestore
// (Security Rules), no este backend. Mantiene el nombre para no tocar call sites.
function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.ecoUser) return errResponse(res, 401, 'http.unauthorized', 'No autorizado');
  next();
}

// Renueva la sesión interactiva a partir del REFRESH TOKEN por usuario (no del
// bearer compartido — eso era el agujero del modelo single-tenant). El frontend
// lo invoca de forma transparente cuando la sesión expiró por inactividad.
app.post('/auth/session', async (req: Request, res: Response) => {
  if (!hasAnyUser()) return errResponse(res, 400, 'auth.no_user', 'No hay usuario registrado');
  const raw = req.headers[REFRESH_HEADER] as string | undefined;
  const userId = await verifyRefresh(raw);
  if (!userId) return errResponse(res, 401, 'auth.refresh_invalid', 'Refresh inválido — iniciá sesión de nuevo');
  const user = getUser(userId);
  if (!user || user.disabled) return errResponse(res, 401, 'auth.refresh_invalid', 'Refresh inválido — iniciá sesión de nuevo');
  const session = createSession(user.id, user.role, user.username);
  res.json({ ok: true, username: user.username, role: user.role, session });
});

// Identidad del usuario de la sesión actual (para que el frontend re-derive
// username+role al recargar con una sesión válida).
app.get('/auth/me', (req: Request, res: Response) => {
  if (!req.ecoUser) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  res.json({ ok: true, id: req.ecoUser.id, username: req.ecoUser.username, role: req.ecoUser.role });
});

// ─── Admin: gestión de usuarios ──────────────────────────────────────────
const CreateMemberSchema = z.object({
  username: z.string().min(1).max(80),
  role: z.enum(['admin', 'member']).optional(),
});
const RoleSchema = z.object({ role: z.enum(['admin', 'member']) });
const GrantsSchema = z.object({ workspaces: z.array(z.string()).max(200) });
const ClaimSchema = z.object({ claimToken: z.string().min(10).max(200), pin: z.string().regex(/^\d{4,8}$/) });
const DisabledSchema = z.object({ disabled: z.boolean() });
const USER_ID_RE = /^[a-f0-9]{1,32}$/;

app.get('/admin/users', requireAdmin, (_req: Request, res: Response) => {
  const users = listUsers().map((s) => {
    const u = getUser(s.id);
    return { id: s.id, username: s.username, role: s.role, status: s.status, disabled: s.disabled, workspaceGrants: u?.workspaceGrants ?? [] };
  });
  res.json({ ok: true, users });
});

app.post('/admin/users', requireAdmin, async (req: Request, res: Response) => {
  const parsed = CreateMemberSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Datos inválidos');
  try {
    const { user, claimToken } = await createMember(parsed.data.username, (parsed.data.role ?? 'member') as Role);
    res.json({ ok: true, user: { id: user.id, username: user.username, role: user.role }, claimToken });
  } catch (e) {
    fromException(res, e, 'admin.create_failed', 'No se pudo crear el usuario');
  }
});

app.delete('/admin/users/:id', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!USER_ID_RE.test(id)) return errResponse(res, 400, 'admin.bad_id', 'Id inválido');
  if (req.ecoUser?.id === id) return errResponse(res, 400, 'admin.cant_delete_self', 'No podés borrar tu propia cuenta acá');
  deleteUser(id);
  res.json({ ok: true });
});

app.post('/admin/users/:id/role', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!USER_ID_RE.test(id)) return errResponse(res, 400, 'admin.bad_id', 'Id inválido');
  const parsed = RoleSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Rol inválido');
  if (req.ecoUser?.id === id && parsed.data.role !== 'admin') {
    return errResponse(res, 400, 'admin.cant_demote_self', 'No podés quitarte el rol admin a vos mismo');
  }
  try { setRole(id, parsed.data.role); res.json({ ok: true }); }
  catch (e) { fromException(res, e, 'admin.role_failed', 'No se pudo cambiar el rol'); }
});

app.post('/admin/users/:id/workspaces', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!USER_ID_RE.test(id)) return errResponse(res, 400, 'admin.bad_id', 'Id inválido');
  const parsed = GrantsSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Workspaces inválidos');
  try { setWorkspaceGrants(id, parsed.data.workspaces); res.json({ ok: true }); }
  catch (e) { fromException(res, e, 'admin.grants_failed', 'No se pudieron asignar los workspaces'); }
});

// Reseteo de PIN = emitir un token de activación nuevo (el admin no fija PINs).
app.post('/admin/users/:id/issue-claim', requireAdmin, async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!USER_ID_RE.test(id)) return errResponse(res, 400, 'admin.bad_id', 'Id inválido');
  try { const { claimToken } = await issueClaim(id); res.json({ ok: true, claimToken }); }
  catch (e) { fromException(res, e, 'admin.reset_failed', 'No se pudo generar el código'); }
});

app.post('/admin/users/:id/disabled', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!USER_ID_RE.test(id)) return errResponse(res, 400, 'admin.bad_id', 'Id inválido');
  const parsed = DisabledSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Valor inválido');
  if (req.ecoUser?.id === id && parsed.data.disabled) {
    return errResponse(res, 400, 'admin.cant_disable_self', 'No podés deshabilitar tu propia cuenta');
  }
  try { setDisabled(id, parsed.data.disabled); res.json({ ok: true }); }
  catch (e) { fromException(res, e, 'admin.disable_failed', 'No se pudo cambiar el estado'); }
});

// Vista "quién trabaja en qué" — solo admin. Agrega las bubbles de todos los
// usuarios + estado vivo de recursos (PTY corriendo, dev-server up) por bubble.
app.get('/admin/overview', requireAdmin, (_req: Request, res: Response) => {
  const all = getAllSnapshots();
  const ptyBubbles = new Set(runningPtyBubbleIds());
  const devByBubble = new Map<string, number>();
  for (const s of devServer.devListActive()) {
    devByBubble.set(s.bubbleId, (devByBubble.get(s.bubbleId) ?? 0) + 1);
  }
  const usersById = new Map(listUsers().map((u) => [u.id, u]));
  const users = Object.entries(all.byUser).map(([userId, bubbles]) => ({
    id: userId,
    username: usersById.get(userId)?.username ?? '—',
    role: usersById.get(userId)?.role ?? 'member',
    lastSync: all.lastSync[userId] ?? 0,
    bubbles: bubbles.map((b) => ({
      id: b.id, title: b.title, workspace: b.workspace, status: b.status,
      archived: b.archived, updatedAt: b.updatedAt,
      lastMsgPreview: b.lastMsgPreview ?? '',
      categoryIds: b.categoryIds ?? [],
      ptyRunning: ptyBubbles.has(b.id),
      devActive: (devByBubble.get(b.id) ?? 0) > 0,
    })),
  }));
  // Usuarios sin bubbles sincronizadas también aparecen (vacíos).
  for (const u of listUsers()) {
    if (!all.byUser[u.id]) users.push({ id: u.id, username: u.username, role: u.role, lastSync: 0, bubbles: [] });
  }
  res.json({ ok: true, users });
});

// Bitácora — solo admin. Eventos de sesión y agentes (quién hizo qué, dónde).
app.get('/admin/audit', requireAdmin, (req: Request, res: Response) => {
  const userId = typeof req.query.userId === 'string' && req.query.userId ? req.query.userId.slice(0, 128) : undefined;
  const typeRaw = typeof req.query.type === 'string' ? req.query.type : undefined;
  if (typeRaw && !AUDIT_EVENT_TYPES.includes(typeRaw as AuditEventType)) {
    return errResponse(res, 400, 'http.invalid_body', 'Tipo de evento inválido');
  }
  const since = req.query.since ? Number(req.query.since) : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : undefined;
  const events = queryEvents({
    userId,
    type: typeRaw as AuditEventType | undefined,
    since: Number.isFinite(since) ? Math.max(0, since!) : undefined,
    limit: Number.isFinite(limit) ? Math.min(1000, Math.max(1, Math.floor(limit!))) : undefined,
  });
  res.json({ ok: true, events });
});

// ─── Config por workspace (admin define, todos consumen) ──────────────────
// server: comando(s) de dev server por workspace; baseBranches: ramas favoritas.
// GET: cualquier sesión, filtrado a los workspaces que el usuario puede ver.
// POST: solo admin. El member consume (inicia server, elige rama) sin editar.
app.get('/workspace-config', (req: Request, res: Response) => {
  if (!req.ecoUser) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  const visible = workspacesForUser(req.ecoUser.id);
  res.json({ ok: true, configs: workspaceConfig.readAll(visible) });
});

const WorkspaceConfigPostSchema = z.object({
  workspace: z.string().min(1).max(4096),
  server: z.object({
    dual: z.boolean().optional(),
    main: z.string().max(2000).optional(),
    frontend: z.string().max(2000).optional(),
    backend: z.string().max(2000).optional(),
    alts: z.object({
      main: z.array(z.string().max(2000)).max(20).optional(),
      frontend: z.array(z.string().max(2000)).max(20).optional(),
      backend: z.array(z.string().max(2000)).max(20).optional(),
    }).optional(),
    // Validación fina (regex de nombre, prefijo ECO_, cap de 50) en normalizeEnv.
    env: z.record(z.string().max(128), z.string().max(4000))
      .refine((e) => Object.keys(e).length <= 50, 'demasiadas variables')
      .optional(),
  }).optional(),
  baseBranches: z.string().max(2000).optional(),
});
app.post('/workspace-config', requireAdmin, (req: Request, res: Response) => {
  const parsed = WorkspaceConfigPostSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const { workspace, server, baseBranches } = parsed.data;
  // El workspace debe pertenecer al universo permitido (admin = todos).
  if (!isAllowedWorkspace(workspace, req.ecoUser!.id)) {
    return errResponse(res, 400, 'wsp.not_allowed', 'Workspace no permitido');
  }
  const config = workspaceConfig.setFor(workspace, { server, baseBranches });
  res.json({ ok: true, workspace, config });
});

// ─── Sync cross-device: doc store por usuario ────────────────────────────
// El frontend hidrata todo su estado al loguear (GET) y guarda cada cambio
// (PUT, debounced). El push WS a los otros dispositivos lo hace el PUT. La
// identidad SIEMPRE sale de la sesión (req.ecoUser.id), nunca del cliente.
const DocPutSchema = z.object({
  key: z.string().min(1).max(200),
  value: z.unknown(),
  updatedAt: z.number(),
});
const DocDeleteSchema = z.object({ key: z.string().min(1).max(200) });

app.get('/user/docs', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  res.json({ ok: true, docs: listDocs(uid) });
});

app.put('/user/doc', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  const parsed = DocPutSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const { key, value, updatedAt } = parsed.data;
  const r = writeDoc(uid, key, value, updatedAt);
  // Push a los OTROS dispositivos del mismo usuario (sync en vivo). El que
  // originó la escritura ignora el eco por updatedAt.
  if (r.applied) broadcastToUser(uid, { type: 'doc_updated', key, value, updatedAt });
  res.json({ ok: true, applied: r.applied, updatedAt: r.updatedAt });
});

app.delete('/user/doc', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  const parsed = DocDeleteSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  deleteDoc(uid, parsed.data.key);
  broadcastToUser(uid, { type: 'doc_deleted', key: parsed.data.key });
  res.json({ ok: true });
});

app.get('/info', (req: Request, res: Response) => {
  res.json({
    workspaces: workspacesForUser(req.ecoUser?.id),
  });
});

app.get('/skills', (req: Request, res: Response) => {
  // listSkills reads project skills under <workspace>/.claude — only honor the
  // workspace if it's an allowed one (avoids reading arbitrary dirs); otherwise
  // fall back to user-level skills.
  const raw = typeof req.query.workspace === 'string' ? req.query.workspace : undefined;
  const workspace = raw && isAllowedWorkspace(raw) ? raw : undefined;
  res.json({ skills: listSkills(workspace), sources: config.skillSources });
});

const AddWorkspaceSchema = z.object({ path: z.string().min(1).max(4096) });

app.get('/workspaces', (req: Request, res: Response) => {
  // Backend local: la máquina sirve a UNA persona, así que cualquier usuario
  // autenticado puede gestionar sus carpetas (mismo criterio que `requireAdmin`).
  // El rol que manda el backend siempre es 'member'; el gating real de datos
  // compartidos lo hacen las Security Rules de Firestore, no este proceso.
  const canManage = !!req.ecoUser;
  res.json({
    workspaces: workspacesForUser(req.ecoUser?.id),
    fromEnv: canManage ? (process.env.ECO_WORKSPACES ?? process.env.ECO_WORKSPACE ?? '').split(',').map((s) => s.trim()).filter(Boolean) : [],
    editable: canManage ? readWorkspaceStore() : [],
  });
});

// Agregar/quitar carpetas: basta con estar autenticado (backend local). Antes
// exigía rol 'admin', pero el backend siempre marca 'member' → quedaba imposible
// de usar. Consistente con `requireAdmin` (resto de config compartida local).
app.post('/workspaces', requireAdmin, (req: Request, res: Response) => {
  const parsed = AddWorkspaceSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const result = addWorkspace(parsed.data.path);
  if (!result.ok) return res.status(400).json({ error: result.errorCode ?? 'wsp.add_failed', message: result.error });
  res.json({ ok: true, path: result.path, workspaces: config.workspaces });
});

app.delete('/workspaces', requireAdmin, (req: Request, res: Response) => {
  const parsed = AddWorkspaceSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  removeWorkspace(parsed.data.path);
  res.json({ ok: true, workspaces: config.workspaces });
});

const ApiKeyRequestSchema = z.object({
  key: z.string().min(8).max(400),
  validate: z.boolean().optional(),
});

app.get('/config/api-key', (_req: Request, res: Response) => {
  res.json({ hasKey: hasApiKey(), masked: maskedApiKey() });
});

// Estado completo de autenticación: CLI logueado + API key + cuál usa el SDK.
app.get('/config/claude-auth', (_req: Request, res: Response) => {
  res.json(getClaudeAuthStatus());
});

app.get('/config/claude-theme', (_req: Request, res: Response) => {
  res.json(currentClaudeTheme());
});

// Escribe el tema del CLI de Claude (recurso del host, como Folders).
const ClaudeThemeSchema = z.object({
  theme: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  fallback: z.enum(['dark', 'light']).default('dark'),
});
app.post('/config/claude-theme', requireAdmin, (req: Request, res: Response) => {
  const parsed = ClaudeThemeSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  try {
    const next = applyClaudeTheme(parsed.data.theme, parsed.data.fallback);
    res.json(next);
  } catch (e) {
    console.error('[claude-theme] write failed', e);
    errResponse(res, 500, 'claude_theme.write_failed', 'No se pudo escribir el tema de Claude');
  }
});

app.post('/config/api-key', async (req: Request, res: Response) => {
  const parsed = ApiKeyRequestSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  try {
    if (parsed.data.validate !== false) {
      const result = await validateApiKey(parsed.data.key);
      if (!result.ok) return errResponse(res, 400, 'apikey.invalid', result.error ?? 'Key inválida');
    }
    writeApiKey(parsed.data.key);
    res.json({ ok: true, masked: maskedApiKey() });
  } catch (e) {
    fromException(res, e, 'apikey.save_failed', 'Error guardando key');
  }
});

app.delete('/config/api-key', (_req: Request, res: Response) => {
  deleteApiKey();
  res.json({ ok: true });
});

// ─── Codex (CLI de OpenAI) ────────────────────────────────────────────────
// Espejo de los cuatro handlers de arriba. Endpoints explícitos en vez de un
// `?provider=`: el onboarding llama a los de Claude directo y no queremos
// tocarlo.

app.get('/config/codex-auth', (_req: Request, res: Response) => {
  res.json(getCodexAuthStatus());
});

app.get('/config/openai-key', (_req: Request, res: Response) => {
  res.json({ hasKey: hasKey('openai'), masked: maskedKey('openai') });
});

app.post('/config/openai-key', async (req: Request, res: Response) => {
  const parsed = ApiKeyRequestSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  try {
    if (parsed.data.validate !== false) {
      const result = await validateKey('openai', parsed.data.key);
      if (!result.ok) return errResponse(res, 400, 'apikey.invalid', result.error ?? 'Key inválida');
    }
    writeKey('openai', parsed.data.key);
    invalidateCodexAuthCache();
    res.json({ ok: true, masked: maskedKey('openai') });
  } catch (e) {
    fromException(res, e, 'apikey.save_failed', 'Error guardando key');
  }
});

app.delete('/config/openai-key', (_req: Request, res: Response) => {
  deleteKey('openai');
  invalidateCodexAuthCache();
  res.json({ ok: true });
});

// ─── Acceso remoto por Tailscale ──────────────────────────────────────────
// Publica ESTE backend (el mismo que sirve el frontend) en la tailnet, para
// entrar desde el celular sin levantar `serve:web` a mano. Recurso del
// anfitrión, así que va con requireAdmin como Folders o Integraciones.

app.get('/config/tailnet', requireAdmin, (_req: Request, res: Response) => {
  res.json(tailnet.tailnetStatus());
});

const TailnetConfigSchema = z.object({ enabled: z.boolean() });
app.post('/config/tailnet', requireAdmin, async (req: Request, res: Response) => {
  const parsed = TailnetConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.bad_request', 'Body inválido');
  }
  const { enabled } = parsed.data;
  tailnet.saveTailnetConfig({ enabled });
  if (enabled) {
    const st = await tailnet.startTailnet(config.port);
    // El toggle queda guardado igual: si Tailscale está apagado ahora, al
    // volver a abrir Eco con Tailscale corriendo se publica solo.
    return res.json(st);
  }
  tailnet.stopTailnet();
  res.json(tailnet.tailnetStatus());
});

// ─── Voz para leer respuestas (Piper en esta Mac, `local-tts.ts`) ───────
// /watch/tts lo usan el puente del reloj (hooks/useWatchSpeech.ts), la
// pregeneración y el botón de la burbuja, un tramo de texto por vez. La voz y el
// reloj son solo de macOS: en otro sistema estos endpoints responden 404.

const macOnly = (_req: Request, res: Response, next: () => void) => {
  if (process.platform !== 'darwin') return errResponse(res, 404, 'watch.unsupported', 'Solo disponible en macOS');
  next();
};

app.get('/config/watch-tts', requireAdmin, (_req: Request, res: Response) => {
  res.json(localTts.ttsStatus());
});

const WatchTtsSchema = z.object({
  text: z.string().trim().min(1).max(localTts.TTS_MAX_CHARS),
  voice: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  speed: z.number().min(0.5).max(2).default(1),
});
app.post('/watch/tts', macOnly, async (req: Request, res: Response) => {
  const parsed = WatchTtsSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.bad_request', 'Body inválido');
  try {
    const { audio, seconds, mime } = await localTts.synthesize(parsed.data.text, parsed.data.voice, parsed.data.speed);
    res.json({ ok: true, audio: audio.toString('base64'), seconds, mime });
  } catch (e) {
    if (e instanceof localTts.TtsError) return errResponse(res, e.status, e.code, e.message);
    fromException(res, e, 'tts.failed', 'No se pudo generar la voz');
  }
});

// ─── Evitar que la Mac duerma (macOS) ─────────────────────────────────────
// Recurso del anfitrión como Tailnet o Folders → requireAdmin. En Win/Linux
// devuelve supported:false y la UI esconde el control.

app.get('/config/nosleep', requireAdmin, async (_req: Request, res: Response) => {
  res.json(await nosleep.noSleepStatus());
});

const NoSleepConfigSchema = z.object({ enabled: z.boolean() });
app.post('/config/nosleep', requireAdmin, async (req: Request, res: Response) => {
  const parsed = NoSleepConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.bad_request', 'Body inválido');
  }
  res.json(await nosleep.setNoSleep(parsed.data.enabled));
});

// ─── GitHub credentials (PAT) ─────────────────────────────────────────────
// El user puede configurar su PAT en Settings/Onboarding. Si está, Eco lo
// usa con prioridad sobre `gh auth login` y `git config user.*`.

app.get('/config/github', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  const c = readGithubCredentials(uid);
  if (!c) {
    return res.json({ hasCredentials: false });
  }
  res.json({
    hasCredentials: true,
    username: c.username,
    email: c.email,
    maskedPat: maskedGithubPat(uid),
    validatedAt: c.validatedAt,
  });
});

const GithubConfigSchema = z.object({
  pat: z.string().min(10).max(400),
  // Opcional: si el PAT valida pero GitHub oculta el email del user, el
  // frontend lo pide al user y lo manda en este field.
  email: z.string().email().max(300).optional(),
});
app.post('/config/github', async (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  const parsed = GithubConfigSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const { pat, email: emailOverride } = parsed.data;
  const v = await validateGithubPat(pat);
  if (!v.ok) {
    const code = v.status === 401 ? 'github.invalid_pat' : 'github.network';
    return res.status(v.status === 401 ? 401 : 502).json({ error: code, message: v.error });
  }
  // Email: si GitHub lo devuelve, lo usamos; sino requerimos override.
  const effectiveEmail = v.email ?? emailOverride ?? '';
  if (!effectiveEmail) {
    return res.status(400).json({
      error: 'github.email_required',
      message: 'GitHub oculta tu email — ingresalo manualmente',
      login: v.login,
    });
  }
  try {
    writeGithubCredentials(uid, {
      username: v.login,
      email: effectiveEmail,
      pat,
      validatedAt: Date.now(),
    });
    res.json({
      ok: true,
      username: v.login,
      email: effectiveEmail,
      maskedPat: maskedGithubPat(uid),
      validatedAt: Date.now(),
    });
  } catch (e) {
    fromException(res, e, 'github.save_failed', 'Error guardando credenciales');
  }
});

app.delete('/config/github', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  deleteGithubCredentials(uid);
  res.json({ ok: true });
});

// Status del binario `gh` en el sistema — usado por Onboarding y Settings
// para avisar al user si la sub-pestaña PRs va a funcionar. El PAT no lo
// reemplaza, hay que tener `gh` instalado.
app.get('/config/gh-status', async (_req: Request, res: Response) => {
  res.json(await gitOps.ghStatus());
});

// MCP server registration en Claude Code. Settings → Integraciones permite
// al user instalar/desinstalar el MCP "eco" con un click — delegamos al
// binario `claude` para no parsear ~/.claude.json directamente.
app.get('/config/mcp', async (_req: Request, res: Response) => {
  try {
    const status = await mcpConfig.getMcpStatus();
    res.json({ ok: true, ...status });
  } catch (e) {
    fromException(res, e, 'mcp.status_failed', 'No se pudo consultar el estado del MCP');
  }
});

app.post('/config/mcp', async (_req: Request, res: Response) => {
  try {
    const r = await mcpConfig.installMcp();
    if (!r.ok) return errResponse(res, 400, r.code, r.message);
    const status = await mcpConfig.getMcpStatus();
    res.json({ ok: true, ...status });
  } catch (e) {
    fromException(res, e, 'mcp.install_failed', 'No se pudo instalar el MCP');
  }
});

app.delete('/config/mcp', async (_req: Request, res: Response) => {
  try {
    const r = await mcpConfig.uninstallMcp();
    if (!r.ok) return errResponse(res, 400, r.code, r.message);
    const status = await mcpConfig.getMcpStatus();
    res.json({ ok: true, ...status });
  } catch (e) {
    fromException(res, e, 'mcp.uninstall_failed', 'No se pudo desinstalar el MCP');
  }
});

// Conector público del MCP para claude.ai (Tailscale Funnel :8443 + OAuth). Ver
// mcp-public.ts. El toggle manda la API key web de Firebase (pública) porque el
// backend no la tiene y la página de autorización la necesita para el login.
app.get('/config/mcp-public', requireAdmin, (_req: Request, res: Response) => {
  res.json(mcpPublic.mcpPublicStatus());
});

const McpPublicConfigSchema = z.object({
  enabled: z.boolean(),
  firebaseApiKey: z.string().max(100).optional(),
});
app.post('/config/mcp-public', requireAdmin, async (req: Request, res: Response) => {
  const parsed = McpPublicConfigSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.bad_request', 'Body inválido');
  const { enabled, firebaseApiKey } = parsed.data;
  if (firebaseApiKey !== undefined && !mcpPublic.isValidFirebaseApiKey(firebaseApiKey)) {
    return errResponse(res, 400, 'http.bad_request', 'API key de Firebase inválida');
  }
  const prev = mcpPublic.readMcpPublicConfig();
  const key = firebaseApiKey ?? prev.firebaseApiKey;
  mcpPublic.saveMcpPublicConfig({ enabled, ...(key ? { firebaseApiKey: key } : {}) });
  res.json(enabled ? await mcpPublic.startMcpPublic() : await mcpPublic.stopMcpPublic());
});

app.post('/config/mcp-public/revoke', requireAdmin, async (_req: Request, res: Response) => {
  res.json(await mcpPublic.revokeAllMcpPublic());
});

const McpPublicLoginSchema = z.object({
  email: z.string().min(3).max(320),
  password: z.string().min(1).max(512),
});
app.post('/mcp-public/login', async (req: Request, res: Response) => {
  const parsed = McpPublicLoginSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'login.invalid', 'Credenciales inválidas');
  const r = await mcpPublic.verifyOwnerLogin(parsed.data.email, parsed.data.password);
  if (!r.ok) return errResponse(res, r.status, r.code, r.message);
  res.json({ ok: true });
});

// Silenciar warning de "import no usado" para hasGithubCredentials —
// se exporta del store para uso futuro (verificación inline en endpoints).
void hasGithubCredentials;

// Cache + in-flight dedup para `/file/changes`. El Dashboard pollea TODAS
// las burbujas y la FilesPanel pollea LA activa, así que pollers concurrentes
// suelen pegar al mismo key — sin esto, spawneamos N veces git status para
// el mismo worktree en cada tick.
type FileChangesPayload = {
  workspace: string;
  files: { path: string; change: 'created' | 'modified' | 'deleted' | 'renamed'; unstaged: boolean }[];
  git: boolean;
};
const fileChangesCache = new Map<string, { result: FileChangesPayload; ts: number }>();
const fileChangesInFlight = new Map<string, Promise<FileChangesPayload>>();
const FILE_CHANGES_CACHE_MS = 300;

// Spawn helper que captura stdout como string. Usado por status + check-ignore.
function gitCapture(cwd: string, args: string[], stdin?: string, timeoutMs = 5000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    import('node:child_process').then(({ spawn }) => {
      // Consultas de solo lectura: GIT_OPTIONAL_LOCKS=0 evita que el status/diff
      // del polling tome el index.lock y haga fallar un checkout del usuario.
      const proc = spawn('git', ['-C', cwd, ...args], { timeout: timeoutMs, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
      let out = '';
      proc.stdout.on('data', (d) => { out += d.toString(); });
      proc.on('close', (code) => resolve({ ok: code === 0 || code === 1, out })); // 1 = "ningún match" para check-ignore
      proc.on('error', () => resolve({ ok: false, out: '' }));
      if (stdin !== undefined) {
        try { proc.stdin.end(stdin); } catch { /* noop */ }
      }
    });
  });
}

async function computeFileChanges(effective: string): Promise<FileChangesPayload> {
  const status = await gitCapture(effective, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (!status.ok) return { workspace: effective, files: [], git: false };

  const files: FileChangesPayload['files'] = [];
  const untrackedPaths: string[] = [];
  for (const line of status.out.split('\n')) {
    if (!line) continue;
    const xy = line.slice(0, 2);
    const workCh = xy[1];
    const path = line.slice(3).trim();
    if (!path) continue;
    let change: FileChangesPayload['files'][number]['change'];
    if (xy === '??' || xy.includes('A')) change = 'created';
    else if (xy.includes('D')) change = 'deleted';
    else if (xy.includes('R')) change = 'renamed';
    else change = 'modified';
    const unstaged = xy === '??' || (workCh !== undefined && workCh !== ' ');
    const finalPath = path.includes(' -> ') ? path.split(' -> ').pop()! : path;
    files.push({ path: finalPath, change, unstaged });
    if (xy === '??') untrackedPaths.push(finalPath);
  }

  // Filtrar archivos UNTRACKED que matchean reglas de .gitignore. Los
  // tracked NO se filtran aunque matcheen — siguen siendo cambios reales
  // que git reporta y bloquearían operaciones (merge/checkout). Si los
  // ocultamos, el user ve "sin cambios" en la UI pero git aborta al
  // intentar cambiar de branch sin poder explicarse por qué.
  let filteredFiles = files;
  if (untrackedPaths.length > 0) {
    const stdin = untrackedPaths.join('\0') + '\0';
    const r = await gitCapture(effective, ['check-ignore', '--no-index', '-z', '--stdin'], stdin);
    if (r.ok && r.out) {
      const ignored = new Set(r.out.split('\0').filter(Boolean));
      if (ignored.size > 0) {
        filteredFiles = files.filter((f) => !ignored.has(f.path));
      }
    }
  }

  // Detectar archivos con flags skip-worktree (S) o assume-unchanged (h).
  // Esos archivos NO aparecen en `git status` aunque tengan cambios reales
  // — pero git detiene merge/checkout cuando difieren del HEAD. Si no los
  // exponemos al user, el merge falla con un mensaje incomprensible
  // ("Your local changes... would be overwritten by merge") sin que aparezca
  // nada en la UI para resolver. Los listamos como `modified` aparte para
  // que el user pueda commitear/discartar/stashear.
  const ls = await gitCapture(effective, ['ls-files', '-v']);
  if (ls.ok && ls.out) {
    const alreadyListed = new Set(filteredFiles.map((f) => f.path));
    for (const line of ls.out.split('\n')) {
      if (!line) continue;
      // Formato: `<flag> <path>`, ej. "S gulp/serve.js" o "h foo.txt".
      // S = skip-worktree, h = assume-unchanged (minúscula). H/M etc. son
      // normales (tracked sin flag) — no nos interesan acá.
      const m = /^([SH]|[hms])\s+(.+)$/.exec(line);
      if (!m) continue;
      const flag = m[1]!;
      if (flag !== 'S' && flag !== 'h') continue;
      const path = m[2]!;
      if (alreadyListed.has(path)) continue;
      // Verificar que efectivamente difiere de HEAD — sin esto listaríamos
      // todos los skip-worktree aunque no tengan cambios reales. `git diff
      // --quiet` retorna exit 1 si hay diferencias, 0 si está clean.
      const hasDiff = await new Promise<boolean>((resolve) => {
        import('node:child_process').then(({ spawn }) => {
          const p = spawn('git', ['-C', effective, 'diff', '--quiet', '--', path], { timeout: 4000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
          p.on('close', (code) => resolve(code === 1));
          p.on('error', () => resolve(false));
        });
      });
      if (hasDiff) {
        filteredFiles.push({ path, change: 'modified', unstaged: true });
      }
    }
  }

  return { workspace: effective, files: filteredFiles, git: true };
}

app.get('/file/changes', async (req: Request, res: Response) => {
  const workspace = typeof req.query.workspace === 'string' ? req.query.workspace : '';
  const bubbleId = typeof req.query.bubbleId === 'string' ? req.query.bubbleId : '';
  if (!workspace) return res.json({ workspace: '', files: [], git: false });
  if (!isAllowedWorkspace(workspace)) {
    return errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
  }
  const effective = bubbleId ? ensureWorktree(bubbleId, workspace) : workspace;
  const key = effective;
  const now = Date.now();
  // Cache hot: si tenemos resultado fresco, lo devolvemos sin tocar git.
  const cached = fileChangesCache.get(key);
  if (cached && now - cached.ts < FILE_CHANGES_CACHE_MS) {
    return res.json(cached.result);
  }
  // Dedup in-flight: si ya hay una request corriendo para esta key, esperamos
  // su resultado en lugar de spawnear otro git.
  let pending = fileChangesInFlight.get(key);
  if (!pending) {
    pending = computeFileChanges(effective).then((result) => {
      fileChangesCache.set(key, { result, ts: Date.now() });
      fileChangesInFlight.delete(key);
      return result;
    });
    fileChangesInFlight.set(key, pending);
  }
  try {
    const result = await pending;
    res.json(result);
  } catch {
    res.json({ workspace: effective, files: [], git: false });
  }
});

function invalidateFileChanges(dir: string) {
  fileChangesCache.delete(dir);
}

app.post('/file/discard', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const path = typeof req.body?.path === 'string' ? req.body.path : '';
  if (!path) return errResponse(res, 400, 'http.invalid_body', 'path requerido');
  const result = gitOps.discardFile(dir, path);
  invalidateFileChanges(dir);
  res.json(result);
});

// Review estilo Cursor: revertir UN solo hunk del unified diff.
app.post('/file/revert-hunk', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const path = typeof req.body?.path === 'string' ? req.body.path : '';
  const hunkText = typeof req.body?.hunkText === 'string' ? req.body.hunkText : '';
  if (!path) return errResponse(res, 400, 'http.invalid_body', 'path requerido');
  if (!hunkText) return errResponse(res, 400, 'http.invalid_body', 'hunkText requerido');
  // Cap defensivo: un hunk razonable no debería pasar de 100 KB.
  if (hunkText.length > 100_000) return errResponse(res, 400, 'http.invalid_body', 'hunk demasiado grande');
  const result = gitOps.revertHunk(dir, path, hunkText);
  invalidateFileChanges(dir);
  res.json(result);
});

// Aceptar UN hunk (git apply --cached). Lo staged-ea → desaparece del diff
// unstaged hasta que el agente vuelva a tocar el archivo.
app.post('/file/accept-hunk', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const path = typeof req.body?.path === 'string' ? req.body.path : '';
  const hunkText = typeof req.body?.hunkText === 'string' ? req.body.hunkText : '';
  if (!path) return errResponse(res, 400, 'http.invalid_body', 'path requerido');
  if (!hunkText) return errResponse(res, 400, 'http.invalid_body', 'hunkText requerido');
  if (hunkText.length > 100_000) return errResponse(res, 400, 'http.invalid_body', 'hunk demasiado grande');
  const result = gitOps.acceptHunk(dir, path, hunkText);
  invalidateFileChanges(dir);
  res.json(result);
});

// Aceptar archivo entero (git add). Idem efecto: queda staged.
app.post('/file/accept', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const path = typeof req.body?.path === 'string' ? req.body.path : '';
  if (!path) return errResponse(res, 400, 'http.invalid_body', 'path requerido');
  const result = gitOps.acceptFile(dir, path);
  invalidateFileChanges(dir);
  res.json(result);
});

// Contenido completo del archivo — útil para mostrar el archivo entero
// con highlight de las líneas modificadas, además del diff puro.
app.post('/file/contents', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const path = typeof req.body?.path === 'string' ? req.body.path : '';
  if (!path) return errResponse(res, 400, 'http.invalid_body', 'path requerido');
  res.json(gitOps.readFileContents(dir, path));
});

app.post('/file/diff', async (req: Request, res: Response) => {
  const parsed = DiffRequestSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  try {
    const result = await fileDiff(parsed.data);
    res.json(result);
  } catch (err) {
    console.error('[file/diff]', err);
    const status = (err as { httpStatus?: number }).httpStatus ?? 500;
    // Git/file error messages are dev-facing and useful; we never send stack traces.
    const message = err instanceof Error ? err.message : 'Error';
    res.status(status).json({ error: 'file.diff_failed', message });
  }
});

// ─── Filesystem (tab Archivos) ─────────────────────────────────────────────
// /fs/tree, /file/save, /fs/search, /file/raw. Usan resolveSafePath para
// validar paths. Los endpoints /file/* viejos siguen con su validación
// inline en git-ops.ts — no se tocan acá.

const FsTreeSchema = z.object({
  bubbleId: z.string().min(1).max(128).optional(),
  workspace: z.string().min(1).max(4096),
  path: z.string().max(4096).optional().default(''),
  maxDepth: z.number().int().min(1).max(6).optional().default(3),
  includeHidden: z.boolean().optional().default(false),
});
app.post('/fs/tree', (req: Request, res: Response) => {
  const parsed = FsTreeSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const { workspace, bubbleId, path: subPath, maxDepth, includeHidden } = parsed.data;
  if (!isAllowedWorkspace(workspace)) {
    return errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
  }
  const workdir = bubbleId ? ensureWorktree(bubbleId, workspace) : workspace;
  const safe = resolveSafePath(workdir, subPath);
  if (!safe.ok) return errResponse(res, 400, safe.code, safe.error);
  const result = listTree({ workdir, subPath: safe.rel, maxDepth, includeHidden });
  res.json(result);
});

const FileSaveSchema = z.object({
  bubbleId: z.string().min(1).max(128).optional(),
  workspace: z.string().min(1).max(4096),
  path: z.string().min(1).max(4096),
  content: z.string().max(2 * 1024 * 1024),  // 2MB hard cap
  expectedMtime: z.number().optional(),
});
// Archivo soltado sobre la terminal desde un cliente remoto: cuerpo binario,
// nombre en X-Eco-Filename (URI-encoded). Devuelve la ruta en este host.
app.post(
  '/terminal/drop',
  express.raw({ type: () => true, limit: DROP_MAX_BYTES }),
  (req: Request, res: Response) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return errResponse(res, 400, 'http.invalid_body', 'Archivo vacío');
    }
    let name = 'archivo';
    try { name = decodeURIComponent(String(req.header('x-eco-filename') ?? '')) || name; } catch { /* nombre mal codificado: default */ }
    try {
      res.json({ ok: true, path: saveDroppedFile(name, body) });
    } catch (e) {
      console.error('[terminal/drop] no se pudo guardar', e);
      return fromException(res, e, 'fs.write_failed', 'No se pudo guardar el archivo');
    }
  },
);

app.post('/file/save', (req: Request, res: Response) => {
  const parsed = FileSaveSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const { workspace, bubbleId, path: relPath, content, expectedMtime } = parsed.data;
  if (!isAllowedWorkspace(workspace)) {
    return errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
  }
  const workdir = bubbleId ? ensureWorktree(bubbleId, workspace) : workspace;
  const safe = resolveSafePath(workdir, relPath);
  if (!safe.ok) return errResponse(res, 400, safe.code, safe.error);
  // Optimistic concurrency: si viene expectedMtime y el archivo existe con
  // mtime distinto, alguien (agente, editor externo) lo modificó por debajo.
  // Devolvemos berr.fs.stale para que el frontend ofrezca Recargar/Sobrescribir.
  let currentMtime: number | null = null;
  if (fsExistsSync(safe.abs)) {
    try { currentMtime = statSync(safe.abs).mtimeMs; } catch { currentMtime = null; }
    if (typeof expectedMtime === 'number' && currentMtime !== null && currentMtime !== expectedMtime) {
      return res.status(409).json({ error: 'fs.stale', message: 'El archivo cambió fuera del editor', currentMtime });
    }
  }
  try {
    mkdirSync(path.dirname(safe.abs), { recursive: true });
    writeFileSync(safe.abs, content, 'utf8');
    const stat = statSync(safe.abs);
    invalidateFileChanges(workdir);
    res.json({ ok: true, mtime: stat.mtimeMs, bytes: Buffer.byteLength(content, 'utf8') });
  } catch (e) {
    return fromException(res, e, 'fs.write_failed', 'No se pudo guardar el archivo');
  }
});

const FsSearchSchema = z.object({
  bubbleId: z.string().min(1).max(128).optional(),
  workspace: z.string().min(1).max(4096),
  query: z.string().min(1).max(500),
  regex: z.boolean().optional().default(false),
  caseSensitive: z.boolean().optional().default(false),
  includePattern: z.string().max(200).optional(),
  maxResults: z.number().int().min(1).max(2000).optional().default(500),
  wholeWord: z.boolean().optional().default(false),
});
app.post('/fs/search', async (req: Request, res: Response) => {
  const parsed = FsSearchSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const { workspace, bubbleId, query, regex, caseSensitive, includePattern, maxResults, wholeWord } = parsed.data;
  if (!isAllowedWorkspace(workspace)) {
    return errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
  }
  const workdir = bubbleId ? ensureWorktree(bubbleId, workspace) : workspace;
  // Validar que el workdir existe (resolveSafePath con relPath='' lo cubre).
  const safe = resolveSafePath(workdir, '');
  if (!safe.ok) return errResponse(res, 400, safe.code, safe.error);
  const result = await searchInWorkspace({
    workdir: safe.abs,
    query,
    regex,
    caseSensitive,
    includePattern,
    maxResults,
    wholeWord,
  });
  if (!result.ok) {
    const status = result.code === 'search.timeout' ? 504 : 500;
    return res.status(status).json({ error: result.code, message: result.error });
  }
  res.json(result);
});

// Sirve archivos binarios (imágenes principalmente) para preview en la tab
// Archivos. Validación: extensión en whitelist + size cap + auth normal.
const RAW_ALLOWED_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
};
const RAW_MAX_SIZE = 5 * 1024 * 1024;
app.get('/file/raw', (req: Request, res: Response) => {
  const workspace = typeof req.query.workspace === 'string' ? req.query.workspace : '';
  const bubbleId = typeof req.query.bubbleId === 'string' ? req.query.bubbleId : '';
  const relPath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!workspace || !relPath) {
    return errResponse(res, 400, 'http.invalid_body', 'workspace y path requeridos');
  }
  if (!isAllowedWorkspace(workspace)) {
    return errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
  }
  const workdir = bubbleId ? ensureWorktree(bubbleId, workspace) : workspace;
  const safe = resolveSafePath(workdir, relPath);
  if (!safe.ok) return errResponse(res, 400, safe.code, safe.error);
  const ext = path.extname(safe.abs).toLowerCase();
  const mime = RAW_ALLOWED_EXT[ext];
  if (!mime) {
    return errResponse(res, 415, 'fs.unsupported_media', 'Tipo de archivo no soportado');
  }
  if (!fsExistsSync(safe.abs)) {
    return errResponse(res, 404, 'fs.not_found', 'Archivo no encontrado');
  }
  let size: number;
  try { size = statSync(safe.abs).size; } catch { return errResponse(res, 404, 'fs.not_found', 'Archivo no encontrado'); }
  if (size > RAW_MAX_SIZE) {
    return errResponse(res, 413, 'fs.too_large', 'Archivo demasiado grande');
  }
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', String(size));
  res.setHeader('Cache-Control', 'private, max-age=60');
  const stream = createReadStream(safe.abs);
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
  });
  stream.pipe(res);
});

// ─── Git ops por burbuja (operan dentro del worktree de la burbuja) ────────
function effectiveWorkspaceFromReq(req: Request, res: Response): string | null {
  const workspace = (typeof req.body?.workspace === 'string' ? req.body.workspace : null)
    ?? (typeof req.query.workspace === 'string' ? req.query.workspace : null);
  const bubbleId = (typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : null)
    ?? (typeof req.query.bubbleId === 'string' ? req.query.bubbleId : null);
  if (!workspace) {
    errResponse(res, 400, 'http.invalid_body', 'workspace requerido');
    return null;
  }
  if (!isAllowedWorkspace(workspace)) {
    errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
    return null;
  }
  return bubbleId ? ensureWorktree(bubbleId, workspace) : workspace;
}

app.get('/git/branches', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  res.json(gitOps.listBranches(dir));
});

// Crear el worktree de una burbuja con un baseBranch opcional. Idempotente:
// si ya existe el worktree para ese bubbleId, no toca nada. Usado por la
// UI cuando crea una burbuja con workspace git, para que el user pueda
// elegir desde qué rama parte el worktree (típicamente "main" o feature
// branches favoritos configurados por workspace).
const WorktreeCreateSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  workspace: z.string().min(1).max(4096),
  baseBranch: z.string().min(1).max(256).optional(),
});
app.post('/worktree/create', (req: Request, res: Response) => {
  const parsed = WorktreeCreateSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const { bubbleId, workspace, baseBranch } = parsed.data;
  if (!isAllowedWorkspace(workspace)) {
    return errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
  }
  const path = ensureWorktree(bubbleId, workspace, baseBranch);
  res.json({ ok: true, path, baseBranch: baseBranch ?? null });
});

// Valid git ref name (branch/tag): no shell metachars, spaces or path tricks.
const BRANCH_RE = /^[A-Za-z0-9._\-/]{1,256}$/;

app.post('/git/checkout', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const branch = typeof req.body?.branch === 'string' ? req.body.branch : '';
  const create = req.body?.create === true;
  const rawMode = typeof req.body?.mode === 'string' ? req.body.mode : 'plain';
  const mode: gitOps.CheckoutMode = (rawMode === 'carry' || rawMode === 'discard') ? rawMode : 'plain';
  if (!BRANCH_RE.test(branch)) return errResponse(res, 400, 'http.invalid_body', 'invalid branch name');
  const takeOverFrom = parseTakeOverFrom(req, res);
  if (takeOverFrom === null) return;
  sendCheckoutResult(req, res, await gitOps.checkoutBranch(dir, branch, create, mode, takeOverFrom));
});

// Worktree que el user confirmó liberar (diálogo "Mover a esta burbuja").
// undefined = no vino; null = inválido (ya respondió 400).
function parseTakeOverFrom(req: Request, res: Response): string | undefined | null {
  const raw = req.body?.takeOverFrom;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw || raw.length > 1024) {
    errResponse(res, 400, 'http.invalid_body', 'takeOverFrom inválido');
    return null;
  }
  return raw;
}

// El título de la bubble que tiene la rama ayuda a decidir en el diálogo.
function sendCheckoutResult(req: Request, res: Response, result: gitOps.GitActionResult): void {
  if (!result.ok && result.holder?.bubbleId) {
    const holderBubble = findBubble(result.holder.bubbleId, req.ecoUser?.id);
    res.json({ ...result, holderTitle: holderBubble?.title, holderArchived: holderBubble?.archived });
    return;
  }
  res.json(result);
}

app.post('/git/pull', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  res.json(gitOps.pull(dir));
});

app.post('/git/fetch', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  res.json(gitOps.fetch(dir));
});

app.post('/git/push', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  res.json(gitOps.push(dir));
});

app.post('/git/rename-branch', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const newName = typeof req.body?.newName === 'string' ? req.body.newName : '';
  if (!BRANCH_RE.test(newName)) return errResponse(res, 400, 'http.invalid_body', 'invalid branch name');
  res.json(gitOps.renameBranch(dir, newName));
});

app.post('/git/commit-suggest', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const context = typeof req.body?.context === 'string' ? req.body.context : '';
  if (context.length > 5000) return errResponse(res, 400, 'http.invalid_body', 'context too long');
  res.json(gitOps.suggestCommitMessage(dir, context));
});

app.post('/git/commit', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  if (!message) return errResponse(res, 400, 'http.invalid_body', 'message requerido');
  if (message.length > 10_000) return errResponse(res, 400, 'http.invalid_body', 'message too long');
  res.json(gitOps.commitWithMessage(dir, message));
});

// Pull requests del repo (vía gh CLI). El user hace click en uno y se le
// ofrece checkoutear esa rama en el worktree del agente para revisar.
app.get('/git/prs', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  res.json(await gitOps.listPullRequests(dir));
});

app.post('/git/pr/checkout', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const num = Number(req.body?.number);
  if (!Number.isFinite(num) || num < 1) return errResponse(res, 400, 'http.invalid_body', 'number requerido');
  const takeOverFrom = parseTakeOverFrom(req, res);
  if (takeOverFrom === null) return;
  sendCheckoutResult(req, res, await gitOps.checkoutPullRequest(dir, num, takeOverFrom));
});

// Detalle completo de un PR: descripción + comentarios + reviews + commits.
// Usado por la sub-pestaña PRs del tab Git cuando el user clickea "Ver detalle".
app.get('/git/pr/details', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const num = Number(req.query.number);
  if (!Number.isFinite(num) || num < 1) return errResponse(res, 400, 'http.invalid_body', 'number requerido');
  res.json(await gitOps.pullRequestDetails(dir, num));
});

// PR asociado a la rama actual del worktree (si lo hay). Lo consume el
// banner del chat para mostrar "estás en el PR #N" + acciones merge/close.
app.get('/git/pr/current', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  res.json(await gitOps.currentPullRequest(dir));
});

app.post('/git/pr/merge', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const num = Number(req.body?.number);
  if (!Number.isFinite(num) || num < 1) return errResponse(res, 400, 'http.invalid_body', 'number requerido');
  const rawMethod = typeof req.body?.method === 'string' ? req.body.method : 'merge';
  const method: 'merge' | 'squash' | 'rebase' =
    rawMethod === 'squash' || rawMethod === 'rebase' ? rawMethod : 'merge';
  res.json(await gitOps.mergePullRequest(dir, num, method));
});

// Saca el PR de draft ("Ready for review"). GitHub bloquea el merge de un
// draft, así que este es el paso previo al botón de merge.
app.post('/git/pr/ready', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const num = Number(req.body?.number);
  if (!Number.isFinite(num) || num < 1) return errResponse(res, 400, 'http.invalid_body', 'number requerido');
  res.json(await gitOps.readyPullRequest(dir, num));
});

app.post('/git/pr/close', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const num = Number(req.body?.number);
  if (!Number.isFinite(num) || num < 1) return errResponse(res, 400, 'http.invalid_body', 'number requerido');
  const comment = typeof req.body?.comment === 'string' ? req.body.comment : undefined;
  if (comment !== undefined && comment.length > 5000) return errResponse(res, 400, 'http.invalid_body', 'comment too long');
  res.json(await gitOps.closePullRequest(dir, num, comment));
});

// ─── Git history (log + show) ─────────────────────────────────────────────
app.get('/git/log', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const branch = typeof req.query.branch === 'string' ? req.query.branch : undefined;
  const pathFilter = typeof req.query.path === 'string' ? req.query.path : undefined;
  if (branch !== undefined && !BRANCH_RE.test(branch)) return errResponse(res, 400, 'http.invalid_body', 'invalid branch name');
  if (pathFilter !== undefined && pathFilter.length > 4096) return errResponse(res, 400, 'http.invalid_body', 'path too long');
  const limitRaw = Number(req.query.limit);
  const skipRaw = Number(req.query.skip);
  const all = req.query.all === '1' || req.query.all === 'true';
  res.json(gitHistory.gitLog(dir, {
    branch,
    path: pathFilter,
    // Clamp to sane bounds so a client can't request an unbounded log scan.
    limit: Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.floor(limitRaw))) : undefined,
    skip: Number.isFinite(skipRaw) ? Math.max(0, Math.floor(skipRaw)) : undefined,
    all,
  }));
});

const SHA_RE = /^[0-9a-fA-F]{4,40}$/;
app.get('/git/show', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const sha = typeof req.query.sha === 'string' ? req.query.sha : '';
  if (!SHA_RE.test(sha)) return errResponse(res, 400, 'http.invalid_body', 'invalid sha');
  res.json(gitHistory.gitShow(dir, sha));
});

// ─── Git ops avanzadas (cherry-pick, merge, revert, reset, abort/continue) ─
const CherryPickSchema = z.object({
  workspace: z.string().min(1).max(4096),
  bubbleId: z.string().max(128).optional(),
  shas: z.array(z.string().min(4).max(40)).min(1).max(50),
});
app.post('/git/cherry-pick', (req: Request, res: Response) => {
  const parsed = CherryPickSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const result = gitAdv.cherryPick(dir, parsed.data.shas);
  invalidateFileChanges(dir);
  res.json(result);
});

const MergeSchema = z.object({
  workspace: z.string().min(1).max(4096),
  bubbleId: z.string().max(128).optional(),
  source: z.string().min(1).max(256),
  noFf: z.boolean().optional(),
  squash: z.boolean().optional(),
  message: z.string().max(500).optional(),
});
app.post('/git/merge', (req: Request, res: Response) => {
  const parsed = MergeSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const { source, noFf, squash, message } = parsed.data;
  const result = gitAdv.mergeBranch(dir, source, { noFf, squash, message });
  invalidateFileChanges(dir);
  res.json(result);
});

const RevertSchema = z.object({
  workspace: z.string().min(1).max(4096),
  bubbleId: z.string().max(128).optional(),
  sha: z.string().min(4).max(40),
});
app.post('/git/revert', (req: Request, res: Response) => {
  const parsed = RevertSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const result = gitAdv.revertCommit(dir, parsed.data.sha);
  invalidateFileChanges(dir);
  res.json(result);
});

const ResetSchema = z.object({
  workspace: z.string().min(1).max(4096),
  bubbleId: z.string().max(128).optional(),
  ref: z.string().min(1).max(256),
  mode: z.enum(['soft', 'mixed', 'hard']),
  force: z.boolean().optional(),
});
app.post('/git/reset', (req: Request, res: Response) => {
  const parsed = ResetSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const { ref, mode, force } = parsed.data;
  const result = gitAdv.resetTo(dir, ref, mode, !!force);
  invalidateFileChanges(dir);
  res.json(result);
});

const OpSchema = z.object({
  workspace: z.string().min(1).max(4096),
  bubbleId: z.string().max(128).optional(),
  op: z.enum(['cherry-pick', 'merge', 'revert']),
});
app.post('/git/abort', (req: Request, res: Response) => {
  const parsed = OpSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const result = gitAdv.abortOp(dir, parsed.data.op);
  invalidateFileChanges(dir);
  res.json(result);
});

app.post('/git/continue', (req: Request, res: Response) => {
  const parsed = OpSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const result = gitAdv.continueOp(dir, parsed.data.op);
  invalidateFileChanges(dir);
  res.json(result);
});

app.get('/git/op-status', (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  res.json(gitAdv.opStatus(dir));
});

// ─── Worktrees mantenimiento ──────────────────────────────────────────────
// Llama pruneCleanWorktrees() bajo demanda — devuelve qué se removió/conservó.
// Para usar desde la UI cuando el usuario pide "limpiar worktrees".
app.post('/worktrees/prune', async (_req: Request, res: Response) => {
  try {
    const r = await pruneCleanWorktrees();
    res.json({ removed: r.removed, kept: r.kept });
  } catch (e) {
    errResponse(res, 500, 'worktree.prune_failed', e instanceof Error ? e.message : 'prune failed');
  }
});

// ─── Dev server por agente ────────────────────────────────────────────────
function parseRole(raw: unknown): devServer.ServerRole {
  return (raw === 'frontend' || raw === 'backend') ? raw : 'main';
}

app.post('/dev/start', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  if (!isValidBubbleId(bubbleId)) return errResponse(res, 400, 'http.invalid_body', 'invalid bubbleId');
  const command = typeof req.body?.command === 'string' ? req.body.command : undefined;
  if (command !== undefined && command.length > 10_000) return errResponse(res, 400, 'http.invalid_body', 'command too long');
  const role = parseRole(req.body?.role);
  const result = await devServer.startDevServer(bubbleId, dir, command, role);
  res.json(result);
});

app.post('/dev/stop', async (req: Request, res: Response) => {
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  if (!isValidBubbleId(bubbleId)) return errResponse(res, 400, 'http.invalid_body', 'invalid bubbleId');
  const role = parseRole(req.body?.role);
  res.json(await devServer.stopDevServer(bubbleId, role));
});

app.post('/dev/restart', async (req: Request, res: Response) => {
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  if (!isValidBubbleId(bubbleId)) return errResponse(res, 400, 'http.invalid_body', 'invalid bubbleId');
  const role = parseRole(req.body?.role);
  const result = await devServer.restartDevServer(bubbleId, role);
  res.json(result);
});

// Lista TODAS las sessions activas (cualquier bubble, cualquier role). Pensado
// para que el Dashboard pinte los nodos correctamente al montar.
app.get('/dev/active', (_req: Request, res: Response) => {
  res.json({ sessions: devServer.devListActive() });
});

app.get('/dev/status', (req: Request, res: Response) => {
  const bubbleId = typeof req.query.bubbleId === 'string' ? req.query.bubbleId : '';
  if (!isValidBubbleId(bubbleId)) return errResponse(res, 400, 'http.invalid_body', 'invalid bubbleId');
  const role = parseRole(req.query.role);
  const s = devServer.devStatus(bubbleId, role);
  if (!s) return res.json({ status: 'idle', port: 0, url: '', command: '', exitCode: null, role });
  res.json({
    status: s.status, port: s.port, url: s.url, command: s.command,
    exitCode: s.exitCode, startedAt: s.startedAt, exitedAt: s.exitedAt,
    role: s.role,
  });
});

app.post('/dev/skill', async (req: Request, res: Response) => {
  const dir = effectiveWorkspaceFromReq(req, res);
  if (!dir) return;
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  const skill = typeof req.body?.skill === 'string' ? req.body.skill : '';
  const action = typeof req.body?.action === 'string' ? req.body.action : '';
  if (!isValidBubbleId(bubbleId)) return errResponse(res, 400, 'http.invalid_body', 'invalid bubbleId');
  // The skill name is interpolated into a slash command written to the PTY, so
  // restrict it hard (alphanumerics + . _ -) to avoid command/prompt injection.
  if (!/^[a-zA-Z0-9._-]{1,200}$/.test(skill)) return errResponse(res, 400, 'http.invalid_body', 'invalid skill');
  if (!['up', 'down', 'restart', 'status'].includes(action)) {
    return errResponse(res, 400, 'http.invalid_body', 'action must be up|down|restart|status');
  }
  const result = await devServer.runSkillAction(bubbleId, dir, skill, action as 'up' | 'down' | 'restart' | 'status');
  res.json(result);
});

app.get('/dev/logs', (req: Request, res: Response) => {
  const bubbleId = typeof req.query.bubbleId === 'string' ? req.query.bubbleId : '';
  if (!isValidBubbleId(bubbleId)) return errResponse(res, 400, 'http.invalid_body', 'invalid bubbleId');
  const role = parseRole(req.query.role);
  res.type('text/plain').send(devServer.devLogs(bubbleId, role));
});

// ─────────────────────────── Obsidian
app.get('/integrations/obsidian/status', (_req: Request, res: Response) => {
  res.json(obsidian.status());
});

app.get('/integrations/obsidian/vaults', (_req: Request, res: Response) => {
  // Lista los vaults que Obsidian tiene registrados en su config local.
  res.json({ vaults: obsidian.detectInstalledVaults() });
});

const ObsidianConfigSchema = z.object({
  enabled: z.boolean(),
  vaultPath: z.string().max(4096),
  mode: z.enum(['builtin', 'custom']).optional(),
  customCommand: z.string().max(2000).optional(),
});
app.post('/integrations/obsidian/config', (req: Request, res: Response) => {
  const parsed = ObsidianConfigSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  obsidian.saveConfig({
    enabled: parsed.data.enabled,
    vaultPath: parsed.data.vaultPath,
    mode: parsed.data.mode ?? 'builtin',
    customCommand: parsed.data.customCommand ?? '',
  });
  res.json({ ok: true, status: obsidian.status() });
});

app.get('/integrations/obsidian/context', (req: Request, res: Response) => {
  const workspace = typeof req.query.workspace === 'string' ? req.query.workspace : '';
  res.json({ markdown: obsidian.loadProjectContext(workspace) });
});

const SaveSessionSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  title: z.string().min(1).max(400),
  workspace: z.string().min(1).max(4096),
  createdAt: z.number(),
  updatedAt: z.number(),
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant', 'system', 'tool']),
    text: z.string().max(20_000),
    createdAt: z.number(),
  })).max(2000),
});
app.post('/integrations/obsidian/save-session', (req: Request, res: Response) => {
  const parsed = SaveSessionSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Datos inválidos');
  const r = obsidian.saveSession(parsed.data);
  if (!r.ok) return errResponse(res, 400, 'obsidian.save_failed', r.error);
  res.json({ ok: true, path: r.path });
});

async function closeBubbleResources(bubbleId: string, opts?: { keepWorktree?: boolean }) {
  const killed = killBubblePty(bubbleId);
  // Matamos también el dev server del agente si existe (cleanup completo de
  // process group + verificación de puerto) en los 3 roles posibles.
  await Promise.all([
    devServer.stopDevServer(bubbleId, 'main'),
    devServer.stopDevServer(bubbleId, 'frontend'),
    devServer.stopDevServer(bubbleId, 'backend'),
  ]);
  // Borrar las entries del `sessions` Map de dev-server — sin esto, las
  // sesiones detenidas siguen en RAM (64 KB ring buffer cada una) y en disco
  // (~/.eco/dev-sessions.json), creciendo con cada bubble cerrada.
  const forgotten = devServer.forgetSession(bubbleId);
  // Con keepWorktree (usado por /bubble/archive), el directorio del worktree
  // git se conserva intacto en disco para poder des-archivar. Sin esa flag
  // (default — /bubble/close = eliminar definitivamente), se borra junto
  // con la rama eco/<id>.
  const worktreeRemoved = opts?.keepWorktree ? false : removeWorktree(bubbleId);
  return { killed, worktreeRemoved, forgotten };
}

app.post('/pty/kill', async (req: Request, res: Response) => {
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  if (!bubbleId) return errResponse(res, 400, 'http.invalid_body', 'bubbleId requerido');
  const r = await closeBubbleResources(bubbleId);
  res.json({ ok: true, ...r });
});

// Cierra UN terminal específico de una burbuja (pestaña extra abierta por el
// user). NO toca dev servers ni worktree — solo mata ese PTY.
app.post('/pty/kill-terminal', (req: Request, res: Response) => {
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  const ptyId = typeof req.body?.ptyId === 'string' ? req.body.ptyId : '';
  if (!bubbleId || !ptyId) return errResponse(res, 400, 'http.invalid_body', 'bubbleId y ptyId requeridos');
  const killed = killBubbleTerminal(bubbleId, ptyId);
  res.json({ ok: true, killed });
});

// Alias semánticamente más claro de /pty/kill: el frontend lo llama al cerrar
// una burbuja para liberar PTY + dev servers + worktree + sessions Map.
// SEMÁNTICA: eliminación definitiva (borra worktree). Para "archivar" (soft
// delete que conserva worktree), usar /bubble/archive.
app.post('/bubble/close', async (req: Request, res: Response) => {
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  if (!bubbleId) return errResponse(res, 400, 'http.invalid_body', 'bubbleId requerido');
  const summary = findBubble(bubbleId);
  const r = await closeBubbleResources(bubbleId);
  if (req.ecoUser) logEvent({
    actorId: req.ecoUser.id, actorName: req.ecoUser.username, type: 'bubble.delete',
    bubbleId, workspace: summary?.workspace,
    ...(summary?.title ? { meta: { title: summary.title } } : {}),
  });
  res.json({ ok: true, ...r });
});

// Archivar: mata PTY + dev servers PERO conserva el worktree git. Permite
// que la pantalla "Archivados" del frontend restore el agente más tarde
// con todo el state del trabajo (cambios sin commitear, ramas, etc.).
app.post('/bubble/archive', async (req: Request, res: Response) => {
  const bubbleId = typeof req.body?.bubbleId === 'string' ? req.body.bubbleId : '';
  if (!bubbleId) return errResponse(res, 400, 'http.invalid_body', 'bubbleId requerido');
  const summary = findBubble(bubbleId);
  const r = await closeBubbleResources(bubbleId, { keepWorktree: true });
  if (req.ecoUser) logEvent({
    actorId: req.ecoUser.id, actorName: req.ecoUser.username, type: 'bubble.archive',
    bubbleId, workspace: summary?.workspace,
    ...(summary?.title ? { meta: { title: summary.title } } : {}),
  });
  res.json({ ok: true, ...r });
});

// Crear una bubble desde un cliente HTTP externo (típicamente el MCP server
// stdio que consume Claude Code). Reusa el camino `client_action: open_bubble`
// para que el frontend materialice la bubble en su estado / localStorage —
// no hay registry server-side.
//
// Flujo:
//   1. Validar workspace (whitelist).
//   2. Requerir al menos un cliente WS conectado (sin frontend abierto no
//      hay nadie que cree la bubble visualmente).
//   3. Generar bubbleId server-side (formato compatible con frontend).
//   4. Si hay workspace y es repo git, pre-crear el worktree.
//   5. Broadcast `client_action: open_bubble` con id/title/workspace/baseBranch.
//   6. Si hay initialPrompt, programar un `inject_prompt` con un delay
//      pequeño para que el frontend termine de montar la bubble antes de
//      recibir el mensaje.
const BubbleCreateSchema = z.object({
  title: z.string().min(1).max(120),
  workspace: z.string().min(1).max(4096).optional(),
  baseBranch: z.string().min(1).max(256).optional(),
  initialPrompt: z.string().min(1).max(16_000).optional(),
  // Qué CLI arranca en el PTY headless de la bubble. Omitirlo = 'claude'
  // (retrocompatible con callers MCP viejos).
  agent: z.enum(['claude', 'codex']).optional(),
  // Grupo (nombre o id) al que entra la bubble; si no existe, se crea.
  group: z.string().trim().min(1).max(80).optional(),
});
app.post('/bubble/create', async (req: Request, res: Response) => {
  const parsed = BubbleCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const { title, workspace, baseBranch, initialPrompt, agent, group } = parsed.data;
  // Dueño: el usuario de la sesión, o el usuario de máquina (último login)
  // para el MCP server, que entra con el token de máquina.
  const creatorId = req.ecoUser?.id ?? getMachineUser() ?? undefined;

  if (workspace && !isAllowedWorkspace(workspace, creatorId)) {
    return errResponse(res, 403, 'workspace.not_allowed', 'Workspace no permitido');
  }
  const uiOpen = creatorId ? wsClientCountForUser(creatorId) > 0 : wsClientCount() > 0;
  if (!uiOpen) {
    return errResponse(res, 409, 'eco.no_clients', 'Abrí Eco para que reciba el comando');
  }

  let groupInfo: BubbleGroup | null = null;
  if (group && creatorId) {
    const g = await ensureGroup(creatorId, group);
    if (!g.ok) return errResponse(res, 409, g.code, g.message);
    groupInfo = g.group;
  }

  const bubbleId = newBubbleId();
  let worktreePath: string | null = null;
  if (workspace) {
    try {
      worktreePath = ensureWorktree(bubbleId, workspace, baseBranch);
    } catch (e) {
      console.error('[bubble/create] ensureWorktree failed:', e);
      worktreePath = null;
    }
  }

  const openAction: ClientAction = {
    kind: 'open_bubble',
    ...(agent ? { agent } : {}),
    id: bubbleId,
    title: title.trim(),
    focus: true,
    ...(workspace ? { workspace } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(groupInfo ? { groupId: groupInfo.id } : {}),
  };
  if (creatorId) broadcastClientActionToUser(creatorId, openAction);
  else broadcastClientAction(openAction);
  // La creación se audita en /bubbles/sync (el frontend materializa la bubble y
  // la sincroniza) para no duplicar el evento.

  // Una bubble creada se devuelve incluso si el CLI no pudo recibir el encargo.
  // Reintentar la creación perdería la asociación con el worktree original.
  let initialDelivery: { delivered: boolean | null; blockedReason?: string } | undefined;
  if (agent === 'codex') {
    if (!workspace || !worktreePath || getWorktree(bubbleId) !== worktreePath) {
      if (initialPrompt) initialDelivery = { delivered: false, blockedReason: 'No hay worktree de destino.' };
    } else {
      try {
        if (initialPrompt) {
          const result = await sendAgentPrompt(bubbleId, creatorId, workspace, initialPrompt, agent);
          initialDelivery = { delivered: result.delivered, blockedReason: result.blockedReason };
        } else {
          ensureBubblePty(bubbleId, workspace, creatorId, agent);
        }
      } catch (err) {
        console.error('[bubble/create] codex:', err);
        initialDelivery = { delivered: null, blockedReason: 'Revisá el arranque de Codex en esta misma bubble.' };
      }
    }
  } else if (initialPrompt && workspace) {
    injectPromptToBubble(bubbleId, creatorId, workspace, initialPrompt, 'claude').catch((e) => {
      console.error('[bubble/create] injectPromptToBubble failed:', e);
    });
  }

  res.json({
    ok: true,
    bubbleId,
    workspace: workspace ?? null,
    worktreePath,
    initialDelivery,
    group: groupInfo ? { id: groupInfo.id, name: groupInfo.name } : null,
  });
});

// Inyecta un prompt al PTY de una bubble EXISTENTE (tool MCP send_to_bubble).
// Mismo camino server-side que /bubble/create con initialPrompt: si el PTY
// ya está vivo escribe casi inmediato; si no, lo spawnea y espera el cold
// start de claude CLI. El workspace sale del snapshot sincronizado por el
// frontend — el caller no puede inyectar a un workspace arbitrario.
const BubbleSendSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  text: z.string().min(1).max(16_000),
  // A qué terminal de agente se tipea. Omitirlo = 'claude'.
  agent: z.enum(['claude', 'codex']).optional(),
});
// Valida id + existencia + propiedad. Responde el error y devuelve null si
// falla. Un caller con sesión solo opera SUS bubbles (admin todas); el MCP
// entra como el usuario de máquina.
function resolveOwnedBubble(req: Request, res: Response, rawId: unknown): BubbleSummary | null {
  const bubbleId = typeof rawId === 'string' ? rawId : '';
  if (!isValidBubbleId(bubbleId)) {
    errResponse(res, 400, 'bubble.invalid_id', 'bubbleId inválido');
    return null;
  }
  const caller = req.ecoUser;
  const bubble = findBubble(bubbleId, caller?.id);
  if (!bubble) {
    // Si el último sync de la UI fue rechazado, el snapshot está congelado y
    // "no existe" probablemente significa "no llegó": decirlo acá evita que el
    // caller MCP persiga un id que sí es válido.
    const uid = caller?.id ?? getMachineUser();
    const failure = uid ? getSyncFailure(uid) : null;
    const hint = failure ? ` ${syncFailureHint(failure)}` : '';
    errResponse(res, 404, 'bubble.not_found', `No existe una bubble con ese id.${hint}`);
    return null;
  }
  if (caller && caller.role !== 'admin' && bubble.ownerId !== caller.id) {
    errResponse(res, 403, 'bubble.not_owner', 'Esa bubble no es tuya');
    return null;
  }
  return bubble;
}

// Las acciones que cambian estado las aplica la UI del dueño; sin ella abierta
// no hay quién las materialice.
function requireUiForOwner(res: Response, ownerId: string): boolean {
  if (wsClientCountForUser(ownerId) > 0) return true;
  errResponse(res, 409, 'eco.no_clients', 'Abrí Eco para que reciba el comando');
  return false;
}

function parseAgent(raw: unknown): AgentCli {
  return raw === 'codex' ? 'codex' : 'claude';
}

app.post('/bubble/send', async (req: Request, res: Response) => {
  const parsed = BubbleSendSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const { bubbleId, text, agent } = parsed.data;
  const bubble = resolveOwnedBubble(req, res, bubbleId);
  if (!bubble) return;
  if (bubble.archived) {
    return errResponse(res, 409, 'bubble.archived', 'La bubble está archivada — desarchivala antes de mandarle input');
  }
  if (bubble.workspace && !isAllowedWorkspace(bubble.workspace, bubble.ownerId)) {
    return errResponse(res, 403, 'workspace.not_allowed', 'Workspace no permitido');
  }
  try {
    const result = await sendAgentPrompt(bubbleId, bubble.ownerId, bubble.workspace, text, agent ?? 'claude');
    res.json({ ok: true, bubbleId, workspace: bubble.workspace || null, ...result });
  } catch (e) {
    console.error('[bubble/send] injectPromptToBubble failed:', e);
    return errResponse(res, 500, 'bubble.send_failed', 'No se pudo inyectar el prompt al PTY');
  }
});

async function sendAgentPrompt(id: string, owner: string | undefined, workspace: string, text: string, agent: AgentCli) {
  const sentAt = Date.now();
  const r = await injectPromptToBubble(id, owner, workspace, text, agent);
  if (agent === 'codex' && !r.ready) {
    return { ...r, delivered: false, blockedReason: r.blockedReason || 'Codex no está listo para recibir texto.' };
  }
  const delivery = await confirmPromptDelivery(id, r.ptyId, agent, sentAt, r.agentWasBusy, text);
  return { ...r, ...delivery };
}

// "Listo" (output y luego quieto) no garantiza que el CLI estuviera en el
// prompt: Claude Code abre diálogos al arrancar (nuevo MCP server del proyecto,
// confianza en la carpeta, etc.) que se tragan la pasta y responden al Enter.
// La única prueba de entrega es que el transcript registre el prompt; si no
// aparece, se devuelve la pantalla para que el caller resuelva el diálogo con
// /bubble/keys y reenvíe. Con el agente ocupado el prompt queda encolado y el
// transcript no lo ve hasta que empieza el turno → no se puede confirmar.
// 20 s porque el CLI escribe la entrada "user" recién cuando terminan los
// hooks UserPromptSubmit del usuario (medido: >8 s con hooks de Obsidian/Orca);
// el caso normal corta en 1-4 s.
const DELIVERY_CONFIRM_MS = 20_000;
async function confirmPromptDelivery(
  bubbleId: string,
  ptyId: string,
  agent: AgentCli,
  sentAt: number,
  agentWasBusy: boolean,
  text: string,
): Promise<{ delivered: boolean | null; terminal?: string }> {
  if (agent === 'none' || (agent === 'claude' && agentWasBusy)) return { delivered: null };
  const session = getPtySession(bubbleId, ptyId);
  if (!session) return { delivered: null };
  if (agent === 'codex') {
    const dir = getWorktree(bubbleId);
    if (!dir || path.resolve(session.cwd) !== path.resolve(dir)) return { delivered: null };
    const deadline = Date.now() + 6500;
    const expected = text.replace(/\r\n?/g, '\n').trim();
    do {
      const turn = readCodexConversation(dir, { lastTurns: 1, maxChars: 40000, notBefore: session.codexResumed ? undefined : session.startedAt })?.turns.at(-1);
      if (turn?.userAt && Date.parse(turn.userAt) >= sentAt &&
          turn.userText.replace(/\r\n?/g, '\n').trim() === expected) return { delivered: true };
      await new Promise((r) => setTimeout(r, 350));
    } while (Date.now() < deadline);
    // Un historial retrasado no significa que convenga repetir el mensaje.
    return { delivered: null };
  }
  const deadline = sentAt + DELIVERY_CONFIRM_MS;
  for (;;) {
    const state = getClaudeTranscriptState(session.cwd, session.startedAt);
    const userAt = state?.lastUserAt ? Date.parse(state.lastUserAt) : NaN;
    // 2 s de tolerancia: el timestamp del transcript lo pone el CLI, no nosotros.
    if (Number.isFinite(userAt) && userAt >= sentAt - 2000) return { delivered: true };
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  return { delivered: false, terminal: ptyTailToText(getPtyTail(bubbleId, ptyId) ?? '', 25) };
}

// ─── Estado exacto de una bubble (tools MCP get_bubble / wait_for_bubble) ──
type BubbleState = 'archived' | 'offline' | 'working' | 'waiting_permission' | 'waiting_input' | 'idle';

async function gitSummaryFor(dir: string, bubbleId: string) {
  const [branchR, lastR, abR, changes, prR] = await Promise.all([
    gitCapture(dir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    gitCapture(dir, ['log', '-1', '--format=%h%x09%s']),
    gitCapture(dir, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']),
    computeFileChanges(dir).catch(() => ({ workspace: dir, files: [], git: false })),
    gitOps.currentPullRequest(dir).catch(() => null),
  ]);
  const branch = branchR.ok && branchR.out.trim() ? branchR.out.trim() : null;
  const lastLine = lastR.ok ? lastR.out.trim().split('\n')[0] ?? '' : '';
  const [sha, ...subjectParts] = lastLine.split('\t');
  const ab = abR.ok ? abR.out.trim().split(/\s+/) : [];
  const aheadBehind = ab.length === 2 && /^\d+$/.test(ab[0]!) && /^\d+$/.test(ab[1]!)
    ? { ahead: Number(ab[0]), behind: Number(ab[1]) }
    : null;
  return {
    branch,
    expectedBranch: worktreeBranchName(bubbleId),
    lastCommit: sha ? { sha, subject: subjectParts.join('\t') } : null,
    aheadBehind,
    changedFiles: { count: changes.files.length, sample: changes.files.slice(0, 20) },
    pr: prR && prR.ok ? prR.pr : null,
  };
}

async function buildBubbleStatus(
  bubble: BubbleSummary,
  opts: { lines: number; transcript: boolean; git: boolean; agent: AgentCli },
) {
  const worktree = getWorktree(bubble.id);
  const terminals = listPtySessions(bubble.id);
  const agentPtyId = ptyIdForAgent(opts.agent);
  const agentPty = terminals.find((t) => t.ptyId === agentPtyId) ?? null;
  const cwd = agentPty?.cwd ?? worktree ?? bubble.workspace;
  const devServers = (['main', 'frontend', 'backend'] as devServer.ServerRole[]).flatMap((role) => {
    const s = devServer.devStatus(bubble.id, role);
    if (!s) return [];
    return [{ role, status: s.status, port: s.port, url: s.url, command: s.command, exitCode: s.exitCode, startedAt: s.startedAt, exitedAt: s.exitedAt }];
  });
  const codex = opts.agent === 'codex';
  const transcript = !opts.transcript ? null
    : codex ? (worktree ? getCodexTranscriptState(worktree, agentPty?.codexResumed ? undefined : agentPty?.startedAt) : null)
    : cwd ? getClaudeTranscriptState(cwd, agentPty?.startedAt) : null;
  const anyBusy = agentPty?.busy || agentPty?.codexState === 'working';
  let state: BubbleState;
  let reason: string;
  if (bubble.archived) { state = 'archived'; reason = 'La bubble está archivada'; }
  else if (codex && agentPty?.codexState === 'blocked') {
    state = 'waiting_permission';
    reason = 'Codex muestra un diálogo. Revisá el texto y las opciones antes de responder.';
  }
  else if (codex && !agentPty) { state = 'offline'; reason = 'No hay una terminal de Codex activa'; }
  else if (!agentPty) { state = 'offline'; reason = 'Sin terminal abierto para el agente solicitado'; }
  else if (anyBusy) { state = 'working'; reason = 'El terminal está produciendo output ahora mismo'; }
  else if (transcript?.turnState === 'tool_pending') {
    state = 'waiting_permission';
    reason = `Tool pendiente sin resultado (${transcript.pendingToolNames.join(', ') || 'tool'}) con el terminal quieto: probablemente un prompt de permiso`;
  }
  else if (transcript?.turnState === 'end_turn') { state = 'waiting_input'; reason = 'El agente terminó su turno y espera un prompt'; }
  else if (transcript?.turnState === 'user_prompted' || transcript?.turnState === 'in_progress') {
    state = 'working';
    reason = 'Hay un turno en curso en el transcript aunque el terminal esté quieto';
  }
  else if (codex && agentPty?.codexState === 'ready') {
    state = 'waiting_input';
    reason = 'Codex tiene el campo de entrada listo';
  }
  else { state = 'idle'; reason = `Terminal quieto desde hace ${Math.round((agentPty?.idleForMs ?? 0) / 1000)} s, sin transcript para precisar`; }

  const tailSource = agentPty ? agentPtyId : undefined;
  const lastOutput = tailSource ? ptyTailToText(getPtyTail(bubble.id, tailSource) ?? '', opts.lines) : '';
  const categories = getCategories(bubble.ownerId);
  const gitDir = worktree ?? (bubble.workspace || null);
  const git = opts.git && gitDir && existsSync(gitDir) ? await gitSummaryFor(gitDir, bubble.id) : null;

  return {
    bubble: {
      id: bubble.id,
      title: bubble.title,
      workspace: bubble.workspace || null,
      worktree,
      baseBranch: bubble.baseBranch ?? null,
      archived: bubble.archived,
      updatedAt: bubble.updatedAt,
      categories: (bubble.categoryIds ?? []).map((id) => categories.find((c) => c.id === id) ?? { id, name: id, color: '' }),
      group: bubble.groupId ? (getGroups(bubble.ownerId).find((g) => g.id === bubble.groupId) ?? null) : null,
    },
    state,
    reason,
    terminals,
    devServers,
    transcript: transcript
      ? {
        turnState: transcript.turnState,
        lastAssistantText: transcript.lastAssistantText,
        lastAssistantAt: transcript.lastAssistantAt,
        lastUserAt: transcript.lastUserAt,
        pendingToolNames: transcript.pendingToolNames,
        contextTokens: transcript.contextTokens,
        model: transcript.model,
        sessionId: transcript.sessionId,
      }
      : null,
    lastOutput,
    git,
  };
}

function clampQueryInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

app.get('/bubble/status', async (req: Request, res: Response) => {
  const bubble = resolveOwnedBubble(req, res, req.query.bubbleId);
  if (!bubble) return;
  const lines = clampQueryInt(req.query.lines, 1, 400, 40);
  const transcript = req.query.transcript !== '0';
  const git = req.query.git !== '0';
  try {
    res.json({ ok: true, ...(await buildBubbleStatus(bubble, { lines, transcript, git, agent: parseAgent(req.query.agent) })) });
  } catch (e) {
    console.error('[bubble/status]', e);
    errResponse(res, 500, 'bubble.status_failed', 'No se pudo armar el estado de la bubble');
  }
});

const BubbleWaitSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  agent: z.enum(['claude', 'codex']).optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).default(55_000),
  settleMs: z.number().int().min(1500).max(30_000).optional(),
  // Exigir output nuevo antes de aceptar el idle (tras un send).
  requireActivity: z.boolean().optional(),
  lines: z.number().int().min(1).max(400).optional(),
});
app.post('/bubble/wait', async (req: Request, res: Response) => {
  const parsed = BubbleWaitSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  const agent = parsed.data.agent ?? 'claude';
  req.setTimeout(parsed.data.timeoutMs + 10_000);
  try {
    const wait = await waitForPtyIdle(bubble.id, ptyIdForAgent(agent), {
      timeoutMs: parsed.data.timeoutMs,
      settleMs: parsed.data.settleMs,
      requireActivity: parsed.data.requireActivity,
    });
    const status = await buildBubbleStatus(bubble, { lines: parsed.data.lines ?? 40, transcript: true, git: false, agent });
    res.json({ ok: true, timedOut: !wait.idle, waitedMs: wait.waitedMs, sawOutput: wait.sawOutput, ...status });
  } catch (e) {
    console.error('[bubble/wait]', e);
    errResponse(res, 500, 'bubble.status_failed', 'No se pudo esperar a la bubble');
  }
});

const BubbleKeysSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  agent: z.enum(['claude', 'codex']).optional(),
  keys: z.array(z.string().min(1).max(200)).min(1).max(10),
});
app.post('/bubble/keys', async (req: Request, res: Response) => {
  const parsed = BubbleKeysSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  const ptyId = ptyIdForAgent(parsed.data.agent ?? 'claude');
  const r = await sendKeysToPty(bubble.id, ptyId, parsed.data.keys);
  if (!r.ok) {
    return errResponse(res, 409, 'pty.not_running', `El terminal "${ptyId}" de la bubble no está corriendo`);
  }
  res.json({ ok: true, bubbleId: bubble.id, ptyId, sent: r.sent });
});

// Confirmación de una acción delegada a la UI: el frontend aplica el cambio y
// lo refleja en el próximo /bubbles/sync; esperamos ese sync hasta 4 s.
// 10 s: archivar espera a que el frontend mate PTY + dev servers antes de
// actualizar su estado y disparar el sync (medido: >4 s con un PTY vivo).
const UI_CONFIRM_MS = 10_000;

const BubbleRequestCloseSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  permanent: z.boolean().optional(),
});
app.post('/bubble/request-close', async (req: Request, res: Response) => {
  const parsed = BubbleRequestCloseSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  const permanent = !!parsed.data.permanent;
  if (bubble.archived && !permanent) {
    return res.json({ ok: true, bubbleId: bubble.id, archived: true, confirmed: true, alreadyArchived: true });
  }
  if (!requireUiForOwner(res, bubble.ownerId)) return;
  broadcastClientActionToUser(bubble.ownerId, permanent
    ? { kind: 'delete_bubble', id: bubble.id }
    : { kind: 'archive_bubble', id: bubble.id });
  const r = await waitForBubble(bubble.ownerId, bubble.id, (b) => (permanent ? b === null : !!b?.archived), UI_CONFIRM_MS);
  res.json({ ok: true, bubbleId: bubble.id, permanent, confirmed: r.confirmed, archived: r.bubble?.archived ?? permanent });
});

registerMcpRoutes(app, {
  errResponse,
  resolveOwnedBubble,
  requireUiForOwner,
  buildBubbleStatus,
  gitSummaryFor,
  invalidateFileChanges,
  uiConfirmMs: UI_CONFIRM_MS,
});

const BubbleRenameSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(120),
});
app.post('/bubble/rename', async (req: Request, res: Response) => {
  const parsed = BubbleRenameSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  if (!requireUiForOwner(res, bubble.ownerId)) return;
  const title = parsed.data.title;
  broadcastClientActionToUser(bubble.ownerId, { kind: 'rename_bubble', id: bubble.id, title });
  const r = await waitForBubble(bubble.ownerId, bubble.id, (b) => b?.title === title, UI_CONFIRM_MS);
  res.json({ ok: true, bubbleId: bubble.id, title, confirmed: r.confirmed });
});

const BubbleFocusSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  tab: z.enum(['terminal', 'git', 'browser', 'server', 'files', 'notes']).optional(),
  gitView: z.enum(['changes', 'history', 'prs']).optional(),
  file: z.string().min(1).max(4096).optional(),
  url: z.string().url().max(4000).refine((u) => /^https?:\/\//i.test(u), 'Solo http/https').optional(),
});
app.post('/bubble/focus', (req: Request, res: Response) => {
  const parsed = BubbleFocusSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  if (!requireUiForOwner(res, bubble.ownerId)) return;
  const { tab: rawTab, gitView, file, url } = parsed.data;
  // file y url implican su tab; gitView implica git.
  const tab = rawTab ?? (file ? 'files' : url ? 'browser' : gitView ? 'git' : undefined);
  broadcastClientActionToUser(bubble.ownerId, {
    kind: 'focus_bubble', id: bubble.id,
    ...(tab ? { tab } : {}), ...(gitView ? { gitView } : {}), ...(file ? { file } : {}), ...(url ? { url } : {}),
  });
  res.json({ ok: true, bubbleId: bubble.id, ...(tab ? { tab } : {}) });
});

const UiNavigateSchema = z.object({
  screen: z.enum(['dashboard', 'archived', 'settings', 'admin', 'folders', 'files']),
  view: z.enum(['grid', 'kanban', 'graph']).optional(),
});
app.post('/ui/navigate', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.required', 'Sesión requerida');
  const parsed = UiNavigateSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  if (!requireUiForOwner(res, uid)) return;
  broadcastClientActionToUser(uid, { kind: 'navigate', ...parsed.data });
  res.json({ ok: true, ...parsed.data });
});

const BubbleCategoriesSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  category: z.string().trim().min(1).max(80).optional(),
  mode: z.enum(['set', 'add', 'remove', 'clear']).default('set'),
});
app.post('/bubble/categories', async (req: Request, res: Response) => {
  const parsed = BubbleCategoriesSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  const { mode, category } = parsed.data;
  const current = bubble.categoryIds ?? [];
  let next: string[];
  if (mode === 'clear') {
    next = [];
  } else {
    if (!category) return errResponse(res, 400, 'http.invalid_body', 'category requerida salvo en mode=clear');
    const r = resolveCategory(bubble.ownerId, category);
    if (!r.ok) {
      const list = r.available.length > 0 ? r.available.join(', ') : '(ninguna)';
      return errResponse(res, r.code === 'category.ambiguous' ? 409 : 404, r.code,
        r.code === 'category.ambiguous'
          ? `Varias categorías se llaman "${category}"; usá el id. Disponibles: ${list}`
          : `No existe la categoría "${category}". Disponibles: ${list}`);
    }
    const id = r.category.id;
    if (mode === 'set') next = [id];
    else if (mode === 'add') next = current.includes(id) ? current : [...current, id];
    else next = current.filter((c) => c !== id);
  }
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const categories = getCategories(bubble.ownerId);
  const names = (ids: string[]) => ids.map((id) => categories.find((c) => c.id === id)?.name ?? id);
  if (same(current, next)) {
    return res.json({ ok: true, bubbleId: bubble.id, confirmed: true, unchanged: true, categoryIds: next, categories: names(next) });
  }
  if (!requireUiForOwner(res, bubble.ownerId)) return;
  broadcastClientActionToUser(bubble.ownerId, { kind: 'set_bubble_categories', id: bubble.id, categoryIds: next });
  const r = await waitForBubble(bubble.ownerId, bubble.id, (b) => !!b && same(b.categoryIds ?? [], next), UI_CONFIRM_MS);
  res.json({ ok: true, bubbleId: bubble.id, confirmed: r.confirmed, categoryIds: next, categories: names(next) });
});

app.get('/categories', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id ?? getMachineUser();
  res.json({ ok: true, categories: uid ? getCategories(uid) : [] });
});

// ─── Grupos de agentes (tools *_group del MCP) ───────────────────────────
// La autoridad es el store del frontend (Firestore): cada cambio se delega a la
// UI del dueño y se confirma contra el snapshot del siguiente /bubbles/sync.
const GROUP_CONFIRM_MS = 20_000;

type EnsuredGroup =
  | { ok: true; group: BubbleGroup; created: boolean; confirmed: boolean }
  | { ok: false; code: string; message: string };

/** Devuelve el grupo (nombre o id); si no existe lo crea a través de la UI. */
async function ensureGroup(uid: string, nameOrId: string): Promise<EnsuredGroup> {
  const r = resolveGroup(uid, nameOrId);
  if (r.ok && (!r.group.archived || r.group.id === nameOrId)) return { ok: true, group: r.group, created: false, confirmed: true };
  if (!r.ok && r.code === 'group.ambiguous') {
    return { ok: false, code: r.code, message: `Varios grupos se llaman "${nameOrId}"; usá el id.` };
  }
  if (wsClientCountForUser(uid) === 0) {
    return { ok: false, code: 'eco.no_clients', message: 'Abrí Eco para que reciba el comando' };
  }
  const id = `grp_${randomBytes(6).toString('hex')}`;
  const group: BubbleGroup = { id, name: nameOrId };
  broadcastClientActionToUser(uid, { kind: 'upsert_group', group: { id, name: nameOrId } });
  const confirmed = await waitForSnapshot(uid, () => getGroups(uid).some((g) => g.id === id), UI_CONFIRM_MS);
  return { ok: true, group: getGroups(uid).find((g) => g.id === id) ?? group, created: true, confirmed };
}

function groupCaller(req: Request, res: Response): string | null {
  const uid = req.ecoUser?.id ?? getMachineUser();
  if (!uid) { errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida'); return null; }
  return uid;
}

function groupNotFound(res: Response, r: { code: string; available: string[] }, wanted: string): void {
  const list = r.available.length > 0 ? r.available.join(', ') : '(ninguno)';
  errResponse(res, r.code === 'group.ambiguous' ? 409 : 404, r.code,
    r.code === 'group.ambiguous'
      ? `Varios grupos se llaman "${wanted}"; usá el id. Disponibles: ${list}`
      : `No existe el grupo "${wanted}". Disponibles: ${list}`);
}

app.get('/groups', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id ?? getMachineUser();
  if (!uid) return res.json({ ok: true, groups: [] });
  const bubbles = getBubblesSnapshot(uid).bubbles;
  res.json({
    ok: true,
    groups: getGroups(uid).map((g) => {
      const members = bubbles.filter((b) => b.groupId === g.id);
      return { ...g, archived: !!g.archived, bubbles: members.map((b) => ({ id: b.id, title: b.title, archived: b.archived })) };
    }),
  });
});

const GroupSaveSchema = z.object({
  // Sin `group` crea; con `group` (nombre o id) edita ese.
  group: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(80).optional(),
});
app.post('/group/save', async (req: Request, res: Response) => {
  const parsed = GroupSaveSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const uid = groupCaller(req, res);
  if (!uid) return;
  const { group, name } = parsed.data;
  if (!group) {
    if (!name) return errResponse(res, 400, 'http.invalid_body', 'name requerido para crear un grupo');
    const g = await ensureGroup(uid, name);
    if (!g.ok) return errResponse(res, 409, g.code, g.message);
    return res.json({ ok: true, group: g.group, created: g.created, confirmed: g.confirmed });
  }
  const r = resolveGroup(uid, group);
  if (!r.ok) return groupNotFound(res, r, group);
  if (!name) return res.json({ ok: true, group: r.group, created: false, confirmed: true, unchanged: true });
  if (!requireUiForOwner(res, uid)) return;
  const next = { id: r.group.id, name };
  broadcastClientActionToUser(uid, { kind: 'upsert_group', group: next });
  const confirmed = await waitForSnapshot(uid, () => {
    const g = getGroups(uid).find((x) => x.id === next.id);
    return !!g && g.name === next.name;
  }, UI_CONFIRM_MS);
  res.json({ ok: true, group: { ...r.group, ...next }, created: false, confirmed });
});

const GroupRefSchema = z.object({
  group: z.string().trim().min(1).max(80),
  archived: z.boolean().optional(),
});
// Borra el grupo; sus bubbles quedan sueltas (no se archivan ni se eliminan).
app.post('/group/delete', async (req: Request, res: Response) => {
  const parsed = GroupRefSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const uid = groupCaller(req, res);
  if (!uid) return;
  const r = resolveGroup(uid, parsed.data.group);
  if (!r.ok) return groupNotFound(res, r, parsed.data.group);
  if (!requireUiForOwner(res, uid)) return;
  const id = r.group.id;
  const released = getBubblesSnapshot(uid).bubbles.filter((b) => b.groupId === id).length;
  broadcastClientActionToUser(uid, { kind: 'delete_group', groupId: id });
  const confirmed = await waitForSnapshot(uid, () => !getGroups(uid).some((g) => g.id === id), UI_CONFIRM_MS);
  res.json({ ok: true, group: r.group, released, confirmed });
});

// Archiva (o restaura) el grupo con todas sus bubbles; siguen en el grupo.
app.post('/group/archive', async (req: Request, res: Response) => {
  const parsed = GroupRefSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const uid = groupCaller(req, res);
  if (!uid) return;
  const r = resolveGroup(uid, parsed.data.group);
  if (!r.ok) return groupNotFound(res, r, parsed.data.group);
  if (!requireUiForOwner(res, uid)) return;
  const id = r.group.id;
  const archived = parsed.data.archived ?? true;
  const members = () => getBubblesSnapshot(uid).bubbles.filter((b) => b.groupId === id);
  const count = members().length;
  broadcastClientActionToUser(uid, { kind: 'archive_group', groupId: id, archived });
  const confirmed = await waitForSnapshot(uid, () => {
    const g = getGroups(uid).find((x) => x.id === id);
    return !!g && !!g.archived === archived && members().every((b) => b.archived === archived);
  }, GROUP_CONFIRM_MS);
  res.json({ ok: true, group: { ...r.group, archived }, bubbles: count, confirmed });
});

const BubbleGroupSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  // null / omitido = sacarla del grupo. Un nombre que no existe crea el grupo.
  group: z.string().trim().min(1).max(80).nullable().optional(),
});
app.post('/bubble/group', async (req: Request, res: Response) => {
  const parsed = BubbleGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  let target: BubbleGroup | null = null;
  let created = false;
  if (parsed.data.group) {
    const g = await ensureGroup(bubble.ownerId, parsed.data.group);
    if (!g.ok) return errResponse(res, 409, g.code, g.message);
    target = g.group;
    created = g.created;
  }
  const nextId = target?.id ?? null;
  if ((bubble.groupId ?? null) === nextId) {
    return res.json({ ok: true, bubbleId: bubble.id, group: target, created, confirmed: true, unchanged: true });
  }
  if (!requireUiForOwner(res, bubble.ownerId)) return;
  broadcastClientActionToUser(bubble.ownerId, { kind: 'set_bubble_group', id: bubble.id, groupId: nextId });
  const w = await waitForBubble(bubble.ownerId, bubble.id, (b) => !!b && (b.groupId ?? null) === nextId, UI_CONFIRM_MS);
  res.json({ ok: true, bubbleId: bubble.id, group: target, created, confirmed: w.confirmed });
});

// Dev server de la bubble con la config del workspace (la define el admin en
// Settings → Folders; acá solo se arranca/para, nunca se inventa un comando).
const BubbleDevSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  action: z.enum(['start', 'stop', 'restart', 'status']),
  role: z.enum(['main', 'frontend', 'backend']).optional(),
});
const DEV_READY_WAIT_MS = 60_000;
app.post('/bubble/dev', async (req: Request, res: Response) => {
  const parsed = BubbleDevSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  const { action, role } = parsed.data;
  if (!bubble.workspace) return errResponse(res, 409, 'dev.no_workspace', 'La bubble no tiene workspace');
  if (!isAllowedWorkspace(bubble.workspace, bubble.ownerId)) {
    return errResponse(res, 403, 'workspace.not_allowed', 'Workspace no permitido');
  }
  const cfg = workspaceConfig.getFor(bubble.workspace).server;
  const roles: devServer.ServerRole[] = role ? [role] : (cfg.dual ? ['backend', 'frontend'] : ['main']);
  const commandFor = (r: devServer.ServerRole): string => (cfg.dual ? (r === 'main' ? cfg.main : cfg[r]) : cfg.main).trim();
  const snapshot = () => roles.map((r) => {
    const s = devServer.devStatus(bubble.id, r);
    return s
      ? { role: r, status: s.status, port: s.port, url: s.url, command: s.command, exitCode: s.exitCode }
      : { role: r, status: 'idle' as devServer.DevStatus, port: 0, url: '', command: commandFor(r), exitCode: null };
  });
  const logs = () => Object.fromEntries(roles.map((r) => [r, ptyTailToText(devServer.devLogs(bubble.id, r), 40)]));
  const results: Array<{ role: devServer.ServerRole; ok: boolean; error?: string }> = [];

  const waitRunning = async (r: devServer.ServerRole): Promise<boolean> => {
    const t0 = Date.now();
    while (Date.now() - t0 < DEV_READY_WAIT_MS) {
      const s = devServer.devStatus(bubble.id, r);
      if (s?.status === 'running') return true;
      if (!s || s.status === 'error' || s.status === 'stopped') return false;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    return false;
  };
  const startAll = async () => {
    const dir = ensureWorktree(bubble.id, bubble.workspace);
    for (const r of roles) {
      const command = commandFor(r);
      if (!command) { results.push({ role: r, ok: false, error: 'dev.not_configured' }); continue; }
      const started = await devServer.startDevServer(bubble.id, dir, command, r);
      results.push(started.ok ? { role: r, ok: true } : { role: r, ok: false, error: started.error });
      // En dual el frontend proxea al backend: esperamos a que este bindee
      // antes de arrancar el frontend (mismo orden que el ServerPanel).
      if (started.ok && r === 'backend' && roles.includes('frontend')) await waitRunning(r);
    }
  };

  if (action !== 'status' && action !== 'stop' && roles.every((r) => !commandFor(r))) {
    return errResponse(res, 409, 'dev.not_configured', 'El workspace no tiene comando de dev server configurado (Settings → Folders, lo define el admin)');
  }
  req.setTimeout(DEV_READY_WAIT_MS * 2 + 10_000);
  try {
    if (action === 'stop' || action === 'restart') {
      for (const r of [...roles].reverse()) {
        const stopped = await devServer.stopDevServer(bubble.id, r);
        results.push({ role: r, ok: stopped.ok, ...(stopped.ok ? {} : { error: stopped.error }) });
      }
    }
    if (action === 'start' || action === 'restart') await startAll();
    if (action === 'start' || action === 'restart') {
      // Dar tiempo a que el último server reporte running antes de responder.
      const last = roles[roles.length - 1]!;
      if (results.find((x) => x.role === last)?.ok) await waitRunning(last);
    }
    res.json({ ok: true, bubbleId: bubble.id, action, dual: cfg.dual, results, servers: snapshot(), logs: logs() });
  } catch (e) {
    console.error('[bubble/dev]', e);
    errResponse(res, 500, 'dev.action_failed', 'Falló la acción sobre el dev server');
  }
});

const BubbleDiffSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  path: z.string().min(1).max(4096).optional(),
  maxBytes: z.number().int().min(1000).max(512 * 1024).default(200_000),
});
// Navegador de la bubble (tools browser_* del MCP). Lo ejecuta el main de
// Electron sobre el <webview> del BrowserPanel (browser-bridge.ts). Si la bubble
// no tiene el navegador montado, la UI del dueño lo abre (`open_browser`).
const BROWSER_OPS = [
  'open', 'status', 'navigate', 'snapshot', 'text', 'click', 'type', 'press', 'select',
  'eval', 'screenshot', 'wait_for', 'console', 'network',
  'tabs', 'tab_new', 'tab_select', 'tab_close',
] as const;
const BubbleBrowserSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  op: z.enum(BROWSER_OPS),
  tabId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  args: z.record(z.string(), z.unknown()).default({}),
});
const BROWSER_SHOW_WAIT_MS = 15_000;
const BROWSER_SLOW_OPS = new Set(['navigate', 'wait_for', 'open', 'tab_new']);
const BROWSER_ACTIVITY_MS = 3000;
const browserActivityAt = new Map<string, number>();

// Avisa a los clientes del dueño que un agente está usando el navegador de la
// bubble; los que no tienen webview pasan a mostrar el espejo del escritorio.
function noteBrowserActivity(ownerId: string, bubbleId: string): void {
  const now = Date.now();
  if (now - (browserActivityAt.get(bubbleId) ?? 0) < BROWSER_ACTIVITY_MS) return;
  browserActivityAt.set(bubbleId, now);
  broadcastToUser(ownerId, { type: 'browser_activity', bubbleId });
}

// Qué navegador se está manejando: siempre el <webview> de la app de escritorio.
// Los demás clientes del dueño lo ven por el espejo (browser-mirror.ts).
function browserView(bubble: BubbleSummary): { driver: 'desktop'; mirrorViewers: number; uiClients: number } {
  return { driver: 'desktop', mirrorViewers: mirrorViewerCount(bubble.id), uiClients: wsClientCountForUser(bubble.ownerId) };
}

async function waitBrowserTabs(bubbleId: string, done: (t: BrowserTabs) => boolean, timeoutMs: number): Promise<BrowserTabs> {
  const t0 = Date.now();
  for (;;) {
    const r = await browserCall<BrowserTabs>('targets', bubbleId, {}, { timeoutMs: 5000 });
    if (done(r) || Date.now() - t0 >= timeoutMs) return r;
    await new Promise((ok) => setTimeout(ok, 250));
  }
}
const BROWSER_ERROR_STATUS: Record<string, number> = {
  invalid_args: 400, not_found: 404, no_target: 409, hidden: 409, ref_stale: 409, not_visible: 409,
  not_focusable: 409, not_select: 409, unavailable: 409, eval_error: 422, load_failed: 502,
  bridge_closed: 503, timeout: 504,
};
type BrowserTabs = { tabs: Array<{ tabId: string; active: boolean; url: string; title: string; loading: boolean }> };

async function waitBrowserTarget(bubbleId: string, timeoutMs: number): Promise<BrowserTabs> {
  const t0 = Date.now();
  for (;;) {
    const r = await browserCall<BrowserTabs>('targets', bubbleId, {}, { timeoutMs: 5000 });
    if (r.tabs.length > 0 || Date.now() - t0 >= timeoutMs) return r;
    await new Promise((ok) => setTimeout(ok, 300));
  }
}

app.post('/bubble/browser', async (req: Request, res: Response) => {
  const parsed = BubbleBrowserSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  if (!browserBridgeConnected()) {
    return errResponse(res, 409, 'browser.unavailable', 'El navegador de Eco solo se controla con la app de escritorio abierta.');
  }
  const { op, tabId, args } = parsed.data;
  const url = typeof args.url === 'string' && args.url ? args.url : undefined;
  if (url && !/^https?:\/\//i.test(url)) {
    return errResponse(res, 400, 'browser.invalid_args', 'url debe empezar con http:// o https://');
  }
  const slow = BROWSER_SLOW_OPS.has(op);
  req.setTimeout((slow ? 135_000 : 40_000) + 20_000);
  try {
    let targets = await browserCall<BrowserTabs>('targets', bubble.id, {}, { timeoutMs: 5000 });
    if (op === 'tabs') {
      return res.json({ ok: true, op, tabs: targets.tabs, view: browserView(bubble) });
    }
    noteBrowserActivity(bubble.ownerId, bubble.id);
    // Las pestañas son estado del BrowserPanel: las crea/elige/cierra la UI del
    // escritorio y acá se espera a que el webview aparezca en el registro.
    if (op === 'tab_select' || op === 'tab_close' || (op === 'tab_new' && targets.tabs.length > 0)) {
      if (!requireUiForOwner(res, bubble.ownerId)) return;
      const wanted = op === 'tab_new' ? `agent_${randomBytes(5).toString('hex')}` : tabId;
      if (!wanted) return errResponse(res, 400, 'browser.invalid_args', 'Falta tab_id (salen de browser_tabs).');
      if (op !== 'tab_new' && !targets.tabs.some((t) => t.tabId === wanted)) {
        return errResponse(res, 409, 'browser.no_target', `No existe la pestaña ${wanted}: mirá browser_tabs.`);
      }
      if (op !== 'tab_close') broadcastClientActionToUser(bubble.ownerId, { kind: 'open_browser', id: bubble.id });
      broadcastClientActionToUser(bubble.ownerId, {
        kind: 'browser_tab', id: bubble.id, tabId: wanted,
        op: op === 'tab_new' ? 'new' : op === 'tab_select' ? 'select' : 'close',
        ...(op === 'tab_new' ? { url: url ?? 'about:blank', isolated: args.isolated === true } : {}),
      });
      const settled = (t: BrowserTabs): boolean => op === 'tab_close'
        ? !t.tabs.some((x) => x.tabId === wanted)
        : t.tabs.some((x) => x.tabId === wanted && x.active);
      targets = await waitBrowserTabs(bubble.id, settled, 10_000);
      if (!settled(targets)) {
        return errResponse(res, 504, 'browser.timeout', 'La app de escritorio no aplicó el cambio de pestaña a tiempo.');
      }
      if (op === 'tab_close') return res.json({ ok: true, op, closed: wanted, tabs: targets.tabs, view: browserView(bubble) });
      const st = await browserCall('status', bubble.id, { waitLoad: op === 'tab_new' }, { tabId: wanted, timeoutMs: 60_000 });
      return res.json({ ok: true, op, tabId: wanted, ...(st as Record<string, unknown>), tabs: targets.tabs, view: browserView(bubble) });
    }
    const empty = targets.tabs.length === 0;
    let navigatedByUi = false;
    if (op === 'open' || empty) {
      if (!requireUiForOwner(res, bubble.ownerId)) return;
      // Sin webview, la única forma de crear uno es que la UI ponga una URL en la pestaña.
      const uiUrl = empty && url && (op === 'open' || op === 'navigate' || op === 'tab_new') ? url : undefined;
      broadcastClientActionToUser(bubble.ownerId, { kind: 'open_browser', id: bubble.id, ...(uiUrl ? { url: uiUrl } : {}) });
      navigatedByUi = !!uiUrl;
      if (empty) {
        targets = await waitBrowserTarget(bubble.id, BROWSER_SHOW_WAIT_MS);
        if (targets.tabs.length === 0) {
          return errResponse(res, 409, 'browser.no_target', uiUrl
            ? 'Eco no abrió el navegador de la bubble a tiempo. ¿Está abierta la app?'
            : 'El navegador de la bubble no tiene ninguna página: usá browser_open con url.');
        }
      } else {
        // Que el panel termine de mostrarse antes de capturar o clickear.
        await new Promise((ok) => setTimeout(ok, 400));
      }
    }
    let result: unknown;
    if (navigatedByUi) {
      result = await browserCall('status', bubble.id, { waitLoad: true }, { tabId, timeoutMs: 60_000 });
    } else if (op === 'tab_new') {
      // Sin ninguna página abierta, la "pestaña nueva" es la que ya estaba vacía.
      result = await browserCall('status', bubble.id, {}, { timeoutMs: 20_000 });
    } else if (op === 'open') {
      result = url
        ? await browserCall('navigate', bubble.id, { action: 'go', url, timeoutMs: args.timeoutMs }, { tabId, timeoutMs: 135_000 })
        : await browserCall('status', bubble.id, {}, { tabId, timeoutMs: 20_000 });
    } else {
      result = await browserCall(op, bubble.id, args, { tabId, timeoutMs: slow ? 135_000 : 40_000 });
    }
    res.json({
      ok: true, op, ...(result as Record<string, unknown>),
      ...(op === 'open' || op === 'status' || op === 'tab_new' ? { view: browserView(bubble) } : {}),
    });
  } catch (e) {
    if (e instanceof BrowserBridgeError) {
      return errResponse(res, BROWSER_ERROR_STATUS[e.code] ?? 500, `browser.${e.code}`, e.message);
    }
    return fromException(res, e, 'browser.failed', 'Falló la operación del navegador');
  }
});

app.post('/bubble/diff', async (req: Request, res: Response) => {
  const parsed = BubbleDiffSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
  if (!bubble) return;
  if (!bubble.workspace) return errResponse(res, 409, 'dev.no_workspace', 'La bubble no tiene workspace');
  if (!isAllowedWorkspace(bubble.workspace, bubble.ownerId)) {
    return errResponse(res, 403, 'workspace.not_allowed', 'Workspace no permitido');
  }
  const { path: filePath, maxBytes } = parsed.data;
  try {
    if (filePath) {
      const r = await fileDiff({ path: filePath, workspace: bubble.workspace, bubbleId: bubble.id });
      const truncated = r.diff.length > maxBytes;
      return res.json({ ok: true, scope: 'file', path: filePath, mode: r.mode, hasChanges: r.hasChanges, diff: r.diff.slice(0, maxBytes), truncated, message: r.message ?? null });
    }
    const dir = getWorktree(bubble.id) ?? ensureWorktree(bubble.id, bubble.workspace);
    const [stat, diff, changes] = await Promise.all([
      gitCapture(dir, ['diff', 'HEAD', '--stat'], undefined, 10_000),
      gitCapture(dir, ['diff', 'HEAD'], undefined, 15_000),
      computeFileChanges(dir).catch(() => ({ workspace: dir, files: [], git: false })),
    ]);
    const untracked = changes.files.filter((f) => f.change === 'created' && f.unstaged).map((f) => f.path);
    const full = diff.ok ? diff.out : '';
    res.json({
      ok: true, scope: 'worktree', dir, git: changes.git,
      stat: stat.ok ? stat.out.trim() : '',
      untracked,
      diff: full.slice(0, maxBytes),
      truncated: full.length > maxBytes,
      hasChanges: full.length > 0 || untracked.length > 0,
    });
  } catch (e) {
    console.error('[bubble/diff]', e);
    errResponse(res, 500, 'file.diff_failed', 'No se pudo calcular el diff');
  }
});

// Conversación de la bubble desde el transcript de Claude Code. Funciona con
// el agente offline (el archivo sigue ahí); para Codex o sin transcript cae a
// la cola del terminal.
// Descripción corta de la bubble para la tarjeta del grafo. `cached=1` devuelve solo lo guardado
// (sin lanzar `claude -p`), para pintar al instante; sin él, genera si hace falta.
app.get('/bubble/describe', async (req: Request, res: Response) => {
  const bubble = resolveOwnedBubble(req, res, req.query.bubbleId);
  if (!bubble) return;
  const lang = req.query.lang === 'en' ? 'en' : 'es';
  if (req.query.cached === '1') {
    const hit = cachedDescription(bubble.id, lang);
    return res.json({ ok: true, text: hit?.text ?? null, at: hit?.at ?? null, cached: true });
  }
  const agentPty = listPtySessions(bubble.id).find((t) => t.ptyId === ptyIdForAgent('claude')) ?? null;
  const cwd = agentPty?.cwd ?? getWorktree(bubble.id) ?? bubble.workspace;
  if (!cwd) return errResponse(res, 409, 'describe.no_context', 'Todavía no hay conversación para describir');
  try {
    const r = await describeBubble({ bubbleId: bubble.id, title: bubble.title, cwd, lang, notBefore: agentPty?.startedAt });
    if (!r.ok) return errResponse(res, r.code === 'describe.no_context' ? 409 : 502, r.code, r.message);
    res.json({ ok: true, text: r.text, at: r.at, cached: r.cached });
  } catch (e) {
    return fromException(res, e, 'describe.failed', 'No se pudo generar la descripción');
  }
});

app.get('/bubble/transcript', (req: Request, res: Response) => {
  const bubble = resolveOwnedBubble(req, res, req.query.bubbleId);
  if (!bubble) return;
  const agent = parseAgent(req.query.agent);
  const lastTurns = clampQueryInt(req.query.lastTurns, 1, 100, 10);
  const includeTools = req.query.includeTools === '1';
  const maxChars = clampQueryInt(req.query.maxChars, 1000, 200_000, 20_000);
  const terminals = listPtySessions(bubble.id);
  const agentPtyId = ptyIdForAgent(agent);
  const agentPty = terminals.find((t) => t.ptyId === agentPtyId) ?? null;
  const cwd = agentPty?.cwd ?? getWorktree(bubble.id) ?? bubble.workspace;
  const codexDir = agent === 'codex' ? getWorktree(bubble.id) : null;
  const conversation = codexDir
    ? readCodexConversation(codexDir, { lastTurns, maxChars, notBefore: agentPty?.codexResumed ? undefined : agentPty?.startedAt })
    : agent === 'claude' && cwd
    ? readConversation(cwd, { lastTurns, includeTools, maxChars, notBefore: agentPty?.startedAt })
    : null;
  if (conversation) {
    return res.json({ ok: true, bubbleId: bubble.id, source: 'transcript', ...conversation });
  }
  const raw = agentPty ? getPtyTail(bubble.id, agentPtyId, 128 * 1024) ?? '' : '';
  const text = ptyTailToText(raw, 400).slice(-maxChars);
  res.json({
    ok: true, bubbleId: bubble.id, source: 'pty', text,
    note: agent === 'claude'
      ? 'No se encontró transcript de Claude Code para esta bubble; se devuelve la cola del terminal.'
      : 'No se encontró historial de Codex para esta bubble. Se muestra su terminal si está activa.',
  });
});

function syncFailureHint(f: { at: number; message: string }): string {
  const mins = Math.max(0, Math.round((Date.now() - f.at) / 60_000));
  return `ATENCIÓN: el último sync de la UI de Eco fue rechazado hace ${mins} min (${f.message}), ` +
    'así que la lista de bubbles que ve el MCP está congelada y puede faltar alguna reciente.';
}

// Lista de bubbles activas según el último snapshot que sincronizó el
// frontend (POST /bubbles/sync). Si el frontend no se conectó nunca desde
// que arrancó el backend, devuelve lista vacía y lastSync=0 para que el
// caller MCP pueda mostrar un mensaje útil ("Eco aún no sincronizó").
// Resumen para la app del Apple Watch. El reloj no llega a este backend (no hay
// Tailscale en watchOS): la app de escritorio lo pide y lo publica en Firestore.
const WATCH_MAX_AGENTS = 80;
const WATCH_TEXT_MAX = 200;
const watchClip = (text: string | null | undefined, max: number): string | undefined => {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
// Mismo hash que `projectColor` del grafo (AgentGraph/palette.ts): el reloj pinta cada
// proyecto con el tono que tiene en el escritorio.
const WATCH_PROJECT_TONES = 6;
const watchProjectTone = (workspace: string): number => {
  let h = 0;
  for (let i = 0; i < workspace.length; i++) h = (h * 31 + workspace.charCodeAt(i)) | 0;
  return Math.abs(h) % WATCH_PROJECT_TONES;
};
// Último mensaje del agente y el anterior, para que el reloj no pierda el hilo. Sin
// terminal se lee desde el worktree propio (un workspace compartido mostraría la
// conversación de otra burbuja). Cacheado por archivo + mtime: se pide cada 10 s.
const WATCH_PREV_MAX = 1200;
type WatchMessages = { text: string | null; at: string | null; prev: string | null; prevAt: string | null };
const watchMessagesCache = new Map<string, { key: string; value: WatchMessages }>();
const NO_MESSAGES: WatchMessages = { text: null, at: null, prev: null, prevAt: null };
function watchMessages(bubbleId: string, cwd: string | null, notBefore?: number): WatchMessages {
  const found = cwd ? findLatestTranscript(cwd, notBefore) : null;
  if (!cwd || !found) { watchMessagesCache.delete(bubbleId); return NO_MESSAGES; }
  const key = `${found.path}:${found.mtimeMs}`;
  const hit = watchMessagesCache.get(bubbleId);
  if (hit?.key === key) return hit.value;
  const st = getClaudeTranscriptState(cwd, notBefore);
  // El último mensaje sale del último turno con texto; el anterior, del turno previo con texto.
  const turns = (readConversation(cwd, { lastTurns: 4, includeTools: false, maxChars: 200_000, notBefore })?.turns ?? [])
    .filter((t) => t.assistantTexts.some((x) => x.trim()));
  const before = turns.length >= 2 ? turns[turns.length - 2]! : null;
  const prevText = before?.assistantTexts.filter((x) => x.trim()).at(-1)?.trim() ?? null;
  const value: WatchMessages = {
    text: st?.lastAssistantText?.trim() || null,
    at: st?.lastAssistantAt ?? null,
    prev: prevText ? (prevText.length > WATCH_PREV_MAX ? `…${prevText.slice(-(WATCH_PREV_MAX - 1))}` : prevText) : null,
    prevAt: before ? before.endedAt ?? before.userAt : null,
  };
  watchMessagesCache.set(bubbleId, { key, value });
  return value;
}
app.get('/watch/summary', macOnly, async (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  const categories = getCategories(uid);
  const groups = getGroups(uid);
  const live = getBubblesSnapshot(uid).bubbles
    .filter((b) => !b.archived)
    // Mismo orden que la versión móvil: última abierta primero (`lastOpenedFirst` del Dashboard).
    .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0) || b.updatedAt - a.updatedAt)
    .slice(0, WATCH_MAX_AGENTS);
  try {
    const agents = await Promise.all(live.map(async (b) => {
      // Sin terminal no hace falta leer el transcript: es `offline`.
      const ptys = listPtySessions(b.id);
      const st = await buildBubbleStatus(b, { lines: 0, transcript: ptys.length > 0, git: false, agent: 'claude' });
      const claudePty = ptys.find((t) => t.ptyId === 'main');
      const msgs = claudePty
        ? watchMessages(b.id, claudePty.cwd, claudePty.startedAt)
        : watchMessages(b.id, getWorktree(b.id) ?? null);
      const { text: lastText, at: lastAt } = msgs;
      const color = (b.categoryIds ?? []).map((id) => categories.find((c) => c.id === id)?.color).find(Boolean);
      return {
        id: b.id,
        title: watchClip(b.title, 80) ?? b.id,
        project: b.workspace ? path.basename(b.workspace) : '',
        tone: watchProjectTone(b.workspace || '__none__'),
        ...(b.groupId ? { group: b.groupId } : {}),
        state: st.state,
        ...(color ? { color } : {}),
        ...(lastText ? { last: watchClip(lastText, WATCH_TEXT_MAX) } : {}),
        // Siempre, también mientras trabaja (narración del turno en curso): el reloj la
        // refresca en pantalla y solo la toma como respuesta nueva cuando deja de trabajar.
        ...(lastText ? { reply: lastText, ...(lastAt ? { lastAt } : {}) } : {}),
        ...(msgs.prev ? { prev: msgs.prev, ...(msgs.prevAt ? { prevAt: msgs.prevAt } : {}) } : {}),
        updatedAt: b.updatedAt,
        ...(b.lastOpenedAt ? { opened: b.lastOpenedAt } : {}),
      };
    }));
    const usedGroups = new Set(agents.map((a) => a.group).filter(Boolean));
    res.json({
      ok: true,
      agents,
      groups: groups.filter((g) => usedGroups.has(g.id)).map((g) => ({ id: g.id, name: g.name })),
    });
  } catch (e) {
    return fromException(res, e, 'watch.failed', 'No se pudo armar el resumen del reloj');
  }
});

app.get('/bubbles', (req: Request, res: Response) => {
  // Browser con sesión → sus bubbles. MCP → el usuario de máquina (último login).
  const uid = req.ecoUser?.id ?? getMachineUser() ?? undefined;
  const snap = uid ? getBubblesSnapshot(uid) : { bubbles: [], lastSync: 0 };
  // Enriquecido con el estado vivo del PTY y los nombres de categoría para que
  // el MCP liste sin una consulta por bubble. El frontend ignora los extras.
  const running = new Set(runningPtyBubbleIds());
  const busy = new Set(busyPtyBubbleIds());
  const categories = uid ? getCategories(uid) : [];
  const groups = uid ? getGroups(uid) : [];
  const bubbles = snap.bubbles.map((b) => ({
    ...b,
    running: running.has(b.id),
    busy: busy.has(b.id),
    categories: (b.categoryIds ?? []).map((id) => categories.find((c) => c.id === id)?.name ?? id),
    ...(b.groupId ? { group: groups.find((g) => g.id === b.groupId)?.name ?? b.groupId } : {}),
  }));
  const failure = uid ? getSyncFailure(uid) : null;
  res.json({ ok: true, bubbles, lastSync: snap.lastSync, syncError: failure ? { ...failure, hint: syncFailureHint(failure) } : null });
});

// Sync interno frontend → backend. El frontend debouncea y postea su lista
// resumida cada vez que cambia. Backend cachea + persiste a
// ~/.eco/bubbles-index.json. Sin lógica de negocio acá; solo storage para
// que /bubbles tenga algo que devolver a clientes externos.
const BubblesSyncSchema = z.object({
  bubbles: z.array(z.object({
    id: z.string().min(1).max(128),
    title: z.string().max(400),
    workspace: z.string().max(4096).default(''),
    status: z.string().max(64),
    archived: z.boolean().optional(),
    updatedAt: z.number(),
    lastMsgPreview: z.string().max(400).optional(),
    categoryIds: z.array(z.string().max(64)).max(20).optional(),
    baseBranch: z.string().max(256).optional(),
    groupId: z.string().max(64).optional(),
    lastOpenedAt: z.number().optional(),
  // Las archivadas viajan también (el MCP las lista, las borra en permanente y
  // confirma archivados contra este snapshot), así que el cap tiene que
  // aguantar el total histórico del usuario. Con 500 un usuario real quedó
  // justo en el límite y cada sync daba 400 → índice congelado.
  })).max(5000),
  categories: z.array(z.object({
    id: z.string().min(1).max(64),
    name: z.string().max(80),
    color: z.string().max(32),
  })).max(200).optional(),
  groups: z.array(z.object({
    id: z.string().min(1).max(64),
    name: z.string().max(80),
    archived: z.boolean().optional(),
  })).max(1000).optional(),
});
app.post('/bubbles/sync', (req: Request, res: Response) => {
  const uid = req.ecoUser?.id;
  if (!uid) return errResponse(res, 401, 'auth.session_invalid', 'Sesión inválida');
  const parsed = BubblesSyncSchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const message = issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Cuerpo inválido';
    const count = Array.isArray((req.body as { bubbles?: unknown })?.bubbles) ? (req.body as { bubbles: unknown[] }).bubbles.length : '?';
    noteSyncFailure(uid, message);
    console.warn(`[bubbles/sync] rechazado para ${uid} (${count} bubbles): ${message}`);
    return errResponse(res, 400, 'http.invalid_body', message);
  }
  const sanitized: Omit<BubbleSummary, 'ownerId'>[] = parsed.data.bubbles
    .filter((b) => isValidBubbleId(b.id))
    .map((b) => ({
      id: b.id,
      title: b.title,
      workspace: b.workspace,
      status: b.status,
      archived: !!b.archived,
      updatedAt: b.updatedAt,
      ...(b.lastMsgPreview ? { lastMsgPreview: b.lastMsgPreview.slice(0, 160) } : {}),
      ...(b.categoryIds ? { categoryIds: b.categoryIds } : {}),
      ...(b.baseBranch ? { baseBranch: b.baseBranch } : {}),
      ...(b.groupId ? { groupId: b.groupId } : {}),
      ...(b.lastOpenedAt ? { lastOpenedAt: b.lastOpenedAt } : {}),
    }));
  if (parsed.data.categories) setCategoriesSnapshot(uid, parsed.data.categories);
  if (parsed.data.groups) setGroupsSnapshot(uid, parsed.data.groups);
  // Detección de creación de agente: bubbles nuevas en este sync → bitácora.
  // El frontend crea las bubbles localmente (no vía /bubble/create), así que el
  // sync es el único punto donde el backend ve un agente nuevo de la UI.
  const added = setBubblesSnapshot(uid, sanitized);
  for (const b of added) {
    logEvent({
      actorId: uid, actorName: req.ecoUser?.username ?? null, type: 'bubble.create',
      bubbleId: b.id, workspace: b.workspace, meta: { title: b.title },
    });
  }
  res.json({ ok: true, count: sanitized.length });
});

// Resumen de una conversación usando `claude -p`. Lo invoca el botón
// "Resumen" del NotesPanel. NO toca filesystem ni worktree, solo arma un
// prompt con los messages slimmed y devuelve markdown.
const NotesSummarizeSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  bubbleTitle: z.string().min(1).max(200),
  workspace: z.string().max(4096).optional(),
  // El chat del Claude SDK es secundario — la fuente principal es el PTY
  // que el backend lee directo del ring buffer. Acá `messages` es opcional.
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant', 'system']),
    text: z.string(),
    ts: z.number().optional(),
  })).max(200).optional(),
});
app.post('/notes/summarize', (req: Request, res: Response) => {
  const parsed = NotesSummarizeSchema.safeParse(req.body);
  if (!parsed.success) {
    return errResponse(res, 400, 'http.invalid_body', parsed.error.issues[0]?.message ?? 'Cuerpo inválido');
  }
  const { bubbleId, bubbleTitle, workspace, messages } = parsed.data;
  if (workspace && !isAllowedWorkspace(workspace)) {
    return errResponse(res, 403, 'http.workspace_forbidden', 'Workspace no permitido');
  }
  // Fuente principal: snapshot del PTY de esa bubble (ring buffer 128 KB).
  const ptyBuffer = getBubblePtyBuffer(bubbleId);
  try {
    const r = summarizeBubble({ bubbleTitle, workspace, ptyBuffer, messages });
    if (!r.ok) {
      return res.status(500).json({ error: 'notes.summarize_failed', message: r.error });
    }
    res.json({ ok: true, markdown: r.markdown });
  } catch (e) {
    return fromException(res, e, 'notes.summarize_failed', 'No se pudo generar el resumen');
  }
});

const shellConcurrency = { active: 0, max: 3 };

app.post('/shell', async (req: Request, res: Response) => {
  const parsed = ShellRequestSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  if (shellConcurrency.active >= shellConcurrency.max) {
    return errResponse(res, 429, 'shell.too_concurrent', 'Demasiados comandos concurrentes');
  }
  shellConcurrency.active += 1;
  try {
    const result = await runShell(parsed.data);
    res.json(result);
  } catch (err) {
    const status = (err as { httpStatus?: number }).httpStatus ?? 500;
    const message = err instanceof Error ? err.message : 'Error de shell';
    res.status(status).json({ error: 'shell.failed', message });
  } finally {
    shellConcurrency.active -= 1;
  }
});

// ─── Backup & restore ─────────────────────────────────────────────────────
// El frontend usa estos endpoints para construir el zip de export y para
// restaurar. El backend NO conoce el localStorage del renderer — lo agrega y
// restaura el propio frontend.

// Devuelve el snapshot de ~/.eco/* + estados de worktrees para los bubbleIds
// pasados. El frontend luego mete el localStorage y arma el zip.
const BackupSnapshotSchema = z.object({
  bubbleIds: z.array(z.string().min(1).max(128)).max(500).optional(),
});
app.post('/backup/snapshot', requireAdmin, (req: Request, res: Response) => {
  const parsed = BackupSnapshotSchema.safeParse(req.body ?? {});
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const ids = parsed.data.bubbleIds ?? backupMod.listKnownBubbleIds();
  console.log(`[backup/snapshot] ids=${ids.length} (request)`);
  try {
    const eco = backupMod.snapshotEcoState();
    const worktrees = backupMod.collectWorktreeStates(ids);
    console.log(`[backup/snapshot] eco_keys=${Object.keys(eco).length} worktrees=${worktrees.length} (done)`);
    res.json({ ok: true, eco, worktrees });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[backup/snapshot] error: ${msg}`);
    res.status(500).json({ ok: false, error: msg });
  }
});

const WorktreeStateSchema = z.object({
  bubbleId: z.string().min(1).max(128),
  branch: z.string().max(256).optional(),
  sha: z.string().max(64).optional(),
  diff: z.string().optional(),
  missing: z.boolean().optional(),
});
const BackupRestoreSchema = z.object({
  // `eco` es Record<string,string> para los archivos planos (user.json, etc.)
  // MÁS la clave `users` que es un Record<string,string> anidado (colección
  // multi-tenant: index.json + <id>/user.json + <id>/docs/<key>.json). Sin el
  // union, Zod rechazaba el objeto `users` con http.invalid_body.
  eco: z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())])).optional(),
  worktrees: z.array(WorktreeStateSchema).max(500).optional(),
});
app.post('/backup/restore', requireAdmin, (req: Request, res: Response) => {
  const parsed = BackupRestoreSchema.safeParse(req.body ?? {});
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const ecoResult = parsed.data.eco
    ? backupMod.restoreEcoState(parsed.data.eco as backupMod.EcoSnapshot)
    : { restored: [], errors: [] };
  const wtResult = parsed.data.worktrees ? backupMod.applyWorktreeStates(parsed.data.worktrees) : [];
  res.json({ ok: true, eco: ecoResult, worktrees: wtResult });
});

app.get('/backup/config', requireAdmin, (_req: Request, res: Response) => {
  res.json(backupMod.readBackupConfig());
});

const BackupConfigSchema = z.object({
  enabled: z.boolean(),
  folder: z.string().max(4096).optional(),
  retention: z.number().int().min(1).max(365).optional(),
  lastBackup: z.number().int().optional(),
  lastError: z.string().max(500).optional(),
});
app.post('/backup/config', requireAdmin, (req: Request, res: Response) => {
  const parsed = BackupConfigSchema.safeParse(req.body);
  if (!parsed.success) return errResponse(res, 400, 'http.invalid_body', 'Cuerpo inválido');
  const current = backupMod.readBackupConfig();
  backupMod.writeBackupConfig({
    ...current,
    ...parsed.data,
    retention: parsed.data.retention ?? current.retention ?? 30,
  });
  res.json({ ok: true, config: backupMod.readBackupConfig() });
});

app.delete('/backup/config', requireAdmin, (_req: Request, res: Response) => {
  backupMod.resetBackupConfig();
  res.json({ ok: true });
});

// SPA fallback final — si llegaste hasta acá sin matchear ningún API route,
// servimos el index.html (deep linking del navegador interno de Eco).
if (frontendDistEarly && fsExistsSync(frontendDistEarly)) {
  app.get('/{*splat}', (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/ws')) return next();
    // Ya tiene auth pasada acá, así que es safe servir el shell.
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.sendFile(pathJoin(frontendDistEarly, 'index.html'));
  });
}

// Migración one-time del modelo single-user → colección multi-tenant. Idempotente.
try {
  const m = migrateLegacyUserIfNeeded();
  if (m.migrated) console.log(`   Migración multi-tenant: usuario "${m.username}" creado como admin (${m.adminId}).`);
} catch (e) {
  console.error('[migrate] error migrando usuario legacy:', e);
}

const server = createServer(app);
// Node corta las requests a los 300 s por defecto; /bubble/wait y /bubble/dev
// pueden quedarse esperando más (tope propio por endpoint vía req.setTimeout).
server.requestTimeout = 0;
attachWebSocket(server, authToken);
startClaudeThemeWatch();
attachPtyServer(server, authToken);
attachBrowserBridge(server, authToken);
attachBrowserMirror(server);

// Fallo al bindear el puerto (ej. una instancia anterior aún lo ocupa). Sin
// esto el proceso moría en silencio: el host Electron esperaba /health 15s,
// no lo veía, y abría una ventana en blanco. Salimos explícito y rápido →
// Electron lo detecta por el `exit` y re-spawnea (ver electron/main.cjs).
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[eco] puerto ${config.host}:${config.port} ocupado (EADDRINUSE) — ¿otra instancia corriendo?`);
  } else {
    console.error('[eco] error del servidor HTTP:', err);
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  console.log(`\n🟢 Eco backend listo`);
  console.log(`   HTTP:      http://${config.host}:${config.port}`);
  console.log(`   WebSocket: ws://${config.host}:${config.port}/ws`);
  console.log(`   Workspaces: ${config.workspaces.join(', ')}`);
  console.log(`   Orígenes:  ${config.allowedOrigins.join(', ')}`);
  console.log(`   Conexiones máx: ${config.maxOpenConnections}`);
  console.log(`   Auth:      Bearer ${authToken.slice(0, 8)}…  (archivo: ~/.eco/token)\n`);

  // Acceso remoto: si el toggle quedó activado, se republica en la tailnet
  // sin que el user tenga que hacer nada. Best-effort — si Tailscale está
  // apagado solo queda el warning y la app sigue funcionando local.
  // Solo el backend que sirve el frontend: uno de desarrollo se quedaba con
  // el :443 de la app en cada reinicio y el cliente remoto recibía el JSON
  // de "X-Eco-Client requerido" en vez de la página.
  if (servesFrontend) void tailnet.restoreTailnet(config.port);
  // Mismo criterio para el conector público: solo la app empaquetada se publica sola.
  if (servesFrontend) void mcpPublic.restoreMcpPublic();

  // GC de worktrees: limpia los que no tienen cambios al startup. En segundo
  // plano — el server ya escucha y no debe esperar a que terminen cientos de git.
  pruneCleanWorktrees().then((r) => {
    if (r.removed.length > 0) {
      console.log(`   Worktrees limpios eliminados al startup: ${r.removed.length} (${r.removed.slice(0, 3).join(', ')}${r.removed.length > 3 ? '…' : ''})`);
    }
  }).catch((e) => {
    console.error('[worktree-prune] error en startup:', e);
  });

  // Auto-registro del MCP "eco" en Claude Code al arrancar (idempotente): si el
  // binario está bundleado y `claude` existe pero el MCP no está registrado, lo
  // instalamos apuntando al index.js de ESTE bundle. Así queda listo "por
  // defecto" al instalar la app, sin pasos manuales. Best-effort: nunca rompe.
  void (async () => {
    try {
      const st = await mcpConfig.getMcpStatus();
      if (!st.binaryAvailable || !st.claudeAvailable) return;
      // Re-registrar si: no está instalado, apunta a OTRO path (ej. una .app
      // vieja/movida), o quedó con un ECO_BACKEND_URL stale (ej. el viejo :7200).
      const info = st.rawInfo ?? '';
      const stale = st.installed && (!info.includes(st.binaryPath) || /ECO_BACKEND_URL/.test(info));
      if (!st.installed || stale) {
        const r = await mcpConfig.installMcp();
        console.log(r.ok ? '   MCP eco: registrado/refrescado automáticamente en Claude Code' : `   MCP eco: no se pudo registrar (${'code' in r ? r.code : ''})`);
      }
    } catch { /* best-effort */ }
  })();
});

// GC periódico cada 15 min mientras corre.
const PRUNE_INTERVAL_MS = 15 * 60 * 1000;
const pruneTimer = setInterval(() => {
  pruneCleanWorktrees().then((r) => {
    if (r.removed.length > 0) {
      console.log(`[worktree-prune] eliminados ${r.removed.length}: ${r.removed.join(', ')}`);
    }
  }).catch((e) => {
    console.error('[worktree-prune] error:', e);
  });
}, PRUNE_INTERVAL_MS);
pruneTimer.unref();

// Cierre graceful (Ctrl-C, kill TERM). Cerramos el server para liberar el
// puerto enseguida (un relaunch inmediato del host no debe chocar con
// EADDRINUSE) y forzamos la salida con un timeout duro por si algún handle
// (PTY, dev-server, socket WS) impide que el proceso muera solo.
// Acá NO se podan worktrees: con cientos de entradas el barrido síncrono tardaba
// más que el SIGKILL de Electron (1.5 s) y el proceso quedaba colgado,
// escuchando el puerto sin responder. El prune del próximo arranque cubre lo mismo.
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[eco] recibí ${signal}, cerrando…`);
  try { server.close(); } catch { /* noop */ }
  const hard = setTimeout(() => process.exit(0), 1500);
  hard.unref();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Fail-fast ante errores no manejados: en vez de quedar medio-vivo (puerto
// tomado pero sin servir), salimos para que el host Electron re-spawnee limpio.
process.on('uncaughtException', (err) => {
  console.error('[eco] uncaughtException:', err);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[eco] unhandledRejection:', reason);
  process.exit(1);
});
