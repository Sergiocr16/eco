// Mensajes del WebSocket `/ws`. Es un canal SOLO server → cliente: el tab de
// Conversación (que era el único que mandaba `prompt`/`interrupt`) se removió,
// y con él el Claude Agent SDK. Los agentes ahora viven en el PTY (`/ws/pty`).

// Acciones que el backend le pide al frontend. El productor es el MCP server
// externo vía los endpoints `/bubble/*`: el estado de las burbujas vive en
// Firestore a través del frontend, así que cerrar/renombrar/categorizar desde
// afuera se delega a la UI (que confirma vía /bubbles/sync). Se emiten SOLO a
// las conexiones del dueño (`broadcastClientActionToUser`).
export type ClientAction =
  | {
    kind: 'open_bubble';
    id: string;
    title: string;
    focus: boolean;
    agent?: 'claude' | 'codex';
    workspace?: string;
    baseBranch?: string;
    groupId?: string;
  }
  | { kind: 'archive_bubble'; id: string }
  | { kind: 'delete_bubble'; id: string }
  | { kind: 'rename_bubble'; id: string; title: string }
  | {
      kind: 'focus_bubble';
      id: string;
      tab?: 'terminal' | 'git' | 'browser' | 'server' | 'files' | 'notes';
      gitView?: 'changes' | 'history' | 'prs';
      file?: string;
      url?: string;
    }
  | {
      kind: 'navigate';
      screen: 'dashboard' | 'archived' | 'settings' | 'admin' | 'folders' | 'files';
      view?: 'grid' | 'kanban' | 'graph';
    }
  // Muestra el navegador de la bubble (tools browser_* del MCP) y navega a `url`.
  | { kind: 'open_browser'; id: string; url?: string }
  | { kind: 'browser_tab'; id: string; op: 'new' | 'select' | 'close'; tabId: string; url?: string; isolated?: boolean }
  | { kind: 'set_bubble_categories'; id: string; categoryIds: string[] }
  // Grupos de agentes (tools *_group del MCP). `upsert_group` crea o edita.
  | { kind: 'upsert_group'; group: { id: string; name: string } }
  | { kind: 'delete_group'; groupId: string }
  | { kind: 'archive_group'; groupId: string; archived: boolean }
  | { kind: 'set_bubble_group'; id: string; groupId: string | null }
  | { kind: 'unarchive_bubble'; id: string }
  // Pedido con respuesta: la UI lo resuelve y contesta en POST /ui/reply con el mismo requestId.
  | { kind: 'notes_request'; requestId: string; id: string; op: 'list' | 'add'; note?: { title: string; body: string } };

export type ServerMessage =
  | { type: 'client_action'; action: ClientAction }
  | { type: 'pty_status'; bubbleId: string; running: boolean; active?: boolean }
  // Estado agregado de todos los PTY vivos. El shell cuenta para busy.
  // busyAgents identifica únicamente los agentes trabajando en esta burbuja.
  | { type: 'pty_busy_change'; bubbleId: string; busy: boolean; busyAgents: ('codex' | 'claude')[] }
  | { type: 'dev_status'; bubbleId: string; role?: 'main' | 'frontend' | 'backend'; status: 'idle' | 'starting' | 'running' | 'stopped' | 'error'; port: number; url: string; command: string; exitCode: number | null; skill?: string }
  | { type: 'dev_log'; bubbleId: string; role: 'main' | 'frontend' | 'backend'; chunk: string }
  // Sync cross-device del estado del usuario (bubbles, categorías, notas, etc.).
  // El backend lo empuja a los OTROS dispositivos del mismo usuario cuando uno
  // guarda un doc. `key` es la clave del doc (p.ej. "bubble:b_1", "prefs").
  | { type: 'doc_updated'; key: string; value: unknown; updatedAt: number }
  | { type: 'doc_deleted'; key: string }
  // Tema activo del CLI de Claude (`/theme`); la terminal pinta el fondo que
  // ese tema espera. Snapshot al conectar + push cuando cambia settings.json.
  | { type: 'claude_theme'; theme: { id: string; base: 'dark' | 'light'; background: string | null } }
  // Señal de vida del server cada HEARTBEAT_MS. El cliente la usa para saber si
  // el socket sigue vivo sin depender de sus propios timers (Chromium los
  // estrangula en background).
  // Un agente está manejando el navegador de esa bubble (tools browser_*). Los
  // clientes sin <webview> (web/iPad) pasan a mostrar el espejo del escritorio.
  | { type: 'browser_activity'; bubbleId: string }
  // La config de una carpeta cambió fuera de la UI (tool workspace_env del MCP): re-hidratar.
  | { type: 'workspace_config_changed'; workspace: string }
  | { type: 'heartbeat' };
