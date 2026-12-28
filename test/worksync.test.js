'use strict';
// Travail pas encore envoyé, d'un ordinateur à l'autre (lib/worksync.js) : deux ordinateurs, un dossier partagé, un serveur git.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');

process.env.CSM_WORK_MS = '50'; process.env.CSM_WORK_READ_MS = '3600000';
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-travail-'))), SHARE = path.join(TMP, 'partage'), ORIGIN = path.join(TMP, 'origine.git'), URL = 'https://exemple.test/equipe/site.git';
const real = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
async function until(fn, what) { const end = Date.now() + 20000; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('délai dépassé : ' + what); }
after(() => { Object.assign(process.env, real); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

git(TMP, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
function computer(name, dev) {
  const home = path.join(TMP, name), DATA = path.join(home, 'donnees'), dir = path.join(home, 'Projets', 'site'), on = {}, routes = [], sessions = new Map(), said = [], st = { syncMachine: name };
  fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(home, 'clone', '-q', ORIGIN, dir); git(dir, 'config', 'remote.origin.url', URL); git(dir, 'config', `url.${ORIGIN}.insteadOf`, URL);
  const s = { id: 's' + name, cwd: dir, usedAt: 1 }; sessions.set(s.id, s);
  const ctx = { DATA, sessions, route: (m, r, h) => routes.push([m, r, h]), json: (res, code, body) => Object.assign(res, { code, body }), readBody: async q => q.body, getSettings: () => st, syncEnabled: () => true, shareDir: () => SHARE, syncInfo: () => ({ dev }), on: (e, f) => { on[e] = f; }, transcriptPath: () => null, broadcast: m => said.push(m) };
  process.env.HOME = home; process.env.USERPROFILE = home;
  require('../lib/worksync')(ctx);
  const call = async (method, p, body) => { const [, r, h] = routes.find(x => x[0] === method && x[1].test(p)), res = {}; await h({ req: { body }, res, m: r.exec(p) }); return res; };
  return { dir, s, ctx, st, said, call, idle: () => on.idle(s), state: () => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'travail.json'), 'utf8')); } catch { return {}; } } };
}
const seed = path.join(TMP, 'depart'); git(TMP, 'clone', '-q', ORIGIN, seed); git(seed, 'checkout', '-q', '-b', 'main'); write(seed, 'a.txt', 'un\n'); write(seed, '.gitignore', 'ignore.txt\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'départ'); git(seed, 'push', '-q', 'origin', 'main');
const PC = computer('KHALIL', 'aaaaaaaaaaaa'), MAC = computer('MacBook', 'bbbbbbbbbbbb');
const box = path.join(SHARE, '.travail'), files = () => { try { return fs.readdirSync(box).filter(n => n.includes('-aaaaaaaaaaaa.')).sort(); } catch { return []; } };
const refs = d => git(d, 'for-each-ref', '--format=%(refname)', 'refs/kalyxo').split('\n').filter(Boolean);
const ready = async c => { c.idle(); await until(() => c.state().by?.[c.s.id], 'dépôt connu'); };

test('même dépôt : https, ssh et identifiant donnent la même clé ; un dossier n’en donne pas', () => {
  const { repoKey } = require('../lib/worksync'), k = repoKey('https://github.com/Equipe/Site.git');
  for (const u of ['git@github.com:equipe/site.git', 'ssh://git@github.com:22/equipe/site', 'https://moi:jeton@github.com/equipe/site/']) assert.equal(repoKey(u), k, u);
  assert.notEqual(repoKey('https://github.com/equipe/autre'), k);
  for (const u of ['', String.raw`C:\projets\site.git`, '/srv/site.git']) assert.equal(repoKey(u), '', u);
});

test('branche et modifications en cours : arrivées à part, rien de touché, secrets laissés', async () => {
  git(PC.dir, 'checkout', '-q', '-b', 'mode-chat'); write(PC.dir, 'chat.js', 'bulles\n'); git(PC.dir, 'add', '.'); git(PC.dir, 'commit', '-qm', 'Mode chat');
  write(PC.dir, 'a.txt', 'deux\n'); write(PC.dir, 'neuf.txt', 'neuf\n'); write(PC.dir, '.env', 'CLE=1\n'); for (const f of ['credentials.json', '.npmrc', 'x/.netrc', 'secrets.yml', 'id_ecdsa', 'service-account-1.json', 'prod.tfvars']) write(PC.dir, f, 'secret\n'); write(PC.dir, 'x/cle.pem', 'secret\n'); write(PC.dir, 'ignore.txt', 'non\n');
  const before = [git(PC.dir, 'status', '--porcelain'), git(PC.dir, 'for-each-ref'), git(PC.dir, 'count-objects')];
  PC.idle(); await until(() => files().length === 2 && PC.state().sent && Object.keys(PC.state().sent).length, 'envoi');
  assert.deepEqual([git(PC.dir, 'status', '--porcelain'), git(PC.dir, 'for-each-ref'), git(PC.dir, 'count-objects')], before, 'dépôt d’origine intact');
  await ready(MAC); write(MAC.dir, 'a.txt', 'travail du Mac\n');
  await MAC.ctx.workRead(); await MAC.ctx.workRead();
  assert.deepEqual(refs(MAC.dir), ['refs/kalyxo/KHALIL-aaaa/branche/mode-chat', 'refs/kalyxo/KHALIL-aaaa/en-cours/mode-chat']);
  assert.equal(git(MAC.dir, 'show', 'refs/kalyxo/KHALIL-aaaa/branche/mode-chat:chat.js'), 'bulles');
  const wip = 'refs/kalyxo/KHALIL-aaaa/en-cours/mode-chat';
  assert.equal(git(MAC.dir, 'show', wip + ':a.txt'), 'deux'); assert.deepEqual(git(MAC.dir, 'ls-tree', '-r', '--name-only', wip).split('\n'), ['.gitignore', 'a.txt', 'chat.js', 'neuf.txt']);
  assert.equal(fs.readFileSync(path.join(MAC.dir, 'a.txt'), 'utf8'), 'travail du Mac\n'); assert.equal(git(MAC.dir, 'branch', '--show-current'), 'main');
  assert.equal(MAC.said.filter(m => m.t === 'work').length, 1, 'annoncé une fois');
  assert.match(MAC.ctx.workNote(MAC.s), /KHALIL.*mode-chat.*1 commit\).*en cours/); assert.equal(PC.ctx.workNote(PC.s), '');
});

test('rien de changé : rien de réécrit ; « Reprendre ici » : une branche de plus, sans changer de branche', async () => {
  const at = fs.statSync(path.join(box, files()[0])).mtimeMs; PC.idle(); await sleep(1200); assert.equal(fs.statSync(path.join(box, files()[0])).mtimeMs, at);
  const list = (await MAC.call('GET', `/api/sessions/${MAC.s.id}/work`)).body.list; assert.deepEqual(list[0].refs.map(r => r.kind), ['branche', 'en-cours']);
  const take = ref => MAC.call('POST', `/api/sessions/${MAC.s.id}/work/take`, { ref });
  assert.equal((await take(list[0].refs[0].ref)).body.branch, 'mode-chat'); assert.equal((await take(list[0].refs[0].ref)).body.branch, 'mode-chat-KHALIL'); assert.equal((await take(list[0].refs[1].ref)).body.branch, 'mode-chat-en-cours');
  assert.equal(git(MAC.dir, 'branch', '--show-current'), 'main'); assert.equal((await take('refs/heads/main')).code, 404); assert.equal((await take('--help')).code, 404);
});

test('session verrouillée ou réglage éteint : rien ne part, rien n’est montré', async () => {
  const names = files().map(f => fs.statSync(path.join(box, f)).mtimeMs); write(PC.dir, 'cache.txt', 'privé\n');
  PC.s.lock = true; PC.idle(); await sleep(700); delete PC.s.lock; PC.st.syncWork = false; PC.idle(); await sleep(700); PC.st.syncWork = true;
  assert.deepEqual(files().map(f => fs.statSync(path.join(box, f)).mtimeMs), names); fs.rmSync(path.join(PC.dir, 'cache.txt'));
  MAC.s.lock = true; assert.equal(MAC.ctx.workNote(MAC.s), ''); assert.deepEqual((await MAC.call('GET', `/api/sessions/${MAC.s.id}/work`)).body.list, []); delete MAC.s.lock;
});

test('session verrouillée ou partagée dans le même dépôt : son dossier et sa branche restent ici, le reste part', async () => {
  const side = path.join(path.dirname(PC.dir), 'site-prive'); git(PC.dir, 'worktree', 'add', '-q', '-b', 'prive', side); write(side, 'p.txt', 'privé\n'); git(side, 'add', '.'); git(side, 'commit', '-qm', 'Privé'); write(side, 'q.txt', 'en cours\n');
  const told = () => JSON.parse(fs.readFileSync(path.join(box, files().find(n => n.endsWith('.json'))), 'utf8')).refs.map(r => r.name);
  PC.ctx.sessions.set('autre', { id: 'autre', cwd: side, lock: { hash: 'x' } }); write(PC.dir, 'neuf.txt', 'neuf 2\n');
  const at = () => fs.statSync(path.join(box, files()[0])).mtimeMs; let was = at(); PC.idle(); await until(() => at() !== was, 'envoi sans la session verrouillée'); assert.deepEqual([...new Set(told())], ['mode-chat']);
  PC.ctx.sessions.get('autre').cwd = PC.dir; was = at(); write(PC.dir, 'neuf.txt', 'neuf 3\n'); PC.idle(); await sleep(1200); assert.equal(at(), was, 'dossier principal : rien ne part');
  PC.ctx.sessions.delete('autre'); PC.idle(); await until(() => told().includes('prive'), 'verrou retiré');
  git(PC.dir, 'worktree', 'remove', '--force', side); git(PC.dir, 'branch', '-q', '-D', 'prive'); PC.idle(); await until(() => !told().includes('prive'), 'retirée'); await MAC.ctx.workRead();
  // un contact est invité dans ce dépôt : les copies reçues en sortent, puis reviennent
  MAC.ctx.salonShared = s => s.id === MAC.s.id; await MAC.ctx.workRead(); assert.deepEqual(refs(MAC.dir), []); await MAC.ctx.workRead(); assert.deepEqual(refs(MAC.dir), []);
  delete MAC.ctx.salonShared; await MAC.ctx.workRead(); assert.equal(refs(MAC.dir).length, 2);
});

test('annonce trafiquée : nom de branche dangereux et commit absent refusés', async () => {
  const f = path.join(box, files().find(n => n.endsWith('.json'))), good = fs.readFileSync(f, 'utf8'), d = JSON.parse(good), had = refs(MAC.dir);
  for (const change of [x => { x.refs = [{ ...x.refs[0], name: '../../heads/main' }]; }, x => { x.refs[0].sha = 'f'.repeat(40); }, x => { x.refs = [{ ...x.refs[0], name: '--upload-pack=x' }]; }, x => { x.refs = [{ ...x.refs[0], name: '-M' }]; }, x => { x.refs = [{ ...x.refs[0], name: 'a`b' }]; }]) {
    const c = structuredClone(d); change(c); fs.writeFileSync(f, JSON.stringify(c) + ' '.repeat(Math.floor(Math.random() * 90))); await MAC.ctx.workRead();
    assert.equal(git(MAC.dir, 'rev-parse', 'main'), git(MAC.dir, 'rev-parse', 'origin/main')); assert.ok(MAC.state().got[Object.keys(MAC.state().got)[0]].refs.every(r => r.name === 'mode-chat'));
  }
  fs.writeFileSync(f, good); await MAC.ctx.workRead(); assert.deepEqual(refs(MAC.dir), had);
});

test('commit de départ pas encore sur l’autre ordinateur : cherché au serveur git', async () => {
  write(seed, 'b.txt', 'b\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'suite'); git(seed, 'push', '-q', 'origin', 'main');
  git(PC.dir, 'fetch', '-q'); git(PC.dir, 'branch', 'sur-la-suite', 'origin/main'); git(PC.dir, 'stash', '-q', '-u'); git(PC.dir, 'checkout', '-q', 'sur-la-suite'); write(PC.dir, 'c.txt', 'c\n'); git(PC.dir, 'add', '.'); git(PC.dir, 'commit', '-qm', 'Sur la suite');
  PC.idle(); await until(() => JSON.parse(fs.readFileSync(path.join(box, files().find(n => n.endsWith('.json'))), 'utf8')).refs.some(r => r.name === 'sur-la-suite'), 'nouvel envoi');
  await MAC.ctx.workRead(); assert.deepEqual(refs(MAC.dir).map(r => r.split('/').slice(3).join('/')), ['branche/mode-chat', 'branche/sur-la-suite'], 'modifications rangées : plus annoncées');
});

test('tout envoyé au serveur git : le paquet disparaît, les copies aussi', async () => {
  git(PC.dir, 'push', '-q', 'origin', 'mode-chat', 'sur-la-suite'); PC.idle(); await until(() => !files().length, 'paquet retiré');
  await MAC.ctx.workRead(); assert.equal(refs(MAC.dir).length, 2, 'pas encore vu au serveur git : gardées');
  git(MAC.dir, 'fetch', '-q'); await MAC.ctx.workRead(); assert.deepEqual(refs(MAC.dir), []); assert.equal(MAC.ctx.workNote(MAC.s), '');
});
