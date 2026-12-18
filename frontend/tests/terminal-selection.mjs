// node --import tsx/esm --test frontend/tests/terminal-selection.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readAgentTab, rememberAgentTab } from '../src/lib/terminal-selection.ts';

test('la preferencia sobrevive al reinicio y se limita a su burbuja', async t => {
  const saved = new Map();
  globalThis.window = { localStorage: {
    getItem: k => saved.get(k) ?? null,
    setItem: (k, v) => saved.set(k, v),
  } };
  t.after(() => { delete globalThis.window; });
  assert.equal(readAgentTab('b_one', 'codex'), 'codex');
  assert.equal(readAgentTab('b_two'), 'main');
  assert.equal(saved.size, 0);
  rememberAgentTab('b_one', 'main');
  rememberAgentTab('b_two', 'codex');
  const reopened = await import('../src/lib/terminal-selection.ts?restart');
  assert.equal(reopened.readAgentTab('b_one', 'codex'), 'main');
  assert.equal(reopened.readAgentTab('b_two'), 'codex');
  saved.set('eco.terminals.active.b_two', 'shell-123');
  assert.equal(reopened.readAgentTab('b_two'), 'main');
});

test('si el dispositivo deniega el almacenamiento se recuerda en memoria', t => {
  globalThis.window = { get localStorage() { throw new Error('bloqueado'); } };
  t.after(() => { delete globalThis.window; });
  assert.equal(readAgentTab('b_private'), 'main');
  rememberAgentTab('b_private', 'codex');
  assert.equal(readAgentTab('b_private'), 'codex');
});

test('al abrir, Codex trabajando tiene prioridad sin sobrescribir la elección manual', async t => {
  const { workingTab } = await import('../src/lib/terminal-selection.ts');
  const saved = new Map();
  globalThis.window = { localStorage: {
    getItem: k => saved.get(k) ?? null,
    setItem: (k, v) => saved.set(k, v),
  } };
  t.after(() => { delete globalThis.window; });
  rememberAgentTab('b_active', 'main');
  const resolve = agents => workingTab(agents) ?? readAgentTab('b_active');
  assert.equal(resolve(['codex']), 'codex');
  assert.equal(resolve(['claude', 'codex']), 'codex');
  assert.equal(resolve(['codex', 'claude']), 'codex');
  assert.equal(resolve([]), 'main');
  assert.equal(workingTab([]), undefined);
  assert.equal(workingTab(['claude']), 'main');
});

test('un cambio de agente actualiza la burbuja y una reconexión descarta terminales cerradas', async t => {
  const { getPtyActivity, resetPtyActivity, updatePtyActivity } = await import('../src/hooks/usePtyBusyNotifier.ts');
  t.after(resetPtyActivity);
  const set = busyAgents => updatePtyActivity({ bubbleId: 'b', busy: true, busyAgents });
  set(['codex', 'claude']);
  const both = getPtyActivity('b');
  set(['codex']);
  assert.notEqual(getPtyActivity('b'), both);
  assert.deepEqual(getPtyActivity('b'), { busy: true, busyAgents: ['codex'] });
  assert.equal(getPtyActivity('other').busy, false);
  resetPtyActivity();
  assert.equal(getPtyActivity('b').busy, false);
  set([]);
  assert.deepEqual(getPtyActivity('b'), { busy: true, busyAgents: [] });
  updatePtyActivity({ bubbleId: 'b', busy: false });
  assert.deepEqual(getPtyActivity('b'), { busy: false, busyAgents: [] });
});
