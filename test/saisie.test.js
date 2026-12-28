'use strict';
// Texte tapé pendant une coupure de la connexion (public/app.js) : gardé, remis sans être validé, jamais dans une question en attente
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8').replaceAll('\r\n', '\n'), from = src.indexOf('const held = new Map()'), to = src.indexOf('function giveHeld');
const { heldType, heldBack } = vm.runInNewContext(`${src.slice(from, to)}; ({ heldType, heldBack })`);
const typed = (...keys) => { const m = new Map(); for (const k of keys) heldType(m, 'a', k, 1000); return m.get('a')?.text; };

test('frappe : texte seul ; effacements suivis ; flèches, souris, collage et réponses du terminal retirés', () => {
  assert.ok(from > 0 && to > from, 'code trouvé dans app.js');
  assert.equal(typed('b', 'o', 'n', 'x', '\x7f', 'j', 'é', '🙂', '\x7f', 'r'), 'bonjér');
  assert.equal(typed('ab', '\x1b[D', '\x1b[<0;12;3M', '\x1b[?1;2c', '\x1bOA', '\x1b[I', '\x1b]11;rgb:00/00/00\x07', '\x1b', 'c'), 'abc');
  assert.equal(typed('\x1b[200~ligne 1\nligne 2\x1b[201~'), 'ligne 1\nligne 2'); assert.equal(typed('salut\r', 'toi\r'), 'salut\ntoi\n');
  for (const wipe of ['\x15', '\x03']) assert.equal(typed('secret', wipe), undefined, 'ligne effacée : plus rien de gardé');
  assert.equal(typed('\x1b[A', '\t'.repeat(0), '\x04'), undefined); assert.equal(typed('z'.repeat(20000)).length, 10000);
});
test('retour : remis à une session prête, attendu si elle redémarre, jamais dans une question ni après cinq minutes', () => {
  const put = (st, o = {}) => { const m = new Map(); heldType(m, 'a', '1\r', 1000); const r = heldBack(m, () => st, o.now || 2000, o.last); return [r.map(x => [x.text, x.ok]).flat(), m.size]; };
  const s = (status, alive = true) => ({ name: 'S', status, alive });
  for (const st of ['idle', 'working']) assert.equal(JSON.stringify(put(s(st))), '[["1",true],0]');
  assert.equal(JSON.stringify(put(s('attention'))), '[["1",false],0]', 'un chiffre y vaudrait réponse'); assert.equal(JSON.stringify(put(undefined)), '[["1",false],0]', 'session fermée');
  assert.equal(JSON.stringify(put(s('starting'))), '[[],1]', 'attendue'); assert.equal(JSON.stringify(put(s('starting'), { last: true })), '[["1",false],0]'); assert.equal(JSON.stringify(put(s('idle'), { now: 400000, last: true })), '[["1",false],0]', 'trop vieux');
});
test('session à mot de passe : rien de gardé, rien d’affiché, rien de remis, même verrouillée pendant la coupure', () => {
  for (const s of [{ lock: true }, { locked: true }]) { const m = new Map([['a', { text: 'avant', at: 1 }]]); heldType(m, 'a', 'suite', 1000, s); assert.equal(m.size, 0); }
  const m = new Map(); heldType(m, 'a', 'texte', 1000, {}); assert.equal(heldBack(m, () => ({ name: 'S', status: 'idle', alive: true, lock: true }), 2000).length, 0); assert.equal(m.size, 0);
});
