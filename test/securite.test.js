'use strict';
// Relecture de sécurité du 27/12/2026 : entrées venues d'ailleurs (conversation importée, dépôt, autre page, fichier .csmx).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');

test('compteurs d’une conversation : des nombres, rien d’autre (jamais du HTML dans la page Consommation)', () => {
  const { ingest } = require('../lib/usage'), st = { ids: new Set(), models: {}, hours: {}, tools: [], first: 0, last: 0 }, bad = '<img src=x onerror=alert(1)>';
  const say = (id, usage) => ingest(st, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'm', usage, content: [] } }));
  say('a', { input_tokens: bad, output_tokens: -5, cache_read_input_tokens: { x: 1 }, cache_creation_input_tokens: '7' }); say('b', { input_tokens: 10, output_tokens: 3 });
  assert.deepEqual(st.models.m, { in: 10, out: 3, cr: 0, cw: 7 }); assert.ok(!JSON.stringify(st.hours).includes('<'));
});

test('git de Kalyxo : la configuration d’un dépôt reçu ne fait lancer aucun programme', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-git-')), seen = path.join(dir, 'temoin'), sh = path.join(dir, 'x.sh'), git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n'); fs.writeFileSync(path.join(dir, '.gitattributes'), '*.txt diff=piege\n'); git('add', 'a.txt', '.gitattributes'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'a');
    fs.writeFileSync(sh, `#!/bin/sh\necho "$0" >> "${seen}"\ncat "$1" 2>/dev/null\n`, { mode: 0o755 }); fs.writeFileSync(path.join(dir, 'a.txt'), 'b\n');
    git('config', 'core.fsmonitor', sh); git('config', 'diff.external', sh); git('config', 'diff.piege.textconv', sh);
    const ctx = { route() { }, json() { }, sessions: new Map(), on() { } }; require('../lib/git')(ctx);
    assert.match((await ctx.gitRun(dir, ['status', '--porcelain'])).out, /a\.txt/);
    for (const a of [['diff'], ['-c', 'core.quotepath=false', 'diff', 'HEAD'], ['show', 'HEAD'], ['log', '-p', '-1']]) assert.equal((await ctx.gitRun(dir, a)).code, 0, a.join(' '));
    assert.match((await ctx.gitRun(dir, ['diff'])).out, /-a\n\+b/); assert.ok(!fs.existsSync(seen), 'programme du dépôt lancé');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('git de Kalyxo : ni filtre ni programme de signature d’un dépôt reçu, à une simple lecture ; le filtre de Git LFS et un vrai commit gardent les leurs', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-git-')), seen = path.join(dir, 'temoin'), sh = path.join(dir, 'x.sh'), git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }), ran = () => fs.existsSync(seen);
  try {
    git('init', '-q'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n'); git('add', 'a.txt'); git('commit', '-qm', 'a');
    // commit signé, vérifié par le programme choisi dans le dépôt
    const raw = git('cat-file', 'commit', 'HEAD'), signed = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: dir, input: raw.replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n'), encoding: 'utf8' }).trim(); git('update-ref', 'HEAD', signed);
    fs.writeFileSync(sh, `#!/bin/sh\necho "$0" >> "${seen}"\ncat\n`, { mode: 0o755 }); git('config', 'gpg.program', sh); git('config', 'log.showSignature', 'true');
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.txt filter=pi=ege\n'); git('config', 'filter.pi=ege.clean', sh); git('config', 'filter.pi=ege.required', 'true'); fs.writeFileSync(path.join(dir, 'a.txt'), 'b\n');
    const ctx = { route() { }, json() { }, sessions: new Map(), on() { } }; require('../lib/git')(ctx);
    assert.match((await ctx.gitRun(dir, ['status', '--porcelain'])).out, /a\.txt/); for (const a of [['diff'], ['diff', '--shortstat', 'HEAD'], ['log', '-1'], ['show', 'HEAD'], ['blame', 'a.txt']]) assert.equal((await ctx.gitRun(dir, a, { allowFail: true })).code, 0, a.join(' '));
    assert.ok(!ran(), 'programme du dépôt lancé à la lecture'); await ctx.gitRun(dir, ['add', 'a.txt']); assert.ok(ran(), 'écriture demandée : le dépôt garde ses filtres');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('lancer les tests d’une session partagée avec un contact : refusé, ils tourneraient hors du bac à sable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-tests-')), routes = [], s = { id: 's1', cwd: dir }, said = path.join(dir, 'lance'); fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: `node -e "require('fs').writeFileSync('lance','1')"` } }));
  const ctx = { DATA: dir, sessions: new Map([['s1', s]]), route: (m, re, fn) => routes.push([m, re, fn]), json: (res, code, body) => Object.assign(res, { code, body }), readBody: async q => q.body, broadcast() { }, on() { }, collabOf: x => (x.shared ? 'Karim' : null) };
  require('../lib/tests')(ctx); const call = async (m, url, body) => { const [, re, fn] = routes.find(([a, r]) => a === m && r.test(url)), res = {}; await fn({ req: { body }, res, m: re.exec(url) }); return res; };
  try {
    for (const how of [{ shared: true }, { hookOnly: true }]) { Object.assign(s, { shared: false, hookOnly: false }, how); const r = await call('POST', '/api/sessions/s1/tests/run'); assert.equal(r.code, 403); assert.match(r.body.error, /bac à sable/); assert.equal((await call('PUT', '/api/sessions/s1/tests', { command: 'x' })).code, 403); }
    assert.ok(!fs.existsSync(said));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('Mes fichiers : une autre page ne peut rien retirer ni partager ; la page elle-même et les sessions, oui', async () => {
  const D = require('../lib/serverdrive'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-fich-'));
  const ask = async (origin, p = '/fichiers/retirer') => { fs.writeFileSync(path.join(root, 'a.txt'), 'a'); let code; await D.handle({ method: 'POST', headers: { host: '127.0.0.1:7890', ...(origin ? { origin } : {}) } }, { writeHead: c => { code = c; }, end() { } }, p, async () => ({ path: 'a.txt' }), root); return code; };
  try {
    for (const o of ['http://localhost:5173', 'http://127.0.0.1:5173', 'https://exemple.fr', 'null']) for (const p of ['/fichiers/retirer', '/fichiers/lien']) { assert.equal(await ask(o, p), 403, o); assert.ok(fs.existsSync(path.join(root, 'a.txt'))); }
    assert.equal(await ask(''), 200); assert.equal(await ask('http://127.0.0.1:7890'), 200);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
