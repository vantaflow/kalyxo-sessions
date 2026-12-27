'use strict';
// Résumé du matin (lib/morning.js) : contenu, absence, réglage.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const morning = require('../lib/morning');
const NOW = Date.now(), H = 3600e3;
const topics = [{ here: true, topics: [{ state: 'approve', title: 'Prêt', n: 43, branch: 'vps/a', url: 'https://x', at: NOW, reasons: [] }, { state: 'fix', title: 'Rouge', branch: 'vps/b', at: NOW, reasons: [{ title: 'test', text: 'cassé' }] }, { state: 'testing', title: 'Tests', at: NOW, reasons: [] }, { state: 'live', title: 'Hier', at: NOW - 30 * H, reasons: [] }, { state: 'live', title: 'Installé', at: NOW - H, reasons: [] }] }];
const note = (id, h, title, more = {}) => ({ id, updated: NOW - h * H, summary: { title, state: 'état', next: 'suite' }, ...more });

test('ce qui attend, bloque, a avancé, est en cours ; une ligne par conversation, rien d’avant l’absence', () => {
  const r = morning.summary({ since: NOW - 8 * H, topics, sessions: [{ id: 'a', name: 'Site', status: 'attention', message: 'Autoriser Bash ?' }, { id: 'b', name: 'Travail', status: 'working' }, { id: 'c', name: 'Repos', status: 'idle' }],
    notes: [note('n1', 3, 'Ancien sujet'), note('n1-p2', 1, 'Sujet récent', { of: 'n1' }), note('n2', 20, 'Avant'), note('n3', 2, 'Oubliée', { forgotten: true })] });
  assert.deepEqual(r.needs.map(x => x.title), ['Site', 'Prêt']); assert.equal(r.needs[0].session, 'a'); assert.deepEqual(r.blocked.map(x => [x.title, x.text]), [['Rouge', 'test : cassé']]);
  assert.deepEqual(r.done.map(x => x.title), ['Installé', 'Sujet récent']); assert.equal(r.done[1].next, 'suite'); assert.deepEqual(r.doing.map(x => x.title), ['Travail', 'Tests']);
});

test('montré après 5 h d’absence seulement ; réglage coupé : rien, sauf à la demande ; session verrouillée ou partagée absente', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-matin-')), settings = {}; let routes;
  const start = () => { routes = []; morning({ DATA, route: (m, re, fn) => routes.push([m, re, fn]), json: (res, code, v) => { res.v = v; }, getSettings: () => settings, salonsOf: id => (id === 'p' ? [1] : []), topics: async () => topics, sessions: new Map(Object.entries({ a: { id: 'a', name: 'A', status: 'attention' }, l: { id: 'l', name: 'L', status: 'attention', lock: {} }, p: { id: 'p', name: 'P', status: 'attention' } })) }); };
  const call = async (m, u) => { const url = new URL('http://x' + u), [, , fn] = routes.find(r => r[0] === m && r[1].test(url.pathname)), res = {}; await fn({ res, url }); return res.v; };
  try {
    start(); assert.equal((await call('GET', '/api/morning')).show, false, 'premier passage'); await call('POST', '/api/morning/seen'); assert.equal((await call('GET', '/api/morning')).show, false, 'vu à l’instant');
    const f = path.join(DATA, 'morning.json'), away = h => { fs.writeFileSync(f, JSON.stringify({ seen: Date.now() - h * H })); start(); };
    away(4); assert.equal((await call('GET', '/api/morning')).show, false); away(8); const r = await call('GET', '/api/morning'); assert.equal(r.show, true); assert.deepEqual(r.needs.map(x => x.title), ['A', 'Prêt']);
    settings.morningSummary = false; assert.equal((await call('GET', '/api/morning')).show, false); assert.equal((await call('GET', '/api/morning?hours=12')).show, true);
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});
