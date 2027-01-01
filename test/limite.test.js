'use strict';
// Limite de Claude atteinte (lib/queue.js) et plafond de quota (lib/quotastop.js) : la reprise part au bon moment, une fois, et jamais par-dessus un texte
const { test } = require('node:test'), assert = require('node:assert/strict'), os = require('node:os');
Object.assign(process.env, { CSM_QUOTA_MARGIN: '1', CSM_DRAFT_RETRY_MS: '60', CSM_QUOTASTOP_RETRY: '80', CSM_LIFT_MS: '120' });
const wait = ms => new Promise(r => { setTimeout(r, ms); }), LIMIT = "You've hit your limit · resets 3pm\n", HOUR = 3600e3;
function fake(mods = ['queue']) {
  const ev = {}, said = {}, ctx = { DATA: os.tmpdir(), IS_WIN: false, sessions: new Map(), route() { }, json() { }, readBody: async () => ({}), publicView: s => s, persist() { }, broadcast() { }, on: (e, f) => { (ev[e] ||= []).push(f); }, getSettings: () => ({}), collabOf: () => false };
  const emit = (e, ...a) => { for (const f of ev[e] || []) f(...a); }, make = (id, x = {}) => { const s = { id, name: id, status: 'idle', pty: { write: t => { said[id] = (said[id] || '') + t; } }, ...x }; ctx.sessions.set(id, s); return s; };
  for (const m of mods) require('../lib/' + m)(ctx);
  return { ctx, emit, make, said, cut: s => { emit('working', s); emit('data', s, LIMIT); emit('idle', s); } };
}
const count = (t, w) => (t || '').split(w).length - 1;

test('la session est repartie avant l’heure annoncée : plus de « continue » non demandé, et les files des autres partent', async () => {
  const x = fake(), a = x.make('a'), b = x.make('b'); x.cut(a); assert.ok(a.limitHit); b.queue = [{ id: '1', text: 'message de b' }]; x.emit('idle', b); assert.ok(b.quotaWait, 'b attend la fin de la limite');
  x.emit('working', a); x.emit('idle', a); // l'utilisateur a continué à la main (usage supplémentaire, autre modèle) : Claude a répondu
  await wait(900); assert.equal(a.limitHit, undefined); assert.equal(a.quotaWait, undefined); assert.match(x.said.b || '', /message de b/); assert.doesNotMatch(x.said.a || '', /continue/);
});
test('limite d’un seul modèle : cette session attend, les autres continuent ; un autre modèle choisi la relance', async () => {
  const x = fake(), a = x.make('a'), b = x.make('b'); x.emit('working', a); x.emit('data', a, "You've hit your Opus limit · resets 3pm\n"); x.emit('idle', a); assert.ok(a.limitHit && a.quotaWait && a.modelWait); assert.equal(x.ctx.quota.blockedUntil, 0);
  b.queue = [{ id: '1', text: 'message de b' }]; x.emit('idle', b); await wait(900); assert.match(x.said.b || '', /message de b/); assert.equal(b.quotaWait, undefined); assert.ok(a.quotaWait, 'toujours en attente'); assert.equal(x.said.a, undefined);
  x.emit('working', a); x.emit('idle', a); await wait(300); assert.equal(a.modelWait, undefined); assert.equal(a.limitHit, undefined);
});
test('limite d’un modèle, puis limite générale : la générale décide ; arrêt reçu avant la ligne de limite : pas de « continue » en trop', async () => {
  const x = fake(), a = x.make('a'); a.modelWait = Date.now() + 72 * HOUR; x.cut(a); assert.equal(a.modelWait, undefined); x.ctx.quota.blockedUntil = 0; x.emit('quota', a, { pct: 1, resetAt: Date.now() + 5 * HOUR }); await wait(900); assert.equal(count(x.said.a, 'continue'), 1);
  const b = x.make('b'); b.retryAt = Date.now() + 50; x.emit('data', b, "You've hit your Opus limit · resets 3pm\n"); x.emit('idle', b); assert.equal(b.retryAt, undefined); await wait(200); assert.equal(x.said.b, undefined);
});
test('réglage « file en pause » décoché, limite d’un modèle : pas de « continue » en boucle', async () => {
  const x = fake(), a = x.make('a'); x.ctx.getSettings = () => ({ queueQuotaPause: false }); x.emit('working', a); x.emit('data', a, "You've hit your Opus limit · resets 3pm\n"); x.emit('idle', a); await wait(900); assert.equal(x.said.a, undefined); assert.ok(a.limitHit);
});
test('la limite est passée : la session qui l’a montré envoie aussi sa propre file', async () => {
  const x = fake(), a = x.make('a'); x.cut(a); x.emit('working', a); x.emit('idle', a); a.queue = [{ id: '1', text: 'message de a' }]; await wait(1000); assert.match(x.said.a || '', /message de a/);
});
test('réinitialisation à plus de 24 jours : pas de boucle de minuteries', async () => {
  const x = fake(), a = x.make('a'), real = globalThis.setTimeout; let n = 0; x.ctx.quota.blockedUntil = Date.now() + 40 * 24 * HOUR; a.queue = [{ id: '1', text: 'x' }];
  globalThis.setTimeout = (f, ms, ...r) => { if (ms > 1e6) { n++; assert.ok(ms < 2 ** 31); } return real(f, ms, ...r); }; try { x.emit('idle', a); await wait(100); } finally { globalThis.setTimeout = real; } assert.equal(n, 1);
});
test('toujours limitée : la marque reste ; message de limite reçu après la fin du tour : compté aussi', async () => {
  const x = fake(), a = x.make('a'); x.cut(a); x.cut(a); assert.ok(a.limitHit && a.quotaWait, 'seconde coupure');
  x.emit('working', a); x.emit('idle', a); await wait(40); x.emit('data', a, LIMIT); await wait(300); assert.ok(a.limitHit && a.quotaWait, 'ligne arrivée en retard'); assert.equal(x.said.a, undefined);
});
test('fin de la limite pendant que l’utilisateur tape : « continue » attend que l’invite soit vide', async () => {
  const x = fake(), a = x.make('a'); x.cut(a); Object.assign(a, { draftLen: 5, inputAt: Date.now() }); x.ctx.quota.blockedUntil = 0; x.emit('quota', a, { pct: 1, resetAt: Date.now() + 5 * HOUR });
  await wait(300); assert.equal(x.said.a, undefined); assert.ok(a.limitHit, 'gardée');
  a.draftLen = 0; await wait(900); assert.equal(count(x.said.a, 'continue'), 1, 'une fois');
});
test('plusieurs sessions avec un texte commencé, même ancien : une seule minuterie, peu d’écritures, et « continue » une fois chacune', async () => {
  const x = fake(), all = ['a', 'b', 'c'].map(id => x.make(id)); let saved = 0, timers = 0; x.ctx.persist = () => { saved++; }; for (const s of all) { x.cut(s); Object.assign(s, { draftLen: 4, inputAt: Date.now() - 2 * HOUR }); }
  const real = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...a) => { if (ms === 60) timers++; return real(f, ms, ...a); };
  try { x.ctx.quota.blockedUntil = 0; saved = 0; x.emit('quota', all[0], { pct: 1, resetAt: Date.now() + 5 * HOUR }); await wait(900); } finally { globalThis.setTimeout = real; }
  assert.ok(timers <= 16, `${timers} minuteries en 900 ms`); assert.ok(saved <= 3, `${saved} écritures`); assert.deepEqual(x.said, {}, 'texte vieux de deux heures : toujours pas envoyé');
  for (const s of all) s.draftLen = 0; await wait(900); for (const s of all) assert.equal(count(x.said[s.id], 'continue'), 1, s.id);
});
test('message parti juste avant la coupure : il ne compte pas, « continue » part quand même', async () => {
  const x = fake(), s = x.make('a'); s.promptAt = Date.now(); await wait(20); x.cut(s); assert.ok(s.limitHit); x.ctx.quota.blockedUntil = 0; x.emit('quota', s, { pct: 1, resetAt: Date.now() + 5 * HOUR }); await wait(900);
  assert.equal(count(x.said.a, 'continue'), 1);
});
test('redémarrage avec un message en file : il part seul, sans « continue » en plus', async () => {
  const x = fake(), s = x.make('a', { pty: null, status: 'exited', wantRun: true, limitHit: true, queue: [{ id: '1', text: 'la suite' }] }); await wait(1100);
  Object.assign(s, { status: 'idle', pty: { write: t => { x.said.a = (x.said.a || '') + t; } } }); x.emit('start', s, {}); await wait(4300); assert.equal(count(x.said.a, 'la suite'), 1); assert.equal(count(x.said.a, 'continue'), 0); assert.equal(s.limitHit, undefined);
});
test('limite passée pendant que Kalyxo était fermé : « continue » une fois la session relancée, pour chacune', async () => {
  const x = fake(), past = Date.now() - HOUR, s = ['a', 'b'].map(id => x.make(id, { pty: null, status: 'exited', wantRun: true, limitHit: true, quotaWait: past }));
  const paused = x.make('p', { pty: null, status: 'exited', wantRun: false, paused: true, limitHit: true, quotaWait: past });
  await wait(1300); for (const y of s) assert.ok(y.limitHit, `${y.id} : pas oubliée avant sa relance`);
  for (const y of s) { Object.assign(y, { status: 'idle', pty: { write: t => { x.said[y.id] = (x.said[y.id] || '') + t; } } }); x.emit('start', y, {}); }
  await wait(4200); for (const y of s) assert.equal(count(x.said[y.id], 'continue'), 1, y.id); assert.equal(x.said.p, undefined); assert.equal(paused.limitHit, undefined, 'en pause : pas reprise, marque retirée');
});
test('plafond de quota : lancement différé (Claude Code en mise à jour) → la reprise garde son message ; vrai échec → elle reste en pause et réessaie', async () => {
  const x = fake(['queue', 'quotastop']), stop = { five: 80, resume: true, stage: 'done', hit: 'five', hitPct: 90, resetAt: Date.now() - 1000 }, go = s => x.emit('quota', s, { pct: 1, resetAt: Date.now() + 5 * HOUR });
  const late = x.make('tard', { pty: null, status: 'exited', paused: true, quotaStop: { ...stop, window: { which: 'five', resetAt: 1 } } }); let tries = 0;
  x.ctx.restartSession = async s => { tries++; s.status = 'starting'; }; go(late); await wait(300); assert.match(late.initialPrompt || '', /quota Claude est réinitialisé/); assert.equal(late.paused, false); assert.equal(tries, 1, 'pas relancée en double');
  Object.assign(late, { status: 'idle', pty: { write: t => { x.said.tard = (x.said.tard || '') + t; } } }); x.emit('start', late, {}); await wait(2200); assert.match(x.said.tard || '', /quota Claude est réinitialisé/);
  const no = x.make('rate', { pty: null, status: 'exited', paused: true, quotaStop: { ...stop, window: { which: 'five', resetAt: 1 } } }); let n = 0; x.ctx.restartSession = async () => { n++; }; go(no); await wait(300); assert.equal(no.paused, true); assert.equal(no.initialPrompt, undefined); assert.ok(n >= 2, 'réessayée'); x.emit('removed', no);
});
