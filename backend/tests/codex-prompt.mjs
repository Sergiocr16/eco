// From backend/: node --import tsx/esm --test tests/codex-prompt.mjs
// Synthetic PTY frames only. No shell, agent CLI, settings or network.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CODEX_LAUNCH, CodexPrompt } from '../src/codex-prompt.ts';

const clear = '\x1b[2J\x1b[H';
const osc = body => '\x1b]7501;state=' + body + '\x07';
const idle = osc('idle:app=codex');
const block = id => osc('blocked:app=codex:kind=permission:id=' + id);
const unblock = id => osc('clear:id=' + id);
const footer = 'GPT-5.2-Codex high · ~/.eco/worktrees/b_test ← for agents · ? for shortcuts ⚠ 2 warnings · f2 to view';
const frame = (prompt = 'Ask Codex to do anything', status = footer) =>
  clear + '\x1b[1m›\x1b[0m ' + prompt + '\r\n\r\n  ' + status + '\x1b[1;3H';
const hookText = clear + [
  'Hooks need review',
  '7 hooks are new or changed. Hooks can run outside the sandbox after you trust them.',
  '› 1. Review hooks',
  '  2. Trust all and continue',
  "  3. Continue without trusting (hooks won't run)",
  'enter confirm · esc skip',
].join('\r\n');
const paste = s => '\x1b[200~' + s + '\x1b[201~';
const message = 'Revisá el menú';
const pty = (t, output) => {
  const mirror = new CodexPrompt(120, 30);
  t.after(() => mirror.dispose());
  if (output) mirror.output(output);
  return mirror;
};

describe('Codex 0.177.4 — envíos automáticos', { concurrency: true }, () => {
  test('solo desactiva el aviso de actualización para esta invocación', () => {
    assert.equal(CODEX_LAUNCH, 'codex -c check_for_update_on_startup=false');
  });

  test('envía un único pegado y un Enter tras ver el texto en el compositor', async t => {
    const term = pty(t, idle + frame());
    const writes = [];
    const send = data => {
      writes.push(data);
      if (data === paste(message)) {
        term.otherInput('\x1b[1;3R');
        term.output('\x1b[1;3H\x1b[K' + message);
      }
    };
    const result = term.send(message, send, 2000);
    assert.equal((await term.send('otro', send, 2000)).ready, false);
    assert.deepEqual(await result, { ready: true });
    assert.deepEqual(writes, [paste(message), '\r']);
  });

  test('OSC done libera el compositor al terminar el turno', async t => {
    const term = pty(t, osc('working:app=codex') + frame());
    const busy = await term.send(message, () => assert.fail('no interrumpir'), 800);
    assert.match(busy.blockedReason, /otro turno/);
    assert.equal(term.state(), 'working');
    term.output(osc('done:app=codex') + frame('Ask a follow-up question'));
    const writes = [];
    const result = await term.send(message, data => {
      writes.push(data);
      if (data === paste(message)) term.output(frame(message));
    }, 2000);
    assert.equal(result.ready, true);
    assert.deepEqual(writes, [paste(message), '\r']);
  });

  test('dos turnos en 120×30 con título partido y avisos bajo el modelo', async t => {
    // Dibujo real de Codex 0.177.4. Al pegar desaparecen los atajos y al
    // terminar el primer turno el título ocupa otra fila del pie.
    const bar = '─'.repeat(120);
    const draw = (turn, text = '') => [
      bar,
      '› ' + (text || 'Ask Codex to do anything'),
      bar,
      '  GPT-5.2-Codex high · ~/.eco/worktrees/b_test' + (turn ? ' · Respondé solo' : ''),
      ...(turn ? ['  ECO_CODEX_OK'] : []),
      (text ? ' '.repeat(94) : '  ← for agents · ? for shortcuts' + ' '.repeat(62)) + '⚠ 3 warnings · f2 to view',
    ].join('\r\n');
    const body = 'Respondé solo ECO_CODEX_OK sin herramientas';
    const term = pty(t, idle + clear + draw(0));
    const writes = [];
    for (const turn of [0, 1]) {
      const result = await term.send(body, data => {
        writes.push(data);
        if (data === paste(body)) term.output(clear + draw(turn, body));
        if (data === '\r') term.output(osc('working:app=codex'));
      }, 1800);
      assert.equal(result.ready, true);
      term.output(osc('done:app=codex') + clear + '• ECO_CODEX_OK\r\n' + draw(1));
    }
    assert.deepEqual(writes, [paste(body), '\r', paste(body), '\r']);
  });

  test('admite un mensaje multilínea con pasos enumerados', async t => {
    const body = '1. Leé el plan\n2. Revisá el menú';
    const term = pty(t, frame());
    const writes = [];
    const result = await term.send(body, data => {
      writes.push(data);
      if (data === paste(body)) term.output(frame(body.replace('\n', '\r\n  ')));
    }, 2000);
    assert.equal(result.ready, true);
    assert.deepEqual(writes, [paste(body), '\r']);
  });

  const pathStart = 'Leé ~/.codex/sessions/2026/12/17/rollout-2026-12-17T18-06-';
  const pathEnd = '09-12345678-1234-1234-1234-123456789012.jsonl';
  for (const [label, screen, accepted] of [
    ['corte visual en un guion de la ruta', pathStart + '\r\n  ' + pathEnd, true],
    ['corte tras una barra y un guion', pathStart.replace('/rollout', '/\r\n  rollout') + '\r\n  ' + pathEnd, true],
    ['espacio dentro del nombre en la misma fila', pathStart + ' ' + pathEnd, false],
    ['nombre distinto en la continuación', pathStart + '\r\n  ' + pathEnd.replace('09-', '08-'), false],
    ['segunda línea sin sangría', pathStart + '\r\n' + pathEnd, false],
  ]) {
    test('ruta en el compositor con ' + label, async t => {
      const term = pty(t, frame('Ask a follow-up question'));
      const writes = [];
      const body = pathStart + pathEnd;
      const result = await term.send(body, data => {
        writes.push(data);
        if (data === paste(body)) term.output(frame(screen));
      }, 1200);
      assert.equal(result.ready, accepted);
      assert.deepEqual(writes, accepted ? [paste(body), '\r'] : [paste(body)]);
    });
  }

  test('el prompt posterior a un turno y el pegado largo siguen funcionando', async t => {
    const body = 'tarea\n'.repeat(500);
    const term = pty(t, frame('Ask a follow-up question', 'GPT-5.2-Codex high · worktree · ? for shortcuts'));
    const writes = [];
    const result = await term.send(body, data => {
      writes.push(data);
      if (data !== '\r') term.output(frame('[Pasted Content 3000 chars]'));
    }, 2000);
    assert.equal(result.ready, true);
    assert.deepEqual(writes, [paste(body), '\r']);
  });

  test('reconstruye un diálogo de hooks fragmentado y solo lo omite con Esc', async t => {
    const term = pty(t, hookText + block('startup/hooks').slice(0, 17));
    term.output(block('startup/hooks').slice(17));
    const writes = [];
    const result = await term.send(message, data => {
      writes.push(data);
      if (data === '\x1b') {
        assert.equal(term.state(), 'blocked');
        term.output(unblock('startup/hooks') + idle + frame());
      }
      if (data === paste(message)) term.output(frame(message));
    }, 2500);
    assert.equal(result.ready, true);
    assert.deepEqual(writes, ['\x1b', paste(message), '\r']);
  });

  for (const [label, data] of [
    ['actualización visible', clear + 'Update available!\r\n› 1. Update now\r\n2. Skip\r\nPress enter to continue'],
    ['actualización sobre un prompt anterior', frame() + block('startup/update') + idle],
    ['hooks sin indicación de omitir', hookText.replace('esc skip', 'esc cancel') + block('startup/hooks')],
    ['hooks con otro diálogo pendiente', hookText + block('startup/hooks') + block('startup/trust')],
    ['sin OSC específico de hooks', hookText],
    ['OSC de otro tipo', hookText + osc('blocked:app=codex:kind=question:id=startup/hooks')],
    ['selector sobre el compositor', frame() + '\x1b[H› 1. Update now\x1b[K\r\n› Ask Codex to do anything'],
    ['confianza', frame() + block('startup/trust') + unblock('startup/hooks')],
    ['pregunta de permisos', clear + 'Would you like to run the following command?\r\n› 1. Yes'],
    ['redibujo a shell tras cerrar Codex', frame() + clear + 'zsh % '],
    ['borrador anterior del usuario', frame('sin terminar')],
    ['estado desconocido', idle + clear + '› Ask Codex to do anything'],
    ['sin salida', ''],
    ['turno en curso', clear + '• Working (0s • esc to interrupt)\r\n› Ask a follow-up question\r\n  ' + footer],
  ]) {
    test('cero teclas ante ' + label, async t => {
      const term = pty(t, data);
      const writes = [];
      const result = await term.send(message, d => writes.push(d), 750);
      assert.equal(result.ready, false);
      assert.ok(result.blockedReason);
      assert.deepEqual(writes, []);
    });
  }

  for (const [label, onPaste] of [
    ['desaparece el compositor', term => term.output(clear + '% ')],
    ['se abre un diálogo', term => term.output(frame(message) + block('startup/update'))],
    ['el usuario interviene', term => { term.output(frame(message)); term.otherInput('x'); }],
    ['el PTY rechaza el texto', () => { throw new Error('write failed'); }],
    ['no hay eco', () => {}],
    ['el texto no coincide', term => term.output(frame('distinto'))],
    ['faltan espacios entre palabras', term => term.output(frame('Revisáelmenú'))],
    ['se cierra la terminal', term => term.dispose()],
  ]) {
    test('no confirma el envío si ' + label, async t => {
      const term = pty(t, frame());
      const writes = [];
      const result = await term.send(message, data => {
        writes.push(data);
        onPaste(term);
      }, 1100);
      assert.equal(result.ready, false);
      assert.deepEqual(writes, [paste(message)]);
    });
  }

  test('no reintenta Esc cuando el aviso de hooks persiste', async t => {
    const term = pty(t, hookText + block('startup/hooks'));
    const writes = [];
    const result = await term.send(message, data => writes.push(data), 850);
    assert.equal(result.ready, false);
    assert.deepEqual(writes, ['\x1b']);
  });

  test('no acepta controles que cierren el pegado', async t => {
    const term = pty(t, frame());
    const writes = [];
    const result = await term.send('x\x1b[201~\r', d => writes.push(d), 1000);
    assert.equal(result.ready, false);
    assert.deepEqual(writes, []);
  });
});
