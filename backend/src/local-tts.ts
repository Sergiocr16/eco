// Voz para leer respuestas en voz alta (reloj y botón de la burbuja), generada en
// esta Mac con Piper: ~60 ms una frase y ~1,4 s 2000 caracteres en Apple Silicon.
// Piper vive en ~/.eco/piper (venv de Python + voces .onnx), lo instala
// `scripts/install-local-tts.sh`. Un proceso de Python queda vivo con las voces
// cargadas y se cierra tras 10 min sin uso. Solo macOS (usa `afconvert`).

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { IS_WIN } from './platform.js';

const PIPER_DIR = join(homedir(), '.eco', 'piper');
const PYTHON = join(PIPER_DIR, 'venv', IS_WIN ? 'Scripts' : 'bin', IS_WIN ? 'python.exe' : 'python');
const VOICES_DIR = join(PIPER_DIR, 'voices');
const IDLE_MS = 10 * 60_000;
const SYNTH_TIMEOUT_MS = 60_000;
const VOICE_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const TTS_MAX_CHARS = 2000;

export class TtsError extends Error {
  constructor(public code: string, message: string, public status = 502) { super(message); }
}

// Lee pedidos JSON por stdin (uno por línea) y escribe el WAV en la ruta pedida.
const WORKER = String.raw`
import json, sys, wave, warnings
warnings.filterwarnings("ignore")
from piper import PiperVoice, SynthesisConfig
voices = {}
for line in sys.stdin:
    req = json.loads(line)
    try:
        v = voices.get(req["model"])
        if v is None:
            v = voices[req["model"]] = PiperVoice.load(req["model"])
        with wave.open(req["out"], "wb") as w:
            v.synthesize_wav(req["text"], w, syn_config=SynthesisConfig(length_scale=1.0 / req["speed"]))
        with wave.open(req["out"]) as r:
            secs = r.getnframes() / r.getframerate()
        print(json.dumps({"id": req["id"], "ok": True, "seconds": secs}), flush=True)
    except Exception as e:
        print(json.dumps({"id": req["id"], "ok": False, "error": str(e)[:300]}), flush=True)
`;

type Pending = { resolve: (seconds: number) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

let proc: ChildProcessWithoutNullStreams | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function modelPath(voice: string): string | null {
  if (!VOICE_RE.test(voice)) return null;
  const p = join(VOICES_DIR, `${voice}.onnx`);
  return existsSync(p) && existsSync(`${p}.json`) ? p : null;
}

function installedVoices(): string[] {
  if (process.platform !== 'darwin' || !existsSync(PYTHON)) return [];
  try {
    return readdirSync(VOICES_DIR)
      .filter((f) => f.endsWith('.onnx'))
      .map((f) => f.slice(0, -'.onnx'.length))
      .filter((v) => modelPath(v) !== null);
  } catch { return []; }
}

export function ttsStatus(): { installed: boolean; voices: string[] } {
  const voices = installedVoices();
  return { installed: voices.length > 0, voices };
}

function failAll(err: Error): void {
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err); }
  pending.clear();
}

function worker(): ChildProcessWithoutNullStreams {
  if (proc) return proc;
  const p = spawn(PYTHON, ['-u', '-c', WORKER], { stdio: ['pipe', 'pipe', 'pipe'] });
  proc = p;
  createInterface({ input: p.stdout }).on('line', (line) => {
    let msg: { id?: number; ok?: boolean; seconds?: number; error?: string };
    try { msg = JSON.parse(line); } catch { return; }
    const req = typeof msg.id === 'number' ? pending.get(msg.id) : undefined;
    if (!req) return;
    pending.delete(msg.id!);
    clearTimeout(req.timer);
    if (msg.ok && typeof msg.seconds === 'number') req.resolve(msg.seconds);
    else req.reject(new Error(msg.error ?? 'piper falló'));
  });
  let stderr = '';
  p.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
  p.on('exit', (code) => {
    if (proc === p) proc = null;
    if (pending.size > 0) {
      console.warn(`[local-tts] piper terminó (${code}): ${stderr.trim().split('\n').at(-1) ?? ''}`);
      failAll(new Error(`piper terminó con código ${code}`));
    }
  });
  p.on('error', (err) => { if (proc === p) proc = null; failAll(err); });
  return p;
}

function touchIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { proc?.stdin.end(); proc = null; }, IDLE_MS);
  idleTimer.unref?.();
}

function runPiper(model: string, text: string, speed: number, out: string): Promise<number> {
  const id = ++seq;
  return new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('piper no respondió a tiempo'));
      proc?.kill();
    }, SYNTH_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    worker().stdin.write(`${JSON.stringify({ id, model, text, speed, out })}\n`);
    touchIdle();
  });
}

// AAC en .m4a a 32 kbps: ~4 KB por segundo de audio contra ~44 KB del WAV, que es lo
// que viaja por Firestore hasta el reloj (por el iPhone, lento). Para una voz mono a
// 22 kHz no se nota contra 64 kbps y pesa la mitad. `afconvert` viene con macOS.
function toAac(wav: string, m4a: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '32000', wav, m4a], { stdio: 'ignore' });
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`afconvert terminó con código ${code}`))));
  });
}

export async function synthesize(text: string, voice: string, speed: number): Promise<{ audio: Buffer; seconds: number; mime: string }> {
  const model = process.platform === 'darwin' && existsSync(PYTHON) ? modelPath(voice) : null;
  if (!model) throw new TtsError('tts.not_installed', `La voz ${voice} no está instalada en esta Mac`, 409);
  const dir = mkdtempSync(join(tmpdir(), 'eco-tts-'));
  try {
    const wav = join(dir, 'out.wav');
    const m4a = join(dir, 'out.m4a');
    const seconds = await runPiper(model, text, speed, wav);
    await toAac(wav, m4a);
    return { audio: readFileSync(m4a), seconds, mime: 'audio/mp4' };
  } catch (err) {
    console.warn('[local-tts] no se pudo generar la voz:', err instanceof Error ? err.message : err);
    throw new TtsError('tts.failed', 'No se pudo generar la voz');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
