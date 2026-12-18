import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Bubble } from '../lib/types';
import { readAgentTab, rememberAgentTab, workingTab } from '../lib/terminal-selection';
import { useBubbleActivity } from './usePtyBusyNotifier';

// Las shells auxiliares se recuerdan solo en esta ventana.
const activeShellByBubble = new Map<string, string>();

export function useTerminalSelection(
  bubble: Pick<Bubble, 'id' | 'agent'>, visible: boolean, openRevision: number,
  showPanel: (tab: 'terminal') => void,
) {
  const activity = useBubbleActivity(bubble.id);
  const working = workingTab(activity.busyAgents);
  // Resolver antes del primer render evita montar Claude si Codex ya trabaja.
  const [agentTab, setAgentTab] = useState(() => working ?? readAgentTab(bubble.id, bubble.agent));
  const [shell, setShell] = useState(() => working ? undefined : activeShellByBubble.get(bubble.id));
  const pending = useRef(false);
  const keepSelection = useCallback(() => { pending.current = false; }, []);

  // El detalle queda montado al cambiar de burbuja. Cada apertura (incluido
  // otro clic en la misma fila) permite una sola selección automática.
  useLayoutEffect(() => {
    pending.current = visible;
  }, [visible, openRevision]);
  useLayoutEffect(() => {
    if (!pending.current || !working) return;
    pending.current = false;
    setAgentTab(working);
    setShell(undefined);
    showPanel('terminal');
  }, [visible, openRevision, working, showPanel]);

  const select = useCallback((id: string) => {
    keepSelection();
    if (id === 'main' || id === 'codex') {
      rememberAgentTab(bubble.id, id);
      setAgentTab(id);
      activeShellByBubble.delete(bubble.id);
      setShell(undefined);
    } else {
      activeShellByBubble.set(bubble.id, id);
      setShell(id);
    }
  }, [bubble.id, keepSelection]);

  const close = useCallback((id: string) => {
    if (activeShellByBubble.get(bubble.id) === id) activeShellByBubble.delete(bubble.id);
    setShell(active => active === id ? undefined : active);
  }, [bubble.id]);

  const agent: NonNullable<Bubble['agent']> = agentTab === 'codex' ? 'codex' : 'claude';
  return { activeId: shell ?? agentTab, select, close, agent, activity, keepSelection };
}
