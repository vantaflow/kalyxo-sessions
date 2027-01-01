'use strict';
// Mise en ligne automatique (session-server/enligne.js) : un vrai dépôt, de faux services et un faux Kalyxo ; rien n'est lancé en administrateur.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process'), { deployer } = require('../session-server/enligne');
const skip = process.platform === 'win32' ? 'serveur Linux seulement' : false, ME = 'moi@exemple.test', PAGE = 'sync-worker/src/account-page.js';
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
async function bench(t) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-enligne-'))), p = (...n) => path.join(d, ...n), x = { p, calls: [], said: [], sessions: [], moving: 0, waiting: 0, broken: new Set(), fail: () => false };
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: p('gitconfig') }; fs.writeFileSync(p('gitconfig'), `[user]\n\tname = moi\n\temail = ${ME}\n[init]\n\tdefaultBranch = main\n`);
  x.git = (...a) => execFileSync('git', a, { cwd: p('w'), env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); for (const n of ['w', 'etat', 'opt/versions/depart/node_modules']) fs.mkdirSync(p(n), { recursive: true });
  x.commit = (v, more = {}) => { for (const [f, text] of Object.entries({ 'server.js': v, 'package.json': '{}', 'package-lock.json': '{}', ...more })) { fs.mkdirSync(path.dirname(p('w', f)), { recursive: true }); fs.writeFileSync(p('w', f), text); } for (const f of ['bin', 'lib', 'public', 'scripts', 'plugin', 'session-server']) { fs.mkdirSync(p('w', f), { recursive: true }); fs.writeFileSync(p('w', f, 'x'), 'x'); } for (const f of ['hook.js', 'statusline.js']) fs.writeFileSync(p('w', f), ''); if (!fs.existsSync(p('w', PAGE))) { fs.mkdirSync(path.dirname(p('w', PAGE)), { recursive: true }); fs.writeFileSync(p('w', PAGE), 'page 0\n'); } x.git('add', '-A'); x.git('commit', '-qm', v); return x.git('rev-parse', 'HEAD'); };
  x.git('init', '-q'); x.first = x.commit('v0'); fs.writeFileSync(p('opt/versions/depart/server.js'), 'v0'); fs.symlinkSync('versions/depart', p('opt/courant')); fs.writeFileSync(p('page.js'), 'page 0\n'); fs.writeFileSync(p('etat/etat.json'), JSON.stringify({ sha: x.first }));
  x.state = () => JSON.parse(fs.readFileSync(p('etat/etat.json'), 'utf8')); x.live = () => fs.readFileSync(p('opt/courant/server.js'), 'utf8'); x.halves = () => fs.readdirSync(p('opt/versions')).filter(n => n.startsWith('.nouveau-'));
  // Kalyxo : la version en service répond, sauf celles de « broken » (sa page s'affiche, ses sessions non)
  const app = http.createServer((q, r) => { if (x.master && q.url !== '/' && q.headers['sec-fetch-mode']) { r.writeHead(423); return r.end('{}'); } if (q.url === '/') return r.end('<html><meta name="csm-token" content="jeton"></html>'); if (x.broken.has(x.live())) { r.writeHead(500); return r.end('{}'); } r.end(JSON.stringify(q.url === '/api/sessions' ? x.sessions : { moving: x.moving, waiting: x.waiting })); });
  const sync = http.createServer((q, r) => { if (q.url === '/compte') { r.writeHead(301, { Location: '/page' }); return r.end(); } return r.end(q.url === '/health' ? '{"ok":true}' : '<html></html>'); }), api = http.createServer((q, r) => r.end(JSON.stringify({ workflow_runs: x.git('rev-list', 'main').split('\n').map(h => ({ head_sha: h, status: 'completed', conclusion: 'success' })) })));
  const [A, S, G] = await Promise.all([app, sync, api].map(listen)); t.after(() => { for (const s of [app, sync, api]) { s.closeAllConnections(); s.close(); } fs.rmSync(d, { recursive: true, force: true }); });
  const run = (cmd, args, opt = {}) => { const line = [path.basename(cmd), ...args].join(' '); x.calls.push(line); if (x.fail(line)) throw new Error('refusé'); if (/^(?:systemctl|chown|csm-dire|nsenter)/.test(line)) { if (line.startsWith('csm-dire')) x.said.push(args[0]); return ''; } return execFileSync(cmd, args, { encoding: 'utf8', env, maxBuffer: 1e8, ...opt }); };
  x.pass = (more = {}) => deployer({ state: p('etat'), source: p('w'), api: G, email: ME, app: A, sync: S, page: p('page.js'), opt: p('opt'), run, pause: 5, spare: 0, ...more })(); return x;
}
test('installée quand rien ne travaille ; jamais pendant un tour, un envoi ou un retour de session', { skip }, async t => {
  const x = await bench(t); x.commit('v1'); x.sessions = [{ status: 'working' }]; await x.pass(); assert.equal(x.live(), 'v0'); x.sessions = [{ status: 'idle' }]; x.moving = 1; await x.pass(); assert.equal(x.live(), 'v0', 'envoi en cours'); x.moving = 0; await x.pass(); assert.equal(x.live(), 'v1'); assert.equal(x.state().sha, x.git('rev-parse', 'HEAD'));
});
test('nouvelle version dont la page s’affiche mais pas les sessions : l’ancienne revient', { skip }, async t => {
  const x = await bench(t); const bad = x.commit('casse'); x.broken.add('casse'); await x.pass(); assert.equal(x.live(), 'v0'); assert.equal(x.state().refuse, bad); assert.ok(x.calls.filter(c => c === 'systemctl restart kalyxo').length === 2);
});
test('question en attente ou commande en fond : la mise à jour patiente, pas pour toujours', { skip }, async t => {
  const x = await bench(t); x.commit('v1'); x.waiting = 1; await x.pass(); assert.equal(x.live(), 'v0'); await x.pass({ othersWait: 0 }); assert.equal(x.live(), 'v1');
});
test('coupée entre la bascule et le contrôle : au passage suivant, une version cassée laisse revenir la vraie ancienne', { skip }, async t => {
  const x = await bench(t); const bad = x.commit('casse'); x.broken.add('casse'); let cut = true; x.fail = l => cut && l === 'systemctl restart kalyxo'; await x.pass(); cut = false;
  assert.equal(x.live(), 'casse', 'basculée, jamais contrôlée'); for (let i = 0; i < 6; i++) await x.pass(); assert.equal(x.live(), 'v0'); assert.equal(x.state().refuse, bad); assert.equal(x.state().precedent, undefined);
});
test('serveur de synchro changé : pas installé d’ici, mais dit', { skip }, async t => {
  const x = await bench(t); x.commit('v1', { 'sync-worker/src/index.js': 'x' }); await x.pass(); assert.equal(x.live(), 'v1'); assert.ok(x.said.some(l => /synchro non changée/.test(l)), x.said.join());
});
test('mot de passe maître posé : pas prise pour une fenêtre, donc ni muette, ni mise à jour pendant un travail', { skip }, async t => {
  const x = await bench(t); x.master = true; x.commit('v1'); x.sessions = [{ status: 'working' }]; for (let i = 0; i < 6; i++) await x.pass(); assert.equal(x.live(), 'v0'); assert.ok(!x.state().muet && !x.state().refuse); x.sessions = []; await x.pass(); assert.equal(x.live(), 'v1');
});
test('version en service cassée : sa correction s’installe quand même, après plusieurs passages muets', { skip }, async t => {
  const x = await bench(t); x.broken.add('v0'); x.commit('v1'); for (let i = 1; i < 5; i++) { await x.pass(); assert.equal(x.live(), 'v0', `passage ${i}`); } await x.pass(); assert.equal(x.live(), 'v1'); await x.pass(); assert.ok(!x.state().muet);
});
test('installation ratée : aucun reste ne s’empile ; disque plein : rien n’est commencé', { skip }, async t => {
  const x = await bench(t); x.commit('v1'); fs.mkdirSync(x.p('opt/versions/.nouveau-vieux')); x.fail = l => l.startsWith('chown'); for (let i = 0; i < 3; i++) await x.pass(); assert.deepEqual(x.halves(), []); assert.equal(x.live(), 'v0');
  x.fail = () => false; await x.pass({ spare: Infinity }); assert.equal(x.live(), 'v0'); assert.deepEqual(x.halves(), []); await x.pass(); assert.equal(x.live(), 'v1'); assert.deepEqual(x.halves(), []);
});
test('application installée à la main : la suite s’installe, et la page Mon compte aussi, même changée entre-temps', { skip }, async t => {
  const x = await bench(t), hand = x.commit('v1', { [PAGE]: 'page 1\n' }); fs.writeFileSync(x.p('etat/etat.json'), JSON.stringify({ sha: hand, page: x.first })); const next = x.commit('v2'); await x.pass(); assert.equal(x.live(), 'v2'); assert.equal(fs.readFileSync(x.p('page.js'), 'utf8'), 'page 1\n'); assert.deepEqual([x.state().sha, x.state().page], [next, undefined]);
});
test('commit d’une archive de git, lu comme le fait deployer.sh', { skip }, async t => {
  const x = await bench(t), sh = fs.readFileSync(path.join(__dirname, '..', 'session-server', 'deploy', 'deployer.sh'), 'utf8'); execFileSync('git', ['archive', '--format=tar.gz', '-o', x.p('a.tgz'), 'HEAD'], { cwd: x.p('w') }); fs.writeFileSync(x.p('etat.json'), JSON.stringify({ sha: 'a'.repeat(40) }));
  const part = sh.slice(sh.indexOf('E=/var/lib'), sh.indexOf('# espaces d')).replace('/var/lib/kalyxo-enligne/etat.json', x.p('etat.json')); assert.ok(part.length > 100); const r = spawnSync('sh', ['-eu', '-c', part, 'sh', x.p('a.tgz')], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); const s = JSON.parse(fs.readFileSync(x.p('etat.json'), 'utf8')); assert.deepEqual([s.sha, s.page], [x.first, 'a'.repeat(40)]);
});
test('sonde : une commande en fond ou une demande programmée garde l’espace éveillé, sans retarder une mise à jour', { skip }, async () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'session-server', 'sonde.js'), 'utf8'); let sessions = [], schedules = []; const s = http.createServer((q, r) => r.end(q.headers['sec-fetch-mode'] ? 'pris pour une fenêtre' : q.url === '/' ? '<meta name="csm-token" content="j">' : JSON.stringify(q.url === '/api/sessions' ? sessions : schedules))), base = await listen(s), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-sonde-')), file = path.join(dir, 'sonde.js'); fs.writeFileSync(file, code.replace('http://127.0.0.1:7890', base));
  const ask = what => new Promise(ok => { require('node:child_process').execFile(process.execPath, [file, ...(what ? [what] : [])], (e, out) => ok(out)); });
  try { const both = async () => [await ask(''), await ask('dormir')]; assert.deepEqual(await both(), ['non', 'non']); sessions = [{ status: 'idle', bgShells: 1 }]; assert.deepEqual(await both(), ['non', 'oui']); sessions = []; schedules = [{ enabled: true, next: 5 }]; assert.deepEqual(await both(), ['non', 'oui']); schedules = [{ enabled: false, next: 0 }]; assert.deepEqual(await both(), ['non', 'non']); sessions = [{ status: 'working' }]; assert.deepEqual(await both(), ['oui', 'oui']); } finally { s.closeAllConnections(); s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
