import { useEffect, useRef, useState } from 'react';
import { Btn, Card, IconTile } from '@/design/primitives';
import { IconCheck, IconPlay, IconWave } from '@/design/icons';
import { useT } from '@/hooks/useI18n';
import { useWatchTts } from '@/hooks/useWatchTts';
import { apiFetch } from '@/lib/api';
import { translateBackendError } from '@/lib/backend-errors';
import { WATCH_DEFAULT_VOICE } from '@/lib/watch-tts';

// Estado de la voz con la que esta Mac lee las respuestas (reloj y burbujas).
export function WatchVoiceCard() {
  const tr = useT();
  const { status } = useWatchTts();
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => () => { audioRef.current?.pause(); }, []);

  async function onTest() {
    setTesting(true);
    setTestError(null);
    try {
      const r = await apiFetch('/watch/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: tr('settings.watch_voice.sample'), voice: WATCH_DEFAULT_VOICE, speed: 1 }),
      });
      const data = await r.json().catch(() => null) as { audio?: string; mime?: string; error?: string; message?: string } | null;
      if (!r.ok || !data?.audio) { setTestError(translateBackendError(data, `HTTP ${r.status}`)); return; }
      audioRef.current?.pause();
      audioRef.current = new Audio(`data:${data.mime ?? 'audio/mp4'};base64,${data.audio}`);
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
        {status.installed && (
          <span className="eco-chip eco-chip--ok"><IconCheck size={12}/> {tr('settings.watch_voice.local')}</span>
        )}
      </div>

      {status.installed ? (
        <div className="eco-hstack eco-hstack--wrap" style={{ gap: 10 }}>
          <Btn kind="soft" onClick={() => { void onTest(); }} disabled={testing} icon={IconPlay}>
            {testing ? tr('settings.watch_voice.testing') : tr('settings.watch_voice.test')}
          </Btn>
          <span className="eco-sub eco-mono">{status.voices.join(' · ')}</span>
        </div>
      ) : (
        <div className="eco-banner eco-banner--warn">{tr('settings.watch_voice.missing')}</div>
      )}
      {testError && <div className="eco-banner eco-banner--err">{testError}</div>}

      <div className="eco-sub">{tr('settings.watch_voice.hint')}</div>
    </Card>
  );
}
