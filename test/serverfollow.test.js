'use strict';
// Sessions envoyées en ligne, vues de tous les ordinateurs (lib/serverfollow.js) ; de bout en bout : test/serverlink.test.js
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { cleanWorks, wroteSince, followAll } = require('../lib/serverfollow');

test('liste du serveur : formes vérifiées, le reste ignoré', () => {
  const r = cleanWorks({ ended: ['fini', '../x', 3], works: [{ id: 'a1', origin: 'o', at: 5, same: true, repos: [{ name: 'site', head: 'a'.repeat(40) }, { name: '../dehors' }] }, { id: '../b', origin: 'o' }, { id: 'c1' }, null] });
  assert.deepEqual([...r.ended], ['fini']); assert.equal(r.works.length, 1); assert.deepEqual(r.works[0].repos, [{ name: 'site', plain: false, head: 'a'.repeat(40), base: '' }]);
  assert.deepEqual(cleanWorks(null).works, []);
});
test('écrit ici depuis l’envoi : seulement de vrais messages, après la date', t => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'suivi-')), 'c.jsonl'), at = Date.parse('2026-01-02T00:00:00Z'); t.after(() => fs.rmSync(path.dirname(f), { recursive: true, force: true }));
  const l = (type, d) => JSON.stringify({ type, timestamp: d, message: {} }) + '\n';
  fs.writeFileSync(f, l('user', '2026-01-01T00:00:00Z') + l('mode', '2026-01-03T00:00:00Z')); assert.equal(wroteSince(f, at), false);
  fs.appendFileSync(f, l('assistant', '2026-01-03T00:00:00Z')); assert.equal(wroteSince(f, at), true);
});
test('déjà revenue puis repartie : le serveur compare les deux copies, pas les dates', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suivi-')), f = path.join(dir, 'c.jsonl'); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); fs.writeFileSync(f, JSON.stringify({ type: 'user', timestamp: '2026-05-01T00:00:00Z', message: {} }) + '\n');
  const run = async (reply, more = {}) => {
    const s = { id: 's', syncId: 'o', name: 'S', cwd: '/x', pty: null, status: 'exited', claudeSessionId: 'conv' }, said = [], asked = [];
    const { pass } = followAll({ ...more, sessions: new Map([['s', s]]), broadcast: m => said.push(m.what) }, { call: async (m, p) => { if (/works$/.test(p)) return { works: [{ id: 'w', origin: 'o', at: 1, same: true, repos: [] }], ended: [] }; asked.push(p); return reply(); }, busy: new Set(), transcript: () => f, show() { /* rien */ }, pullSafe: async () => { /* rien */ }, reposOf: async () => [], nameOf: d => d, home: '/', DIR: '/tmp' });
    await pass().catch(() => { /* réseau */ }); if (!more.quiet) assert.match(asked[0], /conversation\?id=conv&from=\d+&tail=\w+/); return { s, said, asked };
  };
  const ok = await run(() => ({ id: 'conv', data: '' })); assert.equal(ok.s.onServer.id, 'w'); assert.deepEqual(ok.said, ['away']);
  const no = await run(() => { throw Object.assign(new Error('divergé'), { code: 502, http: 409 }); }); assert.equal(no.s.onServer, undefined); assert.deepEqual(no.said, ['split']);
  // rien depuis l'envoi : la date suffit, sauf si un message d'ici n'était jamais parti
  fs.writeFileSync(f, JSON.stringify({ type: 'user', timestamp: '1970-01-01T00:00:00Z', message: {} }) + '\n'); const no409 = () => { throw Object.assign(new Error('divergé'), { code: 502, http: 409 }); };
  const old = await run(no409, { quiet: true }); assert.deepEqual([old.asked.length, old.said], [0, ['away']]); assert.deepEqual((await run(no409, { talkUnsent: async () => true })).said, ['split']);
  fs.writeFileSync(f, JSON.stringify({ type: 'user', timestamp: '2026-05-01T00:00:00Z', message: {} }) + '\n');
  const cut = await run(() => { throw new Error('réseau'); }); assert.equal(cut.s.onServer, undefined); assert.deepEqual(cut.said, [], 'pas de réponse : rien n’est conclu');
});
test('au travail ou texte commencé : jamais coupée ; revenue ailleurs : lien rendu', async () => {
  const s = { id: 's', syncId: 'o', name: 'S', cwd: '/x', pty: {}, status: 'working' }, sessions = new Map([['s', s]]), said = []; let answer = { works: [{ id: 'w', origin: 'o', at: 1, same: false, repos: [] }], ended: [] };
  const ctx = { sessions, broadcast: m => said.push(m.what), pauseAndSave: async x => { x.pty = null; } };
  const { pass } = followAll(ctx, { call: async () => answer, busy: new Set(), transcript: () => '', show() { /* rien à montrer */ }, pullSafe: async () => { /* rien à suivre */ }, reposOf: async () => [], nameOf: d => d, home: '/', DIR: '/tmp' });
  await pass(); assert.equal(s.onServer, undefined); s.status = 'idle'; s.draftLen = 3; await pass(); assert.ok(s.pty, 'texte commencé');
  s.draftLen = 0; await pass(); assert.equal(s.onServer.id, 'w'); assert.equal(s.pty, null); assert.equal(s.paused, true); assert.deepEqual(said, ['away']);
  answer = { works: [{ ...answer.works[0], home: 'autre' }], ended: [] }; await pass(); assert.equal(s.onServer, undefined);
});
