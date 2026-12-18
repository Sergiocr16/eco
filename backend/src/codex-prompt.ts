import xterm from '@xterm/headless';
import { setTimeout as sleep } from 'node:timers/promises';

// El ajuste vale solo para este proceso. No toca la instalación ni la
// configuración de Codex, los hooks o las decisiones de confianza.
export const CODEX_LAUNCH = 'codex -c check_for_update_on_startup=false';

const blocked = {
  dialog: 'Codex muestra un diálogo de inicio, autorización o selección. No se confirmó ninguna opción.',
  unknown: 'No se pudo verificar el campo de entrada de Codex. No se envió el mensaje.',
  interrupted: 'La terminal de Codex cambió durante el envío. Revisá el borrador antes de reintentar.',
  paste: 'No se pudo comprobar el texto pegado en Codex. Revisá el borrador antes de reintentar.',
  pending: 'Ya hay otro envío a esta terminal de Codex.',
};

export type CodexState = 'blocked' | 'working' | 'ready' | 'unknown';
export type CodexSend = { ready: true } | { ready: false; blockedReason: string };
const deny = (blockedReason: string): CodexSend => ({ ready: false, blockedReason });

// Una opción de un diálogo también empieza por "›". Exigir el pie del
// compositor y un campo vacío reconocible, nunca solo el indicador o silencio.
const footer = /^\s*(?:[●•]\s*)?(?:gpt-[\w.-]+|o\d[\w.-]*|codex-[\w.-]+)\b.*[·•]/i;
const placeholder = /^(?:Ask Codex to do anything|Ask a follow-up question|Explain this codebase|Implement \{feature\}|Find and fix a bug in @filename|Improve documentation in @filename|Write tests for @filename|Summarize recent commits|Run \/review on my current changes|Use \/skills to list available skills)$/i;
const dialog = /^\s*(?:[›>│╭!⚠↑→•-]\s*)*(?:\d+[.)]\s+(?:update|skip|yes|no|trust|allow|approve|deny)|update available|new version (?:of codex|available)|(?:review|untrusted|trust|allow|enable|approve).*hooks?\b|hooks? (?:require|need|approval|review)|do you trust|would you like to|press enter|enter to (?:confirm|continue|select)|sign in (?:with|to)|esc to (?:cancel|interrupt))\b/i;

function echoed(composer: string, expected: string): boolean {
  // Codex compacta pegados largos en una etiqueta en lugar de mostrar el texto.
  const marker = /^\[Pasted Content (\d+) chars?\](?: #\d+)?$/i.exec(composer);
  if (marker) return Number(marker[1]) === Array.from(expected).length;
  // La TUI ajusta a la columna y añade sangría a líneas de continuación.
  const rendered = (s: string) => s.trim().replace(/\s+/g, ' ');
  const wanted = rendered(expected);
  if (rendered(composer) === wanted) return true;
  // Codex también corta rutas tras "/" o "-" sin que haya un espacio
  // en el original. Solo unir continuaciones con la sangría del compositor
  // y comprobar cada fragmento contra el mensaje que se acaba de pegar.
  const parts = composer.split(/(?<=[/-])\n  (?=\S)/);
  if (parts.length === 1) return false;
  let offset = 0;
  for (const part of parts) {
    const fragment = rendered(part);
    if (wanted[offset] === ' ') offset++;
    if (!wanted.startsWith(fragment, offset)) return false;
    offset += fragment.length;
  }
  return offset === wanted.length;
}

// Un espejo por PTY, incluso si nació en la UI y el envío llegó más tarde
// por MCP. La cola ANSI cruda también contiene prompts antiguos ya borrados.
export class CodexPrompt {
  private readonly term: xterm.Terminal;
  // El scanner de actividad y las consultas de estado comparten la misma
  // lectura de pantalla hasta que el PTY cambia o se redimensiona.
  private renderedState?: CodexState;
  private pending = 0;
  private writes = 0;
  private readonly dialogs = new Map<string, string>();
  private working = false;
  private sending = false;
  private disposed = false;
  private inputRevision = 0;
  private changedAt = 0;

  constructor(cols: number, rows: number) {
    this.term = new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true, logLevel: 'off' });
    // OSC 7501 de Codex. xterm reconstruye incluso secuencias partidas entre
    // eventos. Un 'idle' nunca basta para autorizar input ni cierra un diálogo.
    this.term.parser.registerOscHandler(7501, (data) => {
      const id = data.match(/:id=(.+)$/)?.[1];
      if (/^state=blocked:app=codex(?:$|:)/.test(data)) {
        this.dialogs.set(id ?? '', data.match(/:kind=([^:]+)/)?.[1] ?? '');
      }
      if (/^state=clear(?:$|:)/.test(data)) {
        if (id) this.dialogs.delete(id);
        else this.dialogs.clear();
      }
      if (/^state=(?:idle|done):app=codex(?:$|:)/.test(data)) this.working = false;
      if (/^state=(?:working|running|busy):app=codex(?:$|:)/.test(data)) this.working = true;
      return true;
    });
  }

  output(data: string) {
    if (this.disposed) return;
    this.renderedState = undefined;
    this.writes++;
    this.pending++;
    this.term.write(data, () => { this.pending--; this.changedAt = Date.now(); });
  }

  resize(cols: number, rows: number) {
    if (this.disposed) return;
    this.renderedState = undefined;
    this.term.resize(cols, rows);
    this.changedAt = Date.now();
  }

  // Pulsaciones del usuario o del canal de teclas durante una inyección.
  otherInput(data: string) {
    // xterm.js contesta consultas de cursor, capacidades, colores y foco en
    // el mismo canal que el teclado. No son ediciones del usuario.
    if (/^(?:\x1b\[(?:\d+;\d+R|[?>]?[\d;]*c|[IO])|\x1b\](?:10|11);rgb:[a-f\d/]+(?:\x07|\x1b\\))+$/i.test(data)) return;
    this.inputRevision++;
  }
  dispose() {
    if (!this.disposed) this.term.dispose();
    this.disposed = true;
  }

  state(): CodexState {
    if (this.disposed || this.pending) return 'unknown';
    if (this.renderedState) return this.renderedState;
    const state = this.inspect();
    this.renderedState = state === 'skipHooks' ? 'blocked' : state;
    return this.renderedState;
  }

  private inspect(expected?: string): CodexState | 'skipHooks' {
    if (this.disposed || this.pending) return 'unknown';
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < this.term.rows; i++) {
      const row = buffer.getLine(buffer.baseY + i);
      const text = row?.translateToString(true) ?? '';
      if (row?.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
    const tail = lines.slice(-12).join(' ').replace(/\s+/g, ' ');
    if (this.dialogs.size) {
      // Única excepción: Esc omite la revisión inicial SIN confiar los hooks.
      // Nunca inferir esa opción a partir del índice de un menú.
      if (this.dialogs.size === 1 && this.dialogs.get('startup/hooks') === 'permission'
        && /Hooks need review/i.test(tail)
        && /Continue without trusting \(hooks won't run\)/i.test(tail)
        && /\besc skip\s*$/i.test(tail)) return 'skipHooks';
      return 'blocked';
    }
    if (this.working || lines.slice(-12).some(line => !/^\s*›/.test(line) && /\besc to interrupt\b/i.test(line))) {
      return 'working';
    }
    // El compositor puede seguir dibujado detrás de un selector. A diferencia
    // de una lista enviada por el usuario, un selector pide una decisión.
    if (lines.slice(-12).some(line => /^\s*›\s*\d+[.)]\s+/.test(line) && dialog.test(line))) return 'blocked';
    // A 120 columnas Codex muestra los atajos y avisos debajo del modelo.
    const shortcuts = /^\s*(?:← for agents\s*·\s*)?\? for shortcuts(?:\s+⚠\s*\d+ warnings?\s*·\s*f2 to view)?\s*$/i;
    const bottom = lines.at(-1)?.trim() ?? '';
    const hasHints = shortcuts.test(bottom) || /^⚠\s*\d+ warnings?\s*·\s*f2 to view$/i.test(bottom);
    if (hasHints) lines.pop();
    // Tras el primer turno se añade el título al pie, a veces en dos
    // renglones. Solo aceptar esa continuación entre el modelo y los atajos.
    const previous = lines.at(-2) ?? '';
    if (hasHints && footer.test(previous) && /·.+·/.test(previous)
      && /^─+$/.test(lines.at(-3)?.trim() ?? '') && !dialog.test(lines.at(-1) ?? '')) lines.pop();
    const last = lines.pop() ?? '';
    // La barra inferior del campo de texto es una fila de caracteres U+2500.
    if (/^─+$/.test(lines.at(-1)?.trim() ?? '')) lines.pop();
    let start = lines.length - 1;
    while (start >= 0 && !/^\s*›(?:\s|$)/.test(lines[start])) start--;
    if (start >= 0 && footer.test(last)) {
      const prompt = lines.slice(start).join('\n').trim().replace(/^›\s*/, '').trim();
      if (expected === undefined ? !prompt || placeholder.test(prompt) : echoed(prompt, expected)) return 'ready';
    }
    return [...lines, last].slice(-12).some(line => dialog.test(line)) ? 'blocked' : 'unknown';
  }

  async send(text: string, write: (data: string) => void, timeoutMs: number): Promise<CodexSend> {
    if (this.sending) return deny(blocked.pending);
    // Un ESC incrustado podría cerrar el pegado antes del final del mensaje.
    const value = text.replace(/\r\n?/g, '\n');
    if (!value.trim() || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value)) {
      return deny('El mensaje está vacío o contiene controles de terminal.');
    }
    this.sending = true;
    const revision = this.inputRevision;
    let deadline = Date.now() + timeoutMs;
    let pasteAt: number | undefined;
    let skippedHooks = false;
    try {
      while (Date.now() < deadline) {
        if (this.disposed || this.inputRevision !== revision) return deny(blocked.interrupted);
        if (!this.pending && Date.now() - this.changedAt >= 250) {
          const pasted = pasteAt !== undefined;
          const state = this.inspect(pasted ? value : undefined);
          if (state === 'skipHooks' && !pasted && !skippedHooks) {
            skippedHooks = true;
            this.changedAt = Date.now();
            write('\x1b');
          }
          if (state === 'blocked' || (state === 'skipHooks' && pasted)) return deny(blocked.dialog);
          if (state === 'working') return deny('Codex está procesando otro turno. No se envió el mensaje.');
          if (state === 'ready' && (pasteAt === undefined || this.writes > pasteAt)) {
            // Ningún await entre la última comprobación y el write.
            if (pasted) {
              write('\r');
              return { ready: true };
            }
            pasteAt = this.writes;
            this.changedAt = Date.now();
            deadline = Math.min(deadline, this.changedAt + 2500);
            write(`\x1b[200~${value}\x1b[201~`);
          }
        }
        await sleep(50);
      }
      return deny(pasteAt === undefined ? blocked.unknown : blocked.paste);
    } catch {
      return deny(blocked.interrupted);
    } finally {
      this.sending = false;
    }
  }
}
