// Fábrica del servidor MCP de Eco: instrucciones + tools. La comparten el
// transporte stdio (index.ts, Claude Code local) y el HTTP público (http.ts).

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { TOOLS } from './tools.js';

// Instrucciones que el cliente MCP (Claude Code / Codex) le muestra al modelo
// junto con las tools: el "manual de uso" vive acá para que cualquier sesión
// sepa qué puede hacer con Eco sin leer el repo.
const INSTRUCTIONS = `Eco orquesta agentes de Claude Code / Codex en "bubbles": cada bubble tiene su worktree git, su terminal (PTY) con el CLI del agente, dev server, browser y notas. Estas tools te dejan crear, dirigir, observar y cerrar bubbles desde acá.

FLUJO TÍPICO
0. list_attention → qué agentes esperan permiso, terminaron o trabajan (una sola llamada). list_workspaces → carpetas y ramas base para create_bubble cuando no estás dentro del repo (p.ej. desde claude.ai).
1. list_bubbles → ids, estado resumido, categorías y workspace. Los ids (b_...) salen de acá.
2. create_bubble { title, workspace?, initial_prompt? } → nueva bubble con worktree propio; con initial_prompt el agente arranca a trabajar solo.
3. send_to_bubble { bubble_id, text, wait_s? } → le das instrucciones al agente (multilínea OK, llega como un solo mensaje). Confirma la entrega; con wait_s espera la respuesta.
4. wait_for_bubble / get_bubble → esperás a que termine y leés su último mensaje, estado exacto, terminales, dev servers y git.
5. read_bubble_conversation → los últimos turnos completos de la conversación (funciona aunque el agente esté offline).
6. close_bubble → archiva (default) o elimina (permanent: true).

ESTADOS de get_bubble/wait_for_bubble: working (terminal produciendo output) · waiting_input (terminó su turno, espera instrucciones) · waiting_permission (tool pendiente con el terminal quieto = prompt de permiso o pregunta → answer_bubble) · idle (quieto, sin transcript) · offline (sin terminal; send_to_bubble lo arranca) · archived.

REGLAS
- Si el envío queda bloqueado o sin confirmar, verificá con get_bubble el historial y el diálogo del agente correcto. Nunca envíes Enter, permisos o un segundo encargo a ciegas.
- wait_for_bubble vence a los timeout_s (default 55, máx 600): si dice que venció, volvé a llamarla; no asumas que terminó.
- interrupt_bubble corta el turno (esc) o el proceso (ctrl_c). answer_bubble responde prompts interactivos.
- Las categorías se crean desde la UI de Eco; set_bubble_category solo asigna existentes (nombre sin distinguir mayúsculas/acentos, o id). list_categories las lista.
- GRUPOS: juntan las bubbles que trabajan sobre lo mismo (p.ej. varias revisando una tarea); una bubble tiene un solo grupo. create_bubble { group } y set_bubble_group crean el grupo si no existe; create_group / update_group / delete_group / list_groups lo administran. archive_group archiva el grupo con todas sus bubbles (siguen juntas; restore: true lo trae de vuelta). delete_group solo disuelve el grupo, no cierra bubbles.
- rename_bubble, focus_bubble, set_bubble_category, las tools de grupos, close_bubble y create_bubble las aplica la UI de Eco: necesitan la app abierta (error eco.no_clients si no).
- SIN PASAR POR EL AGENTE (no gastan su turno): bubble_git (status, log, commit, push, pull, checkout, merge, PRs), bubble_files (árbol, leer, buscar en el worktree), run_in_bubble (comando de shell de una vez, p.ej. tests), bubble_notes (notas de la bubble y resumen), get_dev_logs (log largo del dev server). Si el agente está trabajando, no le cambies la rama ni commitees por debajo sin avisar.
- MOSTRARLE COSAS AL USUARIO EN ECO: focus_bubble { bubble_id, tab?, git_view?, file?, url? } abre la bubble a la vista con el panel pedido (terminal, git, browser, server, files, notes); navigate_eco { screen, view? } cambia de pantalla (dashboard con grid/kanban/graph, archived, settings…). Si el usuario pide "abrí X y andá al navegador", es focus_bubble { tab: 'browser' }; si además vas a operar el navegador y quiere verlo, browser_open { show: true }. Las tools browser_* y el resto trabajan en segundo plano: solo estas dos cambian lo que el usuario ve.
- restore_bubble desarchiva una bubble suelta; archive_group { restore: true } un grupo entero.
- dev_server usa el comando que el admin configuró para el workspace; get_bubble_diff muestra el diff del worktree o de un archivo.
- CONFIG DE CARPETA (Ajustes → Carpetas, compartida por todos los agentes de ese workspace): workspace_server muestra/cambia los comandos del dev server (single o dual, sin puertos fijos) y workspace_env las variables de entorno que se le inyectan. Un server ya arrancado toma los cambios con dev_server restart.
- Nunca cierres ni mandes input a bubbles que no te pidieron tocar: para experimentos creá una bubble nueva.

NAVEGADOR DE LA BUBBLE (tools browser_*)
Cada bubble tiene su navegador en Eco (tab Navegador, sesión/cookies propias). Las tools browser_* lo manejan con el protocolo de depuración de Electron: el usuario ve en vivo lo que hacés. Solo funcionan con Eco.app abierta (no en el modo web).
1. browser_open { bubble_id, url } → prepara el navegador de la bubble y carga la URL, en segundo plano: no cambia la bubble que el usuario tiene a la vista (para eso, focus_bubble). Usalo primero y cada vez que una tool diga que está oculto.
2. browser_snapshot → controles visibles con refs [e12]. Apuntá con ref (lo más confiable), selector CSS o text.
3. browser_click / browser_type / browser_select / browser_press → input real (eventos trusted, ng-model se entera). browser_wait_for en vez de esperas fijas.
4. Verificá: browser_get_text, browser_eval (JS en la página), browser_screenshot (save_to para guardar), browser_console y browser_network (con request_id ves los cuerpos).
- Todas devuelven un "cursor": guardalo antes de una acción y pasalo como since a browser_console / browser_network para ver solo lo que esa acción generó. La captura de consola y red arranca con la primera tool browser_* sobre la página.
- El navegador que manejás es SIEMPRE el de la app de escritorio de Eco. Si el usuario mira Eco desde otro dispositivo (iPad / web), ve esa misma pestaña en vivo por el espejo del tab Navegador y puede tocarla. browser_open y browser_tabs te dicen qué vista se maneja y si hay clientes remotos mirando: informalo cuando el usuario necesite mirar o escribir algo (p.ej. una clave).
- Pestañas: browser_tabs lista ids; browser_tab_new { url, isolated? } abre una nueva (isolated = sesión limpia para entrar con otro usuario); browser_tab_select la cambia; browser_tab_close cierra las que abriste. Sin tab_id las tools actúan sobre la activa.
- En la misma bubble las operaciones se ejecutan de a una; el navegador sigue operable aunque el usuario esté en otra bubble; si una tool responde "oculto", browser_open lo reactiva sin traer la bubble al frente.`;

const byName = new Map(TOOLS.map((t) => [t.name, t]));

// Una instancia por transporte: stdio crea una sola; el HTTP público una por request (modo stateless).
export function createEcoServer(): Server {
  const server = new Server(
    { name: 'eco', version: '1.3.0' },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const tool = byName.get(name);
    if (!tool) {
      return {
        content: [{ type: 'text', text: `Tool desconocida: ${name}` }],
        isError: true,
      };
    }
    return tool.run(rawArgs);
  });
  return server;
}
