import type { CodexState } from './codex-prompt.js';
import type { ServerMessage } from './protocol.js';

type BusyEvent = Extract<ServerMessage, { type: 'pty_busy_change' }>;
type Terminal = {
  agent: 'codex' | 'claude' | 'none';
  bubbleId: string;
  exited: boolean;
  busy: boolean;
  codexPrompt?: { state(): CodexState };
};

// Solo las sesiones activas. Un PTY que queda quieto o sale no puede apagar
// a los demás. El mensaje es una foto completa, también si cambia de agente.
export class PtyActivity {
  private readonly active = new Map<string, Set<Terminal>>();

  constructor(private readonly publish: (event: BusyEvent) => void) {}

  // El silencio del PTY solo sirve de señal para Claude y los shells. Codex sigue
  // trabajando aun durante una herramienta silenciosa. Un arranque, un borrador
  // o el repintado del compositor al abrir la pestaña también producen output.
  terminalBusy(s: Terminal): boolean {
    if (s.exited) return false;
    if (s.agent !== 'codex') return s.busy;
    const state = s.codexPrompt?.state();
    // xterm puede estar en mitad de un frame. Conservar un turno ya detectado
    // hasta el próximo frame o, si se salió al shell, hasta que se calme el PTY.
    return state === 'working' || (state === 'unknown' && s.busy && !!this.active.get(s.bubbleId)?.has(s));
  }

  busyBubbleIds(): string[] {
    return [...this.active.keys()];
  }

  snapshot(bubbleId: string): BusyEvent {
    const terminals = this.active.get(bubbleId);
    const agents = new Set(Array.from(terminals ?? [], s => s.agent));
    const busyAgents = (['codex', 'claude'] as const).filter(agent => agents.has(agent));
    return { type: 'pty_busy_change', bubbleId, busy: !!terminals?.size, busyAgents };
  }

  update(s: Terminal): void {
    const { bubbleId } = s;
    if (!bubbleId) return;
    const terminals = this.active.get(bubbleId) ?? new Set<Terminal>();
    const wasBusy = terminals.has(s);
    const busy = this.terminalBusy(s);
    if (busy === wasBusy) return;
    const before = this.snapshot(bubbleId);
    if (busy) terminals.add(s);
    else terminals.delete(s);
    if (terminals.size) this.active.set(bubbleId, terminals);
    else this.active.delete(bubbleId);
    const after = this.snapshot(bubbleId);
    // Una llamada solo agrega o retira un PTY. Con un shell o dos PTY del
    // mismo agente puede no haber cambiado el conjunto visible.
    if (before.busy !== after.busy || before.busyAgents.length !== after.busyAgents.length) {
      this.publish(after);
    }
  }
}
