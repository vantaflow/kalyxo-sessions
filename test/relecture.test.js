'use strict';
// Relecture par d'autres IA (session-server/relecture.js) : une réponse douteuse n'est jamais un « bon », et un relecteur en panne n'arrête pas l'autre.
const { test } = require('node:test'), assert = require('node:assert/strict'), { trimDiff, readAnswer, review, pass } = require('../session-server/relecture');
const R = { 1: 'a', 2: 'b', 3: 'c', 4: 'd', 5: 'e' }, A = 'a'.repeat(40), B = 'b'.repeat(40), good = JSON.stringify({ regles: R, verdict: 'bon', constats: [], fin: 'c0de' });
test('réponse : seul un avis complet compte', () => {
  assert.deepEqual(readAnswer(good, 'c0de'), { v: 'bon', notes: [] }); assert.equal(readAnswer('Voici :\n```json\n' + good + '\n```\n', 'c0de').v, 'bon');
  const no = { regles: R, verdict: 'bloquant', constats: [{ fichier: 'x.js', probleme: 'efface tout', scenario: 's' }], fin: 'c0de' }; assert.deepEqual(readAnswer(JSON.stringify(no), 'c0de'), { v: 'bloquant', notes: no.constats });
  for (const two of [JSON.stringify(no) + '\n' + good, good + '\n' + JSON.stringify(no)]) assert.equal(readAnswer(two, 'c0de').v, 'bloquant', 'deux avis : le blocage l’emporte'); assert.equal(readAnswer('{"verdict":"bloquant"}' + good, 'c0de'), null);
  const long = readAnswer(JSON.stringify({ ...no, constats: Array.from({ length: 9 }, () => ({ fichier: 'f'.repeat(9e3), probleme: 'p"}{'.repeat(9e3), scenario: 's'.repeat(9e3) })) }), 'c0de'); assert.equal(long.v, 'bloquant'); assert.ok(JSON.stringify(long).length < 9000, 'jamais refusé pour sa taille');
  for (const bad of ['', 'bon', 'Stopped: deadline', '{"verdict":"bon"}', JSON.stringify({ verdict: 'bon', fin: 'c0de', regles: { ...R, 5: ' ' } }), JSON.stringify({ regles: R, verdict: 'ok', fin: 'c0de' }), JSON.stringify({ ...no, constats: [] }), good.slice(0, -1), null]) assert.equal(readAnswer(bad, 'c0de'), null, String(bad)); assert.equal(readAnswer(good, 'autre'), null, 'pas lu jusqu’au bout');
});
test('réponse piégée, pleine d’accolades ou de guillemets : abandonnée vite ; des accolades dans une phrase ne gênent pas', () => {
  const t0 = performance.now(); for (const t of ['{'.repeat(64e3), '{"'.repeat(32e3), '"\\\\'.repeat(20e3), '{"a":'.repeat(12e3)]) assert.equal(readAnswer(t, 'c0de'), null); assert.ok(performance.now() - t0 < 5000);
  assert.equal(readAnswer('il dit "bon" { voici } ' + good, 'c0de').v, 'bon');
});
test('changement : verrous, images et pages fabriquées retirés, leurs noms restent ; rien d’autre n’échappe à la relecture', () => {
  const part = (a, b = a, more = '') => `diff --git a/${a} b/${b}\n${more}+x\n`, shown = (...p) => !/non montrés/.test(trimDiff(part(...p))), out = trimDiff(part('lib/a.js') + part('package-lock.json') + part('docs/guide.html'));
  assert.match(out, /lib\/a\.js b/); assert.doesNotMatch(out, /diff --git a\/docs/); assert.match(out, /non montrés : package-lock\.json, docs\/guide\.html/); for (const n of ['docs/aide/en/index.html', 'public/a b.png']) assert.equal(shown(n), false, n);
  assert.ok(shown('docs/aide/a.html', 'lib/a.js', 'rename from docs/aide/a.html\nrename to lib/a.js\n'), 'déplacé vers du code'); assert.ok(shown('docs/a.png', 'docs/b.png', 'rename from docs/a.png\nrename to docs/b.png\n'));
  for (const n of ['docs/boutique/ext/index.html', 'docs/boutique/x.js', 'docs/outil.js', 'docs/index.html', 'docs/icon.svg', 'lib/package-lock.json', 'docs/aide/x.js', 'x.png.js']) assert.ok(shown(n), n);
});
test('passage : un avis par relecteur et par commit ; panne, délai ou réponse illisible : essai raté, dit au serveur, et on continue', async () => {
  const sent = [], ask = async b => { if (b.list) return { due: [{ sha: A, who: 'mistral' }, { sha: A, who: 'gemini' }, { sha: B, who: 'mistral' }, { sha: 'court', who: 'mistral' }, { sha: A, who: 'autre' }] }; sent.push(b); return { ok: true }; };
  let asked = 0; const diff = async sha => { asked++; return sha === A ? 'diff --git a/x.js b/x.js\n+1\n' : 'x'.repeat(700e3); };
  const n = await pass({ ask, diff, log() { /* muet */ }, ai: { mistral: async t => { assert.match(t, /Règles du propriétaire[\s\S]*===== CHANGEMENT (\w{16}) =====[\s\S]*x\.js[\s\S]*===== FIN DU CHANGEMENT \1 =====/); return good.replace('c0de', /Code de fin : (\w+)\n$/.exec(t)[1]); }, gemini: async () => { throw new Error('quota'); } } });
  assert.equal(n, 1); assert.deepEqual(sent, [{ sha: A, who: 'mistral', v: 'bon', notes: [] }, { sha: A, who: 'gemini' }, { sha: B, who: 'mistral' }]); assert.equal(asked, 2, 'un seul téléchargement par commit');
});
test('texte qui n’est pas un changement de code : jamais envoyé, jamais « bon », même vide', async () => {
  const never = async () => assert.fail('envoyé'); await assert.rejects(review(never, '<html>GitHub est en panne</html>'), /pas un changement/); await assert.rejects(review(never, ' \n'), /pas un changement/, 'réponse vide de GitHub');
});
