#!/usr/bin/env node
// Conector público del MCP de Eco (claude.ai / ChatGPT → conector personalizado).
//
// Lo arranca el backend (backend/src/mcp-public.ts) cuando el dueño activa el
// toggle en Ajustes, escucha SOLO en 127.0.0.1 y Tailscale Funnel lo publica en
// https://<maquina>.ts.net:8443. Expone únicamente /mcp y los endpoints OAuth:
// el backend de Eco no queda nunca en internet.
//
// Cada request a /mcp necesita un access token emitido acá (OAuth 2.1 + PKCE,
// login con la cuenta de Firebase del dueño). Las tools se ejecutan contra el
// backend local con el token de máquina, igual que el MCP stdio.

import { appendFileSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { hostHeaderValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';

import { createEcoServer } from './server.js';
import { EcoOAuthProvider, SCOPE, type PendingAuthorization } from './oauth.js';
import { verifyOwnerLogin } from './client.js';

const PORT = Number(process.env.ECO_MCP_HTTP_PORT);
const PUBLIC_URL = (process.env.ECO_MCP_PUBLIC_URL ?? '').replace(/\/$/, '');

function fail(msg: string): never {
  process.stderr.write(`[eco-mcp-http] ${msg}\n`);
  process.exit(1);
}

if (!Number.isInteger(PORT) || PORT <= 0 || PORT > 65535) fail('ECO_MCP_HTTP_PORT inválido');
let publicUrl: URL;
try { publicUrl = new URL(PUBLIC_URL); } catch { fail('ECO_MCP_PUBLIC_URL inválido'); }
if (publicUrl.protocol !== 'https:') fail('ECO_MCP_PUBLIC_URL debe ser https');

const mcpUrl = new URL('/mcp', publicUrl);

// Bitácora de cada request (sin cuerpos ni tokens): es lo único que permite ver
// qué intentó un cliente remoto que dice "no se pudo conectar". Rota a 1 MB.
const LOG_PATH = join(homedir(), '.eco', 'mcp-public.log');
function logLine(line: string): void {
  try {
    try { if (statSync(LOG_PATH).size > 1024 * 1024) renameSync(LOG_PATH, `${LOG_PATH}.1`); } catch { /* no existe */ }
    appendFileSync(LOG_PATH, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch { /* best-effort */ }
}

const LOGIN_ERRORS: Record<string, string> = {
  'login.invalid': 'Email o contraseña incorrectos.',
  'login.not_owner': 'Esa cuenta no es la dueña de esta Mac.',
  'login.unconfigured': 'Falta configurar el login en Eco. Desactivá y volvé a activar el conector desde Ajustes.',
  'login.too_many': 'Demasiados intentos. Esperá unos minutos y volvé a conectar desde la app.',
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function renderLogin(p: PendingAuthorization, res: Response, error?: string): void {
  const clientName = esc(String(p.client.client_name ?? 'Un cliente MCP'));
  const dest = esc(new URL(p.params.redirectUri).host);
  const err = error ? `<p class="err">${esc(error)}</p>` : '';
  res.status(error ? 401 : 200).type('html').send(`<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conectar con Eco</title>
<style>
body{font-family:-apple-system,system-ui,sans-serif;background:#f5f5f7;color:#1d1d1f;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;border-radius:16px;padding:28px;max-width:380px;width:calc(100% - 32px);box-shadow:0 2px 12px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 8px}p{font-size:14px;line-height:1.45;color:#444}
label{display:block;font-size:13px;margin:14px 0 4px}input{width:100%;box-sizing:border-box;font-size:16px;padding:10px;border:1px solid #ccc;border-radius:8px}
.row{display:flex;gap:8px;margin-top:20px}button{flex:1;font-size:15px;padding:11px;border-radius:8px;border:0;cursor:pointer}
.ok{background:#1d1d1f;color:#fff}.no{background:#e8e8ed;color:#1d1d1f}.err{color:#c0392b;font-weight:600}.muted{font-size:12px;color:#777}
</style></head><body><main>
<h1>Conectar con Eco</h1>
<p><b>${clientName}</b> pide acceso a los agentes de Eco en esta Mac: podrá crearlos, escribirles en la terminal y manejar su navegador.</p>
<p class="muted">El acceso se devuelve a ${dest}.</p>
${err}
<form method="post" action="/authorize/login">
<input type="hidden" name="req" value="${esc(p.id)}">
<label for="email">Email de Eco</label><input id="email" name="email" type="email" autocomplete="username" required>
<label for="password">Contraseña</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<div class="row"><button class="no" type="submit" name="action" value="deny" formnovalidate>Cancelar</button><button class="ok" type="submit" name="action" value="approve">Permitir</button></div>
</form></main></body></html>`);
}

const provider = new EcoOAuthProvider(renderLogin);
const app = express();
app.disable('x-powered-by');
// Funnel entra por loopback y manda X-Forwarded-For: así el rate limit ve la IP real.
app.set('trust proxy', 'loopback');
app.use((req: Request, res: Response, next: NextFunction) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const ua = String(req.headers['user-agent'] ?? '-').slice(0, 120);
    logLine(`${req.ip} ${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} ${Date.now() - t0}ms host=${req.headers.host ?? '-'} ua="${ua}"`);
  });
  next();
});
app.use(hostHeaderValidation([publicUrl.hostname, '127.0.0.1', 'localhost']));
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/health', (_req, res) => { res.json({ ok: true }); });

// Algunos clientes buscan la metadata del recurso en la raíz y no en /mcp.
app.get('/.well-known/oauth-protected-resource', (_req: Request, res: Response) => {
  res.json({
    resource: mcpUrl.href,
    authorization_servers: [publicUrl.href],
    scopes_supported: [SCOPE],
    resource_name: 'Eco',
  });
});

app.use(mcpAuthRouter({
  provider,
  issuerUrl: publicUrl,
  resourceServerUrl: mcpUrl,
  scopesSupported: [SCOPE],
  resourceName: 'Eco',
}));

// Además del límite por IP, uno global: Funnel es internet abierto y una IP por intento es barata.
const loginLimitPerIp = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });
const loginLimitGlobal = rateLimit({
  windowMs: 60 * 60_000, limit: 40, standardHeaders: false, legacyHeaders: false, keyGenerator: () => 'global',
});

app.post('/authorize/login', loginLimitPerIp, loginLimitGlobal, express.urlencoded({ extended: false, limit: '8kb' }),
  async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const p = provider.getPending(String(body.req ?? ''));
    if (!p) {
      res.status(400).type('text').send('El pedido de autorización venció. Volvé a conectar desde la app.');
      return;
    }
    if (body.action === 'deny') { res.redirect(302, provider.deny(p)); return; }

    const email = String(body.email ?? '').trim();
    const password = String(body.password ?? '');
    if (!email || !password || email.length > 320 || password.length > 512) {
      renderLogin(p, res, LOGIN_ERRORS['login.invalid']);
      return;
    }
    const r = await verifyOwnerLogin(email, password);
    if (r.ok) {
      process.stderr.write(`[eco-mcp-http] acceso aprobado para el cliente ${p.client.client_id} (${String(p.client.client_name ?? '?')})\n`);
      logLine(`acceso aprobado: cliente ${p.client.client_id} (${String(p.client.client_name ?? '?')})`);
      res.redirect(302, provider.approve(p));
      return;
    }
    process.stderr.write(`[eco-mcp-http] login rechazado (${r.code}) ip=${req.ip}\n`);
    logLine(`login rechazado (${r.code}) ip=${req.ip}`);
    if (!provider.failAttempt(p)) {
      res.status(429).type('text').send(LOGIN_ERRORS['login.too_many']);
      return;
    }
    renderLogin(p, res, LOGIN_ERRORS[r.code] ?? 'No se pudo verificar la cuenta. Probá de nuevo.');
  });

const bearer = requireBearerAuth({
  verifier: provider,
  requiredScopes: [SCOPE],
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
});

// Stateless: un servidor + transporte por request. No hay sesiones que limpiar
// y un reinicio del proceso no rompe a los clientes conectados.
app.post('/mcp', bearer, express.json({ limit: '4mb' }), async (req: Request, res: Response) => {
  const server = createEcoServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    process.stderr.write(`[eco-mcp-http] error en /mcp: ${e instanceof Error ? e.message : String(e)}\n`);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Error interno' }, id: null });
    }
  }
});

const methodNotAllowed = (_req: Request, res: Response) => {
  res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Método no permitido' }, id: null });
};
app.get('/mcp', bearer, methodNotAllowed);
app.delete('/mcp', bearer, methodNotAllowed);

app.use((_req: Request, res: Response) => { res.status(404).type('text').send('No encontrado'); });

app.listen(PORT, '127.0.0.1', () => {
  process.stderr.write(`[eco-mcp-http] escuchando en 127.0.0.1:${PORT}, público en ${mcpUrl.href}\n`);
  logLine(`arranque: 127.0.0.1:${PORT} → ${mcpUrl.href}`);
});

// El backend nos lanza con stdin en pipe: si muere (incluso por SIGKILL) el pipe
// se cierra y este proceso no queda huérfano con el puerto tomado.
if (process.env.ECO_MCP_PARENT_PIPE === '1') {
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('close', () => process.exit(0));
}
