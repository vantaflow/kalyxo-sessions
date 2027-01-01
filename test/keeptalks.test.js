'use strict';
// Conversations gardées sans limite sur un ordinateur (lib/keeptalks.js) : le réglage de Claude est posé s'il manque, et rien d'autre ne change.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { keepTalks } = require('../lib/keeptalks');
function place(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-garder-')), file = path.join(dir, 'settings.json'); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (text !== undefined) fs.writeFileSync(file, text, { mode: 0o600 });
  return { dir, file, text: () => fs.readFileSync(file, 'utf8') };
}
test('absent : posé, le reste est gardé ; une seule fois', t => {
  const p = place(t, '{"model":"opus","permissions":{"allow":["Read"]}}'); assert.equal(keepTalks(p.dir), true);
  assert.deepEqual(JSON.parse(p.text()), { model: 'opus', permissions: { allow: ['Read'] }, cleanupPeriodDays: 99999 }); if (process.platform !== 'win32') assert.equal(fs.statSync(p.file).mode & 0o777, 0o600);
  assert.equal(keepTalks(p.dir), false); assert.deepEqual(fs.readdirSync(p.dir), ['settings.json']);
});
test('fichier absent, vide ou marqué par Windows : créé ou complété ; dossier de Claude absent : rien', t => {
  for (const text of [undefined, '', '\uFEFF{}']) { const p = place(t, text); assert.equal(keepTalks(p.dir), true); assert.deepEqual(JSON.parse(p.text()), { cleanupPeriodDays: 99999 }); }
  assert.equal(keepTalks(path.join(place(t).dir, 'absent')), false);
});
test('valeur choisie par la personne, même courte : jamais changée', t => {
  for (const v of [7, 30, 365, 0]) { const text = JSON.stringify({ cleanupPeriodDays: v }), p = place(t, text); assert.equal(keepTalks(p.dir), false); assert.equal(p.text(), text); }
});
test('fichier abîmé ou d’une autre forme : laissé tel quel', t => {
  const bad = place(t, '{"model": '); assert.throws(() => keepTalks(bad.dir), SyntaxError); assert.equal(bad.text(), '{"model": ');
  const list = place(t, '[1]'); assert.equal(keepTalks(list.dir), false); assert.equal(list.text(), '[1]');
});
test('lien vers un autre fichier : le lien reste, sa cible est complétée', { skip: process.platform === 'win32' }, t => {
  const p = place(t), real = path.join(p.dir, 'ailleurs.json'); fs.writeFileSync(real, '{"a":1}'); fs.symlinkSync(real, p.file);
  assert.equal(keepTalks(p.dir), true); assert.ok(fs.lstatSync(p.file).isSymbolicLink()); assert.deepEqual(JSON.parse(fs.readFileSync(real, 'utf8')), { a: 1, cleanupPeriodDays: 99999 });
});
