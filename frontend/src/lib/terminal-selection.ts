type AgentTab = 'main' | 'codex';

// Si el navegador bloquea localStorage, conservar la elección en la ventana.
const sessionOnly = new Map<string, AgentTab>();
const key = (id: string) => `eco.terminals.active.${id}`;

export function readAgentTab(id: string, initial?: 'claude' | 'codex'): AgentTab {
  const local = sessionOnly.get(id);
  if (local) return local;
  try {
    const saved = window.localStorage.getItem(key(id));
    if (saved === 'main' || saved === 'codex') return saved;
  } catch { /* Almacenamiento bloqueado. */ }
  return initial === 'codex' ? 'codex' : 'main';
}

export function rememberAgentTab(id: string, tab: AgentTab) {
  try {
    window.localStorage.setItem(key(id), tab);
    sessionOnly.delete(id);
  } catch {
    sessionOnly.set(id, tab);
  }
}

// Una selección automática nunca escribe la preferencia del dispositivo.
export function workingTab(agents: readonly ('claude' | 'codex')[]): AgentTab | undefined {
  if (agents.includes('codex')) return 'codex';
  if (agents.includes('claude')) return 'main';
  return undefined;
}
