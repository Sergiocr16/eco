import { useEffect, useRef, useState } from 'react';
import { Btn, Card, IconTile } from '@/design/primitives';
import { IconCheck, IconPlay, IconTrash, IconWave } from '@/design/icons';
import { useT } from '@/hooks/useI18n';
import { useWatchTts } from '@/hooks/useWatchTts';
import { apiFetch } from '@/lib/api';
import { translateBackendError } from '@/lib/backend-errors';
import { WATCH_DEFAULT_VOICE } from '@/hooks/useWatchSpeech';

// Servidor de texto a voz con el que la Mac genera lo que el reloj lee en voz
// alta. El reloj no llega a la tailnet: pide el audio por Firestore.
export function WatchVoiceCard() {
  const tr = useT();
  const { status, busy, error, save, clear } = useWatchTts();
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => { setUrl(status.url ?? ''); }, [status.url]);
  useEffect(() => () => { audioRef.current?.pause(); }, []);

  const canSave = !!url.trim() && (status.configured || !!key.trim()) && !busy;

  async function onSave() {
    setSaved(false);
    if (await save(url, key)) {
      setKey('');
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    }
  }

  async function onTest() {
    setTesting(true);
    setTestError(null);
    try {
      const r = await apiFetch('/watch/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: tr('settings.watch_voice.sample'), voice: WATCH_DEFAULT_VOICE, speed: 1 }),
      });
      const data = await r.json().catch(() => null) as { audio?: string; error?: string; message?: string } | null;
      if (!r.ok || !data?.audio) { setTestError(translateBackendError(data, `HTTP ${r.status}`)); return; }
      audioRef.current?.pause();
      audioRef.current = new Audio(`data:audio/mpeg;base64,${data.audio}`);
      await audioRef.current.play();
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  }

  return (
    <Card variant="stack">
      <div className="eco-hstack" style={{ alignItems: 'flex-start', gap: 14 }}>
        <IconTile icon={IconWave} size="lg" accent/>
        <div className="eco-grow">
          <div className="eco-h3">{tr('settings.watch_voice.title')}</div>
          <div className="eco-sub">{tr('settings.watch_voice.desc')}</div>
        </div>
        {status.configured && (
          <span className="eco-chip eco-chip--ok"><IconCheck size={12}/> {tr('settings.watch_voice.on')} · {status.maskedKey}</span>
        )}
      </div>

      <div className="eco-vstack" style={{ gap: 8 }}>
        <div className="eco-inputbar eco-grow">
          <input
            className="eco-input-bare eco-mono"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={tr('settings.watch_voice.url_placeholder')}
            aria-label={tr('settings.watch_voice.url')}
            spellCheck={false}
          />
        </div>
        <div className="eco-hstack eco-hstack--wrap">
          <div className="eco-inputbar eco-inputbar--action eco-grow" style={{ flexBasis: 240 }}>
            <input
              type="password"
              className="eco-input-bare eco-mono"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && canSave) void onSave(); }}
              placeholder={status.configured ? tr('settings.watch_voice.key_keep') : tr('settings.watch_voice.key')}
              aria-label={tr('settings.watch_voice.key')}
            />
            <Btn kind="primary" className="eco-btn--sm" onClick={() => { void onSave(); }} disabled={!canSave} icon={IconCheck}>
              {busy ? tr('settings.watch_voice.checking') : tr('common.save')}
            </Btn>
          </div>
          {status.configured && (
            <>
              <Btn kind="soft" onClick={() => { void onTest(); }} disabled={testing || busy} icon={IconPlay}>
                {testing ? tr('settings.watch_voice.testing') : tr('settings.watch_voice.test')}
              </Btn>
              <Btn kind="danger" onClick={() => { void clear(); }} disabled={busy} icon={IconTrash}>{tr('common.delete')}</Btn>
            </>
          )}
        </div>
        {error && <div className="eco-banner eco-banner--err">{error}</div>}
        {testError && <div className="eco-banner eco-banner--err">{testError}</div>}
        {saved && <div className="eco-banner eco-banner--ok">{tr('settings.watch_voice.saved')}</div>}
      </div>

      <div className="eco-sub">{tr('settings.watch_voice.hint')}</div>
    </Card>
  );
}
