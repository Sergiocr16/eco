// Nodo de Tailscale aparte para el conector público del MCP (`eco-mcp`).
//
// Por qué un nodo propio y no Funnel en la Mac: con Funnel prendido, Tailscale
// publica el nombre del nodo en el DNS público apuntando a sus relays. Los
// dispositivos que no resuelven por MagicDNS (Private Relay, DNS seguro del
// navegador) dejaban de llegar a Eco en https://<mac>.ts.net. Con un nodo
// aparte, el nombre de la Mac no se publica nunca y solo `eco-mcp.<tailnet>.ts.net`
// queda en internet.
//
// Es un `tailscaled` de Homebrew en modo userspace (sin root, sin interfaz de
// red), con estado y socket propios en ~/.eco/ts-mcp. No toca el Tailscale de la
// Mac. La primera vez el nodo pide autorización (URL de login); después el
// estado persiste y se reconecta solo.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const DIR = path.join(homedir(), '.eco', 'ts-mcp');
const SOCKET = path.join(DIR, 'tailscaled.sock');
const PID_FILE = path.join(DIR, 'tailscaled.pid');
const LOG_FILE = path.join(DIR, 'tailscaled.log');
export const NODE_HOSTNAME = 'eco-mcp';

const BIN_DIRS = ['/opt/homebrew/opt/tailscale/bin', '/usr/local/opt/tailscale/bin'];

function resolveBin(name: 'tailscaled' | 'tailscale'): string | null {
  const env = name === 'tailscaled' ? process.env.ECO_TAILSCALED_BIN : process.env.ECO_TAILSCALE_NODE_CLI;
  if (env && existsSync(env)) return env;
  for (const dir of BIN_DIRS) {
    const p = path.join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}

export type NodeState =
  | { kind: 'missing'; detail: string }
  | { kind: 'error'; detail: string }
  | { kind: 'needs_login'; authUrl: string | null }
  | { kind: 'starting' }
  | { kind: 'running'; host: string };

type CliResult = { ok: boolean; out: string };

function cli(args: string[], timeoutMs = 20_000): Promise<CliResult> {
  const bin = resolveBin('tailscale');
  if (!bin) return Promise.resolve({ ok: false, out: 'tailscale (Homebrew) no instalado' });
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (ok: boolean) => { if (!done) { done = true; resolve({ ok, out: out.trim() }); } };
    const proc = spawn(bin, [`--socket=${SOCKET}`, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (c: Buffer) => { out = (out + c.toString()).slice(-64_000); };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* noop */ } finish(false); }, timeoutMs);
    proc.on('error', (e) => { clearTimeout(t); out += e.message; finish(false); });
    proc.on('exit', (code) => { clearTimeout(t); finish(code === 0); });
  });
}

function daemonPid(): number | null {
  try {
    const pid = Number(readFileSync(PID_FILE, 'utf-8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

async function readState(): Promise<NodeState | null> {
  const r = await cli(['status', '--json'], 10_000);
  if (!r.ok && !r.out.startsWith('{')) return null;
  try {
    const j = JSON.parse(r.out) as { BackendState?: string; AuthURL?: string; Self?: { DNSName?: string } };
    if (j.BackendState === 'Running') {
      const host = String(j.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
      return host ? { kind: 'running', host } : { kind: 'error', detail: 'el nodo no tiene nombre DNS (¿MagicDNS apagado?)' };
    }
    if (j.BackendState === 'NeedsLogin' || j.BackendState === 'NeedsMachineAuth') {
      return { kind: 'needs_login', authUrl: j.AuthURL || null };
    }
    return { kind: 'starting' };
  } catch {
    return null;
  }
}

async function ensureDaemon(): Promise<string | null> {
  if (daemonPid() && (await readState())) return null;
  const bin = resolveBin('tailscaled');
  if (!bin) return 'Falta tailscaled. Instalalo con: brew install tailscale && brew unlink tailscale';
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const log = openSync(LOG_FILE, 'a', 0o600);
  // Detached: sobrevive a reinicios del backend (el estado de login vive en DIR
  // y al volver se reusa por el socket). Se apaga solo al desactivar el toggle.
  const proc = spawn(bin, ['--tun=userspace-networking', `--statedir=${DIR}`, `--socket=${SOCKET}`, '--port=0'], {
    detached: true,
    stdio: ['ignore', log, log],
  });
  proc.unref();
  if (!proc.pid) return 'No se pudo arrancar tailscaled';
  writeFileSync(PID_FILE, String(proc.pid), { mode: 0o600 });
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await readState()) return null;
  }
  return `tailscaled no respondió (ver ${LOG_FILE})`;
}

let upInFlight = false;

/** Levanta el nodo. La primera vez queda en needs_login con la URL para autorizarlo. */
export async function startNode(): Promise<NodeState> {
  if (!resolveBin('tailscaled') || !resolveBin('tailscale')) {
    return { kind: 'missing', detail: 'Falta Tailscale de Homebrew: brew install tailscale && brew unlink tailscale' };
  }
  const err = await ensureDaemon();
  if (err) return { kind: 'error', detail: err };
  const st = await readState();
  if (st?.kind === 'running') return st;
  // `up` bloquea hasta que se autoriza: corre suelto y el estado se consulta aparte.
  if (!upInFlight) {
    upInFlight = true;
    void cli(['up', `--hostname=${NODE_HOSTNAME}`], 15 * 60_000).finally(() => { upInFlight = false; });
  }
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const s = await readState();
    if (s?.kind === 'running') return s;
    if (s?.kind === 'needs_login' && s.authUrl) return s;
  }
  return (await readState()) ?? { kind: 'error', detail: 'el nodo no responde' };
}

export async function nodeState(): Promise<NodeState> {
  if (!resolveBin('tailscaled') || !resolveBin('tailscale')) {
    return { kind: 'missing', detail: 'Falta Tailscale de Homebrew: brew install tailscale && brew unlink tailscale' };
  }
  if (!daemonPid()) return { kind: 'error', detail: 'nodo apagado' };
  return (await readState()) ?? { kind: 'error', detail: 'el nodo no responde' };
}

export function funnelOnNode(targetPort: number): Promise<CliResult> {
  return cli(['funnel', '--bg', '--https=443', `http://127.0.0.1:${targetPort}`], 60_000);
}

/** Saca el Funnel y apaga el daemon. El login queda guardado para la próxima vez. */
export async function stopNode(): Promise<void> {
  if (daemonPid()) await cli(['funnel', '--https=443', 'off'], 15_000);
  const pid = daemonPid();
  if (pid) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* ya murió */ }
  }
}
