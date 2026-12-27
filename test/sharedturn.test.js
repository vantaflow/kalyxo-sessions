'use strict';
// Session partagée avec un contact : ce que sa demande ne doit pas laisser derrière elle une fois le partage fini.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const wait = ms => new Promise(r => { setTimeout(r, ms); });
function fake(DATA) {
  const ev = {}, ctx = { DATA, IS_WIN: false, sessions: new Map(), route() { }, json() { }, readBody: async () => ({}), publicView: s => s, persist() { }, broadcast() { },
    on: (e, f) => { (ev[e] ||= []).push(f); }, getSettings: () => ({}), collabOf: s => !!s.shared, transcriptPath: id => path.join(DATA, id + '.jsonl') };
  return { ctx, emit: (e, ...a) => { for (const f of ev[e] || []) f(...a); } };
}

test('limite atteinte pendant un partage : « continue » seulement si la session est encore isolée', async () => {
  const old = process.env.CSM_QUOTA_MARGIN; process.env.CSM_QUOTA_MARGIN = '1'; const { ctx, emit } = fake(os.tmpdir());
  try {
    require('../lib/queue')(ctx); const said = {}, make = (id, x) => { const s = { id, status: 'idle', pty: { write: t => { said[id] = (said[id] || '') + t; } }, ...x }; ctx.sessions.set(id, s); return s; };
    const own = make('own', {}), still = make('still', { hookOnly: true, shared: true }), over = make('over', { hookOnly: true, shared: true });
    for (const s of [own, still, over]) { emit('working', s); emit('data', s, "You've hit your limit · resets 3pm\n"); emit('idle', s); }
    for (const s of [own, still, over]) assert.ok(s.limitHit, s.id);
    delete over.hookOnly; over.shared = false; ctx.quota.blockedUntil = 0; for (const s of ctx.sessions.values()) s.quotaWait = 1;
    emit('quota', own, { pct: 1, resetAt: Date.now() + 5 * 3600e3 }); await wait(400);
    assert.match(said.own || '', /continue/); assert.match(said.still || '', /continue/); assert.doesNotMatch(said.over || '', /continue/); assert.ok(!over.limitHit);
  } finally { if (old === undefined) delete process.env.CSM_QUOTA_MARGIN; else process.env.CSM_QUOTA_MARGIN = old; }
});

test('mémoire : les échanges d’un partage ne sont pas gardés, ceux d’avant et d’après le sont', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-mem-')), id = '11111111-2222-4333-8444-555555555555', file = path.join(DATA, id + '.jsonl');
  const say = t => fs.appendFileSync(file, JSON.stringify({ type: 'user', cwd: DATA, timestamp: new Date().toISOString(), message: { role: 'user', content: t } }) + '\n');
  try {
    const { ctx, emit } = fake(DATA); require('../lib/memory')(ctx); const s = { id: 's', cwd: DATA, claudeSessionId: id }, read = () => fs.readFileSync(path.join(DATA, 'memory', 'sessions', id + '.json'), 'utf8');
    say('demande d’avant'); emit('idle', s); await wait(1700); assert.match(read(), /demande d’avant/);
    s.shared = s.hookOnly = true; say('propos du contact'); emit('idle', s); say('suite du contact'); emit('exit', s); await wait(500); ctx.sessions.set('s', s); say('fin du contact'); ctx.memory.captureNow(id); assert.doesNotMatch(read(), /du contact/);
    s.shared = s.hookOnly = false; say('demande d’après'); emit('idle', s); await wait(1700); assert.match(read(), /demande d’avant/); assert.match(read(), /demande d’après/); assert.doesNotMatch(read(), /du contact/);
    const sent = ctx.memory.shared(ctx.memory.get(id)); assert.match(JSON.stringify(sent), /demande d’avant/, 'fiche envoyée aux autres machines'); assert.equal(sent.off, undefined);
    await wait(600);
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});

test('aperçu en images refusé pour une session partagée', async () => {
  const { ctx } = fake(os.tmpdir()); let go, code; ctx.route = (m, re, f) => { go = f; }; ctx.json = (r, c) => { code = c; }; ctx.readBody = async () => ({ url: 'http://exemple.fr/' });
  require('../lib/shots')(ctx); ctx.sessions.set('a', { id: 'a', shared: true }); ctx.sessions.set('b', { id: 'b', hookOnly: true }); ctx.sessions.set('c', { id: 'c' });
  for (const [k, c] of [['a', 403], ['b', 403], ['c', 400]]) { await go({ m: [0, k] }); assert.equal(code, c, k); }
});
