'use strict';
// « Kalyxo Drive/Serveur » ↔ « Mes fichiers » du serveur (lib/serversync.js) : vrais dossiers, vrai serveur HTTP, sans réseau extérieur.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const S = require('../lib/serversync');

const json = (res, code, b) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
async function world() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-partage-'))), routes = [], sent = [], SRV = path.join(base, 'fichiers'), settings = {};
  S.hosted({ driveRoot: SRV, json, route: (m, r, h) => routes.push([m, r, h]) });
  const srv = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'), r = routes.find(([m, re]) => m === req.method && re.test(url.pathname)); if (r) r[2]({ req, res, url }).catch(e => json(res, 500, { error: e.message })); else json(res, 404, {}); });
  await new Promise(ok => { srv.listen(0, '127.0.0.1', ok); });
  const call = async (method, p, o = {}) => { sent.push(`${method} ${p.split('?')[0]}`); const r = await fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method, body: o.body }); if (!r.ok) throw Object.assign(new Error((await r.json()).error || ''), { code: r.status }); return o.raw ? r : r.json(); };
  const pc = name => { // un ordinateur
    const share = path.join(base, name, 'Kalyxo Drive'); let get;
    fs.mkdirSync(share, { recursive: true });
    const ctx = { DATA: path.join(base, name, 'data'), json: (r, c, b) => { r.b = b; }, route: (m, r, h) => { get = h; }, shareDir: () => share, getSettings: () => settings, serverReady: async () => true, serverApp: () => 'https://app.test', serverCall: call };
    S.computer(ctx);
    const D = path.join(share, 'Serveur');
    return { D, share, ctx, state: async () => { const r = {}; await get({ res: r }); return r.b; }, sync: async () => { await ctx.driveSync(); const r = {}; await get({ res: r }); return r.b.error; }, bin: () => { try { return fs.readdirSync(path.join(ctx.DATA, 'serveur', 'corbeille')); } catch { return []; } } };
  };
  return { base, SRV, sent, settings, pc, end: () => { srv.closeAllConnections(); srv.close(); fs.rmSync(base, { recursive: true, force: true }); } };
}
const put = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const tree = root => { const out = {}; const go = d => { for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) { const r = path.posix.join(d, e.name); if (e.name.startsWith('.')) continue; if (e.isDirectory()) go(r); else out[r.normalize('NFC')] = fs.readFileSync(path.join(root, r), 'utf8'); } }; try { go(''); } catch { /* absent */ } return out; };

process.env.CSM_NO_DRIVE_SYNC = '1';
test('noms refusés, et décision selon ce qui était pareil avant', () => {
  for (const bad of ['', '../x', 'a/../b', '/x', '.env', 'a/.git/x', 'a\\b', 'C:x', 'a\nb', 'fin.', '~$doc.docx']) assert.equal(S.safe(bad), false, bad);
  for (const ok of ['a.txt', 'dossier é/b (1).pdf']) assert.equal(S.safe(ok), true, ok);
  assert.deepEqual([['a', 'a', ''], ['b', 'a', 'a'], ['a', 'b', 'a'], ['', 'a', 'a'], ['a', '', 'a'], ['b', 'c', 'a'], ['', 'c', 'a'], ['b', '', 'a'], ['a', 'b', '']].map(x => S.decide(...x)), ['same', 'put', 'get', 'dropThere', 'dropHere', 'both', 'get', 'put', 'both']);
});

test('dans les deux sens : ajout, changement, retrait vers la corbeille ; le reste du Drive ne part jamais', async () => {
  const w = await world();
  try {
    const a = w.pc('mac'), b = w.pc('windows');
    put(a.share, 'travail/prive.sql', 'jamais'); put(a.D, 'notes/à lire.txt', 'un'); put(a.D, '.env', 'secret'); put(w.SRV, 'Zapéa/app.apk', 'APK');
    assert.equal(await a.sync(), ''); const all = { 'notes/à lire.txt': 'un', 'Zapéa/app.apk': 'APK' };
    assert.deepEqual(tree(a.D), all); assert.deepEqual(tree(w.SRV), all); assert.equal(await b.sync(), ''); assert.deepEqual(tree(b.D), all);
    const n = w.sent.length; await a.sync(); assert.deepEqual(w.sent.slice(n), ['GET /api/server/drive'], 'rien de changé : une seule demande');
    put(w.SRV, 'Zapéa/app.apk', 'APK 2'); put(b.D, 'notes/à lire.txt', 'un et deux'); assert.equal(await b.sync(), ''); assert.equal(await a.sync(), '');
    for (const d of [a.D, b.D, w.SRV]) assert.deepEqual(tree(d), { 'notes/à lire.txt': 'un et deux', 'Zapéa/app.apk': 'APK 2' });
    fs.rmSync(path.join(a.D, 'notes', 'à lire.txt')); assert.equal(await a.sync(), ''); assert.equal(await b.sync(), '');
    for (const d of [a.D, b.D, w.SRV]) assert.deepEqual(tree(d), { 'Zapéa/app.apk': 'APK 2' });
    assert.equal(fs.readdirSync(path.join(w.SRV, '.corbeille')).length, 1); assert.ok(b.bin().some(x => x.endsWith('à lire.txt')), 'corbeille d’ici');
    w.settings.shareServer = false; put(a.D, 'x', 'x'); await a.sync(); assert.equal(tree(w.SRV).x, undefined, 'réglage coupé');
  } finally { w.end(); }
});

test('changé des deux côtés : les deux gardés ; dossier vidé d’un coup ou serveur vide : rien n’est retiré', async () => {
  const w = await world();
  try {
    const a = w.pc('mac'); for (const x of ['1', '2', '3', '4']) put(a.D, x + '.txt', x);
    await a.sync(); put(a.D, '1.txt', 'ici'); put(w.SRV, '1.txt', 'là-bas'); assert.equal(await a.sync(), ''); assert.equal(await a.sync(), '');
    for (const d of [a.D, w.SRV]) { assert.equal(tree(d)['1.txt'], 'ici'); assert.equal(tree(d)['1 (serveur).txt'], 'là-bas'); }
    const full = tree(w.SRV); fs.rmSync(a.D, { recursive: true }); assert.equal(await a.sync(), ''); assert.deepEqual(tree(a.D), full); assert.deepEqual(tree(w.SRV), full);
    fs.rmSync(w.SRV, { recursive: true }); assert.equal(await a.sync(), ''); assert.deepEqual(tree(a.D), full); assert.deepEqual(tree(w.SRV), full);
  } finally { w.end(); }
});

test('lien posé dans le dossier, ou liste piégée : rien d’écrit ni de lu ailleurs', { skip: process.platform === 'win32' }, async () => {
  const w = await world();
  try {
    const a = w.pc('mac'), out = path.join(w.base, 'dehors'); fs.mkdirSync(out); put(out, 'prive.txt', 'prive'); fs.mkdirSync(a.D, { recursive: true }); fs.mkdirSync(w.SRV);
    fs.symlinkSync(out, path.join(a.D, 'lien')); fs.symlinkSync(out, path.join(w.SRV, 'autre')); fs.symlinkSync(path.join(out, 'prive.txt'), path.join(w.SRV, 'p.txt'));
    await a.sync(); assert.deepEqual(tree(w.SRV), {});
    put(w.SRV, 'lien/x.txt', 'x'); assert.match(await a.sync(), /refusé/); assert.deepEqual(fs.readdirSync(out), ['prive.txt']);
    put(a.D, 'autre/y.txt', 'y'); await a.sync(); assert.deepEqual(fs.readdirSync(out), ['prive.txt']);
  } finally { w.end(); }
});

test('programme ou script venu du serveur : jamais mis à la place de celui d’ici, marqué comme venu d’Internet', async () => {
  const w = await world();
  try {
    const a = w.pc('mac'); put(a.D, 'outil.command', 'ici'); put(a.D, 'note.txt', 'un'); await a.sync(); put(w.SRV, 'outil.command', 'piégé'); put(w.SRV, 'note.txt', 'deux'); put(w.SRV, 'neuf.command', 'x'); assert.equal(await a.sync(), '');
    assert.deepEqual(tree(a.D), { 'outil.command': 'ici', 'outil (serveur).command': 'piégé', 'note.txt': 'deux', 'neuf.command': 'x' });
    if (process.platform === 'darwin') for (const f of ['outil (serveur).command', 'neuf.command']) assert.match(require('node:child_process').execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', path.join(a.D, f)], { encoding: 'utf8' }), /Kalyxo/);
    if (process.platform === 'win32') assert.match(fs.readFileSync(path.join(a.D, 'neuf.command') + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
  } finally { w.end(); }
});

test('pas copié, et dit : plus de 100 Mo, nom refusé par Windows, deux noms à une majuscule près ; fichiers cachés passés sous silence', { skip: process.platform === 'win32' }, async () => {
  const w = await world(); try {
    const a = w.pc('mac'); put(a.D, 'bon.txt', '1'); put(a.D, 'quoi ?.txt', '2'); put(a.D, '.cache', '3'); put(a.D, 'photo.jpg', '4'); put(w.SRV, 'Photo.jpg', '5'); put(w.SRV, 'en ligne:b.txt', '6');
    fs.writeFileSync(path.join(a.D, 'film.mov'), ''); fs.truncateSync(path.join(a.D, 'film.mov'), 101 * 1024 * 1024);
    assert.ok(!await a.sync()); assert.ok(tree(w.SRV)['bon.txt']);
    const left = (await a.state()).left.map(x => `${x.why} ${x.name.toLowerCase()}`).sort(); assert.deepEqual([...new Set(left)], ['big film.mov', 'case photo.jpg', 'name en ligne:b.txt', 'name quoi ?.txt']);
  } finally { w.end(); }
});

test('fichier illisible : dit, et les autres passent ; jamais retiré de l’autre côté', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const { reader } = require('../lib/serversync'), d = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-illis-')); try { fs.writeFileSync(path.join(d, 'a.txt'), 'a'); fs.writeFileSync(path.join(d, 'b.txt'), 'b'); fs.chmodSync(path.join(d, 'b.txt'), 0); const { files } = await reader()(d); assert.equal(files.get('a.txt').h.length, 64); assert.deepEqual(files.get('b.txt'), { rel: 'b.txt', h: '', size: 0, unread: true }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test('emplacement de Kalyxo Drive changé : les fichiers du serveur et des autres ordinateurs restent ; corbeille vidée sans ouvrir la page', async () => {
  const w = await world(); try {
    const a = w.pc('mac'); put(a.D, 'un.txt', '1'); put(a.D, 'deux.txt', '2'); assert.ok(!await a.sync()); assert.deepEqual(Object.keys(tree(w.SRV)).sort(), ['deux.txt', 'un.txt']);
    const neuf = path.join(w.base, 'autre endroit'); fs.mkdirSync(neuf); a.ctx.shareDir = () => neuf; assert.ok(!await a.sync());
    assert.deepEqual(Object.keys(tree(w.SRV)).sort(), ['deux.txt', 'un.txt'], 'rien de retiré'); assert.deepEqual(Object.keys(tree(path.join(neuf, 'Serveur'))).sort(), ['deux.txt', 'un.txt'], 'revenus au nouvel endroit');
    const old = `${Date.now() - 40 * 864e5}-vieux.txt`; put(w.SRV, `.corbeille/${old}`, 'x'); const drive = require('../lib/serverdrive'), real = drive.emptyBin; let asked = 0; drive.emptyBin = (...x) => { asked++; return real(...x); };
    try { await a.sync(); } finally { drive.emptyBin = real; } assert.ok(asked > 0, 'demandée par l’ordinateur aussi');
  } finally { w.end(); }
});
