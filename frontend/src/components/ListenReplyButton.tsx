import { IconEar, IconStop } from '@/design/icons';
import { useT } from '@/hooks/useI18n';
import type { AgentStatus } from '@/components/AgentSidebarCards';
import { useTtsAvailable } from '@/hooks/useWatchTts';
import { playReply, stopReply, useReplyPlayer } from '@/lib/reply-player';

// Lee en voz alta la última respuesta del agente (`lib/reply-player.ts`). Vive en el
// encabezado de la burbuja como un botón de solo ícono. Solo aparece si el backend
// tiene la voz instalada (Mac con Piper): en Windows no se muestra.
export function ListenReplyButton({ bubbleId, status, compact = false }: {
  bubbleId: string;
  status: AgentStatus | null;
  compact?: boolean;
}) {
  const tr = useT();
  const phase = useReplyPlayer(bubbleId);
  const ttsAvailable = useTtsAvailable();
  const text = status?.lastText;
  const active = phase !== 'idle';
  if (!active && (!text || !ttsAvailable)) return null;
  const title = phase === 'loading' ? tr('detail.agent.listen_loading')
    : phase === 'playing' ? tr('detail.agent.listen_stop')
    : tr('detail.agent.listen');
  const size = compact ? 40 : 32;
  const glyph = phase === 'loading' ? <span className="eco-spinner"/>
    : active ? <IconStop size={compact ? 16 : 14}/>
    : <IconEar size={compact ? 18 : 16}/>;
  const onClick = () => { if (active) stopReply(); else if (text) playReply(bubbleId, text, status?.lastAt ?? null); };
  return (
    <button type="button" className={`eco-iconbtn${active ? ' is-on' : ''}`}
      style={{ width: size, height: size, flexShrink: 0, ...(active ? { color: 'var(--ac)' } : null) }}
      onClick={onClick} title={title} aria-label={title} aria-pressed={active}>
      {glyph}
    </button>
  );
}
