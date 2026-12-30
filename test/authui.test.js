'use strict';
// Fenêtre de connexion à Claude (public/auth.js), jouée sans navigateur : ce qui se passe quand les réponses arrivent tôt, tard ou jamais
const { test } = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
function screen(api) {
  const all = new Map(), heard = {}, toasts = [];
  const $ = sel => { if (!all.has(sel)) all.set(sel, { hidden: true, textContent: '', open: false, classList: { toggle() { }, add() { }, remove() { } }, addEventListener() { }, showModal() { this.open = true; }, close() { this.open = false; } }); return all.get(sel); };
  const window = { addEventListener: (ev, fn) => { (heard[ev] ||= []).push(fn); }, csmFeatures: {} };
  const box = { window, $, api, t: s => s, toast: m => toasts.push(m), SETTINGS: {}, localStorage: { getItem: () => null, setItem() { } }, document: { querySelector: $ }, Notification: undefined, setInterval: () => 0, clearInterval() { }, setTimeout, Date, console };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'auth.js'), 'utf8'), box);
  return { $, toasts, renew: () => window.csmFeatures.renewLogin(), live: (status, done) => heard['csm:auth'].forEach(fn => fn({ detail: { status, done } })) };
}
const ON = { enabled: true, renewing: true, url: 'https://claude.com/x', prompt: true }, START = { enabled: true, renewing: true, url: '', prompt: false };

test('connexion lancée avant que son état soit connu (démarrage lent) : elle part quand même', async () => {
  const asked = [], s = screen(async (m, p) => { asked.push(`${m} ${p}`); return ON; });
  await s.renew(); assert.deepEqual(asked, ['POST /api/auth/renew']); assert.equal(s.$('#dlgAuth').open, true); assert.equal(s.$('#authCodeRow').hidden, false); assert.equal(s.$('#authLink').hidden, false); assert.deepEqual(s.toasts, []);
});
test('connexion : le lien reçu en direct n’est pas effacé par une réponse en retard', async () => {
  let answer; const s = screen(() => new Promise(r => { answer = r; })), going = s.renew(); await sleep(5);
  s.live(ON); assert.equal(s.$('#authCodeRow').hidden, false); answer(START); await going; assert.equal(s.$('#authCodeRow').hidden, false); assert.equal(s.$('#authLink').hidden, false);
});
test('connexion refusée par le serveur, état inconnu : c’est dit, sans planter', async () => {
  const s = screen(async () => { throw new Error('serveur muet'); }); await s.renew(); assert.deepEqual(s.toasts, ['serveur muet']); assert.equal(s.$('#dlgAuth').open, true);
});
