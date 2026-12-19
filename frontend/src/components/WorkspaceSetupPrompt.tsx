// Prompt listo para pegar en cualquier agente de Eco: analiza el repo de la carpeta,
// adapta los puertos y carga él mismo comandos + variables con las tools
// workspace_server / workspace_env del MCP de Eco. Plegado por defecto: una fila.

import { useEffect, useRef, useState } from 'react';
import { Btn } from '@/design/primitives';
import { IconCheck, IconChevR, IconCopy } from '@/design/icons';
import { useT } from '@/hooks/useI18n';

type CopyState = 'idle' | 'copied' | 'error';

export function WorkspaceSetupPrompt({ workspace }: { workspace: string }) {
  const tr = useT();
  const prompt = tr('settings.srv.prompt.body', { workspace });
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setState('copied');
    } catch (e) {
      console.warn('[workspace-setup-prompt] clipboard', e);
      setState('error');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  }

  return (
    <div className="eco-inset eco-vstack" style={{ gap: open ? 10 : 0, padding: '6px 6px 6px 12px' }}>
      <div className="eco-hstack" style={{ gap: 8 }}>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          title={open ? tr('settings.srv.prompt.hide') : tr('settings.srv.prompt.show')}
          className="eco-hstack eco-grow"
          style={{
            gap: 8, minWidth: 0, minHeight: 32, padding: 0, border: 0, background: 'none',
            color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
          }}>
          <span className="eco-faint" style={{
            flex: 'none', display: 'flex',
            transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 140ms',
          }}><IconChevR size={13}/></span>
          <span className="eco-truncate" style={{ fontSize: 13 }}>{tr('settings.srv.prompt.title')}</span>
        </button>
        <Btn kind="raised" size="sm" icon={state === 'copied' ? IconCheck : IconCopy} onClick={() => void copy()}>
          {state === 'copied' ? tr('common.copied') : state === 'error' ? tr('common.copy_error') : tr('common.copy')}
        </Btn>
      </div>
      {open && (
        <div className="eco-vstack eco-pane" style={{ gap: 8, paddingRight: 6, paddingBottom: 6 }}>
          <span className="eco-sub">{tr('settings.srv.prompt.sub')}</span>
          <div className="eco-mono eco-muted" style={{
            fontSize: 12, whiteSpace: 'pre-wrap', lineHeight: 1.6, maxHeight: 220, overflowY: 'auto',
            userSelect: 'text', WebkitUserSelect: 'text',
          }}>
            {prompt}
          </div>
        </div>
      )}
    </div>
  );
}
