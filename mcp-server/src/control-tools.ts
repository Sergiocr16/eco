// Tools para controlar Eco sin estar frente a la app (claude.ai vía el conector
// público, o Claude Code): carpetas, qué necesita atención, restaurar, git,
// archivos, comandos de shell, notas y logs del dev server. Endpoints en
// backend/src/mcp-routes.ts.

import { z } from 'zod';
import { apiCall } from './client.js';
import { BubbleId, defineTool, errorResult, textResult, type ToolDef } from './tool-kit.js';

type GitAction = { ok: boolean; message?: string; error?: string };

function actionText(label: string, r: GitAction, extra = ''): string {
  return r.ok ? `${label}: ${r.message ?? 'ok'}${extra}` : `${label} falló: ${r.error ?? 'error desconocido'}`;
}

const relMin = (ms: number | null) => (ms === null ? '' : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

// ─── list_workspaces ─────────────────────────────────────────────────────────

type WorkspacesResp = {
  workspaces: Array<{
    path: string;
    baseBranches: string[];
    devServer: { dual: false; command: string } | { dual: true; frontend: string; backend: string } | null;
    envVars?: string[];
  }>;
};

const listWorkspacesTool = defineTool(
  'list_workspaces',
  'Carpetas (repos) donde Eco puede crear agentes, con sus ramas base sugeridas y el dev server configurado. ' +
  'Usala antes de create_bubble cuando no estás en Claude Code dentro del repo (p.ej. desde claude.ai): pasá el path ' +
  'como `workspace` y una de las ramas como `base_branch`.',
  z.object({}),
  async () => {
    const r = (await apiCall('/mcp/workspaces')) as WorkspacesResp;
    if (r.workspaces.length === 0) return textResult('No hay carpetas configuradas en Eco (Ajustes → Carpetas).');
    const out = r.workspaces.map((w) => {
      const lines = [`- ${w.path}`];
      lines.push(`  ramas base: ${w.baseBranches.length ? w.baseBranches.join(', ') : '(sin configurar: parte de HEAD)'}`);
      if (w.devServer) {
        lines.push(w.devServer.dual
          ? `  dev server dual — backend: ${w.devServer.backend} · frontend: ${w.devServer.frontend}`
          : `  dev server: ${w.devServer.command}`);
      }
      if (w.envVars?.length) lines.push(`  variables del dev server: ${w.envVars.join(', ')}`);
      return lines.join('\n');
    });
    return textResult(`Carpetas de Eco (${r.workspaces.length}):\n${out.join('\n')}`);
  },
);

// ─── workspace_server ────────────────────────────────────────────────────────

type ServerView = {
  dual: boolean; main: string; frontend: string; backend: string;
  alts: { main: string[]; frontend: string[]; backend: string[] };
  envVars: string[];
};

function serverText(ws: string, s: ServerView): string {
  const role = (label: string, cmd: string, alts: string[]) =>
    `  ${label}: ${cmd || '(vacío)'}${alts.length ? `\n${alts.map((a) => `    alternativa: ${a}`).join('\n')}` : ''}`;
  const lines = [`Dev server de ${ws} — ${s.dual ? 'dual (frontend + backend)' : 'un solo proceso'}`];
  if (s.dual) lines.push(role('backend', s.backend, s.alts.backend), role('frontend', s.frontend, s.alts.frontend));
  else lines.push(role('comando', s.main, s.alts.main));
  lines.push(`  variables: ${s.envVars.length ? s.envVars.join(', ') : '(ninguna)'}`);
  return lines.join('\n');
}

const workspaceServerTool = defineTool(
  'workspace_server',
  'Comandos del dev server de una carpeta (Ajustes → Carpetas → Dev server). Solo con `workspace` los muestra; con ' +
  'algún campo los cambia (lo que no mandes queda igual). dual: true = frontend y backend en paralelo (Eco arranca el ' +
  'backend, espera a que escuche y arranca el frontend); false = un solo proceso en `main`. alts = otras líneas por rol ' +
  'que cada bubble puede elegir (la de main/frontend/backend es la default). Eco asigna un puerto libre por rol y lo ' +
  'inyecta como PORT, SERVER_PORT y JAVA_TOOL_OPTIONS=-Dserver.port=…; en dual el frontend recibe además BACKEND_URL, ' +
  'API_PORT y BACKEND_PORT. Nunca pongas un puerto fijo: usá $PORT o dejá que el framework lo lea del entorno. ' +
  'Es config compartida: la usan todos los agentes de esa carpeta. Las variables se editan con workspace_env.',
  z.object({
    workspace: z.string().min(1).max(4096).describe('Path de la carpeta (de list_workspaces) o su nombre si es único.'),
    dual: z.boolean().optional(),
    main: z.string().max(2000).optional().describe('Comando cuando dual es false.'),
    frontend: z.string().max(2000).optional(),
    backend: z.string().max(2000).optional(),
    alts: z.object({
      main: z.array(z.string().max(2000)).max(10).optional(),
      frontend: z.array(z.string().max(2000)).max(10).optional(),
      backend: z.array(z.string().max(2000)).max(10).optional(),
    }).optional().describe('Reemplaza las alternativas de los roles que mandes.'),
  }),
  async (args) => {
    const r = (await apiCall('/mcp/workspace-server', { method: 'POST', body: args })) as {
      workspace: string; changed: boolean; server: ServerView; warnings?: string[];
    };
    const warn = r.warnings?.length ? `\n\nAtención:\n${r.warnings.map((w) => `- ${w}`).join('\n')}` : '';
    return textResult(`${r.changed ? 'Guardado.\n' : ''}${serverText(r.workspace, r.server)}${warn}`);
  },
);

// ─── workspace_env ───────────────────────────────────────────────────────────

type WorkspaceEnvResp = {
  workspace: string;
  env: Record<string, string>;
  added?: string[]; updated?: string[]; removed?: string[]; notFound?: string[];
};

const workspaceEnvTool = defineTool(
  'workspace_env',
  'Variables de entorno que Eco inyecta a los dev servers de una carpeta (Ajustes → Carpetas → Variables). ' +
  'op get: las lista (valores enmascarados salvo reveal: true). set: agrega o pisa las de `vars`, deja las demás. ' +
  'unset: borra las de `keys`. replace: reemplaza todas por `vars` (vars vacío = borrar todas). ' +
  'Nombres: letras, números y _, sin prefijo ECO_; máx. 50 variables y 4000 caracteres por valor. ' +
  'Las vars propias de Eco (PORT, HOST, …) ganan sobre estas. Un dev server ya arrancado las toma recién al reiniciarlo ' +
  '(dev_server restart). Es config compartida de la carpeta: afecta a todos los agentes de ese workspace.',
  z.object({
    workspace: z.string().min(1).max(4096).describe('Path de la carpeta (de list_workspaces) o su nombre si es único.'),
    op: z.enum(['get', 'set', 'unset', 'replace']),
    vars: z.record(z.string().max(128), z.string().max(4000)).optional().describe('NOMBRE → valor, para set / replace.'),
    keys: z.array(z.string().max(128)).max(50).optional().describe('Nombres a borrar, para unset.'),
    reveal: z.boolean().optional().describe('Mostrar los valores completos (default false: pueden ser secretos).'),
  }),
  async (args) => {
    const r = (await apiCall('/mcp/workspace-env', {
      method: 'POST',
      body: { workspace: args.workspace, op: args.op, vars: args.vars, keys: args.keys, reveal: args.reveal },
    })) as WorkspaceEnvResp;
    const entries = Object.entries(r.env);
    const list = entries.length
      ? entries.map(([k, v]) => `  ${k}=${v}`).join('\n')
      : '  (sin variables)';
    if (args.op === 'get') return textResult(`Variables de ${r.workspace} (${entries.length}):\n${list}`);
    const changes = [
      r.added?.length ? `agregadas: ${r.added.join(', ')}` : '',
      r.updated?.length ? `cambiadas: ${r.updated.join(', ')}` : '',
      r.removed?.length ? `borradas: ${r.removed.join(', ')}` : '',
      r.notFound?.length ? `no existían: ${r.notFound.join(', ')}` : '',
    ].filter(Boolean);
    return textResult(
      `${r.workspace}: ${changes.length ? changes.join(' · ') : 'sin cambios'}.\n` +
      `Quedan ${entries.length}:\n${list}\n` +
      'Los dev servers ya arrancados las toman al reiniciarlos (dev_server restart).',
    );
  },
);

// ─── list_attention ──────────────────────────────────────────────────────────

type AttentionResp = {
  offline: number;
  bubbles: Array<{
    id: string; title: string; workspace: string | null; state: string; reason: string;
    idleForMs: number | null; lastAssistantText: string | null; screen?: string;
  }>;
};

const STATE_LABEL: Record<string, string> = {
  waiting_permission: 'ESPERA PERMISO',
  waiting_input: 'terminó, espera instrucciones',
  working: 'trabajando',
  idle: 'quieto',
};

const listAttentionTool = defineTool(
  'list_attention',
  'Resumen de una sola llamada de los agentes con terminal abierto, ordenado por urgencia: primero los que esperan ' +
  'un permiso (con la pregunta en pantalla), después los que terminaron y esperan instrucciones (con su último ' +
  'mensaje), después los que trabajan. Ideal para "¿qué pasa en Eco?" desde el celular.',
  z.object({}),
  async () => {
    const r = (await apiCall('/mcp/attention', { timeoutMs: 30_000 })) as AttentionResp;
    if (r.bubbles.length === 0) return textResult(`Ningún agente con terminal abierto (${r.offline} sin terminal).`);
    const out = r.bubbles.map((b) => {
      const lines = [`- [${STATE_LABEL[b.state] ?? b.state}] ${b.title} (${b.id})${b.idleForMs !== null && b.state !== 'working' ? ` · quieto ${relMin(b.idleForMs)}` : ''}`];
      if (b.screen) lines.push(`  pantalla:\n${b.screen.split('\n').map((l) => `    ${l}`).join('\n')}`);
      else if (b.lastAssistantText && b.state === 'waiting_input') lines.push(`  último mensaje: ${b.lastAssistantText.replace(/\s+/g, ' ').slice(0, 400)}`);
      return lines.join('\n');
    });
    return textResult(`${out.join('\n')}\n\n${r.offline} agente(s) más sin terminal (offline).`);
  },
);

// ─── restore_bubble ──────────────────────────────────────────────────────────

const restoreBubbleTool = defineTool(
  'restore_bubble',
  'Desarchiva una bubble archivada (vuelve al Dashboard con su worktree intacto). Para un grupo entero usá ' +
  'archive_group con restore: true. Requiere Eco abierto.',
  z.object({ bubble_id: BubbleId }),
  async (args) => {
    const r = (await apiCall('/bubble/restore', { method: 'POST', body: { bubbleId: args.bubble_id }, timeoutMs: 20_000 })) as
      { confirmed: boolean; alreadyActive?: boolean };
    if (r.alreadyActive) return textResult(`La bubble ${args.bubble_id} no estaba archivada.`);
    return textResult(r.confirmed
      ? `Bubble ${args.bubble_id} restaurada.`
      : `Se pidió restaurar ${args.bubble_id}, pero Eco no lo confirmó a tiempo. Verificalo con list_bubbles.`);
  },
);

// ─── bubble_git ──────────────────────────────────────────────────────────────

const GIT_OPS = ['status', 'branches', 'log', 'commit', 'push', 'pull', 'fetch', 'checkout', 'merge', 'pr_status', 'pr_create', 'pr_merge'] as const;

const bubbleGitTool = defineTool(
  'bubble_git',
  'Git directo sobre el worktree de la bubble, sin pasar por el agente (no gasta su turno). Ops: status, branches, ' +
  'log, commit (sin message lo redacta Claude a partir del diff; hace git add -A), push, pull, fetch, checkout ' +
  '(branch, create), merge (source, squash), pr_status, pr_create (title/body opcionales: sin title usa los commits; ' +
  'base, draft), pr_merge (number, method; default squash). Si el agente está trabajando, avisale antes de cambiar de rama.',
  z.object({
    bubble_id: BubbleId,
    op: z.enum(GIT_OPS),
    message: z.string().max(10_000).optional().describe('commit: mensaje; merge: mensaje del merge.'),
    branch: z.string().max(200).optional().describe('checkout: rama destino.'),
    create: z.boolean().optional().describe('checkout: crearla.'),
    source: z.string().max(200).optional().describe('merge: rama a mergear en la actual.'),
    squash: z.boolean().optional().describe('merge: squash.'),
    limit: z.number().int().min(1).max(100).optional().describe('log: cantidad de commits (default 15).'),
    title: z.string().max(300).optional().describe('pr_create: título.'),
    body: z.string().max(20_000).optional().describe('pr_create: descripción.'),
    base: z.string().max(200).optional().describe('pr_create: rama base.'),
    draft: z.boolean().optional().describe('pr_create: como borrador.'),
    number: z.number().int().min(1).optional().describe('pr_merge: número del PR (sale de pr_status).'),
    method: z.enum(['merge', 'squash', 'rebase']).optional().describe('pr_merge: método (default squash).'),
  }),
  async (args) => {
    const { bubble_id, ...rest } = args;
    const slow = ['push', 'pull', 'fetch', 'commit', 'pr_create', 'pr_merge', 'pr_status', 'checkout', 'merge'].includes(args.op);
    const r = (await apiCall('/bubble/git', { method: 'POST', body: { bubbleId: bubble_id, ...rest }, timeoutMs: slow ? 150_000 : 30_000 })) as Record<string, unknown>;
    switch (args.op) {
      case 'status': return textResult(`Worktree ${String(r.dir)}\n${JSON.stringify(r.git, null, 2)}`);
      case 'log': return r.ok ? textResult(String(r.log || '(sin commits)')) : errorResult(String(r.error));
      case 'branches': return textResult(JSON.stringify(r, null, 2));
      case 'pr_status': {
        if (!r.ok) return errorResult(String(r.error));
        return textResult(r.pr ? JSON.stringify(r.pr, null, 2) : 'La rama actual no tiene PR abierto.');
      }
      case 'commit': return textResult(actionText('commit', r as GitAction, r.commitMessage ? `\nMensaje:\n${String(r.commitMessage)}` : ''));
      default: {
        const res = r as GitAction;
        return res.ok ? textResult(actionText(args.op, res)) : errorResult(actionText(args.op, res));
      }
    }
  },
);

// ─── bubble_files ────────────────────────────────────────────────────────────

type TreeResp = { entries: Array<{ path: string; type: 'file' | 'dir' }>; truncated: boolean };
type ReadResp = { ok: boolean; error?: string; path?: string; totalLines?: number; fromLine?: number; content?: string; more?: boolean };
type SearchResp = { hits: Array<{ path: string; line: number; preview: string }>; truncated: boolean };

const bubbleFilesTool = defineTool(
  'bubble_files',
  'Archivos del worktree de la bubble, sin pedírselo al agente. op tree (path, depth 1-6, default 2), read (path, ' +
  'offset_line, max_lines; default 400 líneas — usá offset_line para seguir), search (query, regex, case_sensitive, ' +
  'include = glob, path = subcarpeta). Paths relativos al worktree.',
  z.object({
    bubble_id: BubbleId,
    op: z.enum(['tree', 'read', 'search']),
    path: z.string().max(4096).optional(),
    depth: z.number().int().min(1).max(6).optional(),
    offset_line: z.number().int().min(1).optional(),
    max_lines: z.number().int().min(1).max(5000).optional(),
    query: z.string().min(1).max(500).optional(),
    regex: z.boolean().optional(),
    case_sensitive: z.boolean().optional(),
    include: z.string().max(200).optional().describe('Glob de archivos para search, p.ej. "*.ts".'),
    max_results: z.number().int().min(1).max(500).optional(),
  }),
  async (args) => {
    const body = {
      bubbleId: args.bubble_id, op: args.op, path: args.path, depth: args.depth, offsetLine: args.offset_line,
      maxLines: args.max_lines, query: args.query, regex: args.regex, caseSensitive: args.case_sensitive,
      include: args.include, maxResults: args.max_results,
    };
    const r = await apiCall('/bubble/files', { method: 'POST', body, timeoutMs: 30_000 });
    if (args.op === 'tree') {
      const t = r as TreeResp;
      if (t.entries.length === 0) return textResult('(vacío)');
      return textResult(t.entries.map((e) => `${e.path}${e.type === 'dir' ? '/' : ''}`).join('\n') + (t.truncated ? '\n[lista truncada]' : ''));
    }
    if (args.op === 'read') {
      const f = r as ReadResp;
      if (!f.ok) return errorResult(f.error ?? 'No se pudo leer');
      const end = (f.fromLine ?? 1) + (f.content ?? '').split('\n').length - 1;
      return textResult(`${f.path} — líneas ${f.fromLine}-${end} de ${f.totalLines}${f.more ? ` (hay más: offset_line ${end + 1})` : ''}\n\n${f.content}`);
    }
    const s = r as SearchResp;
    if (s.hits.length === 0) return textResult('Sin resultados.');
    return textResult(s.hits.map((h) => `${h.path}:${h.line}: ${h.preview}`).join('\n') + (s.truncated ? '\n[resultados truncados]' : ''));
  },
);

// ─── run_in_bubble ───────────────────────────────────────────────────────────

const runInBubbleTool = defineTool(
  'run_in_bubble',
  'Corre un comando de shell de una vez en el worktree de la bubble (tests, build, git log, ls…) y devuelve la salida ' +
  'y el exit code. Es un proceso aparte: no usa ni interrumpe la terminal del agente. No es interactivo; timeout_s ' +
  'default 120, máx 600. La salida se recorta a los últimos 100 KB.',
  z.object({
    bubble_id: BubbleId,
    command: z.string().min(1).max(4000),
    timeout_s: z.number().int().min(1).max(600).optional(),
  }),
  async (args) => {
    const timeoutS = args.timeout_s ?? 120;
    const r = (await apiCall('/bubble/exec', {
      method: 'POST', body: { bubbleId: args.bubble_id, command: args.command, timeoutS }, timeoutMs: (timeoutS + 20) * 1000,
    })) as { ok: boolean; exitCode: number | null; timedOut: boolean; output: string; truncated: boolean; durationMs: number };
    const head = r.timedOut
      ? `Venció a los ${timeoutS} s (proceso terminado).`
      : `exit ${r.exitCode} en ${(r.durationMs / 1000).toFixed(1)} s.`;
    const text = `${head}${r.truncated ? ' [salida recortada al final]' : ''}\n\n${r.output || '(sin salida)'}`;
    return r.ok ? textResult(text) : errorResult(text);
  },
);

// ─── bubble_notes ────────────────────────────────────────────────────────────

const bubbleNotesTool = defineTool(
  'bubble_notes',
  'Notas de la bubble (tab Notas de Eco). op list (todas con su texto), add (title, body en markdown), summarize ' +
  '(Claude resume qué se hizo, dónde quedó y próximos pasos a partir de la terminal; save: true la guarda como nota). ' +
  'list/add y summarize con save requieren Eco abierto.',
  z.object({
    bubble_id: BubbleId,
    op: z.enum(['list', 'add', 'summarize']),
    title: z.string().max(200).optional(),
    body: z.string().max(100_000).optional(),
    save: z.boolean().optional(),
  }),
  async (args) => {
    const r = (await apiCall('/bubble/notes', {
      method: 'POST',
      body: { bubbleId: args.bubble_id, op: args.op, title: args.title, body: args.body, save: args.save },
      timeoutMs: args.op === 'summarize' ? 130_000 : 20_000,
    })) as { notes?: Array<{ title: string; body: string; updatedAt: number }>; note?: { id: string; title: string }; markdown?: string; saved?: boolean; saveError?: string };
    if (args.op === 'list') {
      const notes = r.notes ?? [];
      if (notes.length === 0) return textResult('La bubble no tiene notas.');
      return textResult(notes.map((n) => `## ${n.title} (${new Date(n.updatedAt).toISOString().slice(0, 16).replace('T', ' ')})\n${n.body}`).join('\n\n'));
    }
    if (args.op === 'add') return textResult(`Nota "${r.note?.title}" agregada.`);
    const saved = args.save ? (r.saved ? '\n\n(guardado como nota)' : `\n\n(no se pudo guardar: ${r.saveError})`) : '';
    return textResult(`${r.markdown ?? ''}${saved}`);
  },
);

// ─── get_dev_logs ────────────────────────────────────────────────────────────

const getDevLogsTool = defineTool(
  'get_dev_logs',
  'Log del dev server de la bubble (sin colores), las últimas N líneas por rol. dev_server status muestra solo unas ' +
  'pocas; usá esta para ver un stack trace o por qué se cayó.',
  z.object({
    bubble_id: BubbleId,
    role: z.enum(['main', 'frontend', 'backend']).optional(),
    lines: z.number().int().min(1).max(2000).optional().describe('Default 150.'),
  }),
  async (args) => {
    const r = (await apiCall('/bubble/dev-logs', {
      method: 'POST', body: { bubbleId: args.bubble_id, role: args.role, lines: args.lines ?? 150 },
    })) as { logs: Array<{ role: string; status: string; port: number | null; exitCode: number | null; log: string }> };
    if (r.logs.length === 0) return textResult('La bubble no tiene dev server arrancado en esta sesión de Eco.');
    return textResult(r.logs.map((l) =>
      `── ${l.role}: ${l.status}${l.port ? ` :${l.port}` : ''}${l.exitCode !== null ? ` (exit ${l.exitCode})` : ''}\n${l.log || '(sin output)'}`).join('\n\n'));
  },
);

export const CONTROL_TOOLS: ToolDef[] = [
  listWorkspacesTool,
  workspaceServerTool,
  workspaceEnvTool,
  listAttentionTool,
  restoreBubbleTool,
  bubbleGitTool,
  bubbleFilesTool,
  runInBubbleTool,
  bubbleNotesTool,
  getDevLogsTool,
];
