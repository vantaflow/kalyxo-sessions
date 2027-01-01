'use strict';
// Anciennes copies de conversations (lib/oldcopies.js) : seulement les nôtres, après 30 jours, jamais la dernière trace d'un message, jamais un dossier protégé.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { sweep } = require('../lib/oldcopies');
const talk = (...ids) => ids.map(uuid => JSON.stringify({ type: 'user', uuid })).join('\n') + '\n', now = Date.now(), at = d => now - d * 86400e3;
function place(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-anciens-')), dir = path.join(root, '-projet'); fs.mkdirSync(dir); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, dir, put: (n, v) => fs.writeFileSync(path.join(dir, n), v), names: () => fs.readdirSync(dir).sort() };
}
test('effacées après 30 jours ; gardées : récentes, sans leur conversation, autres fichiers, liens', async t => {
  const { root, dir, put, names } = place(t); put('aa-1.jsonl', '{"type":"mode"}\n' + talk('m1', 'm2', 'm3')); put('vide.jsonl', '');
  const gone = `aa-1.jsonl.${at(31)}.ancien`, kept = [`aa-1.jsonl.${at(29)}.ancien`, `seule.jsonl.${at(90)}.ancien`, `vide.jsonl.${at(90)}.ancien`, 'aa-1.jsonl.ancien', `notes.${at(90)}.ancien`, `aa-1.jsonl.${at(90)}.ancien.txt`]; for (const n of [gone, ...kept]) put(n, talk('m1', 'm2'));
  const link = `aa-1.jsonl.${at(95)}.ancien`; let linked = true; try { fs.symlinkSync(path.join(dir, 'aa-1.jsonl'), path.join(dir, link)); } catch { linked = false; } // Windows : liens souvent refusés
  assert.equal(await sweep(root, now), 1); assert.deepEqual(names(), ['aa-1.jsonl', 'vide.jsonl', ...kept, ...(linked ? [link] : [])].sort()); assert.equal(await sweep(root, now), 0); assert.equal(await sweep(path.join(root, 'absent')), 0);
});
test('gardée si un seul de ses messages n’est plus dans la conversation, ou si elle est illisible', async t => {
  const { root, put, names } = place(t); put('aa-1.jsonl', talk('m1', 'm2')); put(`aa-1.jsonl.${at(40)}.ancien`, talk('m1', 'ailleurs')); put(`aa-1.jsonl.${at(41)}.ancien`, talk('m1') + '{coupée'); put(`aa-1.jsonl.${at(42)}.ancien`, '{"type":"mode"}\n');
  const before = names(); assert.equal(await sweep(root, now), 0); assert.deepEqual(names(), before);
});
test('gardée si une ligne sans uuid (message mis en file) n’est que dans la copie, ou si un texte a changé', async t => {
  const { root, put, names } = place(t), line = o => JSON.stringify(o) + '\n', mode = line({ type: 'mode', mode: 'plan' }), m1 = line({ type: 'user', uuid: 'm1', message: { content: 'bonjour' } }); put('aa-1.jsonl', m1);
  put(`aa-1.jsonl.${at(40)}.ancien`, m1 + line({ type: 'queue-operation', operation: 'enqueue', content: 'jamais pris' })); put(`aa-1.jsonl.${at(41)}.ancien`, line({ type: 'user', uuid: 'm1', message: { content: 'autre texte' } })); put(`aa-1.jsonl.${at(42)}.ancien`, m1 + line({ type: 'user', message: { content: 'sans numéro' } }));
  const before = names(); assert.equal(await sweep(root, now), 0); assert.deepEqual(names(), before); put(`aa-1.jsonl.${at(43)}.ancien`, mode + m1); assert.equal(await sweep(root, now), 1, 'ligne technique ignorée');
});
test('dossier protégé par « .garder » : rien n’y est effacé', async t => {
  const { root, dir, put, names } = place(t); put('aa-1.jsonl', talk('m1')); put(`aa-1.jsonl.${at(400)}.ancien`, talk('m1')); put('.garder', '');
  const before = names(); assert.equal(await sweep(root, now), 0); assert.deepEqual(names(), before); fs.rmSync(path.join(dir, '.garder')); assert.equal(await sweep(root, now), 1);
});
test('sur un ordinateur, rien n’est programmé ; sur le Kalyxo en ligne, oui', t => {
  const was = process.env.CSM_SERVER, load = require('../lib/oldcopies'); t.after(() => { if (was === undefined) delete process.env.CSM_SERVER; else process.env.CSM_SERVER = was; });
  const later = t.mock.method(globalThis, 'setTimeout', () => ({ unref() { /* rien */ } })), often = t.mock.method(globalThis, 'setInterval', () => ({ unref() { /* rien */ } }));
  delete process.env.CSM_SERVER; load({}); assert.equal(later.mock.callCount() + often.mock.callCount(), 0); process.env.CSM_SERVER = '1'; load({}); assert.equal(later.mock.callCount() + often.mock.callCount(), 2);
});
