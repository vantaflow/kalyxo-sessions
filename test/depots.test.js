'use strict';
// Guichet des dépôts (session-server/depots.js) : vrai git des deux côtés, faux GitHub local (git http-backend). Chaque droit refuse ce qui le dépasse.
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn, spawnSync, execFileSync } = require('node:child_process'), { createDepots, rightOf, commandsOf, verdict, gitconfig } = require('../session-server/depots');
const skip = process.platform === 'win32' ? 'serveur Linux seulement' : false, GIT = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-depots-'))), ENV = { PATH: process.env.PATH, HOME: TMP, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' };
const sh = (dir, ...a) => { const r = spawnSync(GIT, a, { cwd: dir, env: ENV, encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr }; }, far = path.join(TMP, 'far', 'moi', 'site.git');
// git du test attend une réponse de ce même processus : jamais bloquant
const git = (dir, ...a) => new Promise(ok => { const p = spawn(GIT, ['-c', 'http.extraHeader=' + HEAD, '-c', 'http.followRedirects=false', ...a], { cwd: dir, env: ENV }); let out = '', err = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; }); p.on('close', c => ok({ ok: c === 0, out: out.trim(), err })); });
let hub, door, BASE, rights = {}, seen = [], broken = false, isPublic = false, w, pause = null; const KEY = 'k'.repeat(64), HEAD = 'Authorization: Basic ' + Buffer.from('kalyxo:' + KEY).toString('base64'), STATE = path.join(TMP, 'etat'); const listen = s => new Promise(r => { s.listen(0, '127.0.0.1', () => r(s.address().port)); });

before(async () => {
  if (skip) return;
  fs.mkdirSync(far, { recursive: true }); sh(far, 'init', '-q', '--bare', '-b', 'main'); sh(far, 'config', 'http.receivepack', 'true'); w = path.join(TMP, 'w'); fs.mkdirSync(w); sh(w, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(w, 'a'), '1\n'); sh(w, 'add', '.'); sh(w, 'commit', '-qm', 'un'); sh(w, 'push', '-q', far, 'main');
  hub = http.createServer((q, r) => { // faux GitHub : accès exigé
    const u = new URL(q.url, 'http://x'), token = Buffer.from((q.headers.authorization || '').slice(6), 'base64').toString(); seen.push(`${q.method} ${u.pathname}${u.search} ${token}`); if (!(isPublic && !token) && !/^x-access-token:(?:lire|ecrire)$/.test(token)) { r.writeHead(401); return void r.end(); }
    const p = spawn(GIT, ['http-backend'], { env: { ...ENV, GIT_PROJECT_ROOT: path.join(TMP, 'far'), GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: u.pathname, QUERY_STRING: u.search.slice(1), REQUEST_METHOD: q.method, CONTENT_TYPE: q.headers['content-type'] || '', HTTP_CONTENT_ENCODING: q.headers['content-encoding'] || '', GIT_PROTOCOL: q.headers['git-protocol'] || '', REMOTE_USER: 'x' } });
    q.pipe(p.stdin); p.stdin.on('error', () => { }); const all = []; p.stdout.on('data', d => all.push(d)); p.on('close', () => { const b = Buffer.concat(all), i = b.indexOf('\r\n\r\n'), h = Object.fromEntries(b.toString('latin1', 0, i).split('\r\n').map(l => l.split(': '))); r.writeHead(Number.parseInt(h.Status, 10) || 200, { 'content-type': h['Content-Type'] }); r.end(b.subarray(i + 4)); });
  });
  fs.mkdirSync(STATE); door = createDepots({ state: STATE, free: 0, key: KEY, git: GIT, upstream: `http://127.0.0.1:${await listen(hub)}`, rights: async () => { if (broken) throw new Error('coupé'); return rights; }, access: async (repo, write) => { assert.equal(repo, 'moi/site'); if (write && pause) await pause(); return write ? 'ecrire' : 'lire'; } });
  BASE = `http://127.0.0.1:${await listen(door)}/github.com/moi/site.git`;
});
after(() => { for (const s of [hub, door]) { s?.closeAllConnections(); s?.close(); } fs.rmSync(TMP, { recursive: true, force: true }); });
const say = (u, h = {}, o = {}) => fetch(u, { redirect: 'manual', ...o, headers: { authorization: HEAD.slice(15), ...h } }), left = () => fs.readdirSync(STATE).filter(f => !f.endsWith('site.git'));
const head = ref => sh(far, 'rev-parse', '-q', '--verify', ref).out, set = (level, more = {}) => { rights = { 'Moi/Site': { level, ...more } }; };
let k = 0; const change = async () => { fs.writeFileSync(path.join(w, 'a'), `${++k}\n`); sh(w, 'commit', '-qam', `c${k}`); return sh(w, 'rev-parse', 'HEAD').out; };

test('aucun droit, droits illisibles ou valeur inconnue : aucun accès donné, seulement ce qui est public', { skip }, async () => {
  for (const r of [{}, { 'moi/site': { level: 0 } }, { 'moi/site': { level: '3' } }, { 'moi/autre': { level: 3 } }]) { rights = r; seen = []; const x = await git(TMP, 'ls-remote', BASE); assert.equal(x.ok, false); assert.match(x.err, /404|not found/); assert.ok(seen.length && seen.every(l => l.endsWith(' ')), 'jamais un accès'); assert.match(await (await say(BASE + '/info/refs?service=git-upload-pack')).text(), /aucun droit.*Mon compte/); }
  isPublic = true; rights = {}; seen = []; const c = path.join(TMP, 'public'), pub = await git(TMP, 'clone', '-q', BASE, c); assert.ok(pub.ok, pub.err); assert.ok(seen.every(l => l.endsWith(' '))); isPublic = false;
  broken = true; assert.equal((await git(TMP, 'ls-remote', BASE)).ok, false); broken = false;
  for (const bad of ['/github.com/moi/../x/info/refs?service=git-upload-pack', '/gitlab.com/moi/site/info/refs?service=git-upload-pack', '/github.com/moi/site/info/refs?service=autre', '/github.com/moi/site/HEAD']) assert.ok((await say(new URL(bad, BASE))).status >= 403);
});
test('lire : clone avec un accès de lecture ; envoyer est refusé, avec où changer le droit', { skip }, async () => {
  set(1); seen = []; const c = path.join(TMP, 'clone'); const r = await git(TMP, 'clone', '-q', BASE, c); assert.ok(r.ok, r.err); assert.equal(fs.readFileSync(path.join(c, 'a'), 'utf8'), '1\n'); assert.ok(seen.length && seen.every(l => l.endsWith(':lire')));
  await change(); assert.equal((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/kalyxo/x')).ok, false); assert.equal(head('refs/heads/kalyxo/x'), '');
  assert.match(await (await say(BASE + '/info/refs?service=git-receive-pack')).text(), /lecture seule.*Mon compte/);
});
test('proposer : une branche kalyxo/…, et sa suite ; jamais main, une étiquette, une suppression ni un historique réécrit', { skip }, async () => {
  set(2); const main = head('main'), a = await change(), ok = await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/kalyxo/idee'); assert.ok(ok.ok, ok.err); assert.equal(head('refs/heads/kalyxo/idee'), a); const b = await change(); assert.ok((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/kalyxo/idee')).ok); assert.equal(head('refs/heads/kalyxo/idee'), b);
  for (const spec of ['HEAD:refs/heads/main', 'HEAD:refs/tags/v9.9.9', ':refs/heads/kalyxo/idee', 'HEAD:refs/heads/autre', `+${a}:refs/heads/kalyxo/idee`]) assert.equal((await git(w, 'push', '-q', BASE, spec)).ok, false, spec);
  assert.match((await git(w, 'push', BASE, 'HEAD:refs/heads/main')).err, /Proposer/); assert.deepEqual([head('main'), head('refs/heads/kalyxo/idee'), sh(far, 'tag').out], [main, b, '']);
  await change(); assert.equal((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/kalyxo/deux', 'HEAD:refs/heads/main')).ok, false); assert.equal(head('refs/heads/kalyxo/deux'), '', 'tout ou rien');
});
test('écrire : les branches de travail ; main, envoi forcé et suppression seulement si c’est coché', { skip }, async () => {
  set(3); const a = await change(); assert.ok((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/travail')).ok); const b = await change(); assert.ok((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/travail')).ok);
  for (const spec of ['HEAD:refs/heads/main', `+${a}:refs/heads/travail`, ':refs/heads/travail', 'HEAD:refs/tags/v1']) assert.equal((await git(w, 'push', '-q', BASE, spec)).ok, false, spec); assert.equal(head('refs/heads/travail'), b);
  set(3, { main: true }); assert.ok((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/main')).ok); assert.equal(head('main'), b); assert.equal((await git(w, 'push', '-q', BASE, `+${a}:refs/heads/main`)).ok, false);
  set(3, { force: true }); assert.ok((await git(w, 'push', '-q', BASE, `+${a}:refs/heads/travail`)).ok); assert.equal(head('refs/heads/travail'), a); set(3, { del: true }); assert.ok((await git(w, 'push', '-q', BASE, ':refs/heads/travail')).ok); assert.equal(head('refs/heads/travail'), '');
  set(1); assert.equal((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/encore')).ok, false, 'droit retiré : tout de suite');
});
test('sans la clé des sessions, ou par une page web : rien, même en lecture ; aucune redirection', { skip }, async () => {
  set(3); const u = BASE + '/info/refs?service=git-upload-pack'; assert.equal((await fetch(u)).status, 403); assert.equal((await say(u, { authorization: 'Basic ' + Buffer.from('kalyxo:x').toString('base64') })).status, 403); assert.equal((await say(u)).status, 200);
  assert.equal((await say(BASE + '/git-receive-pack', { 'content-type': 'text/plain' }, { method: 'POST', body: '0000' })).status, 415); set(0); assert.equal((await say(u)).status, 404);
});
test('droit baissé pendant l’envoi : il compte ; envois refusés : rien ne reste sur le disque ; copie abîmée : refaite seule', { skip }, async () => {
  set(3, { main: true }); const was = head('main'); await change(); pause = async () => { pause = null; set(2); }; assert.equal((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/main')).ok, false); assert.equal(head('main'), was);
  const size = () => execFileSync('du', ['-sk', STATE], { encoding: 'utf8' }).split('\t')[0] * 1; const before = size(); fs.writeFileSync(path.join(w, 'gros'), require('node:crypto').randomBytes(3e6)); sh(w, 'add', '.'); sh(w, 'commit', '-qm', 'gros'); for (let i = 0; i < 3; i++) assert.equal((await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/main')).ok, false); assert.ok(size() - before < 500, `${size() - before} Ko`); assert.deepEqual(left(), []);
  const dir = path.join(STATE, 'moi__site.git'); fs.rmSync(path.join(dir, 'HEAD')); fs.writeFileSync(path.join(dir, 'config'), 'abîmé ['); const r = await git(w, 'push', '-q', BASE, 'HEAD:refs/heads/kalyxo/apres'); assert.ok(r.ok, r.err); assert.equal(head('refs/heads/kalyxo/apres'), sh(w, 'rev-parse', 'HEAD').out); assert.deepEqual(left(), []);
});
test('règles sans réseau : cases lues strictement, envois trafiqués refusés', () => {
  assert.deepEqual(rightOf({ 'a/b': { level: 2, main: true, force: true, del: true } }, 'A/B'), { level: 2, main: false, force: false, del: false }); assert.equal(rightOf(null, 'a/b').level, 0);
  const o = '1'.repeat(40), n = '2'.repeat(40), line = s => (s.length + 4).toString(16).padStart(4, '0') + s, r3 = { level: 3, main: false, force: true, del: true };
  assert.deepEqual(commandsOf(Buffer.from(line(`${o} ${n} refs/heads/x\0report-status`) + '0000PACK')), { list: [{ old: o, now: n, ref: 'refs/heads/x' }], caps: 'report-status', end: line(`${o} ${n} refs/heads/x\0report-status`).length + 4 });
  for (const bad of ['', 'zzzz', line(`push-cert\0x`) + '0000', line(`${o} ${n} refs/heads/a b`) + '0000', line(`${o} ${n}`) + '0000', 'ffff']) assert.throws(() => commandsOf(Buffer.from(bad)), /illisible/);
  for (const ref of ['refs/heads/main', 'refs/heads/a..b', 'refs/heads/-x', 'refs/heads/x.lock', 'refs/pull/1/head', 'refs/heads/a//b', 'HEAD']) assert.ok(verdict({ old: o, now: n, ref }, r3, 'main'), ref); assert.equal(verdict({ old: o, now: n, ref: 'refs/heads/ok' }, r3, 'main'), '');
});
test('réglages git des sessions : seulement les dépôts réglés ; rien d’injecté par un nom', { skip }, () => {
  const f = path.join(TMP, 'gc'); fs.writeFileSync(f, gitconfig([{ repo: 'Moi/Site', level: 1 }, { repo: 'x/y"]\n[alias]', level: 3 }], 'http://10.0.0.1:7', KEY)); const say = u => spawnSync(GIT, ['ls-remote', '--get-url', u], { env: { ...ENV, GIT_CONFIG_GLOBAL: f }, encoding: 'utf8' }).stdout.trim();
  for (const u of ['https://github.com/moi/site.git', 'git@github.com:moi/site.git']) assert.equal(say(u), 'http://10.0.0.1:7/github.com/moi/site.git'); assert.equal(say('https://github.com/Moi/Site'), 'http://10.0.0.1:7/github.com/Moi/Site'); assert.equal(say('https://github.com/autre/public'), 'https://github.com/autre/public'); assert.equal(fs.readFileSync(f, 'utf8').includes('alias'), false);
});
const zero = '0'.repeat(40), ligne = s => (s.length + 4).toString(16).padStart(4, '0') + s, packOf = (...shas) => spawnSync(GIT, ['pack-objects', '--stdout', '-q'], { cwd: w, env: ENV, input: shas.join('\n') + '\n', maxBuffer: 1e9 }).stdout;
const envoi = (cmds, pack, fin = '0000') => say(BASE + '/git-receive-pack', { 'content-type': 'application/x-git-receive-pack-request', connection: 'close' }, { method: 'POST', body: Buffer.concat([...cmds.map((c, i) => Buffer.from(ligne(c + (i ? '' : '\0report-status')))), Buffer.from(fin), pack]) });
const propre = () => { sh(w, 'fetch', '-q', far, 'main'); sh(w, 'checkout', '-q', '-f', '-B', 'main', 'FETCH_HEAD'); sh(w, 'clean', '-qfd'); };

test('envoi incomplet, tronqué ou trafiqué : rien n’arrive, même avec tous les droits', { skip }, async () => {
  propre(); set(3, { main: true, force: true, del: true }); const c = await change(), tree = sh(w, 'rev-parse', 'HEAD^{tree}').out, blob = sh(w, 'rev-parse', 'HEAD:a').out, main = head('main'), full = packOf(c, tree, blob), one = `${zero} ${c} refs/heads/piege`;
  for (const [nom, cmds, pack] of [['sans dossier ni fichiers', [one], packOf(c)], ['sans le fichier', [one], packOf(c, tree)], ['aucun objet', [one], Buffer.alloc(0)], ['tronqué', [one], full.subarray(0, -25)], ['un fichier à la place d’un commit', [`${zero} ${blob} refs/heads/piege`], full], ['deux fois la même branche', [one, `${zero} ${main} refs/heads/piege`], full]]) {
    assert.doesNotMatch(await (await envoi(cmds, pack)).text(), /ok refs/, nom); assert.equal(head('refs/heads/piege'), '', nom); // eslint-disable-line no-await-in-loop -- l'un après l'autre
  }
  // fausse fin de liste, puis une commande cachée vers main et une étiquette
  const cache = Buffer.from(ligne(`${main} ${c} refs/heads/main`) + ligne(`${zero} ${c} refs/tags/v9`) + '0000');
  for (const fin of ['0000', '0zzz', '0x00', '0 00', '0001', '0002', '0004']) { await (await envoi([one], Buffer.concat([cache, full]), fin)).text(); assert.deepEqual([head('main'), sh(far, 'tag').out, head('refs/heads/piege')], [main, '', ''], fin); } // eslint-disable-line no-await-in-loop -- l'un après l'autre
  assert.deepEqual(left(), []);
});
test('droit baissé pendant une réception lente : il compte', { skip }, async () => {
  const lent = http.createServer((q, r) => { const all = []; q.on('data', d => all.push(d)); q.on('end', async () => {
    const b = Buffer.concat(all), h = { ...q.headers, host: new URL(BASE).host }; delete h['content-length']; const out = http.request(new URL(q.url, BASE), { method: q.method, headers: h }, x => { r.writeHead(x.statusCode, x.headers); x.pipe(r); });
    if (q.method === 'POST' && b.length > 4) { out.write(b.subarray(0, 10)); await new Promise(z => { setTimeout(z, 400); }); set(2); out.end(b.subarray(10)); } else out.end(b);
  }); });
  try { propre(); set(3, { main: true }); const main = head('main'); await change(); assert.equal((await git(w, 'push', '-q', `http://127.0.0.1:${await listen(lent)}/github.com/moi/site.git`, 'HEAD:refs/heads/main')).ok, false); assert.equal(head('main'), main); } finally { lent.closeAllConnections(); lent.close(); }
});
test('dépôt sans droit : la clé des sessions ne part jamais ailleurs', { skip }, async () => {
  set(0); const r = await say(BASE + '/info/refs?service=git-upload-pack'); assert.notEqual(r.status, 302, 'après une redirection, git garde l’en-tête pour les demandes suivantes');
});
test('dossier de réception impossible à créer : la place n’est pas perdue', { skip }, async () => {
  const vrai = fs.mkdtempSync, codes = []; let n = 0; fs.mkdtempSync = (...a) => { if (String(a[0]).includes('recu-') && n++ < 2) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); return vrai(...a); };
  try { set(3); for (let i = 0; i < 4; i++) codes.push((await say(BASE + '/git-receive-pack', { 'content-type': 'application/x-git-receive-pack-request', connection: 'close' }, { method: 'POST', body: '0000' })).status); } finally { fs.mkdtempSync = vrai; } // eslint-disable-line no-await-in-loop -- l'un après l'autre
  assert.deepEqual(codes.slice(2), [200, 200]);
});
