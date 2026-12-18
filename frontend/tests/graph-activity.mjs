// node --import tsx/esm --test frontend/tests/graph-activity.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentLook } from '../src/components/AgentGraph/model.ts';
import { graphPalette } from '../src/components/AgentGraph/palette.ts';
import { getPtyActivity, updatePtyActivity, resetPtyActivity } from '../src/hooks/usePtyBusyNotifier.ts';

function look(id, category) {
  return buildAgentLook({
    bubble: { id, title: 'Mi proyecto', agent: 'claude', categoryIds: category ? [category.id] : [] },
    flags: { hasPty: true, ptyBusy: getPtyActivity(id).busy, hasFiles: true },
  }, 'dark', graphPalette('dark'), () => category);
}

test('Codex activa la misma señal del grafo que Claude sin añadir etiquetas', t => {
  t.after(resetPtyActivity);
  const set = busyAgents => updatePtyActivity({ bubbleId: 'a', busy: busyAgents.length > 0, busyAgents });
  set(['codex']);
  const active = look('a');
  assert.equal(active.stateName, null);
  assert.deepEqual(active.sats.map(s => s.kind), ['working', 'changes']);
  assert.equal(active.sats[0].ring, true);
  assert.equal(look('b').sats[0].kind, 'waiting');
  set(['codex', 'claude']);
  assert.deepEqual(look('a'), active);
  set(['claude']);
  assert.deepEqual(look('a'), active);
  set([]);
  assert.deepEqual(look('a').sats.map(s => s.kind), ['waiting', 'changes']);
});

test('se conserva la categoría incluso con servidores que solo informan actividad', t => {
  t.after(resetPtyActivity);
  updatePtyActivity({ bubbleId: 'a', busy: true });
  const category = { id: 'cat', name: 'WIP', color: '#f43f5e' };
  const active = look('a', category);
  assert.equal(active.stateName, 'WIP');
  assert.equal(active.sats[0].kind, 'working');
  assert.equal(active.blink, true);
  assert.equal(active.color, category.color);
});
