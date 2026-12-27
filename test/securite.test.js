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

test('Mes fichiers : une autre page ne peut rien retirer ni partager ; la page elle-même et les sessions, oui', async () => {
  const D = require('../lib/serverdrive'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-fich-'));
  const ask = async (origin, p = '/fichiers/retirer') => { fs.writeFileSync(path.join(root, 'a.txt'), 'a'); let code; await D.handle({ method: 'POST', headers: { host: '127.0.0.1:7890', ...(origin ? { origin } : {}) } }, { writeHead: c => { code = c; }, end() { } }, p, async () => ({ path: 'a.txt' }), root); return code; };
  try {
    for (const o of ['http://localhost:5173', 'http://127.0.0.1:5173', 'https://exemple.fr', 'null']) for (const p of ['/fichiers/retirer', '/fichiers/lien']) { assert.equal(await ask(o, p), 403, o); assert.ok(fs.existsSync(path.join(root, 'a.txt'))); }
    assert.equal(await ask(''), 200); assert.equal(await ask('http://127.0.0.1:7890'), 200);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
