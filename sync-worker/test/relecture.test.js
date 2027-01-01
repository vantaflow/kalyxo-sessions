// Avis des autres IA (src/relecture.js) : ce qui retient une proposition, et ce que le service a le droit de dire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relectureGate, relectureReady, reviews, verdict } from '../src/relecture.js';
const T = 'c'.repeat(64), A = 'a'.repeat(40), B = 'b'.repeat(40), NOTE = [{ fichier: 'x.js', probleme: 'efface tout', scenario: 's' }];
function place() {
  const rows = new Map(), DB = { prepare: q => ({ bind: (...a) => ({ first: async () => (rows.has(a[0]) ? { v: rows.get(a[0]) } : null), run: async () => { assert.match(q, /^INSERT/); rows.set(a[0], a[1]); } }) }) }, env = { DB, RELECTURE_TOKEN: T };
  const go = (b, token = T) => relectureGate(new Request('https://x.test/', { headers: { authorization: `Bearer ${token}` } }), env, b, async () => [{ sha: A, title: 'un' }, { sha: B, title: 'deux' }]);
  return { env, go, state: async s => verdict(await reviews(env), s).state };
}
test('sans réglage : pas en service ; mauvais jeton : rien', async () => {
  assert.equal(relectureReady({}), false); assert.equal(await reviews({}), null); const p = place(); assert.equal((await p.go({ list: true }, 'd'.repeat(64))).status, 401); assert.equal((await p.go({ list: true }, '')).status, 401);
});
test('part avec un « bon » et personne en attente ; un « bloquant » arrête tout, et ne change plus', async () => {
  const p = place(); assert.equal((await p.go({ list: true })).due.length, 4); assert.equal(await p.state(A), 'attente');
  await p.go({ sha: A, who: 'mistral', v: 'bon', notes: [] }); assert.equal(await p.state(A), 'attente', 'Gemini relit encore'); await p.go({ sha: A, who: 'gemini', v: 'bon' }); assert.equal(await p.state(A), 'bon'); assert.equal((await p.go({ list: true })).due.length, 2);
  assert.equal((await p.go({ sha: B, who: 'gemini', v: 'bloquant' })).status, 400, 'sans raison'); await p.go({ sha: B, who: 'gemini', v: 'bloquant', notes: NOTE }); assert.equal(await p.state(B), 'bloquant'); await p.go({ sha: B, who: 'mistral', v: 'bon' }); assert.equal(await p.state(B), 'bloquant');
  assert.equal((await p.go({ sha: B, who: 'gemini', v: 'bon' })).status, 409); assert.deepEqual(verdict(await reviews(p.env), B).avis[1].notes, [{ file: 'x.js', text: 'efface tout', how: 's' }]);
});
test('Gemini en panne : trois essais, puis Mistral suffit ; Mistral en panne : jamais « bon », même si Gemini l’a dit', async () => {
  const p = place(); await p.go({ sha: A, who: 'mistral', v: 'bon' }); for (let i = 0; i < 3; i++) { assert.equal(await p.state(A), 'attente'); await p.go({ sha: A, who: 'gemini' }); } assert.equal(await p.state(A), 'bon');
  await p.go({ sha: B, who: 'gemini', v: 'bon' }); for (let i = 0; i < 3; i++) { assert.equal(await p.state(B), 'attente'); await p.go({ sha: B, who: 'mistral' }); } assert.equal(await p.state(B), 'panne'); assert.equal((await p.go({ list: true })).due.length, 0);
});
test('code inconnu, avis ou relecteur inventé : refusés', async () => {
  const p = place(); assert.equal((await p.go({ sha: 'e'.repeat(40), who: 'gemini', v: 'bon' })).status, 409); for (const b of [{ sha: 'x', who: 'gemini' }, { sha: A, who: 'moi', v: 'bon' }, { sha: A, who: 'gemini', v: 'oui' }, null]) assert.equal((await p.go(b)).status, 400);
});
