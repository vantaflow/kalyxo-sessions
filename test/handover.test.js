'use strict';
// Reprise de l'autre machine au démarrage (lib/handover.js) : choix de la machine, des sessions, et prudence dans le doute.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { openList, lastMachine, toResume, isOff, liveUids } = require('../lib/handover');

test('sessions annoncées : celles qui tournent, la dernière lancée d’abord ; ni veille, ni pause', () => {
  const now = 1e9, pty = {};
  const list = [
    { syncId: 'a', pty, spawnAt: 1 }, { syncId: 'b', pty, spawnAt: 5 }, { syncId: 'veille', sleeping: true, wantRun: false },
    { syncId: 'pause', paused: true, wantRun: false }, { syncId: 'arretee', wantRun: false }, { pty }, // pas encore synchronisée
    { syncId: 'extinction', wantRun: false, lostAt: now - 60e3 }, { syncId: 'exit-ancien', wantRun: false, lostAt: now - 10 * 60e3 },
  ];
  assert.deepEqual(openList(list, now), ['b', 'a', 'extinction']);
});

test('dernière machine en ligne : la fiche la plus récente, seulement si elle suit le dernier arrêt d’ici', () => {
  const pc = { name: 'PC', at: 200 }, vieux = { name: 'VIEUX', at: 50 };
  assert.equal(lastMachine([vieux, pc], 100).name, 'PC');
  assert.equal(lastMachine([vieux, pc], 300), null, 'cette machine est la dernière utilisée');
  assert.equal(lastMachine([], 0), null);
});

test('sessions à rouvrir : ordre de l’autre machine, jamais verrouillée, en pause ou déjà ouverte ; ancienne version par « ouverte sur »', () => {
  const s = [{ syncId: 'a' }, { syncId: 'b', sleeping: true }, { syncId: 'c', lock: {} }, { syncId: 'd', paused: true }, { syncId: 'e', pty: {} }, { syncId: 'f', liveOn: 'PC' }];
  assert.deepEqual(toResume(s, { name: 'PC', open: ['b', 'c', 'd', 'e', 'a', 'inconnue'] }).map(x => x.syncId), ['b', 'a']);
  assert.deepEqual(toResume(s, { name: 'PC' }).map(x => x.syncId), ['f']);
  assert.deepEqual(toResume(s, { name: 'PC', open: [] }), []);
});

test('états d’une autre machine : seules les sessions qui y tournent comptent', () => {
  assert.deepEqual(liveUids([{ uid: 'a', state: 'prête' }, { uid: 'b', state: 'en veille' }, { uid: 'c', state: 'arrêtée' }, { uid: 'd', state: 'en pause' }, { uid: 'e', state: 'travaille' }, { state: 'prête' }]), ['a', 'e']);
  assert.deepEqual(liveUids({ error: 'x' }), []);
});

test('machine éteinte ? jamais si elle répond ; dans le doute, non', async () => {
  const o = { gap: 1, longGap: 1, now: () => 10e6 }, at = 10e6 - 1000, ABSENT = 'machine hors ligne ou pilotage non autorisé';
  let n = 0;
  const seq = (...r) => { n = 0; return async () => { const x = r[Math.min(n++, r.length - 1)]; if (x) throw new Error(x); return {}; }; };
  assert.equal(await isOff({ peers: true, off: true, at }, seq(null), o), false, 'elle répond');
  assert.equal(await isOff({ peers: true, off: true, at }, seq(ABSENT, null), o), false, 'elle redémarrait seulement');
  assert.equal(await isOff({ peers: true, off: true, at }, seq(ABSENT), o), true); assert.equal(n, 2);
  assert.equal(await isOff({ peers: true, at }, seq(ABSENT), o), true); assert.equal(n, 3, 'arrêt non annoncé : trois absences');
  assert.equal(await isOff({ peers: true, at }, seq(ABSENT, ABSENT, null), o), false, 'elle se reconnectait');
  assert.equal(await isOff({ peers: true, at }, seq('la machine ne répond pas'), o), false, 'muette : on ne sait pas');
  assert.equal(await isOff({ peers: true, off: true, at }, seq(ABSENT), { ...o, relayOk: () => false }), false, 'pas de relais : on ne sait pas');
  assert.equal(await isOff({ at }, seq('jamais appelé'), o), false, 'pas joignable par réglage, vue à l’instant');
  assert.equal(await isOff({ at, off: true }, seq('x'), o), true, 'arrêt annoncé');
  assert.equal(await isOff({ at: 0 }, seq('x'), o), true, 'plus de nouvelles depuis 2 h');
});

test('ouverte ailleurs en ce moment : demandé à chaque fois ; machine éteinte = non ; sans réponse = ce que dit sa fiche', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-ailleurs-')); let mode = 'ouverte', asked = 0;
  const ctx = { sessions: new Map(), persist: () => { }, DATA, on: () => { }, route: () => { }, json: () => { }, syncEnabled: () => true, peerMachines: () => [{ dev: 'd', name: 'mac', seen: Date.now() }],
    peerCall: async () => { asked++; if (mode === 'ouverte') return { data: [{ uid: 'u1', state: 'prête' }] }; throw new Error(mode === 'éteinte' ? 'machine hors ligne ou pilotage non autorisé' : 'la machine ne répond pas'); } };
  try {
    require('../lib/handover')(ctx); const s = { syncId: 'u1', liveOn: 'mac' }, now = () => ctx.openElsewhereNow(s);
    assert.equal(await now(), 'mac'); mode = 'éteinte'; assert.equal(await now(), '', 'éteinte depuis : la réponse d’avant ne compte plus');
    mode = 'muette'; assert.equal(await now(), 'mac', 'dans le doute, jamais deux'); delete s.liveOn; assert.equal(await now(), ''); assert.equal(asked, 4);
    ctx.peerMachines = () => []; ctx.machineFresh = n => n === 'mac'; assert.equal(await now(), ''); s.liveOn = 'mac'; assert.equal(await now(), 'mac', 'jamais interrogée, vue récemment'); ctx.machineFresh = () => false; assert.equal(await now(), '');
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});
