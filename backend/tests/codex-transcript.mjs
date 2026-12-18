// node --test backend/tests/codex-transcript.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import 'tsx/esm';

const home = fs.mkdtempSync(join(tmpdir(), 'eco-codex-'));
const original = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CODEX_HOME: process.env.CODEX_HOME };
process.env.HOME = process.env.USERPROFILE = home;
process.env.CODEX_HOME = join(home, '.codex');
after(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(home, { recursive: true, force: true });
});
assert.equal(homedir(), home);
const { getCodexTranscriptState: state, readCodexConversation: conversation } = await import('../src/codex-transcript.ts');

const now = Date.now() - 5000;
const iso = (ms = 0) => new Date(now + ms).toISOString();
const root = join(home, '.eco', 'worktrees');
const opts = { lastTurns: 10, maxChars: 2000 };
function bubble(name) {
  const cwd = join(root, 'b_' + name);
  fs.mkdirSync(cwd, { recursive: true });
  return cwd;
}
function line(type, payload, ms = 0) {
  return JSON.stringify({ timestamp: iso(ms), type, payload }) + '\n';
}
const event = (payload, ms) => line('event_msg', payload, ms);
const started = (turn_id = 't1', ms = 0) => event({ type: 'task_started', turn_id }, ms);
const prompt = (text, ms = 1, extra = {}) => event({
  type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }, { type: 'image', text: 'privado' }] },
  ...extra,
}, ms);
const message = (role, text, phase, ms = 2) => line('response_item', {
  type: 'message', role, phase, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }],
}, ms);
const complete = (last_agent_message, ms = 3) => event({ type: 'task_complete', last_agent_message }, ms);

let number = 0;
function session(cwd, content, meta = {}) {
  const id = 'test-' + (++number);
  const date = new Date(meta.timestamp ?? now);
  const two = n => String(n).padStart(2, '0');
  const dir = join(process.env.CODEX_HOME, 'sessions', String(date.getFullYear()), two(date.getMonth() + 1), two(date.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  const path = join(dir, 'rollout-2026-12-17T16-38-47-' + id + '.jsonl');
  const header = line('session_meta', {
    originator: 'codex-tui', source: 'vscode', thread_source: 'user', id, cwd, timestamp: iso(),
    base_instructions: 'privado', git: { branch: 'feature/test' }, ...meta,
  });
  fs.writeFileSync(path, header + content);
  return { path, id };
}

test('TUI: usa UserMessage y una sola respuesta final, sin exponer contexto o herramientas', () => {
  const cwd = bubble('tui');
  const file = session(cwd,
    started() + line('turn_context', { cwd, model: 'test-model' }) +
    message('developer', 'privado') + message('system', 'privado') +
    message('user', '<environment_context>privado</environment_context>') +
    message('user', 'Mi pedido') + prompt('Mi pedido') +
    event({ type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'privado' }] } }) +
    message('assistant', 'privado', 'commentary') + line('response_item', { type: 'reasoning', text: 'privado' }) +
    line('response_item', { type: 'custom_tool_call_output', output: 'privado' }) +
    event({ type: 'item_completed', item: { type: 'CommandExecution', aggregated_output: 'privado' } }) +
    event({ type: 'token_count', info: { last_token_usage: { input_tokens: 321 } } }) +
    message('assistant', 'Listo', 'final_answer') + complete('Listo'));
  const status = state(cwd);
  assert.equal(status.sessionId, file.id);
  assert.equal(status.gitBranch, 'feature/test');
  assert.equal(status.contextTokens, 321);
  assert.equal(status.model, 'test-model');
  assert.equal(status.lastUserAt, iso(1));
  assert.equal(status.lastAssistantText, 'Listo');
  assert.equal(status.lastAssistantAt, iso(3));
  assert.deepEqual(status.pendingToolNames, []);
  assert.equal(status.turnState, 'end_turn');
  const result = conversation(cwd, opts);
  assert.deepEqual(result, {
    path: file.path, sessionId: file.id, truncated: false,
    turns: [{ userText: 'Mi pedido', userAt: iso(1), assistantTexts: ['Listo'], tools: [], endedAt: iso(3) }],
  });
  assert.doesNotMatch(JSON.stringify([result, status]), /privado/);
});

test('entrega y actividad durante el polling, sin confirmar user automático ni otro thread', () => {
  const cwd = bubble('poll');
  const file = session(cwd, started() + message('user', '# AGENTS.md') + prompt('ajeno', 1, { thread_id: 'otro' }));
  assert.equal(state(cwd).turnState, 'in_progress');
  assert.equal(state(cwd).lastUserAt, null);
  assert.deepEqual(conversation(cwd, opts).turns, []);
  fs.appendFileSync(file.path, prompt('Primero', 10, { thread_id: file.id }));
  assert.equal(state(cwd).turnState, 'user_prompted');
  assert.equal(state(cwd).lastUserAt, iso(10));
  fs.appendFileSync(file.path, message('assistant', 'Respuesta', 'final_answer', 11));
  assert.equal(state(cwd).turnState, 'end_turn');
  assert.equal(state(cwd).lastAssistantText, 'Respuesta');
  fs.appendFileSync(file.path, started('t2', 12) + prompt('Segundo', 13) + complete('Fin', 14) + '{"incompleto":');
  assert.equal(state(cwd).lastUserAt, iso(13));
  assert.equal(state(cwd).lastAssistantText, 'Fin');
  assert.deepEqual(conversation(cwd, opts).turns.map(t => t.assistantTexts), [['Respuesta'], ['Fin']]);
});

test('fija el cwd exacto y descarta espacios compartidos, subagentes, otras apps y cambios de directorio', () => {
  const cwd = bubble('exact');
  const shared = join(home, 'workspace');
  fs.mkdirSync(shared);
  const nested = join(cwd, 'b_sub');
  fs.mkdirSync(nested);
  const content = prompt('privado');
  for (const other of [shared, nested, cwd + '/.', join(root, 'otra')]) {
    session(other, content);
    assert.equal(state(other), null);
  }
  session(bubble('exact_more'), content);
  assert.equal(state(cwd), null);
  for (const meta of [
    { originator: 'codex-desktop' }, { source: { subagent: { parent_thread_id: 'p' } } },
    { thread_source: 'subagent' }, { agent_nickname: 'sub' }, { parent_thread_id: 'otra' },
  ]) session(cwd, content, meta);
  assert.equal(state(cwd), null);
  session(cwd, line('turn_context', { cwd: shared }) + content);
  assert.equal(conversation(cwd, opts), null);
});

test('filtra por inicio del PTY, incluso con mtime reciente, y toma la sesión nueva del mismo worktree', () => {
  const cwd = bubble('time');
  session(cwd, prompt('anterior'), { timestamp: iso(-60_000) });
  assert.equal(state(cwd, now), null);
  assert.equal(conversation(cwd, { ...opts, notBefore: now }), null);
  const first = session(cwd, prompt('primero'), { timestamp: iso(-1500) });
  assert.equal(state(cwd, now).path, first.path);
  const second = session(cwd, prompt('nuevo'), { timestamp: iso(1000) });
  assert.equal(state(cwd, now).path, second.path);
  assert.equal(state(cwd, now + 4000), null);
  assert.equal(conversation(cwd, opts).turns[0].userText, 'nuevo');
});

test('no sigue enlaces de archivos ni de directorios de burbujas', { skip: process.platform === 'win32' }, () => {
  const cwd = bubble('links');
  const file = session(cwd, prompt('privado'));
  const outside = join(home, 'elsewhere.jsonl');
  fs.renameSync(file.path, outside);
  fs.symlinkSync(outside, file.path);
  assert.equal(state(cwd), null);
  const link = join(root, 'b_alias');
  fs.symlinkSync(cwd, link);
  session(link, prompt('privado'));
  assert.equal(state(link), null);
});

test('recorta por turnos y caracteres, procesa colas grandes y líneas malformadas', () => {
  const cwd = bubble('limits');
  session(cwd, started() + prompt('ayer') + complete('terminado') + 'malformada\n' +
    started('t2') + prompt('hoy') + line('response_item', { type: 'reasoning', text: 'x'.repeat(300_000) }) +
    complete('1234567890'));
  assert.equal(state(cwd).lastUserAt, iso(1));
  assert.equal(conversation(cwd, opts).turns.length, 2);
  const only = conversation(cwd, { ...opts, lastTurns: 1 });
  assert.equal(only.truncated, true);
  assert.equal(only.turns[0].userText, 'hoy');
  assert.deepEqual(conversation(cwd, { ...opts, maxChars: 6 }).turns[0].assistantTexts, ['890']);
  assert.equal(conversation(cwd, { ...opts, maxChars: 2 }).turns[0].userText, 'ho');
  assert.equal(conversation(cwd, { ...opts, maxChars: 0 }), null);
});

test('cachea las rutas del día y revalida la sesión aunque el archivo cambie', t => {
  const cwd = bubble('cache');
  const file = session(cwd, prompt('a'));
  assert.equal(state(cwd).path, file.path);
  const listing = t.mock.method(fs, 'readdirSync');
  syncBuiltinESMExports();
  try {
    assert.equal(state(cwd).path, file.path);
    assert.equal(listing.mock.callCount(), 0);
    fs.writeFileSync(file.path, line('session_meta', { id: file.id, cwd: bubble('changed'), originator: 'codex-tui', source: 'cli' }) + prompt('b'));
    assert.equal(state(cwd), null);
    fs.unlinkSync(file.path);
    assert.equal(state(cwd), null);
  } finally {
    listing.mock.restore();
    syncBuiltinESMExports();
  }
});

test('acota la búsqueda histórica y conserva sesiones largas del PTY', () => {
  const cwd = bubble('long');
  const originalStart = now - 10 * 24 * 60 * 60 * 1000;
  const first = session(cwd, prompt('todavía activo'), { timestamp: new Date(originalStart).toISOString() });
  assert.equal(state(cwd), null);
  assert.equal(state(cwd, originalStart).path, first.path);
  assert.equal(state(cwd, now), null);
});

test('resume exige la misma bubble, UUID válido y un turno terminado', async () => {
  const { resumableCodexId } = await import('../src/codex-transcript.ts');
  const id = '019a0000-1234-7abc-8abc-000000000001';
  const cwd = bubble('resume');
  const content = started() + prompt('Hola');
  session(cwd, content + complete('OK'), { id });
  assert.equal(resumableCodexId('b_resume', cwd), id);
  assert.equal(resumableCodexId('b_other', cwd), null);
  const active = bubble('active');
  session(active, content, { id });
  assert.equal(resumableCodexId('b_active', active), null);
  const invalid = bubble('invalid_id');
  session(invalid, content + complete('OK'), { id: id + ' && echo other' });
  assert.equal(resumableCodexId('b_invalid_id', invalid), null);
});

const { resumableCodexId, rememberCodexSession } = await import('../src/codex-transcript.ts');
const firstId = '019a0000-1234-7abc-8abc-000000000021';
const secondId = '019a0000-1234-7abc-8abc-000000000022';

test('reinicio tras interrumpir el primer turno, sin respuesta final ni reenvío', () => {
  const cwd = bubble('interrupted');
  session(cwd, started() + prompt('Pausar') + event({ type: 'turn_aborted', turn_id: 't1' }, 2), { id: firstId });
  assert.equal(resumableCodexId('b_interrupted', cwd), firstId);
  assert.equal(state(cwd).lastAssistantAt, null);
  assert.equal(conversation(cwd, opts).turns.length, 1);
  assert.deepEqual(conversation(cwd, opts).turns[0].assistantTexts, []);
});

test('elige por última actividad, omite terminales vacías y sesiones de exec', () => {
  const cwd = bubble('activity');
  const older = session(cwd, prompt('uno') + complete('a'), { id: firstId, timestamp: iso(-60000) });
  session(cwd, prompt('dos') + complete('b'), { id: secondId });
  fs.appendFileSync(older.path, started('t2') + prompt('retomado') + complete('c'));
  const recent = new Date(Date.now() + 1000);
  fs.utimesSync(older.path, recent, recent);
  const empty = session(cwd, '', { timestamp: iso(2000) });
  fs.utimesSync(empty.path, new Date(+recent+1000), new Date(+recent+1000));
  session(cwd, prompt('lote') + complete('d'), { originator: 'codex_exec', source: 'exec', timestamp: iso(3000) });
  assert.equal(resumableCodexId('b_activity', cwd), firstId);
  assert.equal(conversation(cwd, opts).turns.at(-1).userText, 'retomado');
});

test('el último chat del PTY sobrevive al límite de siete días y se revalida', () => {
  const cwd = bubble('archive');
  const start = now - 14 * 24 * 60 * 60 * 1000;
  const file = session(cwd, prompt('secreto') + complete('sí'), { id: firstId, timestamp: new Date(start).toISOString() });
  assert.equal(resumableCodexId('b_archive', cwd), null);
  rememberCodexSession(cwd, start);
  assert.equal(resumableCodexId('b_archive', cwd), firstId);
  const ref = join(home, '.eco', 'codex-resume', 'b_archive.json');
  assert.doesNotMatch(fs.readFileSync(ref, 'utf8'), /secreto|sí/);
  assert.equal(state(cwd, now), null);
  fs.writeFileSync(file.path, fs.readFileSync(file.path, 'utf8').replace(firstId, secondId));
  assert.equal(resumableCodexId('b_archive', cwd), null);
  fs.writeFileSync(ref, JSON.stringify({ id: secondId, file: '../rollout-other.jsonl' }));
  assert.equal(resumableCodexId('b_archive', cwd), null);
});

test('no recupera un chat de otra burbuja mediante una referencia vieja', () => {
  const cwd = bubble('own');
  const other = bubble('foreign');
  session(cwd, prompt('propio') + complete('sí'), { id: firstId });
  rememberCodexSession(cwd);
  const dir = join(home, '.eco', 'codex-resume');
  fs.copyFileSync(join(dir, 'b_own.json'), join(dir, 'b_foreign.json'));
  assert.equal(resumableCodexId('b_foreign', other), null);
});

test('una respuesta de más de 4 MiB conserva el pedido al reabrir Codex', () => {
  const cwd = bubble('long_turn');
  const big = line('response_item', { type: 'function_call_output', output: 'x'.repeat(5 * 1024 * 1024) });
  const file = session(cwd, started() + prompt('Revisá los vehículos') + big + complete('Listo'), { id: firstId });
  assert.equal(resumableCodexId('b_long_turn', cwd), firstId);
  assert.equal(state(cwd).lastUserAt, iso(1));
  const last = conversation(cwd, { ...opts, lastTurns: 1 });
  assert.equal(last.turns[0].userText, 'Revisá los vehículos');
  assert.deepEqual(last.turns[0].assistantTexts, ['Listo']);
  fs.appendFileSync(file.path, started('t2') + prompt('Un turno abierto') + big);
  assert.equal(resumableCodexId('b_long_turn', cwd), null);
  fs.appendFileSync(file.path, event({ type: 'turn_aborted', turn_id: 't2' }, 8));
  assert.equal(resumableCodexId('b_long_turn', cwd), firstId);
});

test('el historial extenso no admite un mensaje de otro hilo, otro worktree o un turno sin usuario', () => {
  const big = line('response_item', { type: 'function_call_output', output: 'y'.repeat(5 * 1024 * 1024) });
  for (const [name, text] of [
    ['missing', ''],
    ['wrong_thread', prompt('ignorar', 1, {thread_id: secondId})],
    ['changed_cwd', line('turn_context', {cwd: root}) + prompt('ignorar')],
    ['foreign_start', line('turn_context', {cwd: root}) +
      event({type: 'task_started', thread_id: secondId}) + prompt('ignorar')],
    ['oversized_context', line('turn_context', {cwd: root, extra: 'z'.repeat(1100000)}) + prompt('ignorar')],
  ]) {
    const cwd = bubble(name);
    session(cwd, started() + text + big + complete('OK'), { id: firstId });
    assert.equal(resumableCodexId('b_' + name, cwd), null);
  }
});

test('el pedido puede cruzar el límite de la cola en medio de un carácter UTF-8', () => {
  const cwd = bubble('boundary');
  const text = 'Crucé el límite del vehículo';
  const msg = prompt(text);
  const final = complete('Terminé');
  const gap = line('response_item', { type: 'function_call_output', output: '' });
  const cut = Buffer.byteLength(msg.slice(0, msg.indexOf('é'))) + 1;
  const needed = 4 * 1024 * 1024 - Buffer.byteLength(msg + gap + final) + cut;
  session(cwd, started() + msg + line('response_item', { type: 'function_call_output', output: 'x'.repeat(needed) }) + final, { id: secondId });
  assert.equal(resumableCodexId('b_boundary', cwd), secondId);
  assert.equal(conversation(cwd, opts).turns[0].userText, text);
});
