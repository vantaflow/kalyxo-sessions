'use strict';
// Gros téléchargements (lib/fetchfile.js) : vérifiés, jamais d'attente sans fin, rien ne reste après un échec ; modèle de la
// recherche par le sens pas redemandé en boucle ; entrée en ligne refusée, retenue au lieu d'épuiser les essais de la maison.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), crypto = require('node:crypto');
const { fetchFile } = require('../lib/fetchfile');

const sha = b => crypto.createHash('sha256').update(b).digest('hex'), DATA = crypto.randomBytes(300 * 1024);
async function serve(handler) {
  const srv = http.createServer(handler); await new Promise(ok => { srv.listen(0, '127.0.0.1', ok); });
  return { url: `http://127.0.0.1:${srv.address().port}`, end: () => { srv.closeAllConnections(); srv.close(); } };
}
const folder = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kx-tel-')));

test('téléchargement : bon fichier posé, avancée dite ; altéré, absent, sans place, muet ou arrêté : erreur, et rien ne reste', async () => {
  const dir = folder(), to = path.join(dir, 'gros.bin');
  const s = await serve((q, r) => {
    if (q.url === '/absent') { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'content-length': DATA.length });
    if (q.url === '/muet') r.write(DATA.subarray(0, 1000)); else r.end(DATA);
  });
  try {
    const seen = []; await fetchFile(s.url + '/bon', to, sha(DATA), { onProgress: f => seen.push(f) });
    assert.ok(fs.readFileSync(to).equals(DATA)); assert.equal(seen.at(-1), 1); fs.rmSync(to);
    const ko = (p, want, o = {}) => assert.rejects(fetchFile(s.url + p, to, o.sha || sha(DATA), o), want);
    await ko('/bon', /altéré/, { sha: sha(Buffer.from('autre')) });
    await ko('/absent', /impossible \(404\)/);
    await ko('/bon', /pas assez de place/, { free: () => 1000 });
    await ko('/muet', /plus rien ne vient/, { quiet: 300 });
    const stop = new AbortController(); setTimeout(() => stop.abort(), 150); await ko('/muet', /arrêté/, { signal: stop.signal });
    assert.deepEqual(fs.readdirSync(dir), [], 'rien ne reste');
  } finally { s.end(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('modèle de la recherche par le sens : après un échec, pas redemandé en boucle ; « Tout effacer » n’attend pas le téléchargement', async () => {
  const semantic = require('../lib/memai/semantic'), dir = folder(), before = process.env.CSM_SEMANTIC_URL;
  let asked = 0, mute = false;
  const s = await serve((q, r) => { asked++; if (mute) { r.writeHead(200, { 'content-length': 5e6 }); r.write('x'); } else { r.writeHead(500); r.end(); } });
  process.env.CSM_SEMANTIC_URL = s.url;
  try {
    const m = semantic.model({ dir: path.join(dir, 'a') }), one = {}, two = {};
    assert.equal(await m.prepare(one), false); assert.equal(one.state, 'error'); assert.equal(asked, 1);
    assert.equal(await m.prepare(two), false); assert.equal(two.state, 'error', 'l’échec est dit à celui qui redemande'); assert.equal(asked, 1, 'pas redemandé tout de suite');
    mute = true;
    const n = semantic.model({ dir: path.join(dir, 'b') }), t0 = Date.now(), make = name => semantic.index({ dir: path.join(dir, name), model: n, on: () => true, docs: () => [] }), one2 = make('i1'), two2 = make('i2');
    const going = Promise.all([one2.refresh(), two2.refresh()]);
    while (asked < 2 && Date.now() - t0 < 5000) await new Promise(r => setTimeout(r, 20)); // eslint-disable-line no-await-in-loop -- attente du serveur
    await one2.close(); assert.equal(n.state().state, 'downloading', 'l’autre index l’attend encore'); await two2.close(); await going;
    assert.ok(Date.now() - t0 < 6000, 'arrêté tout de suite'); assert.equal(n.state().state, 'off', 'arrêté par l’utilisateur : pas un échec');
  } finally { s.end(); if (before === undefined) delete process.env.CSM_SEMANTIC_URL; else process.env.CSM_SEMANTIC_URL = before; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('entrée en ligne refusée : retenue, pas redemandée sans cesse ; un nouveau code de synchro est essayé aussitôt', async () => {
  const dir = folder(), hosted = process.env.CSM_SERVER; delete process.env.CSM_SERVER;
  let tries = 0, key = 'ancien-code';
  const s = await serve((q, r) => {
    if (q.url === '/serveur/info') { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ app: s.url })); return; }
    if (q.url === '/serveur/entrer') tries++;
    r.writeHead(401, { 'content-type': 'application/json' }); r.end('{}');
  });
  try {
    const noop = () => { }, ctx = { DATA: dir, route: noop, json: noop, readBody: noop, sessions: new Map(), publicView: noop, persist: noop, broadcast: noop, on: noop, emit: noop, getSettings: () => ({}), setStatus: noop, syncAccess: () => ({ url: s.url, auth: key }) };
    require('../lib/serverlink')(ctx);
    await Promise.all([1, 2, 3].map(() => assert.rejects(ctx.serverCall('GET', '/api/server/state'), /refuse l’entrée/))); assert.equal(tries, 1, 'une entrée à la fois');
    await assert.rejects(ctx.serverCall('GET', '/api/server/state'), /refuse l’entrée/); assert.equal(tries, 1, 'refus retenu');
    key = 'nouveau-code'; await assert.rejects(ctx.serverCall('GET', '/api/server/state')); assert.equal(tries, 2, 'autre code : essayé');
  } finally { s.end(); if (hosted !== undefined) process.env.CSM_SERVER = hosted; fs.rmSync(dir, { recursive: true, force: true }); }
});
