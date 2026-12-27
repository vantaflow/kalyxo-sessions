'use strict';
// Budget par projet (lib/budget.js) : parts, estimation, alertes une seule fois par palier et par semaine. Aucun arrêt, aucun paiement.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const budget = require('../lib/budget');
const P = (...a) => path.resolve('/projets', ...a);

test('part de chaque projet : sous-dossiers réunis, estimation de la limite de 7 jours, projet sans usage gardé s’il a un budget', () => {
  const project = c => budget.projectOf(c, new Map(), f => f === P('site', '.git')); assert.equal(project(P('site', 'src', 'a')), P('site')); assert.equal(project(P('notes')), P('notes')); assert.equal(project(''), '');
  const r = budget.shares([{ cwd: P('site'), cost: 6, week: 30 }, { cwd: P('site', 'src'), cost: 0, week: 30 }, { cwd: P('notes'), cost: 2, week: 40 }, { cwd: undefined, cost: 99, week: 99 }], { pct: 50 }, { [P('site')]: 25, [P('vide')]: 10 }, project);
  assert.deepEqual(r.map(x => [x.name, Math.round(x.share), Math.round(x.week), x.limit, x.used === null ? null : Math.round(x.used)]), [['site', 75, 30, 25, 120], ['notes', 25, 20, 0, null], ['vide', 0, 0, 10, 0]]);
  assert.equal(budget.shares([{ cwd: P('x'), cost: 0, week: 0 }], null)[0].week, null, 'quota inconnu : pas d’estimation');
});

test('alerte à 80 % puis à 100 %, une fois par semaine ; budget refusé si invalide ; gardé au redémarrage', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-budget-')), dir = P('site'), said = []; let route, week = 0;
  const ctx = { DATA, quota: { seven: { pct: 50, resetAt: 1e13 } }, on() { }, broadcast: m => said.push(m.step), route: (m, re, fn) => { route = fn; }, readBody: async r => r.body, json: (res, code) => { res.code = code; } };
  const make = () => budget(ctx, () => [{ cwd: dir, cost: week, week }, { cwd: P('autre'), cost: 100 - week, week: 100 - week }]), set = async body => { const res = {}; await route({ req: { body }, res }); return res.code; };
  try {
    let b = make(); assert.equal(await set({ dir, pct: 20 }), 200); for (const bad of [{ dir: 'relatif', pct: 20 }, { dir, pct: 101 }, { dir, pct: 1.5 }, { dir, pct: -1 }, {}]) assert.equal(await set(bad), 400);
    week = 20; b.check(); assert.deepEqual(said, []); week = 33; b.check(); b.check(); assert.deepEqual(said, [80]); b = make(); b.check(); assert.deepEqual(said, [80], 'redémarrage : pas répétée');
    week = 50; b.check(); week = 34; b.check(); assert.deepEqual(said, [80, 100]); ctx.quota.seven.resetAt = 2e13; b.check(); assert.deepEqual(said, [80, 100, 80], 'nouvelle semaine');
    assert.equal(await set({ dir, pct: 0 }), 200); week = 90; b.check(); assert.equal(said.length, 3, 'sans budget : rien');
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});
