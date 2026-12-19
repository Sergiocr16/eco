# @eco/mcp-server

MCP server stdio para crear, consultar y controlar bubbles (agentes) de Eco
desde Claude Code, Codex u otro cliente compatible con el
[Model Context Protocol](https://modelcontextprotocol.io/).

Todas las tools hablan con el backend local de Eco por HTTP usando el token de
máquina (`~/.eco/token`). El backend valida el id y el dueño de cada bubble; las
acciones que cambian estado (cerrar, renombrar, categorías) las aplica la UI de
Eco, así que requieren la app abierta.

## Tools

### Crear y listar

- **`create_bubble`** `{ title, workspace?, base_branch?, initial_prompt?, agent? }` —
  Crea una bubble con su worktree git aislado. Sin `workspace` se autodetecta
  desde el cwd. `initial_prompt` (multilínea OK) arranca al agente con una
  tarea. Para un pipeline de Codex, usá `agent: "codex"` en todas las llamadas
  o configurá `ECO_MCP_AGENT=codex`. Eco abre esa pestaña e inicia Codex en el
  worktree propio. Si el encargo inicial queda sin confirmar, conservá el ID de
  la bubble y revisá su estado antes de volver a enviar.
- **`list_bubbles`** `{ workspace?, include_archived?, category? }` — Lista las
  bubbles con estado resumido (trabajando / quieta / offline / archivada),
  categorías y workspace.

### Estado y conversación

- **`get_bubble`** `{ bubble_id, output_lines?, include_transcript?, include_git?, agent? }` —
  Estado exacto: `working`, `waiting_input` (terminó su turno),
  `waiting_permission` (tool pendiente con el terminal quieto = prompt de
  permiso o pregunta), `idle`, `offline`, `archived`. Incluye el último mensaje
  del agente seleccionado, terminales, dev servers,
  git (rama, ahead/behind, archivos cambiados, último commit, PR) y la cola del
  terminal sin ANSI.
- **`read_bubble_conversation`** `{ bubble_id, last_turns?, include_tools?, max_chars?, agent? }` —
  Últimos N turnos, incluso cuando el agente está desconectado. Claude Code
  admite `include_tools`. Para Codex se leen el mensaje y la respuesta final
  de la sesión interactiva del worktree. Eco consulta hasta 128 archivos
  recientes y conserva en `~/.eco/codex-resume/` el ID y la ruta relativa
  del último chat de cada burbuja para recuperarlo incluso después de siete días.
  Al abrir Codex, Eco comprueba el worktree y ejecuta `codex resume <UUID>`
  si el último turno terminó o se interrumpió. Abrir una terminal vacía no
  reemplaza el chat. Reanudar el historial no vuelve a enviar el pedido.
  La última pestaña de agente seleccionada se recuerda por burbuja y dispositivo.
- **`wait_for_bubble`** `{ bubble_id, timeout_s?=55, agent? }` — Espera a que
  el agente deje de trabajar (o hasta `timeout_s`, máx 600) y devuelve su
  estado y último mensaje. Si se vence, volvé a llamarla.

### Enviar input

- **`send_to_bubble`** `{ bubble_id, text, agent?, wait_s?=0 }` — Tipea un
  prompt (multilínea OK, viaja como bracketed paste = un solo mensaje) en el
  terminal del agente. Si el terminal no corría, lo arranca y espera a que el
  CLI esté listo. Con `wait_s > 0` también espera la respuesta. Para Codex
  comprueba el campo antes del pegado y el borrador antes de enviar. La
  entrega se confirma cuando el pedido figura en el historial. Si aparece
  un diálogo o falta confirmación, consultá `get_bubble` y
  `read_bubble_conversation` antes de responder o repetir el pedido.
- **`answer_bubble`** `{ bubble_id, answer, agent? }` — Responde un prompt
  interactivo: teclas con nombre (`enter`, `esc`, `up`, `down`, `tab`,
  `ctrl_c`, `backspace`) o texto corto + Enter. En los permisos de Claude
  Code: `1` = sí, `2` = sí y no preguntar más, `3`/`esc` = no.
- **`interrupt_bubble`** `{ bubble_id, signal?='esc'|'ctrl_c', agent? }` —
  Cancela el turno del agente (Esc) o interrumpe el proceso (Ctrl+C).

### Gestión

- **`close_bubble`** `{ bubble_id, permanent?=false }` — Archiva (como el botón
  cerrar de Eco: mata terminal y dev servers, conserva worktree y rama). Con
  `permanent: true` elimina del todo.
- **`rename_bubble`** `{ bubble_id, title }`.
- **`focus_bubble`** — Abre la bubble en la ventana de Eco (ver "Navegar Eco" abajo).
- **`list_groups`** `{ include_archived? }`, **`create_group`** `{ name }`,
  **`update_group`** `{ group, name }`, **`delete_group`** `{ group }`,
  **`archive_group`** `{ group, restore? }`, **`set_bubble_group`** `{ bubble_id, group | null }` —
  grupos de bubbles que trabajan sobre lo mismo. `group` es nombre o id; `create_bubble { group }`
  y `set_bubble_group` crean el grupo si no existe. `delete_group` solo disuelve el grupo;
  `archive_group` archiva el grupo con todas sus bubbles.
- **`set_bubble_category`** `{ bubble_id, category?, mode?='set'|'add'|'remove'|'clear' }` —
  Por nombre (sin distinguir mayúsculas/acentos) o id. Si no existe, falla
  listando las disponibles; las categorías se crean desde la UI.
- **`list_categories`** `{}`.

### Dev server y git

- **`dev_server`** `{ bubble_id, action: 'start'|'stop'|'restart'|'status', role? }` —
  Usa el comando que el admin configuró para el workspace (single o dual
  backend → frontend). Devuelve estado, URL y últimas líneas de log.
- **`get_bubble_diff`** `{ bubble_id, path?, max_bytes? }` — Diff del
  worktree contra HEAD (stat + diff + archivos nuevos) o de un archivo.
- **`get_dev_logs`** `{ bubble_id, role?, lines? }` — Log largo del dev server, sin colores.

### Navegar Eco a la vista del usuario

- **`focus_bubble`** `{ bubble_id, tab?, git_view?, file?, url? }` — abre la bubble con el panel pedido (terminal, git, browser, server, files, notes), la vista de Git, un archivo en el editor o una URL en su navegador.
- **`navigate_eco`** `{ screen, view? }` — dashboard (grid / kanban / graph), archived, settings, admin, folders, files.
- **`browser_open`** `{ …, show: true }` — además de preparar el navegador, lo pone a la vista.

### Control sin pasar por el agente

- **`list_workspaces`** — carpetas permitidas, ramas base, dev server y nombres de las variables de entorno de cada una.
- **`workspace_server`** `{ workspace, dual?, main?, frontend?, backend?, alts? }` — muestra o cambia los comandos del dev server de la carpeta (lo que no mandes queda igual). Avisa si hay puertos fijos.
- **`workspace_env`** `{ workspace, op: 'get'|'set'|'unset'|'replace', vars?, keys?, reveal? }` — variables de entorno que Eco inyecta a los dev servers de la carpeta (Ajustes → Carpetas). Valores enmascarados salvo `reveal: true`; un server ya arrancado las toma al reiniciarlo.
- **`list_attention`** — agentes con terminal ordenados por urgencia (esperan permiso, terminaron, trabajan).
- **`restore_bubble`** `{ bubble_id }` — desarchiva una bubble.
- **`bubble_git`** `{ bubble_id, op, … }` — status, branches, log, commit, push, pull, fetch, checkout, merge, pr_status, pr_create, pr_merge.
- **`bubble_files`** `{ bubble_id, op: 'tree'|'read'|'search', … }` — archivos del worktree.
- **`run_in_bubble`** `{ bubble_id, command, timeout_s? }` — comando de shell de una vez en el worktree.
- **`bubble_notes`** `{ bubble_id, op: 'list'|'add'|'summarize', … }` — notas de la bubble y resumen.

### Navegador de la bubble

Manejan el navegador que la bubble tiene en Eco (tab Navegador), el mismo que
el usuario ve. Las ejecuta el proceso principal de Electron con
`webContents.debugger` sobre el `<webview>`: no se abre ningún puerto de
depuración. Solo funcionan con Eco.app abierta (el modo web no tiene webviews).
Las operaciones de una misma bubble se ejecutan de a una.

Los elementos se apuntan con `ref` (de `browser_snapshot`), `selector` CSS o
`text` visible. Todas las respuestas traen un `cursor`: pasalo como `since` a
`browser_console` / `browser_network` para ver solo lo que generó una acción.

El navegador que se maneja es **siempre el de la app de escritorio**. Un cliente
remoto (iPad / web por la tailnet) ve esa misma pestaña en vivo por el espejo
del tab Navegador y puede tocarla y escribir en ella. `browser_open`,
`browser_tabs` y `browser_tab_*` dicen en su respuesta qué vista se maneja y
cuántos clientes remotos la están mirando.

- **`browser_open`** `{ bubble_id, url?, tab_id? }` — Muestra el navegador de la
  bubble (abre la bubble y su tab) y navega a `url` esperando la carga. Lista
  las pestañas con sus ids.
- **`browser_tabs`** `{ bubble_id }` — Pestañas (id, URL, título, activa) y vista.
- **`browser_tab_new`** `{ bubble_id, url?, isolated? }` — Pestaña nueva, activa y
  visible en la barra de pestañas; `isolated` = sesión limpia (otro usuario).
- **`browser_tab_select`** / **`browser_tab_close`** `{ bubble_id, tab_id }`.
- **`browser_navigate`** `{ bubble_id, url?, action?: 'go'|'back'|'forward'|'reload', hard?, wait?, timeout_s? }`.
- **`browser_snapshot`** `{ bubble_id, scope?, include_hidden?, max? }` — Controles
  visibles con refs estables (`[e12] button "Guardar" (deshabilitado)`), títulos,
  alertas y diálogos. Entiende Angular Material (`md-button`, `md-select`, …).
- **`browser_get_text`** `{ bubble_id, scope?, max_chars? }` — `innerText`.
- **`browser_click`** `{ bubble_id, ref|selector|text|x+y, double?, button?, modifiers? }` —
  Clic real (`Input.dispatchMouseEvent`); avisa si otro elemento tapa el punto.
- **`browser_type`** `{ bubble_id, value, ref|selector|text?, clear?, submit?, slowly? }` —
  Texto real vía `webContents.insertText` (dispara `input`); `slowly` tecla por tecla.
- **`browser_press`** `{ bubble_id, key, times?, ref|selector|text? }` — `"Enter"`, `"Shift+Tab"`, …
- **`browser_select`** `{ bubble_id, value, ref|selector|text }` — Solo `<select>` nativo.
- **`browser_wait_for`** `{ bubble_id, text?|selector?|ref?|expression?, gone?, network_idle?, timeout_s? }`.
- **`browser_eval`** `{ bubble_id, expression }` — JS en la página, resultado como JSON.
- **`browser_screenshot`** `{ bubble_id, ref|selector|text?, full_page?, format?, save_to?, return_image? }` —
  Devuelve la imagen; con `save_to` (ruta absoluta) además la guarda.
- **`browser_console`** `{ bubble_id, since?, level?, pattern?, limit? }` — `console.*`,
  excepciones y errores del navegador.
- **`browser_network`** `{ bubble_id, since?, url_pattern?, method?, only_errors?, only_api?, limit?, request_id? }` —
  Con `request_id`, cuerpos del request y de la respuesta.

## Instalación

Desde Eco: Settings → Integraciones → **MCP Server (Claude Code)** → Instalar.
La app empaquetada además lo registra sola al arrancar.

Manual:

```bash
cd mcp-server
npm install
npm run build
claude mcp add eco -s user -- node /ruta/al/repo/eco/mcp-server/dist/index.js
```

Para Codex (necesita el marcador para que las bubbles nazcan en Codex):

```bash
codex mcp add eco --env ECO_MCP_AGENT=codex -- node /ruta/al/repo/eco/mcp-server/dist/index.js
```

Reiniciá Claude Code: las tools aparecen como `mcp__eco__<nombre>`.

## Conector público (claude.ai)

`dist/http.js` es el mismo servidor por Streamable HTTP con OAuth 2.1 (`src/http.ts`, `src/oauth.ts`). No se corre a mano: lo lanza Eco desde Ajustes → Integraciones → "Conector para claude.ai" y lo publica con Tailscale Funnel desde un nodo aparte, `eco-mcp`, en `https://eco-mcp.<tailnet>.ts.net/mcp` (la Mac nunca usa Funnel). El login de autorización es la cuenta de Eco dueña de la Mac. Detalle en `CLAUDE.md` (Appendix C).

## Requisitos

- **Eco corriendo**: el server hace HTTP contra el backend de Eco en
  `127.0.0.1:{7100,7050,7000}` (override: `ECO_BACKEND_URL`).
- **Token de Eco** en `~/.eco/token` (se genera al abrir Eco).
- **Eco abierto (UI)** para crear, cerrar, renombrar, enfocar o categorizar:
  esas acciones las materializa el frontend (el estado vive en Firestore) y el
  backend las confirma con el siguiente sync. Sin UI → `eco.no_clients`.

## Variables de entorno

- `ECO_BACKEND_URL` — URL del backend (default: autodetect).
- `ECO_MCP_AGENT` — `claude` | `codex`: CLI por defecto de las bubbles creadas.

## Ejemplo

> Creá un agente "Tickets soporte" que liste los issues abiertos, esperá a que
> termine y decime qué encontró.

```json
{ "name": "mcp__eco__create_bubble", "arguments": { "title": "Tickets soporte", "initial_prompt": "Listá los issues abiertos del repo con gh y resumí los 5 más urgentes." } }
{ "name": "mcp__eco__wait_for_bubble", "arguments": { "bubble_id": "b_…", "timeout_s": 120 } }
```
