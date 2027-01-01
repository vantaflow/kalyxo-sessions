'use strict';
// Grosses conversations : la consommation et la mémoire se lisent sans figer le serveur (terminaux et saisie passent entre deux morceaux).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-gels-'));
process.env.HOME = TMP; process.env.USERPROFILE = TMP; // avant lib/usage.js, qui y cherche les conversations
const DIR = path.join(TMP, '.claude', 'projects', '-w-app'), DATA = path.join(TMP, 'data');
fs.mkdirSync(DIR, { recursive: true }); fs.mkdirSync(DATA);
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const NOW = Date.now(), ID = 'aaaaaaaa-0000-4000-8000-000000000001', BIG = path.join(DIR, `${ID}.jsonl`);
const turn = n => [
  { type: 'user', timestamp: new Date(NOW - 3600e3 + n).toISOString(), cwd: '/w/app', message: { role: 'user', content: `demande é ${n}` } },
  { type: 'assistant', timestamp: new Date(NOW - 3600e3 + n).toISOString(), cwd: '/w/app', message: { id: `m${n}`, model: 'claude-opus-4-8', role: 'assistant', usage: { input_tokens: 1, output_tokens: 2 },
    content: [{ type: 'text', text: `réponse ${n} ` + 'mot — '.repeat(300) }, { type: 'tool_use', name: 'Edit', input: { file_path: `/w/app/${n % 40}.js` } }] } },
].map(o => JSON.stringify(o)).join('\n') + '\n';
const TURNS = 16000; // environ 45 Mo
{ const fd = fs.openSync(BIG, 'w'); for (let i = 0; i < TURNS; i += 500) fs.writeSync(fd, Array.from({ length: 500 }, (_, k) => turn(i + k)).join('')); fs.closeSync(fd); }

// plus long moment sans rendre la main pendant « fn », et temps total
async function hold(fn) {
  let last = performance.now(), worst = 0; const start = last, tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; };
  const timer = setInterval(tick, 2); try { await fn(); } finally { tick(); clearInterval(timer); }
  return { worst, total: performance.now() - start };
}
// machines partagées de GitHub : elles s'arrêtent parfois un quart de seconde toutes seules ; un vrai figement dure des secondes sur ce fichier
const CALM = process.env.CI ? 500 : 150;
const fine = (h, what) => assert.ok(h.worst < Math.max(CALM, h.total / 3), `${what} : figé ${Math.round(h.worst)} ms sur ${Math.round(h.total)}`);

function make(mod, more = {}) {
  const routes = [], heard = {};
  const ctx = { DATA, IS_WIN: process.platform === 'win32', sessions: new Map([['s1', { id: 's1', name: 'grosse', claudeSessionId: ID, syncId: 'y1' }]]), route: (m, re, fn) => routes.push([m, re, fn]), json: (res, code, body) => Object.assign(res, { code, body }),
    on: (ev, fn) => { (heard[ev] ||= []).push(fn); }, broadcast() { }, readBody: async () => ({}), getSettings: () => ({}), history: () => [], transcriptPath: id => (id === ID ? BIG : null), ...more };
  mod(ctx);
  const get = async url => { const u = new URL(url, 'http://x'), [, re, fn] = routes.find(([m, re]) => m === 'GET' && re.test(u.pathname)), res = {}; await fn({ res, url: u, m: re.exec(u.pathname), req: {} }); return res.body; };
  return { ctx, get, say: (ev, s) => heard[ev].forEach(f => f(s)) };
}

test('consommation : une très grosse conversation se lit sans figer, et compte juste ; la synchro attend qu’elle soit lue', async () => {
  const { ctx, get } = make(require('../lib/usage'));
  const t0 = performance.now(); assert.equal(ctx.usageDoc(), null, 'pas encore lue : rien d’envoyé, rien de figé'); assert.ok(performance.now() - t0 < CALM);
  let u; const h = await hold(async () => { u = await get('/api/usage?days=7'); });
  fine(h, 'consommation'); assert.equal(u.d7.out, TURNS * 2); assert.equal(u.d7.in, TURNS);
  assert.equal(Object.values(ctx.usageDoc().days).reduce((n, d) => n + d.t, 0), TURNS * 3, 'lue : document complet');
  fs.appendFileSync(BIG, turn(TURNS)); assert.equal((await get('/api/usage?days=7')).d7.out, (TURNS + 1) * 2, 'seule la suite est relue');
});

test('recherche, « Mes prompts » et export d’une très grosse conversation : complets, sans figer', async () => {
  const { get } = make(require('../lib/usage')), { createConvSearch } = require('../lib/convsearch'), find = createConvSearch({ projectsDir: path.dirname(DIR), dataDir: DATA });
  let p, x, r; const h = [await hold(async () => { p = await get('/api/sessions/s1/prompts'); }), await hold(async () => { x = await get(`/api/history/${ID}/export`); }), await hold(async () => { r = await find.search('demande é 15999'); })];
  h.forEach((v, i) => fine(v, ['mes prompts', 'export', 'recherche'][i])); assert.equal(p.at(-1).text, `demande é ${TURNS}`); assert.equal(p.length, 2000);
  assert.equal(x.markdown.split('## 🧑 Vous').length - 1, TURNS + 1); assert.ok(x.markdown.includes(`réponse ${TURNS - 1} `)); assert.equal(r.results.length, 1);
});

test('ménage : fichiers en lecture seule effacés, lien jamais suivi, restes anciens seulement', () => {
  const { rmTree, sweep } = require('../lib/rmtree'), out = path.join(TMP, 'dehors'), at = n => path.join(TMP, 'essai-' + n), mk = d => { fs.mkdirSync(path.join(d, 'objets'), { recursive: true }); fs.writeFileSync(path.join(d, 'objets', 'x'), 'x', { mode: 0o444 }); fs.chmodSync(path.join(d, 'objets'), 0o555); };
  fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'garde'), 'g', { mode: 0o444 }); const mode = fs.statSync(path.join(out, 'garde')).mode;
  mk(at(1)); fs.symlinkSync(out, path.join(at(1), 'lien'), 'junction'); rmTree(at(1)); assert.ok(!fs.existsSync(at(1))); assert.equal(fs.readFileSync(path.join(out, 'garde'), 'utf8'), 'g'); assert.equal(fs.statSync(path.join(out, 'garde')).mode, mode);
  mk(at(2)); mk(at(3)); const old = new Date(Date.now() - 2 * 86400e3); fs.utimesSync(at(2), old, old); assert.equal(sweep(TMP, 'essai-'), 1); assert.ok(!fs.existsSync(at(2))); assert.ok(fs.existsSync(at(3))); rmTree(at(3)); rmTree(at(4));
});

test('mémoire en fin de réponse : même fiche qu’en une fois, sans figer ; reprise là où elle en était', async () => {
  const lib = require('../lib/memory'), { ctx, say } = make(lib), s = ctx.sessions.get('s1');
  const done = async off => { for (const end = Date.now() + 60000; Date.now() < end; await new Promise(r => setTimeout(r, 20))) if (ctx.memory.get(ID)?.off === off) return ctx.memory.get(ID); throw new Error('fiche jamais à jour'); };
  let e; const h = await hold(async () => { say('exit', s); e = await done(fs.statSync(BIG).size); });
  fine(h, 'mémoire');
  const all = lib.digest(lib.blank(ID), fs.readFileSync(BIG, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)));
  for (const k of ['first', 'last', 'prompts', 'answers', 'tools', 'created', 'updated']) assert.deepEqual(e[k], all[k], k);
  assert.deepEqual([...e.files].sort(), [...all.files].sort());
  // mise en pause : la fiche doit être à jour au retour, même avec beaucoup à lire
  fs.appendFileSync(BIG, Array.from({ length: 1000 }, (_, k) => turn(TURNS + 100 + k)).join('')); ctx.memory.captureNow(ID); assert.equal(ctx.memory.get(ID).off, fs.statSync(BIG).size, 'à jour tout de suite');
  fs.appendFileSync(BIG, turn(TURNS + 1)); say('exit', s); e = await done(fs.statSync(BIG).size); assert.match(e.prompts.at(-1).text, new RegExp(`demande é ${TURNS + 1}$`));
});
