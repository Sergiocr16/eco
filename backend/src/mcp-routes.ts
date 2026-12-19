// Endpoints de las tools MCP para controlar Eco desde afuera (claude.ai vía el
// conector público, o Claude Code): carpetas, qué necesita atención, restaurar,
// git, archivos, comandos de shell, notas y logs del dev server.
//
// Todos van en MCP_FREE (index.ts) y validan id + dueño con resolveOwnedBubble.
// Viven aparte de index.ts por tamaño; lo que es local de index.ts llega en `deps`.

import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { isAllowedWorkspace, workspacesForUser } from './config.js';
import { getBubblesSnapshot, waitForBubble, type BubbleSummary } from './bubbles-index.js';
import { getWorktree, ensureWorktree } from './worktree-manager.js';
import * as gitOps from './git-ops.js';
import * as gitAdv from './git-ops-advanced.js';
import * as devServer from './dev-server.js';
import * as workspaceConfig from './workspace-config.js';
import { listTree } from './fs-tree.js';
import { searchInWorkspace } from './fs-search.js';
import { resolveSafePath } from './fs-paths.js';
import { buildSafeEnv } from './security.js';
import { githubEnvOverrides } from './github-runtime.js';
import { detachForGroup, killTree, shellRun } from './platform.js';
import { getBubblePtyBuffer } from './pty-server.js';
import { summarizeBubble } from './notes-summary.js';
import { stripAnsi } from './strip-ansi.js';
import { broadcastClientActionToUser, broadcastServerMessage } from './ws-server.js';
import { getMachineUser } from './machine-user.js';
import { requestFromUi, resolveUiReply } from './ui-requests.js';

type StatusLike = {
  state: string;
  reason: string;
  transcript: { lastAssistantText?: string | null; lastAssistantAt?: string | null } | null;
  lastOutput: string;
  terminals: Array<{ idleForMs: number }>;
};

export type McpRouteDeps = {
  errResponse: (res: Response, status: number, code: string, message: string) => unknown;
  resolveOwnedBubble: (req: Request, res: Response, rawId: unknown) => BubbleSummary | null;
  requireUiForOwner: (res: Response, ownerId: string) => boolean;
  buildBubbleStatus: (
    bubble: BubbleSummary,
    opts: { lines: number; transcript: boolean; git: boolean; agent: 'claude' | 'codex' },
  ) => Promise<StatusLike>;
  gitSummaryFor: (dir: string, bubbleId: string) => Promise<unknown>;
  invalidateFileChanges: (dir: string) => void;
  uiConfirmMs: number;
};

const EXEC_OUTPUT_MAX = 100_000;
const EXEC_MAX_CONCURRENT = 3;
const NOTES_UI_TIMEOUT_MS = 10_000;

function bad(deps: McpRouteDeps, res: Response, issues: z.ZodError): void {
  deps.errResponse(res, 400, 'http.invalid_body', issues.issues[0]?.message ?? 'Cuerpo inválido');
}

// Valor enmascarado: estas variables suelen llevar credenciales y el MCP puede estar en claude.ai.
function maskValue(v: string): string {
  if (v.length === 0) return '(vacío)';
  if (v.length <= 6) return `•••• (${v.length} caracteres)`;
  return `${v.slice(0, 2)}•••• (${v.length} caracteres)`;
}
function maskEnv(env: Record<string, string>, reveal: boolean): Record<string, string> {
  return reveal ? env : Object.fromEntries(Object.entries(env).map(([k, v]) => [k, maskValue(v)]));
}

// Path exacto (sin la barra final) o, si es único, el nombre de la carpeta.
function resolveWorkspaceArg(raw: string, visible: string[]):
  { ok: true; path: string } | { ok: false; message: string } {
  const want = raw.trim().replace(/[\\/]+$/, '');
  if (visible.includes(want)) return { ok: true, path: want };
  const byName = visible.filter((ws) => basename(ws) === want);
  if (byName.length === 1) return { ok: true, path: byName[0] };
  if (byName.length > 1) return { ok: false, message: `"${raw}" coincide con varias carpetas: ${byName.join(', ')}. Pasá el path completo.` };
  return { ok: false, message: `Carpeta no permitida: ${raw}. Las disponibles salen de list_workspaces.` };
}

export function registerMcpRoutes(app: Express, deps: McpRouteDeps): void {
  const { errResponse, resolveOwnedBubble, requireUiForOwner } = deps;

  // Carpeta de trabajo de la bubble (su worktree). null = ya respondió el error.
  function bubbleDir(bubble: BubbleSummary, res: Response): string | null {
    if (!bubble.workspace) {
      errResponse(res, 409, 'dev.no_workspace', 'La bubble no tiene workspace');
      return null;
    }
    if (!isAllowedWorkspace(bubble.workspace, bubble.ownerId)) {
      errResponse(res, 403, 'workspace.not_allowed', 'Workspace no permitido');
      return null;
    }
    return getWorktree(bubble.id) ?? ensureWorktree(bubble.id, bubble.workspace);
  }

  // ─── Carpetas permitidas + ramas base + server configurado ──────────────
  app.get('/mcp/workspaces', (req: Request, res: Response) => {
    const uid = req.ecoUser?.id ?? getMachineUser() ?? undefined;
    const visible = workspacesForUser(uid);
    const configs = workspaceConfig.readAll(visible);
    res.json({
      ok: true,
      workspaces: visible.map((ws) => {
        const cfg = configs[ws];
        const server = cfg?.server;
        return {
          path: ws,
          baseBranches: (cfg?.baseBranches ?? '').split(',').map((s) => s.trim()).filter(Boolean),
          devServer: server && (server.main || server.frontend || server.backend)
            ? (server.dual ? { dual: true, frontend: server.frontend, backend: server.backend } : { dual: false, command: server.main })
            : null,
          // Solo nombres: los valores pueden ser secretos (workspace_env get los muestra enmascarados).
          envVars: Object.keys(server?.env ?? {}),
        };
      }),
    });
  });

  // ─── Comandos del dev server por carpeta (Ajustes → Carpetas → Dev server) ─
  const CmdLine = z.string().max(2000);
  const CmdAlts = z.array(CmdLine).max(10);
  const WorkspaceServerSchema = z.object({
    workspace: z.string().min(1).max(4096),
    dual: z.boolean().optional(),
    main: CmdLine.optional(),
    frontend: CmdLine.optional(),
    backend: CmdLine.optional(),
    alts: z.object({ main: CmdAlts.optional(), frontend: CmdAlts.optional(), backend: CmdAlts.optional() }).optional(),
  });
  app.post('/mcp/workspace-server', (req: Request, res: Response) => {
    const uid = req.ecoUser?.id ?? getMachineUser() ?? undefined;
    if (!uid) return errResponse(res, 409, 'eco.no_user', 'No hay usuario dueño en esta Mac');
    const parsed = WorkspaceServerSchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    const workspace = resolveWorkspaceArg(parsed.data.workspace, workspacesForUser(uid));
    if (!workspace.ok) return errResponse(res, 400, 'wsp.not_allowed', workspace.message);
    const ws = workspace.path;
    const { dual, main, frontend, backend, alts } = parsed.data;
    const current = workspaceConfig.getFor(ws).server;
    const view = (s: workspaceConfig.WorkspaceServerConfig) => ({
      dual: s.dual, main: s.main, frontend: s.frontend, backend: s.backend, alts: s.alts, envVars: Object.keys(s.env),
    });

    const touched = [dual, main, frontend, backend, alts].some((x) => x !== undefined);
    if (!touched) return res.json({ ok: true, workspace: ws, changed: false, server: view(current) });

    const patch: Parameters<typeof workspaceConfig.setFor>[1]['server'] = {};
    if (dual !== undefined) patch.dual = dual;
    if (main !== undefined) patch.main = main;
    if (frontend !== undefined) patch.frontend = frontend;
    if (backend !== undefined) patch.backend = backend;
    // setFor reemplaza `alts` entero: se mezcla por rol para no borrar los roles que no vinieron.
    if (alts) patch.alts = { ...current.alts, ...alts };
    const next = workspaceConfig.setFor(ws, { server: patch }).server;
    broadcastServerMessage({ type: 'workspace_config_changed', workspace: ws });

    const warnings: string[] = [];
    if (next.dual && (!next.frontend || !next.backend)) warnings.push('Modo dual sin comando de frontend o de backend: ese rol no va a arrancar.');
    if (!next.dual && !next.main && (next.frontend || next.backend)) warnings.push('dual está apagado y no hay comando `main`: el server no tiene qué arrancar.');
    const hardcoded = [next.main, next.frontend, next.backend].filter((c) => /(--port[ =]|-Dserver\.port=|PORT=)\d{2,5}\b/.test(c));
    if (hardcoded.length) warnings.push(`Puerto fijo en: ${hardcoded.join(' | ')}. Eco asigna el puerto; usá $PORT.`);
    res.json({ ok: true, workspace: ws, changed: true, server: view(next), warnings });
  });

  // ─── Variables de entorno del dev server por carpeta (Ajustes → Carpetas) ──
  const WorkspaceEnvSchema = z.object({
    workspace: z.string().min(1).max(4096),
    op: z.enum(['get', 'set', 'unset', 'replace']),
    vars: z.record(z.string().max(128), z.string().max(workspaceConfig.ENV_MAX_VALUE)).optional(),
    keys: z.array(z.string().max(128)).max(workspaceConfig.ENV_MAX_VARS).optional(),
    reveal: z.boolean().optional(),
  });
  app.post('/mcp/workspace-env', (req: Request, res: Response) => {
    const uid = req.ecoUser?.id ?? getMachineUser() ?? undefined;
    if (!uid) return errResponse(res, 409, 'eco.no_user', 'No hay usuario dueño en esta Mac');
    const parsed = WorkspaceEnvSchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    const { op, vars = {}, keys = [], reveal = false } = parsed.data;

    const workspace = resolveWorkspaceArg(parsed.data.workspace, workspacesForUser(uid));
    if (!workspace.ok) return errResponse(res, 400, 'wsp.not_allowed', workspace.message);
    const ws = workspace.path;
    const before = workspaceConfig.getFor(ws).server.env;

    if (op === 'get') return res.json({ ok: true, workspace: ws, env: maskEnv(before, reveal) });
    if (op === 'set' && Object.keys(vars).length === 0) {
      return errResponse(res, 400, 'http.invalid_body', 'set necesita `vars`');
    }
    if (op === 'unset' && keys.length === 0) return errResponse(res, 400, 'http.invalid_body', 'unset necesita `keys`');

    // Lo que normalizeEnv descartaría en silencio se reporta acá, sin aplicar nada.
    const rejected: Array<{ key: string; reason: string }> = [];
    for (const k of Object.keys(vars)) {
      const problem = workspaceConfig.envKeyProblem(k.trim());
      if (problem) rejected.push({ key: k, reason: problem });
    }
    if (rejected.length) {
      return errResponse(res, 400, 'wsp.env_invalid', `Variables rechazadas: ${rejected.map((r) => `${r.key} (${r.reason})`).join('; ')}`);
    }

    const trimmed = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k.trim(), v]));
    let next: Record<string, string>;
    if (op === 'replace') next = trimmed;
    else if (op === 'set') next = { ...before, ...trimmed };
    else {
      const drop = new Set(keys.map((k) => k.trim()));
      next = Object.fromEntries(Object.entries(before).filter(([k]) => !drop.has(k)));
    }
    if (Object.keys(next).length > workspaceConfig.ENV_MAX_VARS) {
      return errResponse(res, 400, 'wsp.env_too_many', `Máximo ${workspaceConfig.ENV_MAX_VARS} variables por carpeta (quedarían ${Object.keys(next).length})`);
    }

    const after = workspaceConfig.setFor(ws, { server: { env: next } }).server.env;
    broadcastServerMessage({ type: 'workspace_config_changed', workspace: ws });
    res.json({
      ok: true,
      workspace: ws,
      added: Object.keys(after).filter((k) => !(k in before)),
      updated: Object.keys(after).filter((k) => k in before && before[k] !== after[k]),
      removed: Object.keys(before).filter((k) => !(k in after)),
      notFound: op === 'unset' ? keys.map((k) => k.trim()).filter((k) => !(k in before)) : [],
      env: maskEnv(after, reveal),
    });
  });

  // ─── Qué necesita atención: estado real de cada bubble con terminal ──────
  const STATE_ORDER: Record<string, number> = { waiting_permission: 0, waiting_input: 1, working: 2, idle: 3 };
  app.get('/mcp/attention', async (req: Request, res: Response) => {
    const uid = req.ecoUser?.id ?? getMachineUser();
    if (!uid) return errResponse(res, 409, 'eco.no_user', 'No hay usuario dueño en esta Mac');
    const active = getBubblesSnapshot(uid).bubbles.filter((b) => !b.archived);
    try {
      const rows = await Promise.all(active.map(async (b) => {
        const s = await deps.buildBubbleStatus(b, { lines: 12, transcript: true, git: false, agent: 'claude' });
        return { b, s };
      }));
      const live = rows.filter((r) => r.s.state !== 'offline');
      live.sort((x, y) => (STATE_ORDER[x.s.state] ?? 9) - (STATE_ORDER[y.s.state] ?? 9) || y.b.updatedAt - x.b.updatedAt);
      res.json({
        ok: true,
        offline: rows.length - live.length,
        bubbles: live.map(({ b, s }) => ({
          id: b.id,
          title: b.title,
          workspace: b.workspace || null,
          state: s.state,
          reason: s.reason,
          idleForMs: s.terminals.length ? Math.min(...s.terminals.map((t) => t.idleForMs)) : null,
          lastAssistantText: s.transcript?.lastAssistantText ? s.transcript.lastAssistantText.slice(0, 600) : null,
          // La pregunta del prompt de permiso está en pantalla, no en el transcript.
          ...(s.state === 'waiting_permission' ? { screen: s.lastOutput } : {}),
        })),
      });
    } catch (e) {
      console.error('[mcp/attention]', e);
      errResponse(res, 500, 'bubble.status_failed', 'No se pudo armar el resumen');
    }
  });

  // ─── Restaurar una bubble archivada (la aplica la UI) ────────────────────
  app.post('/bubble/restore', async (req: Request, res: Response) => {
    const bubble = resolveOwnedBubble(req, res, req.body?.bubbleId);
    if (!bubble) return;
    if (!bubble.archived) return res.json({ ok: true, bubbleId: bubble.id, confirmed: true, alreadyActive: true });
    if (!requireUiForOwner(res, bubble.ownerId)) return;
    broadcastClientActionToUser(bubble.ownerId, { kind: 'unarchive_bubble', id: bubble.id });
    const r = await waitForBubble(bubble.ownerId, bubble.id, (b) => !!b && !b.archived, deps.uiConfirmMs);
    res.json({ ok: true, bubbleId: bubble.id, confirmed: r.confirmed });
  });

  // ─── Git directo sobre el worktree (sin pasar por el agente) ─────────────
  const BubbleGitSchema = z.object({
    bubbleId: z.string().min(1).max(128),
    op: z.enum(['status', 'branches', 'log', 'commit', 'push', 'pull', 'fetch', 'checkout', 'merge', 'pr_status', 'pr_create', 'pr_merge']),
    message: z.string().max(10_000).optional(),
    branch: z.string().max(200).optional(),
    create: z.boolean().optional(),
    source: z.string().max(200).optional(),
    squash: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    title: z.string().max(300).optional(),
    body: z.string().max(20_000).optional(),
    base: z.string().max(200).optional(),
    draft: z.boolean().optional(),
    number: z.number().int().min(1).optional(),
    method: z.enum(['merge', 'squash', 'rebase']).optional(),
  });
  app.post('/bubble/git', async (req: Request, res: Response) => {
    const parsed = BubbleGitSchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
    if (!bubble) return;
    const dir = bubbleDir(bubble, res);
    if (!dir) return;
    const a = parsed.data;
    try {
      switch (a.op) {
        case 'status': return res.json({ ok: true, dir, git: await deps.gitSummaryFor(dir, bubble.id) });
        case 'branches': return res.json(gitOps.listBranches(dir));
        case 'log': {
          const r = gitOps.git(['log', `-n${a.limit ?? 15}`, '--format=%h %ad %an  %s', '--date=short'], dir);
          return r.ok ? res.json({ ok: true, log: r.stdout.trim() }) : res.json({ ok: false, error: r.stderr.trim() });
        }
        case 'commit': {
          let message = a.message?.trim();
          if (!message) {
            const s = gitOps.suggestCommitMessage(dir);
            if (!s.ok) return res.json({ ok: false, error: `No se pudo sugerir el mensaje: ${s.error}` });
            message = s.message;
          }
          const r = gitOps.commitWithMessage(dir, message);
          deps.invalidateFileChanges(dir);
          return res.json({ ...r, commitMessage: message });
        }
        case 'push': return res.json(gitOps.push(dir));
        case 'pull': { const r = gitOps.pull(dir); deps.invalidateFileChanges(dir); return res.json(r); }
        case 'fetch': return res.json(gitOps.fetch(dir));
        case 'checkout': {
          if (!a.branch || !gitOps.isValidRef(a.branch)) return errResponse(res, 400, 'http.invalid_body', 'branch inválido');
          const r = await gitOps.checkoutBranch(dir, a.branch, !!a.create, 'plain');
          deps.invalidateFileChanges(dir);
          return res.json(r);
        }
        case 'merge': {
          if (!a.source) return errResponse(res, 400, 'http.invalid_body', 'source requerido');
          const r = gitAdv.mergeBranch(dir, a.source, { squash: a.squash, message: a.message });
          deps.invalidateFileChanges(dir);
          return res.json(r);
        }
        case 'pr_status': return res.json(await gitOps.currentPullRequest(dir));
        case 'pr_create': return res.json(await gitOps.createPullRequest(dir, { title: a.title, body: a.body, base: a.base, draft: a.draft }));
        case 'pr_merge': {
          if (!a.number) return errResponse(res, 400, 'http.invalid_body', 'number requerido');
          return res.json(await gitOps.mergePullRequest(dir, a.number, a.method ?? 'squash'));
        }
      }
    } catch (e) {
      console.error('[bubble/git]', a.op, e);
      errResponse(res, 500, 'git.failed', 'La operación de git falló');
    }
  });

  // ─── Archivos del worktree: árbol, lectura y búsqueda ────────────────────
  const BubbleFilesSchema = z.object({
    bubbleId: z.string().min(1).max(128),
    op: z.enum(['tree', 'read', 'search']),
    path: z.string().max(4096).optional(),
    depth: z.number().int().min(1).max(6).optional(),
    offsetLine: z.number().int().min(1).optional(),
    maxLines: z.number().int().min(1).max(5000).optional(),
    query: z.string().min(1).max(500).optional(),
    regex: z.boolean().optional(),
    caseSensitive: z.boolean().optional(),
    include: z.string().max(200).optional(),
    maxResults: z.number().int().min(1).max(500).optional(),
  });
  app.post('/bubble/files', async (req: Request, res: Response) => {
    const parsed = BubbleFilesSchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
    if (!bubble) return;
    const dir = bubbleDir(bubble, res);
    if (!dir) return;
    const a = parsed.data;
    const safe = resolveSafePath(dir, a.path ?? '');
    if (!safe.ok) return errResponse(res, 400, safe.code, safe.error);
    if (a.op === 'tree') {
      return res.json(listTree({ workdir: dir, subPath: safe.rel, maxDepth: a.depth ?? 2, includeHidden: false }));
    }
    if (a.op === 'read') {
      if (!safe.rel) return errResponse(res, 400, 'http.invalid_body', 'path requerido');
      const r = gitOps.readFileContents(dir, safe.rel);
      if (!r.ok || r.binary) return res.json(r.ok ? { ok: false, error: 'Archivo binario' } : r);
      const lines = r.content.split('\n');
      const from = (a.offsetLine ?? 1) - 1;
      const count = a.maxLines ?? 400;
      return res.json({
        ok: true, path: safe.rel, totalLines: lines.length, fromLine: from + 1,
        content: lines.slice(from, from + count).join('\n'),
        more: from + count < lines.length, truncatedFile: r.truncated,
      });
    }
    if (!a.query) return errResponse(res, 400, 'http.invalid_body', 'query requerido');
    const r = await searchInWorkspace({
      workdir: safe.abs, query: a.query, regex: !!a.regex, caseSensitive: !!a.caseSensitive,
      includePattern: a.include, maxResults: a.maxResults ?? 100,
    });
    if (!r.ok) return res.status(r.code === 'search.timeout' ? 504 : 500).json({ error: r.code, message: r.error });
    res.json(r);
  });

  // ─── Comando de shell de una vez en el worktree ──────────────────────────
  // Equivale a escribir en una terminal de la bubble (que send_to_bubble ya
  // permite), pero sin ocupar al agente: proceso aparte, con timeout y salida acotada.
  let execActive = 0;
  const BubbleExecSchema = z.object({
    bubbleId: z.string().min(1).max(128),
    command: z.string().min(1).max(4000),
    timeoutS: z.number().int().min(1).max(600).default(120),
  });
  app.post('/bubble/exec', async (req: Request, res: Response) => {
    const parsed = BubbleExecSchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
    if (!bubble) return;
    const dir = bubbleDir(bubble, res);
    if (!dir) return;
    if (execActive >= EXEC_MAX_CONCURRENT) return errResponse(res, 429, 'shell.too_concurrent', 'Demasiados comandos en curso');
    const { command, timeoutS } = parsed.data;
    console.log(`[bubble/exec] ${bubble.id}: ${command.slice(0, 200)}`);
    req.setTimeout((timeoutS + 15) * 1000);
    execActive += 1;
    try {
      res.json(await runOnce(command, dir, timeoutS * 1000, bubble.ownerId));
    } finally {
      execActive -= 1;
    }
  });

  // ─── Notas (viven en Firestore → las resuelve la UI) + resumen ───────────
  const BubbleNotesSchema = z.object({
    bubbleId: z.string().min(1).max(128),
    op: z.enum(['list', 'add', 'summarize']),
    title: z.string().max(200).optional(),
    body: z.string().max(100_000).optional(),
    save: z.boolean().optional(),
  });
  app.post('/bubble/notes', async (req: Request, res: Response) => {
    const parsed = BubbleNotesSchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
    if (!bubble) return;
    const a = parsed.data;
    const addNote = (title: string, body: string) => requestFromUi(bubble.ownerId,
      (requestId) => ({ kind: 'notes_request', requestId, id: bubble.id, op: 'add', note: { title, body } }), NOTES_UI_TIMEOUT_MS);

    if (a.op === 'summarize') {
      if (a.save && !requireUiForOwner(res, bubble.ownerId)) return;
      req.setTimeout(120_000);
      const r = summarizeBubble({ bubbleTitle: bubble.title, workspace: bubble.workspace || undefined, ptyBuffer: getBubblePtyBuffer(bubble.id), messages: [] });
      if (!r.ok) return errResponse(res, 500, 'notes.summarize_failed', r.error);
      if (!a.save) return res.json({ ok: true, markdown: r.markdown });
      const saved = await addNote(a.title?.trim() || `Resumen ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, r.markdown);
      return res.json({ ok: true, markdown: r.markdown, saved: saved.ok, ...(saved.ok ? {} : { saveError: saved.error }) });
    }
    if (!requireUiForOwner(res, bubble.ownerId)) return;
    if (a.op === 'add') {
      if (!a.body?.trim()) return errResponse(res, 400, 'http.invalid_body', 'body requerido');
      const r = await addNote(a.title?.trim() || 'Nota', a.body);
      return r.ok ? res.json({ ok: true, note: r.data }) : errResponse(res, 504, 'eco.ui_timeout', r.error);
    }
    const r = await requestFromUi(bubble.ownerId,
      (requestId) => ({ kind: 'notes_request', requestId, id: bubble.id, op: 'list' }), NOTES_UI_TIMEOUT_MS);
    return r.ok ? res.json({ ok: true, notes: r.data }) : errResponse(res, 504, 'eco.ui_timeout', r.error);
  });

  // Respuesta de la UI a un requestFromUi. Solo con sesión de Firebase del dueño (no MCP_FREE).
  const UiReplySchema = z.object({
    requestId: z.string().min(1).max(64),
    ok: z.boolean(),
    data: z.unknown().optional(),
    error: z.string().max(500).optional(),
  });
  app.post('/ui/reply', (req: Request, res: Response) => {
    const parsed = UiReplySchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    if (!req.ecoUser) return errResponse(res, 401, 'http.unauthorized', 'No autorizado');
    const { requestId, ok, data, error } = parsed.data;
    const accepted = resolveUiReply(req.ecoUser.id, requestId, ok ? { ok: true, data } : { ok: false, error: error ?? 'error' });
    res.json({ ok: true, accepted });
  });

  // ─── Logs del dev server (sin ANSI, últimas N líneas) ────────────────────
  const BubbleDevLogsSchema = z.object({
    bubbleId: z.string().min(1).max(128),
    role: z.enum(['main', 'frontend', 'backend']).optional(),
    lines: z.number().int().min(1).max(2000).default(150),
  });
  app.post('/bubble/dev-logs', (req: Request, res: Response) => {
    const parsed = BubbleDevLogsSchema.safeParse(req.body);
    if (!parsed.success) return bad(deps, res, parsed.error);
    const bubble = resolveOwnedBubble(req, res, parsed.data.bubbleId);
    if (!bubble) return;
    const roles = parsed.data.role ? [parsed.data.role] : (['main', 'frontend', 'backend'] as const);
    const logs = roles.flatMap((role) => {
      const s = devServer.devStatus(bubble.id, role);
      if (!s) return [];
      const text = stripAnsi(devServer.devLogs(bubble.id, role)).split('\n');
      return [{ role, status: s.status, port: s.port, exitCode: s.exitCode, log: text.slice(-parsed.data.lines).join('\n') }];
    });
    res.json({ ok: true, logs });
  });
}

function runOnce(command: string, cwd: string, timeoutMs: number, ownerId: string): Promise<{
  ok: boolean; exitCode: number | null; timedOut: boolean; output: string; truncated: boolean; durationMs: number;
}> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const { cmd, args } = shellRun(command);
    let out = '';
    let truncated = false;
    const append = (c: Buffer) => {
      out += c.toString('utf-8');
      // Se queda con la cola: el final (errores, resumen de tests) es lo que importa.
      if (out.length > EXEC_OUTPUT_MAX * 2) { out = out.slice(-EXEC_OUTPUT_MAX); truncated = true; }
    };
    let proc;
    try {
      proc = spawn(cmd, args, {
        cwd,
        env: buildSafeEnv({ GIT_TERMINAL_PROMPT: '0', CI: '1', ...githubEnvOverrides(ownerId) }),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: detachForGroup,
      });
    } catch (e) {
      resolve({ ok: false, exitCode: null, timedOut: false, output: e instanceof Error ? e.message : String(e), truncated: false, durationMs: 0 });
      return;
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (proc.pid) killTree(proc.pid, 'SIGKILL');
    }, timeoutMs);
    proc.stdout?.on('data', append);
    proc.stderr?.on('data', append);
    proc.on('error', (e) => { out += `\n${e.message}`; });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (out.length > EXEC_OUTPUT_MAX) { out = out.slice(-EXEC_OUTPUT_MAX); truncated = true; }
      resolve({ ok: code === 0 && !timedOut, exitCode: code, timedOut, output: stripAnsi(out), truncated, durationMs: Date.now() - t0 });
    });
  });
}
