'use strict';
// « Revenir avant » (lib/checkpoints.js), sans serveur : un fichier changé dans la même seconde que l'index de git, avec la même taille, est vu
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');

test('même taille, même seconde que le dernier « git add » : changement vu, et vraiment remis', async () => {
  const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-retour-'))), repo = path.join(TMP, 'depot'), at = f => path.join(repo, f), routes = [], s = { id: 's1', name: 's1', cwd: repo, status: 'idle' };
  const ctx = { DATA: path.join(TMP, 'data'), sessions: new Map([['s1', s]]), route: (m, re, fn) => routes.push({ m, re, fn }), json: (res, code, v) => Object.assign(res, { code, v }), readBody: async () => ({}), publicView: x => x, persist() { }, broadcast() { }, on() { }, emit() { }, getSettings: () => ({}) };
  const call = async (m, p) => { for (const r of routes) { const k = r.m === m && p.match(r.re); if (k) { const res = {}; await r.fn({ req: {}, res, m: k, url: new URL('http://x' + p) }); return res; } } return null; };
  for (const d of [repo, ctx.DATA]) fs.mkdirSync(d); const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, stdio: 'ignore' });
  try {
    require('../lib/git')(ctx); require('../lib/checkpoints')(ctx); git('init', '-q', '-b', 'main'); git('config', 'core.trustctime', 'false'); git('config', 'core.autocrlf', 'false');
    const then = Math.floor(Date.now() / 1000) - 60, old = f => fs.utimesSync(at(f), then, then); fs.writeFileSync(at('a.txt'), 'un\n'); old('a.txt'); git('add', '.'); git('commit', '-qm', 'init'); old('.git/index');
    const c = await ctx.checkpointTake(s, 'demande'); assert.ok(c, 'copie faite'); fs.writeFileSync(at('a.txt'), 'de\n'); old('a.txt');
    assert.deepEqual((await call('GET', `/api/sessions/s1/checkpoints/${c.at}`)).v.files, [{ st: 'M', path: 'a.txt' }]); assert.equal((await call('POST', `/api/sessions/s1/checkpoints/${c.at}/restore`)).v.files, 1); assert.equal(fs.readFileSync(at('a.txt'), 'utf8'), 'un\n');
  } finally { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
