// Servidor OAuth 2.1 del conector público (http.ts), lo que pide claude.ai para
// un conector MCP personalizado: registro dinámico de clientes + código con
// PKCE + refresh. El login es la cuenta de Firebase del dueño de esta Mac,
// verificada por el backend (`/mcp-public/login`); nadie más puede autorizar.
//
// Los tokens son opacos (32 bytes al azar) y en disco solo queda su SHA-256:
// un ~/.eco/mcp-oauth.json filtrado no sirve para entrar. Los códigos y los
// pedidos de autorización pendientes viven solo en memoria (minutos).

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Response } from 'express';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';

const STORE_PATH = join(homedir(), '.eco', 'mcp-oauth.json');

export const SCOPE = 'eco';
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const CODE_TTL_MS = 5 * 60_000;
const PENDING_TTL_MS = 10 * 60_000;
const MAX_CLIENTS = 50;
const MAX_LOGIN_TRIES_PER_REQUEST = 5;

// Solo estos destinos pueden recibir un código. Sin la lista, cualquiera podría
// registrar un cliente con su propio redirect y pedirle al dueño que "conecte".
// Loopback = clientes nativos (Claude Code, Codex, MCP Inspector) con puerto
// efímero. chatgpt.com = conectores de ChatGPT (`/connector_platform_oauth_redirect`).
const ALLOWED_REDIRECT_HOSTS = new Set(['claude.ai', 'claude.com', 'chatgpt.com']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function redirectAllowed(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (LOOPBACK_HOSTS.has(u.hostname)) return u.protocol === 'http:' || u.protocol === 'https:';
  return u.protocol === 'https:' && ALLOWED_REDIRECT_HOSTS.has(u.hostname);
}

type StoredToken = {
  kind: 'access' | 'refresh';
  clientId: string;
  scopes: string[];
  /** epoch en segundos */
  exp: number;
  resource?: string;
};

type Store = {
  clients: Record<string, OAuthClientInformationFull>;
  tokens: Record<string, StoredToken>;
};

type AuthCode = {
  clientId: string;
  challenge: string;
  redirectUri: string;
  scopes: string[];
  resource?: string;
  exp: number;
};

export type PendingAuthorization = {
  id: string;
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  exp: number;
  tries: number;
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const nowS = () => Math.floor(Date.now() / 1000);
const opaque = () => randomBytes(32).toString('base64url');

function loadStore(): Store {
  try {
    if (existsSync(STORE_PATH)) {
      const raw = JSON.parse(readFileSync(STORE_PATH, 'utf-8')) as Partial<Store>;
      return { clients: raw.clients ?? {}, tokens: raw.tokens ?? {} };
    }
  } catch (e) {
    process.stderr.write(`[eco-mcp-http] ${STORE_PATH} ilegible, se empieza vacío: ${String(e)}\n`);
  }
  return { clients: {}, tokens: {} };
}

export class EcoOAuthProvider implements OAuthServerProvider {
  private store: Store = loadStore();
  private codes = new Map<string, AuthCode>();
  private pending = new Map<string, PendingAuthorization>();

  constructor(private readonly renderLogin: (p: PendingAuthorization, res: Response, error?: string) => void) {
    this.prune();
    setInterval(() => this.prune(), 10 * 60_000).unref();
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId: string) => this.store.clients[clientId],
      registerClient: (client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>) => {
        const uris = client.redirect_uris ?? [];
        if (uris.length === 0 || !uris.every((u) => redirectAllowed(String(u)))) {
          const hosts = uris.map((u) => { try { return new URL(String(u)).host; } catch { return '?'; } });
          console.warn(`[mcp-oauth] registro rechazado: redirect a ${hosts.join(', ') || '(ninguno)'}`);
          throw new InvalidClientMetadataError(`redirect_uri no permitido para este servidor (${hosts.join(', ')})`);
        }
        const full: OAuthClientInformationFull = {
          ...client,
          client_id: randomBytes(16).toString('hex'),
          client_id_issued_at: nowS(),
        };
        this.store.clients[full.client_id] = full;
        this.evictClients();
        this.save();
        return full;
      },
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    if (!redirectAllowed(params.redirectUri)) throw new InvalidClientMetadataError('redirect_uri no permitido');
    const p: PendingAuthorization = { id: opaque(), client, params, exp: Date.now() + PENDING_TTL_MS, tries: 0 };
    this.pending.set(p.id, p);
    this.renderLogin(p, res);
  }

  getPending(id: string): PendingAuthorization | undefined {
    const p = this.pending.get(id);
    if (!p) return undefined;
    if (p.exp < Date.now()) { this.pending.delete(id); return undefined; }
    return p;
  }

  /** Un intento fallido más; a los 5 el pedido muere y hay que volver a conectar desde el cliente. */
  failAttempt(p: PendingAuthorization): boolean {
    p.tries += 1;
    if (p.tries >= MAX_LOGIN_TRIES_PER_REQUEST) { this.pending.delete(p.id); return false; }
    return true;
  }

  /** Login aprobado: emite el código y devuelve la URL a la que redirigir. */
  approve(p: PendingAuthorization): string {
    this.pending.delete(p.id);
    const code = opaque();
    this.codes.set(code, {
      clientId: p.client.client_id,
      challenge: p.params.codeChallenge,
      redirectUri: p.params.redirectUri,
      scopes: p.params.scopes?.length ? p.params.scopes : [SCOPE],
      resource: p.params.resource?.href,
      exp: Date.now() + CODE_TTL_MS,
    });
    const target = new URL(p.params.redirectUri);
    target.searchParams.set('code', code);
    if (p.params.state !== undefined) target.searchParams.set('state', p.params.state);
    return target.href;
  }

  /** URL de error para cuando el dueño cancela. */
  deny(p: PendingAuthorization): string {
    this.pending.delete(p.id);
    const target = new URL(p.params.redirectUri);
    target.searchParams.set('error', 'access_denied');
    if (p.params.state !== undefined) target.searchParams.set('state', p.params.state);
    return target.href;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const c = this.codes.get(authorizationCode);
    if (!c || c.clientId !== client.client_id || c.exp < Date.now()) throw new InvalidGrantError('código inválido o vencido');
    return c.challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    const c = this.codes.get(authorizationCode);
    // Un solo uso, también si falla: un código reintentado es sospechoso.
    this.codes.delete(authorizationCode);
    if (!c || c.clientId !== client.client_id || c.exp < Date.now()) throw new InvalidGrantError('código inválido o vencido');
    if (redirectUri !== undefined && redirectUri !== c.redirectUri) throw new InvalidGrantError('redirect_uri no coincide');
    return this.issue(client.client_id, c.scopes, c.resource);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[]): Promise<OAuthTokens> {
    const key = sha256(refreshToken);
    const t = this.store.tokens[key];
    if (!t || t.kind !== 'refresh' || t.clientId !== client.client_id || t.exp < nowS()) {
      throw new InvalidGrantError('refresh token inválido o vencido');
    }
    // Rotación: el refresh usado deja de servir.
    delete this.store.tokens[key];
    const granted = scopes?.length ? scopes.filter((s) => t.scopes.includes(s)) : t.scopes;
    return this.issue(client.client_id, granted.length ? granted : t.scopes, t.resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const t = this.store.tokens[sha256(token)];
    if (!t || t.kind !== 'access' || t.exp < nowS() || !this.store.clients[t.clientId]) {
      throw new InvalidTokenError('token inválido o vencido');
    }
    return {
      token,
      clientId: t.clientId,
      scopes: t.scopes,
      expiresAt: t.exp,
      ...(t.resource ? { resource: new URL(t.resource) } : {}),
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const key = sha256(request.token);
    const t = this.store.tokens[key];
    if (t && t.clientId === client.client_id) {
      delete this.store.tokens[key];
      this.save();
    }
  }

  private issue(clientId: string, scopes: string[], resource?: string): OAuthTokens {
    const access = opaque();
    const refresh = opaque();
    const now = nowS();
    this.store.tokens[sha256(access)] = { kind: 'access', clientId, scopes, exp: now + ACCESS_TTL_S, ...(resource ? { resource } : {}) };
    this.store.tokens[sha256(refresh)] = { kind: 'refresh', clientId, scopes, exp: now + REFRESH_TTL_S, ...(resource ? { resource } : {}) };
    this.save();
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_S,
      refresh_token: refresh,
      scope: scopes.join(' '),
    };
  }

  // Los clientes sin tokens vivos sobran; se van los más viejos primero.
  private evictClients(): void {
    const ids = Object.keys(this.store.clients);
    if (ids.length <= MAX_CLIENTS) return;
    const inUse = new Set(Object.values(this.store.tokens).map((t) => t.clientId));
    const removable = ids
      .filter((id) => !inUse.has(id))
      .sort((a, b) => (this.store.clients[a].client_id_issued_at ?? 0) - (this.store.clients[b].client_id_issued_at ?? 0));
    for (const id of removable.slice(0, ids.length - MAX_CLIENTS)) delete this.store.clients[id];
  }

  private prune(): void {
    const now = nowS();
    let changed = false;
    for (const [k, t] of Object.entries(this.store.tokens)) {
      if (t.exp < now) { delete this.store.tokens[k]; changed = true; }
    }
    for (const [k, c] of this.codes) if (c.exp < Date.now()) this.codes.delete(k);
    for (const [k, p] of this.pending) if (p.exp < Date.now()) this.pending.delete(k);
    if (changed) this.save();
  }

  private save(): void {
    try {
      const dir = dirname(STORE_PATH);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${STORE_PATH}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.store), { mode: 0o600 });
      try { chmodSync(tmp, 0o600); } catch { /* no-op en NTFS */ }
      renameSync(tmp, STORE_PATH);
    } catch (e) {
      process.stderr.write(`[eco-mcp-http] no se pudo guardar ${STORE_PATH}: ${String(e)}\n`);
    }
  }
}
