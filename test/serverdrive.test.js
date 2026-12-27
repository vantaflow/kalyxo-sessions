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
test('fichier demandé : trouvé dans le dossier seulement, jamais dehors, ni la corbeille, ni un lien', t => {
  const D = load(), top = fs.mkdtempSync(path.join(os.tmpdir(), 'fichiers-')), root = path.join(top, 'fichiers'); t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Été 1'), { recursive: true }); fs.mkdirSync(path.join(root, '.corbeille')); for (const f of ['../secret', 'a.txt', 'Été 1/b.txt', '.corbeille/c']) fs.writeFileSync(path.join(root, f), 'x');
  assert.equal(D.resolve(root, 'a.txt'), path.join(root, 'a.txt')); assert.equal(D.resolve(root, 'Été 1/b.txt'), path.join(root, 'Été 1', 'b.txt'));
  for (const bad of ['', '.', '..', '../secret', 'Été 1/../a.txt', 'Été 1/../../secret', '/etc/passwd', 'a.txt/', 'Été 1', '.corbeille/c', 'a.txt/x', '..\\secret', 'absent', 'a.txt\0']) assert.equal(D.resolve(root, bad), '', JSON.stringify(bad));
  if (process.platform === 'win32') return;
  fs.symlinkSync(path.join(top, 'secret'), path.join(root, 'lien')); fs.symlinkSync(top, path.join(root, 'dossier')); for (const bad of ['lien', 'dossier/secret']) assert.equal(D.resolve(root, bad), '', bad);
});

test('écran d’accueil du téléphone : Kalyxo et Mes fichiers s’ouvrent comme des applications', async () => {
  const pub = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8'), html = pub('index.html'), m = JSON.parse(pub('app.webmanifest'));
  assert.deepEqual([m.display, m.start_url, m.scope], ['standalone', '/', '/']); for (const i of m.icons) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', i.src)));
  assert.match(html, /<link rel="manifest" href="app\.webmanifest" crossorigin="use-credentials">/); assert.match(html, /apple-mobile-web-app-capable" content="yes"/);
  let page = ''; await load().handle({ method: 'GET', headers: {} }, { writeHead() { }, end: v => { page = String(v || ''); } }, '/fichiers', null, '/absent'); assert.match(page, /apple-mobile-web-app-title" content="Fichiers"/);
});
