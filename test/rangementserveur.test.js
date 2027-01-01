'use strict';
// Rangement du serveur (session-server/rangement.js) avec un faux Drive (un dossier) : rien n'est effacé sans une copie relue. Linux seulement (outils GNU).
const { test, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process'), { createRangement } = require('../session-server/rangement');
const skip = process.platform !== 'linux' || ['zstd', 'tar', 'find'].some(x => spawnSync(x, ['--version']).status !== 0) ? 'outils GNU de Linux' : false;
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-rangs-'))), DAY = 864e5, T0 = Date.now(); after(() => fs.rmSync(TMP, { recursive: true, force: true }));
function place(more = {}) {
  const root = fs.mkdtempSync(path.join(TMP, 'x-')), d = n => path.join(root, n), x = { at: T0, said: [], root, d }; for (const n of ['projets', 'etat', 'drive', 'cache']) fs.mkdirSync(d(n));
  x.project = (n, days = 20) => { const p = d('projets/' + n); fs.mkdirSync(path.join(p, 'src'), { recursive: true }); fs.writeFileSync(path.join(p, 'src', 'é a.txt'), 'contenu ' + n); fs.symlinkSync('src', path.join(p, 'lien')); x.age(p, days); return p; };
  x.age = (p, days) => { const w = new Date(x.at - days * DAY); for (const f of [...fs.readdirSync(p, { recursive: true }).map(f => path.join(p, String(f))), p]) fs.lutimesSync(f, w, w); };
  x.ask = (v = {}) => fs.writeFileSync(d('demandes.json'), JSON.stringify({ v: 1, at: x.at, usage: {}, ouverts: [], garder: [], reprendre: [], ...v }));
  x.drive = { put: async (f, n) => fs.copyFileSync(f, d('drive/' + n)), get: async (n, f) => fs.copyFileSync(d('drive/' + n), f) };
  x.run = () => createRangement({ projects: d('projets'), asked: d('demandes.json'), state: d('etat'), never: ['kalyxo'], caches: [d('cache')], active: true, now: () => x.at, say: async t => { x.said.push(t); }, drive: x.drive, ...more }).run();
  x.shown = () => JSON.parse(fs.readFileSync(d('etat/etat.json'), 'utf8')); x.has = n => fs.existsSync(d('projets/' + n)); x.sent = () => fs.readdirSync(d('drive')); x.ask(); return x;
}
const twice = async x => { await x.run(); x.at += DAY + 60e3; x.ask(x.more); await x.run(); };

test('une semaine sans servir : annoncé un jour avant, rangé, puis repris à l’identique ; la copie reste', { skip }, async () => {
  const x = place(); x.project('vieux'); x.project('neuf', 2); x.project('kalyxo'); await x.run(); assert.deepEqual(x.shown().prochains.map(p => p.nom), ['vieux']); assert.ok(x.has('vieux')); assert.deepEqual(x.sent(), []);
  x.at += DAY + 60e3; x.ask(); await x.run(); assert.equal(x.has('vieux'), false); assert.ok(x.has('neuf') && x.has('kalyxo')); assert.equal(x.sent().length, 1); const [p] = x.shown().projets; assert.deepEqual([p.nom, p.etat, p.fichiers], ['vieux', 'range', 1]);
  assert.deepEqual(fs.readdirSync(x.d('projets')).sort(), ['kalyxo', 'neuf'], 'rien ne traîne'); assert.equal(JSON.stringify(x.shown()).includes('tar.zst'), false);
  x.ask({ reprendre: [{ nom: 'vieux', at: x.at }], usage: { vieux: x.at } }); await x.run(); assert.equal(fs.readFileSync(x.d('projets/vieux/src/é a.txt'), 'utf8'), 'contenu vieux'); assert.equal(fs.readlinkSync(x.d('projets/vieux/lien')), 'src'); assert.deepEqual(x.shown().projets, []); assert.equal(x.sent().length, 1);
});
test('jamais rangé : ouvert, gardé, servi, lien, ou demandes absentes, vieilles, abîmées ; éteint : annoncé seulement', { skip }, async () => {
  for (const more of [{ ouverts: ['p'] }, { garder: ['p'] }, { usage: { p: T0 - DAY } }]) { const x = place(); x.more = more; x.project('p'); x.ask(more); await twice(x); assert.ok(x.has('p'), JSON.stringify(more)); assert.deepEqual(x.sent(), []); }
  for (const bad of [null, '{', JSON.stringify({ v: 2, at: T0 })]) { const x = place(); x.project('p'); x.ask = () => (bad === null ? fs.rmSync(x.d('demandes.json'), { force: true }) : fs.writeFileSync(x.d('demandes.json'), bad)); x.ask(); await twice(x); assert.ok(x.has('p')); assert.deepEqual(x.shown().prochains, []); }
  const old = place(); old.project('p'); await old.run(); old.at += 3 * DAY; await old.run(); assert.ok(old.has('p'), 'demandes vieilles de trois jours');
  const link = place(); link.project('vrai', 1); fs.symlinkSync('/etc', link.d('projets/etc')); await twice(link); assert.ok(fs.existsSync('/etc/passwd')); assert.ok(fs.lstatSync(link.d('projets/etc')).isSymbolicLink());
  const off = place({ active: false }); off.project('p'); await twice(off); assert.ok(off.has('p')); assert.equal(off.shown().actif, false); assert.equal(off.shown().prochains.length, 1);
});
test('suivi abîmé : arrêt net, rien n’est réécrit ni rangé', async () => {
  const x = place(); fs.writeFileSync(x.d('etat/suivi.json'), '{"projects":{"vie'); await assert.rejects(async () => x.run(), /illisible/); assert.equal(fs.readFileSync(x.d('etat/suivi.json'), 'utf8'), '{"projects":{"vie'); assert.deepEqual(x.sent(), []);
});
test('copie refusée, abîmée, ou projet touché pendant l’envoi : rien n’est effacé', { skip }, async () => {
  const no = place(); no.project('p'); no.drive.put = async () => { throw new Error('quota du Drive'); }; await twice(no); assert.ok(no.has('p')); assert.deepEqual([no.shown().projets[0].etat, no.shown().projets[0].raison], ['echec', 'quota du Drive']);
  const bad = place(); bad.project('p'); const put = bad.drive.put; bad.drive.put = async (f, n) => { await put(f, n); fs.appendFileSync(bad.d('drive/' + n), 'x'); }; await twice(bad); assert.ok(bad.has('p')); assert.match(bad.shown().projets[0].raison, /différente/);
  for (const act of [x => fs.writeFileSync(x.d('projets/p/neuf.txt'), 'n'), x => x.ask({ ouverts: ['p'] })]) { const x = place(); x.project('p'); const first = x.drive.put; x.drive.put = async (f, n) => { await first(f, n); act(x); }; await twice(x); assert.ok(x.has('p')); assert.deepEqual(x.shown().projets, []); }
});
test('retour : archive abîmée ou dossier déjà là, rien n’est remplacé ; coupé en route, il se redemande', { skip }, async () => {
  const x = place(); x.project('p'); await twice(x); const [name] = x.sent(), good = fs.readFileSync(x.d('drive/' + name)); fs.writeFileSync(x.d('drive/' + name), 'abimee'); const back = () => x.ask({ reprendre: [{ nom: 'p', at: x.at }], usage: { p: x.at } });
  back(); await x.run(); assert.equal(x.has('p'), false); assert.match(x.shown().projets[0].raison, /abîmée/); assert.deepEqual(fs.readdirSync(x.d('projets')), []);
  fs.writeFileSync(x.d('drive/' + name), good); fs.mkdirSync(x.d('projets/p')); fs.writeFileSync(x.d('projets/p/a'), 'à moi'); back(); await x.run(); assert.equal(fs.readFileSync(x.d('projets/p/a'), 'utf8'), 'à moi'); assert.deepEqual(fs.readdirSync(x.d('projets/p')), ['a']);
  fs.rmSync(x.d('projets/p'), { recursive: true }); const log = JSON.parse(fs.readFileSync(x.d('etat/suivi.json'), 'utf8')); log.projects.p.etat = 'retour'; fs.writeFileSync(x.d('etat/suivi.json'), JSON.stringify(log)); back(); await x.run(); assert.ok(fs.existsSync(x.d('projets/p/src/é a.txt'))); assert.deepEqual(x.shown().projets, []);
});
test('coupé en plein rangement : le dossier est remis en place, ou son départ est fini ; touché au dernier moment, il reste', { skip }, async () => {
  const x = place(); x.project('p'); fs.renameSync(x.d('projets/p'), x.d('projets/.range-p-1')); fs.mkdirSync(x.d('projets/.retour-q-1')); fs.writeFileSync(x.d('etat/suivi.json'), JSON.stringify({ projects: { p: { etat: 'envoi', aside: '.range-p-1' } } })); x.ask({ ouverts: ['p'] });
  await x.run(); assert.ok(fs.existsSync(x.d('projets/p/src/é a.txt'))); assert.deepEqual(fs.readdirSync(x.d('projets')), ['p']); assert.deepEqual(x.shown().projets, []);
  const y = place(); await twice((y.project('p'), y)); fs.mkdirSync(y.d('projets/.range-p-9')); const log = JSON.parse(fs.readFileSync(y.d('etat/suivi.json'), 'utf8')); log.projects.p.aside = '.range-p-9'; fs.writeFileSync(y.d('etat/suivi.json'), JSON.stringify(log)); await y.run(); assert.deepEqual(fs.readdirSync(y.d('projets')), []); assert.equal(y.shown().projets[0].etat, 'range');
});
test('allumé après des jours éteint : annoncé d’abord ; dépôts git liés : jamais ; retour raté : pas à chaque passage', { skip }, async () => {
  const x = place({ active: false }); x.project('p'); await x.run(); x.at += 3 * DAY; x.ask(); await x.run(); assert.equal(x.shown().prochains.length, 1); const on = place(); for (const n of ['projets', 'etat']) { fs.rmSync(on.d(n), { recursive: true }); fs.renameSync(x.d(n), on.d(n)); } on.at = x.at; on.ask(); await on.run(); assert.ok(on.has('p'), 'un jour de plus'); on.at += DAY + 60e3; on.ask(); await on.run(); assert.equal(on.has('p'), false);
  const g = place(), main = g.project('depot'), side = g.project('depot-b'); fs.mkdirSync(path.join(main, '.git', 'worktrees', 'b'), { recursive: true }); fs.writeFileSync(path.join(side, '.git'), 'gitdir: ../depot/.git/worktrees/b'); for (const d of [main, side]) g.age(d, 20); await twice(g); assert.ok(g.has('depot') && g.has('depot-b')); assert.deepEqual(g.shown().prochains, []);
  let n = 0; on.drive.get = async () => { n++; throw new Error('réseau'); }; const ask = at => on.ask({ reprendre: [{ nom: 'p', at }] }); ask(on.at); await on.run(); const first = on.at; on.at += 60e3; ask(first); await on.run(); assert.equal(n, 1, 'pas à chaque passage'); ask(on.at); await on.run(); assert.equal(n, 2, 'redemandé'); on.at += 3700e3; ask(first); await on.run(); assert.equal(n, 3, 'une heure après');
});
test('anciennes copies : même règle, jamais celles d’un projet protégé ou gardé', { skip }, async () => {
  const x = place({ copies: true }); x.more = { garder: ['garde'] }; for (const n of ['site-20261101', 'kalyxo-20261101', 'garde-20261101', 'kalyxon-20261101']) x.project(n); x.project('site-20261230', 2); x.ask(x.more); await twice(x);
  assert.deepEqual(fs.readdirSync(x.d('projets')).sort(), ['garde-20261101', 'kalyxo-20261101', 'site-20261230']); assert.equal(x.sent().length, 2);
  const y = place(); y.project('kalyxo-20261101'); await twice(y); assert.equal(y.has('kalyxo-20261101'), false, 'hors des anciennes copies : un projet comme un autre');
});
test('dossier en lecture seule : parti en entier ; effacement impossible : jamais remis à moitié, le Drive reste connu, et il revient complet', { skip: skip || (process.getuid() === 0 && 'root efface tout') }, async () => {
  const lock = (x, n) => { const d = path.join(x.d('projets/' + n), 'a-lire'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'module.txt'), 'm'); x.age(x.d('projets/' + n), 20); fs.chmodSync(d, 0o555); };
  const x = place(); x.project('p'); lock(x, 'p'); await twice(x); assert.deepEqual(fs.readdirSync(x.d('projets')), []); assert.equal(x.shown().projets[0].etat, 'range');
  // rm refusé, après en avoir effacé une partie
  const y = place(), bin = y.d('bin'), old = process.env.PATH; y.project('p'); lock(y, 'p'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'rm'), '#!/bin/sh\nfor d; do :; done\n/bin/rm -rf "$d/src"; echo refus >&2; exit 1\n', { mode: 0o755 });
  try { process.env.PATH = bin + ':' + old; await twice(y); assert.equal(y.has('p'), false); assert.equal(y.shown().projets[0].etat, 'range'); await y.run(); assert.equal(y.has('p'), false, 'jamais remis à moitié'); assert.equal(y.shown().projets[0].etat, 'range');
    y.ask({ reprendre: [{ nom: 'p', at: y.at }], usage: { p: y.at } }); fs.writeFileSync(path.join(bin, 'rm'), '#!/bin/sh\nfor d; do :; done\ncase "$d" in */.range-*) exit 1;; esac\nexec /bin/rm "$@"\n'); await y.run();
  } finally { process.env.PATH = old; }
  assert.equal(fs.readFileSync(y.d('projets/p/src/é a.txt'), 'utf8'), 'contenu p'); assert.equal(fs.readFileSync(y.d('projets/p/a-lire/module.txt'), 'utf8'), 'm'); await y.run(); assert.deepEqual(fs.readdirSync(y.d('projets')), ['p'], 'le reste est parti ensuite');
  fs.chmodSync(y.d('projets/p/a-lire'), 0o755);
});
test('ancienne copie mise de côté hier : gardée une semaine ; noms avec accent ou espace : rangés aussi', { skip }, async () => {
  const x = place({ copies: true }), young = `site-${T0 - DAY}`, old = `site-${T0 - 9 * DAY}`; x.project(young); x.project(old); await twice(x); assert.deepEqual(fs.readdirSync(x.d('projets')), [young]);
  const y = place(); y.project('Été 2026'); await twice(y); assert.equal(y.has('Été 2026'), false); y.ask({ reprendre: [{ nom: 'Été 2026', at: y.at }], usage: { 'Été 2026': y.at } }); await y.run(); assert.ok(y.has('Été 2026'));
});
test('caches : un dossier jugé en entier, jamais ses fichiers un à un ; ceux à garder restent', { skip }, async () => {
  const x = place({ keepCaches: ['programme'] }), w = new Date(Date.now() - 9 * DAY), file = (n, old) => { const f = x.d('cache/' + n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, n); if (old) fs.utimesSync(f, w, w); };
  file('vieux/a', true); file('mixte/a', true); file('mixte/b', false); file('programme/a', true); await x.run(); assert.deepEqual(fs.readdirSync(x.d('cache')).sort(), ['mixte', 'programme']); assert.deepEqual(fs.readdirSync(x.d('cache/mixte')).sort(), ['a', 'b']);
  assert.equal(fs.statSync(x.d('etat/suivi.json')).mode & 0o777, 0o600); assert.equal(fs.statSync(x.d('etat/etat.json')).mode & 0o777, 0o644);
});
