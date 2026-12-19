import { useState } from 'react';
import { useT } from '@/hooks/useI18n';
import { useMcpPublic } from '@/hooks/useMcpPublic';
import { Btn, Card, IconTile, Toggle } from '@/design/primitives';
import { IconShield } from '@/design/icons';
import { openExternalUrl } from '@/lib/ide-uri';

// Conector público del MCP para claude.ai: Funnel desde un nodo de Tailscale aparte (eco-mcp) + OAuth con la cuenta del dueño.
export function McpPublicCard() {
  const tr = useT();
  const { status, saving, setEnabled, revokeAll } = useMcpPublic();
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  async function copyUrl() {
    if (!status.url) return;
    try {
      await navigator.clipboard.writeText(status.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* noop */ }
  }

  return (
    <Card variant="stack">
      <div className="eco-hstack" style={{ alignItems: 'flex-start', gap: 14 }}>
        <IconTile icon={IconShield} size="lg" accent/>
        <div className="eco-grow">
          <div className="eco-h3">{tr('settings.mcp_public.title')}</div>
          <div className="eco-sub">{tr('settings.mcp_public.desc')}</div>
        </div>
        <Toggle on={status.enabled} disabled={saving} onChange={(v) => { void setEnabled(v); }}/>
      </div>

      {status.enabled && status.active && status.url && (
        <div className="eco-inset eco-hstack" style={{ gap: 10 }}>
          <span className="eco-dot eco-dot--lg eco-dot--ok"/>
          <code className="eco-mono eco-grow eco-truncate" style={{ fontSize: 12.5 }}>{status.url}</code>
          <Btn size="sm" kind="soft" onClick={() => { void copyUrl(); }}>
            {copied ? tr('common.copied') : tr('common.copy')}
          </Btn>
        </div>
      )}

      {status.enabled && !status.active && status.authUrl && (
        <div className="eco-banner" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
          {tr('settings.mcp_public.node_auth')}
          <Btn size="sm" kind="primary" onClick={() => { void openExternalUrl(status.authUrl!); }}>
            {tr('settings.mcp_public.node_auth_btn')}
          </Btn>
        </div>
      )}

      {status.enabled && !status.active && !status.authUrl && (
        <div className="eco-banner eco-banner--warn" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
          {saving ? tr('settings.mcp_public.starting') : tr('settings.mcp_public.unavailable')}
          {!saving && status.error && (
            <div className="eco-mono eco-muted" style={{ fontSize: 12, wordBreak: 'break-word' }}>{status.error}</div>
          )}
        </div>
      )}

      <div className="eco-inset">
        <div className="eco-label" style={{ marginBottom: 8 }}>{tr('settings.mcp_public.howto.title')}</div>
        <ol className="eco-vstack eco-sub" style={{ margin: 0, paddingLeft: 18, gap: 6 }}>
          <li>{tr('settings.mcp_public.howto.copy')}</li>
          <li>{tr('settings.mcp_public.howto.add')}</li>
          <li>{tr('settings.mcp_public.howto.login')}</li>
        </ol>
      </div>

      <div className="eco-hstack" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="eco-sub eco-grow">
          {tr(status.authorizedClients === 1 ? 'settings.mcp_public.clients_one' : 'settings.mcp_public.clients_many',
            { n: status.authorizedClients })}
        </div>
        {confirmRevoke ? (
          <>
            <Btn size="sm" kind="soft" onClick={() => setConfirmRevoke(false)}>{tr('common.cancel')}</Btn>
            <Btn size="sm" kind="danger" disabled={saving}
              onClick={() => { setConfirmRevoke(false); void revokeAll(); }}>
              {tr('settings.mcp_public.revoke_confirm')}
            </Btn>
          </>
        ) : (
          <Btn size="sm" kind="soft" disabled={saving || status.authorizedClients === 0}
            title={tr('settings.mcp_public.revoke_tooltip')} onClick={() => setConfirmRevoke(true)}>
            {tr('settings.mcp_public.revoke')}
          </Btn>
        )}
      </div>

      <div className="eco-sub">{tr('settings.mcp_public.hint')}</div>
    </Card>
  );
}
