'use strict';
// « Mes fichiers » (lib/serverdrive.js) affichée dans la page Mon compte : cadre permis à cette seule adresse, présentation sans en-tête.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILE = require.resolve('../lib/serverdrive');
function load(compte) {
  const old = process.env.KALYXO_COMPTE;
  if (compte === undefined) delete process.env.KALYXO_COMPTE; else process.env.KALYXO_COMPTE = compte;
  delete require.cache[FILE];
  try { return require(FILE); } finally { delete require.cache[FILE]; if (old === undefined) delete process.env.KALYXO_COMPTE; else process.env.KALYXO_COMPTE = old; }
}
async function headers(D) {
  let h; await D.handle({ method: 'GET' }, { writeHead: (c, v) => { h = v; }, end() {} }, '/fichiers', null, '/absent');
  return h;
}

test('cadre : permis à l’adresse de Mon compte seulement, à personne sans ce réglage', async () => {
  const on = await headers(load('https://sync.exemple.test/compte'));
  assert.match(on['Content-Security-Policy'], /; frame-ancestors https:\/\/sync\.exemple\.test$/);
  assert.equal(on['X-Frame-Options'], undefined);
  for (const bad of [undefined, '', 'http://sync.exemple.test/compte', 'https://a.test; script-src *', '*']) {
    const h = await headers(load(bad));
    assert.match(h['Content-Security-Policy'], /; frame-ancestors 'none'$/, String(bad)); assert.equal(h['X-Frame-Options'], 'DENY');
  }
});
test('dans Mon compte : page sans en-tête, hauteur annoncée à cette seule adresse ; ouverte seule : rien n’est envoyé', () => {
  const run = framed => {
    const sent = [], classes = [], node = () => ({ addEventListener() {}, append() {}, replaceChildren() {}, value: '' });
    const ctx = { document: { getElementById: node, createElement: node, querySelector: () => ({ getBoundingClientRect: () => ({ height: 321.4 }) }), documentElement: { classList: { add: c => classes.push(c) } } }, fetch: () => new Promise(() => {}), setInterval() {}, ResizeObserver: class { constructor(f) { this.f = f; } observe() { this.f(); } } };
    ctx.window = ctx; ctx.parent = framed ? { postMessage: (m, to) => sent.push([{ ...m }, to]) } : ctx;
    vm.runInNewContext(load('https://sync.exemple.test/compte').SCRIPT, ctx);
    return { sent, classes };
  };
  assert.deepEqual(run(true), { sent: [[{ t: 'kalyxo-fichiers', h: 322 }, 'https://sync.exemple.test']], classes: ['cadre'] });
  assert.deepEqual(run(false), { sent: [], classes: [] });
});
test('liste longue : 20 fichiers par page, recherche sur tous, page gardée au rafraîchissement', async () => {
  const el = tag => ({ tag, kids: [], attrs: {}, on: {}, dataset: {}, value: '', append(k) { this.kids.push(k); }, replaceChildren(...k) { this.kids = k; }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.on[k] = f; }, scrollIntoView() { } });
  const ids = { q: el('input'), list: el('div') }, many = n => Array.from({ length: n }, (_, i) => ({ path: `dossier/f${i + 1}.txt`, name: `f${i + 1}.txt`, folder: 'dossier', size: 10, at: 1e6 - i, url: '/x' }));
  let files = many(45), tick;
  const ctx = { document: { hidden: false, getElementById: id => ids[id], createElement: el, querySelector: () => null }, fetch: async () => ({ ok: true, json: async () => files.map(f => ({ ...f })) }), setInterval: f => { tick = f; }, setTimeout };
  ctx.window = ctx; ctx.parent = ctx;
  vm.runInNewContext(load().SCRIPT, ctx);
  const wait = () => new Promise(r => { setTimeout(r, 5); }); await wait();
  const names = () => ids.list.kids.filter(k => k.className === 'f').map(k => k.kids[0].kids[0].textContent), nav = () => ids.list.kids.find(k => k.className === 'pager');
  const text = () => nav().kids.map(k => k.textContent).join(' '), press = label => nav().kids.find(k => k.textContent === label && k.onclick).onclick();
  assert.equal(names().length, 20); assert.equal(text(), '1 à 20 sur 45 ‹ 1 2 3 ›'); assert.equal(ids.list.kids[0].textContent, 'dossier');
  press('›'); assert.deepEqual([names()[0], names().length], ['f21.txt', 20]); assert.equal(ids.list.kids[0].textContent, 'dossier', 'nom du dossier repris en haut de chaque page');
  press('3'); assert.deepEqual([names()[0], names().length], ['f41.txt', 5]); assert.equal(nav().kids.at(-1).disabled, true);
  tick(); await wait(); assert.equal(names()[0], 'f41.txt', 'page gardée');
  files = many(40); tick(); await wait(); assert.deepEqual([names()[0], text()], ['f21.txt', '21 à 40 sur 40 ‹ 1 2 ›'], 'page disparue : la précédente');
  ids.q.value = 'f3'; ids.q.on.input(); assert.equal(names().length, 11, 'f3, f30 à f39 : cherché dans toutes les pages'); assert.equal(nav(), undefined, 'une seule page : pas de boutons');
  ids.q.value = ''; ids.q.on.input(); files = many(400); tick(); await wait(); press('20'); press('‹'); press('‹'); assert.equal(text(), '341 à 360 sur 400 ‹ 1 … 17 18 19 20 ›');
});
test('fichier demandé : trouvé dans le dossier seulement, jamais dehors, ni la corbeille, ni un lien', t => {
  const D = load(), top = fs.mkdtempSync(path.join(os.tmpdir(), 'fichiers-')), root = path.join(top, 'fichiers'); t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Été 1'), { recursive: true }); fs.mkdirSync(path.join(root, '.corbeille')); for (const f of ['../secret', 'a.txt', 'Été 1/b.txt', '.corbeille/c']) fs.writeFileSync(path.join(root, f), 'x');
  assert.equal(D.resolve(root, 'a.txt'), path.join(root, 'a.txt')); assert.equal(D.resolve(root, 'Été 1/b.txt'), path.join(root, 'Été 1', 'b.txt'));
  for (const bad of ['', '.', '..', '../secret', 'Été 1/../a.txt', 'Été 1/../../secret', '/etc/passwd', 'a.txt/', 'Été 1', '.corbeille/c', 'a.txt/x', '..\\secret', 'absent', 'a.txt\0']) assert.equal(D.resolve(root, bad), '', JSON.stringify(bad));
  if (process.platform === 'win32') return;
  fs.symlinkSync(path.join(top, 'secret'), path.join(root, 'lien')); fs.symlinkSync(top, path.join(root, 'dossier')); for (const bad of ['lien', 'dossier/secret']) assert.equal(D.resolve(root, bad), '', bad);
});
test('corbeille : un fichier retiré y reste 30 jours, puis s’en va ; rien d’autre n’est touché', t => {
  const D = load(), top = fs.mkdtempSync(path.join(os.tmpdir(), 'fichiers-')), root = path.join(top, 'fichiers'), bin = path.join(root, '.corbeille'), DAY = 864e5, now = Date.now(); t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  fs.mkdirSync(root); D.list(root); fs.writeFileSync(path.join(root, 'a.txt'), 'x'); assert.equal(D.remove(root, 'a.txt'), true); const [kept] = fs.readdirSync(bin); assert.match(kept, /^\d{13}-a\.txt$/);
  const old = `${now - 31 * DAY}-vieux.txt`, fresh = `${now - 29 * DAY}-recent.txt`; for (const f of [old, fresh, 'sans-date.txt', '12-court.txt']) fs.writeFileSync(path.join(bin, f), 'x'); fs.mkdirSync(path.join(bin, `${now - 40 * DAY}-dossier`)); fs.writeFileSync(path.join(root, `${now - 40 * DAY}-hors.txt`), 'x');
  D.emptyBin(root, now + 60e3); assert.ok(fs.existsSync(path.join(bin, old)), 'au plus un passage par heure');
  D.emptyBin(root, now + 2 * 3600e3); assert.deepEqual(fs.readdirSync(bin).sort(), [kept, fresh, 'sans-date.txt', '12-court.txt', `${now - 40 * DAY}-dossier`].sort()); assert.ok(fs.existsSync(path.join(root, `${now - 40 * DAY}-hors.txt`)), 'hors de la corbeille');
  if (process.platform === 'win32') return;
  const other = path.join(top, 'autre'), away = path.join(top, 'ailleurs'); fs.mkdirSync(other); fs.mkdirSync(away); fs.writeFileSync(path.join(away, old), 'x'); fs.symlinkSync(away, path.join(other, '.corbeille')); D.emptyBin(other, now); assert.ok(fs.existsSync(path.join(away, old)), 'corbeille remplacée par un lien : rien');
});

test('écran d’accueil du téléphone : Kalyxo et Mes fichiers s’ouvrent comme des applications', async () => {
  const pub = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8'), html = pub('index.html'), m = JSON.parse(pub('app.webmanifest'));
  assert.deepEqual([m.display, m.start_url, m.scope], ['standalone', '/', '/']); for (const i of m.icons) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', i.src)));
  assert.match(html, /<link rel="manifest" href="app\.webmanifest" crossorigin="use-credentials">/); assert.match(html, /apple-mobile-web-app-capable" content="yes"/);
  let page = ''; await load().handle({ method: 'GET', headers: {} }, { writeHead() { }, end: v => { page = String(v || ''); } }, '/fichiers', null, '/absent'); assert.match(page, /apple-mobile-web-app-title" content="Fichiers"/);
});
