'use strict';
// Relecture par d'autres IA (session-server/relecture.js) : une réponse douteuse n'est jamais un « bon », et un relecteur en panne n'arrête pas l'autre.
const { test } = require('node:test'), assert = require('node:assert/strict'), { trimDiff, readAnswer, review, pass } = require('../session-server/relecture');
const R = { 1: 'a', 2: 'b', 3: 'c', 4: 'd', 5: 'e' }, A = 'a'.repeat(40), B = 'b'.repeat(40), good = JSON.stringify({ regles: R, verdict: 'bon', constats: [], fin: 'c0de' });
test('réponse : seul un avis complet compte', () => {
  assert.deepEqual(readAnswer(good, 'c0de'), { v: 'bon', notes: [] }); assert.equal(readAnswer('Voici :\n```json\n' + good + '\n```\n', 'c0de').v, 'bon');
  const no = { regles: R, verdict: 'bloquant', constats: [{ fichier: 'x.js', probleme: 'efface tout', scenario: 's' }], fin: 'c0de' }; assert.deepEqual(readAnswer(JSON.stringify(no), 'c0de'), { v: 'bloquant', notes: no.constats });
  for (const bad of ['', 'bon', 'Stopped: deadline', '{"verdict":"bon"}', JSON.stringify({ verdict: 'bon', fin: 'c0de', regles: { ...R, 5: ' ' } }), JSON.stringify({ regles: R, verdict: 'ok', fin: 'c0de' }), JSON.stringify({ ...no, constats: [] }), good.slice(0, -1), null]) assert.equal(readAnswer(bad, 'c0de'), null, String(bad)); assert.equal(readAnswer(good, 'autre'), null, 'pas lu jusqu’au bout');
});
test('changement : verrous, images et pages écrites retirés, leurs noms restent', () => {
  const part = n => `diff --git a/${n} b/${n}\n+x\n`, out = trimDiff(part('lib/a.js') + part('package-lock.json') + part('docs/index.html')); assert.match(out, /lib\/a\.js b/); assert.doesNotMatch(out, /diff --git a\/docs/); assert.match(out, /non montrés : package-lock\.json, docs\/index\.html/);
});
test('passage : un avis par relecteur et par commit ; panne, délai ou réponse illisible : essai raté, dit au serveur, et on continue', async () => {
  const sent = [], ask = async b => { if (b.list) return { due: [{ sha: A, who: 'mistral' }, { sha: A, who: 'gemini' }, { sha: B, who: 'mistral' }, { sha: 'court', who: 'mistral' }, { sha: A, who: 'autre' }] }; sent.push(b); return { ok: true }; };
  let asked = 0; const diff = async sha => { asked++; return sha === A ? 'diff --git a/x.js b/x.js\n+1\n' : 'x'.repeat(700e3); };
  const n = await pass({ ask, diff, log() { /* muet */ }, ai: { mistral: async t => { assert.match(t, /Règles du propriétaire[\s\S]*===== CHANGEMENT =====[\s\S]*x\.js/); return good.replace('c0de', /Code de fin : (\w+)\n$/.exec(t)[1]); }, gemini: async () => { throw new Error('quota'); } } });
  assert.equal(n, 1); assert.deepEqual(sent, [{ sha: A, who: 'mistral', v: 'bon', notes: [] }, { sha: A, who: 'gemini' }, { sha: B, who: 'mistral' }]); assert.equal(asked, 2, 'un seul téléchargement par commit');
});
test('texte qui n’est pas un changement de code : jamais envoyé, jamais « bon » ; rien à relire : « bon » sans déranger personne', async () => {
  const never = async () => assert.fail('envoyé'); await assert.rejects(review(never, '<html>GitHub est en panne</html>'), /pas un changement/); assert.deepEqual(await review(never, ' \n'), { v: 'bon', notes: [] });
});
