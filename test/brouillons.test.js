'use strict';
// Facteur des brouillons (session-server/brouillons.js) : ce qui part vers GitHub, et ce qui est refusé
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { run } = require('../session-server/brouillons');

const ME = 'moi@exemple.test';
function setup(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'brouillons-')), p = n => path.join(d, n);
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: p('gitconfig') };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, `[user]\n\tname = moi\n\temail = ${ME}\n[init]\n\tdefaultBranch = main\n`);
  const git = (...a) => execFileSync('git', a, { cwd: fs.existsSync(p('w')) ? p('w') : d, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const n of ['github', 'recu']) git('init', '-q', '--bare', p(n));
  fs.mkdirSync(p('w')); fs.mkdirSync(p('etat'));
  git('init', '-q');
  const commit = (file, text, ...more) => { fs.mkdirSync(path.dirname(path.join(p('w'), file)), { recursive: true }); fs.writeFileSync(path.join(p('w'), file), text); git('add', '-A'); git('commit', '-q', '-m', file, ...more); };
  commit('a.txt', '1'); git('push', '-q', p('github'), 'main');
  const branch = (name, ...c) => { git('checkout', '-q', '-B', name, 'main'); commit(...c); git('push', '-q', '-f', p('recu'), name); };
  const pass = () => run({ state: p('etat'), inbox: p('recu'), source: p('github'), target: p('github'), email: ME });
  const heads = () => git('ls-remote', '--heads', p('github')).split('\n').map(l => l.split('refs/heads/')[1]).sort();
  return { git, branch, pass, heads, p };
}

test('un brouillon correct part, une seule fois ; main ne bouge jamais', async t => {
  const x = setup(t), before = x.git('rev-parse', 'main');
  x.branch('vps/essai', 'lib/b.js', 'x');
  assert.deepStrictEqual((await x.pass()).map(r => [r.name, r.envoye]), [['vps/essai', true]]);
  assert.deepStrictEqual(x.heads(), ['main', 'vps/essai']);
  assert.deepStrictEqual((await x.pass()), []);
  assert.strictEqual(x.git('ls-remote', x.p('github'), 'refs/heads/main').split('\t')[0], before);
});

test('refusés : publication, porte d’entrée, autre auteur, lien, mauvais nom, autre branche', async t => {
  const x = setup(t);
  x.branch('vps/actions', '.github/workflows/z.yml', 'x');
  x.branch('vps/porte', 'session-server/porte.js', 'x');
  x.branch('vps/auteur', 'c.js', 'x', '--author=Autre <autre@exemple.test>');
  x.branch('vps/Mauvais_Nom', 'd.js', 'x');
  x.git('checkout', '-q', '-B', 'vps/lien', 'main'); x.git('update-index', '--add', '--cacheinfo', `120000,${x.git('rev-parse', 'main:a.txt')},lien`);
  x.git('commit', '-q', '-m', 'lien'); x.git('push', '-q', x.p('recu'), 'vps/lien');
  x.git('push', '-q', x.p('recu'), 'vps/porte:main'); // une session qui vise main : jamais regardée
  const r = Object.fromEntries((await x.pass()).map(b => [b.name, b.raison]));
  assert.match(r['vps/actions'], /ordinateur/); assert.match(r['vps/porte'], /ordinateur/);
  assert.match(r['vps/auteur'], /vantaflow/); assert.match(r['vps/lien'], /lien/); assert.match(r['vps/Mauvais_Nom'], /nom de branche/);
  assert.deepStrictEqual(x.heads(), ['main']);
});

test('ce qui signe, vérifie ou déploie une version ne se change que depuis l’ordinateur', () => {
  const { refusal } = require('../session-server/brouillons'), of = f => refusal({ raw: `:100644 100644 a b M\0${f}\0`, authors: 'a@x.fr a@x.fr', email: 'a@x.fr' });
  for (const f of ['.github/workflows/release.yml', 'scripts/sign-update.js', 'electron/updater.js', 'Electron/Update-Verify.js', 'electron/update-key.js', 'lib/extsign.js', 'docs/boutique/notes.csm.json', 'sync-worker/scripts/turso-schema.mjs', 'sync-worker/wrangler.toml', 'sync-worker/src/approve.js', 'sync-worker/src/relecture.js', 'sync-worker/src/account-page.js', 'sync-worker/test/approve.test.js']) assert.match(of(f), /ordinateur/, f);
  for (const f of ['lib/chat.js', 'package.json', 'docs/boutique/index.html', 'sync-worker/src/index.js']) assert.equal(of(f), '', f);
});
test('mise en ligne : seulement des commits de vantaflow, fusionnés par GitHub ou non', () => {
  const { strangers, touches } = require('../session-server/enligne');
  assert.deepStrictEqual(strangers(`${ME} ${ME}\n${ME} noreply@github.com`, ME), []);
  const TWO = `${ME},neuf@exemple.test`; assert.deepStrictEqual(strangers(`${ME} ${ME}\nneuf@exemple.test neuf@exemple.test\nneuf@exemple.test noreply@github.com`, TWO), []); assert.strictEqual(strangers(`autre@exemple.test neuf@exemple.test\n${TWO} ${TWO}`, TWO).length, 2); assert.strictEqual(strangers('x@y.test x@y.test', '').length, 1);
  const { refusal } = require('../session-server/brouillons'), no = (authors, email) => refusal({ raw: ':100644 100644 a b M\0lib/x.js\0', authors, email });
  assert.ok(!/vantaflow/.test(no(`${ME} ${ME}\nneuf@exemple.test ${ME}`, TWO) || '')); for (const [a, e] of [[`neuf@exemple.test neuf@exemple.test`, ME], [`${ME} autre@exemple.test`, TWO], ['autre@exemple.test neuf@exemple.test', TWO], [`${ME} ${ME} x`, TWO]]) assert.match(no(a, e), /ne vient pas de vantaflow/);
  assert.strictEqual(strangers(`${ME} ${ME}\nautre@exemple.test noreply@github.com\n${ME} autre@exemple.test`, ME).length, 2);
  const APP = '1+appro[bot]@users.noreply.github.com';
  assert.deepStrictEqual(strangers(`${APP} noreply@github.com aa bb\n${ME} ${ME} aa`, ME, APP), []);
  // la même application hors d'une fusion, un autre auteur, ou aucune application réglée : refusés
  for (const l of [`${APP} noreply@github.com aa`, `${APP} ${APP} aa bb`, 'autre@exemple.test noreply@github.com aa bb']) assert.strictEqual(strangers(l, ME, APP).length, 1);
  assert.strictEqual(strangers(`${APP} noreply@github.com aa bb`, ME).length, 1); assert.strictEqual(strangers(`${APP} noreply@github.com aa bb`, ME, '').length, 1);
  assert.ok(touches(['lib/a.js'], ['lib'])); assert.ok(!touches(['library/a.js', 'docs/x'], ['lib', 'server.js']));
});

test('mise en ligne : le plus récent commit vert de main, jamais plus ancien que celui installé ni que le refusé', t => {
  const { newer, choose } = require('../session-server/enligne'), x = setup(t), at = r => x.git('rev-parse', r);
  // une proposition approuvée : fusion sur main, dont l'intérieur ne doit jamais être installé seul
  const merge = n => { x.branch(`vps/${n}`, `${n}.js`, n); x.git('checkout', '-q', 'main'); x.git('merge', '-q', '--no-ff', '-m', n, `vps/${n}`); return at('main'); };
  const zero = at('main'), [a, b, c] = ['a', 'b', 'c'].map(merge), v = (...l) => new Map(l);
  assert.deepStrictEqual(newer(x.git, zero, c), [c, b, a]);
  assert.deepStrictEqual(newer(x.git, b, c), [c]); assert.deepStrictEqual(newer(x.git, c, c), []);
  assert.deepStrictEqual(newer(x.git, zero, c, b), [c]); assert.deepStrictEqual(newer(x.git, zero, c, c), []);
  // commit installé venu d'une branche fusionnée ensuite : les états de main qui ne le contiennent pas sont écartés
  assert.deepStrictEqual(newer(x.git, at('vps/b'), c), [c, b]);
  assert.deepStrictEqual(choose([c, b, a], v([c, ''], [b, 'success'], [a, 'success'])), { sha: b, verdict: 'success' });
  assert.deepStrictEqual(choose([c, b, a], v([c, 'success'], [b, 'success'])), { sha: c, verdict: 'success' });
  assert.deepStrictEqual(choose([c, b], v([c, 'failure'], [b, 'cancelled'])), { sha: c, verdict: 'failure' });
  assert.deepStrictEqual(choose([c, b], v([b, 'failure'])), { sha: c, verdict: '' }); assert.deepStrictEqual(choose([], v()), { sha: '', verdict: '' });
});
