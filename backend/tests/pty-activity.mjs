// Desde backend/: node --import tsx/esm --test tests/pty-activity.mjs
// Sesiones locales simuladas y frames de xterm. Sin arrancar agentes ni servidor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { CodexPrompt } from '../src/codex-prompt.ts';
import { PtyActivity } from '../src/pty-activity.ts';

const osc = body => '\x1b]7501;state=' + body + '\x07';
const clear = '\x1b[2J\x1b[H';
const frame = (text = 'Ask Codex to do anything') =>
  clear + '› ' + text + '\r\n  GPT-6.3-Astra high · ~/.eco/worktrees/b_test';
const event = (busy, busyAgents, bubbleId = 'b_test') =>
  ({ type: 'pty_busy_change', bubbleId, busy, busyAgents });
const pty = (agent, bubbleId = 'b_test') => ({ agent, bubbleId, exited: false, busy: true });

function fixture(t) {
  const events = [];
  const activity = new PtyActivity(e => events.push(e));
  const mirror = new CodexPrompt(120, 30);
  t.after(() => mirror.dispose());
  const codex = { ...pty('codex'), codexPrompt: mirror };
  async function render(data, expected) {
    codex.busy = true;
    mirror.output(data);
    for (let i = 0; i < 100 && mirror.state() !== expected; i++) await sleep(5);
    assert.equal(mirror.state(), expected);
    activity.update(codex);
  }
  return { activity, events, codex, render };
}

test('arranque, repintado y borrador sin enviar nunca activan Codex', async t => {
  const { activity, events, codex, render } = fixture(t);
  await render(osc('idle:app=codex') + frame(), 'ready');
  await render(frame(), 'ready');
  await render(frame('un borrador'), 'unknown');
  codex.busy = false;
  activity.update(codex);
  await render(frame(), 'ready');
  assert.deepEqual(events, []);
  assert.deepEqual(activity.snapshot('b_test'), event(false, []));
});

test('un turno silencioso persiste al reconectar aunque se calme Claude o un shell', async t => {
  const { activity, events, codex, render } = fixture(t);
  await render(osc('working:app=codex') + frame(), 'working');
  const claude = pty('claude'), shell = pty('none');
  activity.update(claude);
  activity.update(shell);
  codex.busy = false;
  activity.update(codex);
  for (const terminal of [shell, claude]) {
    terminal.busy = false;
    activity.update(terminal);
  }
  assert.equal(activity.terminalBusy(codex), true);
  assert.deepEqual(activity.snapshot('b_test'), event(true, ['codex']));
  assert.deepEqual(activity.busyBubbleIds(), ['b_test']);
  await render(osc('done:app=codex') + frame(), 'ready');
  assert.deepEqual(events, [
    event(true, ['codex']), event(true, ['codex', 'claude']),
    event(true, ['codex']), event(false, []),
  ]);
  assert.deepEqual(activity.busyBubbleIds(), []);
});

test('el estado de trabajo de la TUI sin OSC también termina al volver al compositor', async t => {
  const { activity, events, codex, render } = fixture(t);
  await render(clear + '• Working (13m 00s • esc to interrupt)\r\n› Ask Codex to do anything', 'working');
  codex.busy = false;
  activity.update(codex);
  assert.deepEqual(activity.snapshot('b_test'), event(true, ['codex']));
  await render(frame(), 'ready');
  assert.deepEqual(events, [event(true, ['codex']), event(false, [])]);
});

test('esperar una decisión pausa Codex y conserva la actividad de Claude', async t => {
  const { activity, events, codex, render } = fixture(t);
  const claude = pty('claude');
  activity.update(claude);
  await render(osc('working:app=codex') + frame(), 'working');
  await render(osc('blocked:app=codex:kind=permission:id=a'), 'blocked');
  await render(osc('clear:id=a'), 'working');
  codex.exited = true;
  activity.update(codex);
  assert.deepEqual(events, [
    event(true, ['claude']), event(true, ['codex', 'claude']), event(true, ['claude']),
    event(true, ['codex', 'claude']), event(true, ['claude']),
  ]);
  claude.exited = true;
  activity.update(claude);
  assert.deepEqual(events.at(-1), event(false, []));
});

test('los shells cuentan para busy y no para busyAgents, y cada burbuja es independiente', () => {
  const events = [], activity = new PtyActivity(e => events.push(e));
  const a = pty('none'), b = pty('none'), claude = pty('claude', 'otra');
  activity.update(a);
  activity.update(b);
  activity.update(claude);
  a.exited = true;
  activity.update(a);
  assert.deepEqual(activity.busyBubbleIds(), ['b_test', 'otra']);
  b.busy = false;
  activity.update(b);
  assert.deepEqual(events, [event(true, []), event(true, ['claude'], 'otra'), event(false, [])]);
  assert.deepEqual(activity.busyBubbleIds(), ['otra']);
});

test('un frame incompleto conserva el turno previo, salir al shell lo termina', async t => {
  const { activity, events, codex, render } = fixture(t);
  await render(clear + '• Working (5s • esc to interrupt)', 'working');
  await render(clear + 'zsh % ', 'unknown');
  assert.deepEqual(activity.snapshot('b_test'), event(true, ['codex']));
  codex.busy = false;
  activity.update(codex);
  assert.deepEqual(events, [event(true, ['codex']), event(false, [])]);
});
