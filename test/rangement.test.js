'use strict';
// Projets rangés sur Google Drive (lib/rangement.js) : ce que l'application écrit pour le serveur, ce qu'elle montre de sa réponse
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-rang-'))), HOME = path.join(TMP, 'home'), ROOT = path.join(HOME, 'projets'), STATE = path.join(TMP, 'etat.json'), DAY = 864e5;
Object.assign(process.env, { CSM_RANGEMENT_POLL_MS: '30', HOME, USERPROFILE: HOME, CSM_SERVER: '1', CSM_RANGEMENT_ETAT: STATE }); test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const mod = require('../lib/rangement'), wait = ms => new Promise(r => { setTimeout(r, ms); });

function app(name, sessions = []) {
  const DATA = path.join(TMP, name), routes = []; fs.mkdirSync(DATA);
  const ctx = { DATA, sessions: new Map(sessions.map((s, i) => [String(i), Object.assign(s, { id: String(i) })])), route: (method, re, fn) => routes.push({ method, re, fn }), json: (res, code, v) => { res.code = code; res.v = v; }, readBody: async q => q.body, bgPending: s => !!s.bg, started: [], restartSession: async s => { ctx.started.push(s.id); s.pty = {}; } };
  mod(ctx);
  const call = async (method, p, body) => { for (const r of routes) { const m = r.method === method && p.match(r.re); if (m) { const res = {}; await r.fn({ req: { body }, res, m }); return res; } } return null; };
  return { ctx, call, routes, asked: () => JSON.parse(fs.readFileSync(path.join(DATA, 'rangement', 'demandes.json'), 'utf8')) };
}
const dir = n => fs.mkdirSync(path.join(ROOT, n), { recursive: true }), write = v => fs.writeFileSync(STATE, typeof v === 'string' ? v : JSON.stringify({ v: 1, actif: true, at: Date.now(), disque: { utilise: 20e9, total: 72e9 }, projets: [], prochains: [], ...v }));

test('usage écrit pour le serveur : par projet, avec ceux qui sont ouverts ; un dossier hors de projets n’y figure pas', async () => {
  dir('vieux'); dir('actif'); write({}); const now = Date.now();
  const a = app('usage', [{ cwd: path.join(ROOT, 'vieux', 'src'), usedAt: now - 20 * DAY }, { cwd: path.join(ROOT, 'vieux'), usedAt: now - 9 * DAY }, { cwd: path.join(ROOT, 'actif'), usedAt: now - 30 * DAY, pty: {} }, { cwd: path.join(ROOT, 'file'), usedAt: 5, queue: [{ text: 'x' }] }, { cwd: path.join(ROOT, 'fond'), usedAt: 5, bg: true }, { cwd: HOME, usedAt: now }, { cwd: '/etc', usedAt: now }, { cwd: ROOT, usedAt: now }]);
  assert.equal((await a.call('POST', '/api/rangement/garder', { name: 'vieux' })).v.ok, true); const v = a.asked();
  assert.equal(v.v, 1); assert.ok(Date.now() - v.at < 5000); assert.equal(v.usage.vieux, now - 9 * DAY); assert.deepEqual(Object.keys(v.usage).sort(), ['actif', 'file', 'fond', 'vieux']); assert.deepEqual(v.ouverts.sort(), ['actif', 'file', 'fond']); assert.deepEqual(v.garder, ['vieux']);
  assert.equal((await a.call('POST', '/api/rangement/garder', { name: 'vieux', keep: false })).v.ok, true); assert.deepEqual(a.asked().garder, []); if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(a.ctx.DATA, 'rangement', 'demandes.json')).mode & 0o777, 0o600);
});

test('reprendre : seulement un projet rangé ; demande gardée jusqu’à son retour ; gardée après un redémarrage', async () => {
  write({ projets: [{ nom: 'range1', etat: 'range', taille: 5e6, fichiers: 120, at: 1 }, { nom: 'part', etat: 'envoi' }] }); const a = app('reprendre');
  assert.equal((await a.call('POST', '/api/rangement/reprendre', { name: 'part' })).code, 409); for (const name of ['inconnu', '../etc', '.anciens', '', 'a/b']) assert.equal((await a.call('POST', '/api/rangement/reprendre', { name })).code, 404, name);
  assert.equal((await a.call('POST', '/api/rangement/reprendre', { name: 'range1' })).code, 200); assert.deepEqual(a.asked().reprendre.map(r => r.nom), ['range1']);
  const g = (await a.call('GET', '/api/rangement')).v; assert.deepEqual(g.projects.map(p => [p.name, p.state, p.asked, p.files]), [['range1', 'range', true, 120], ['part', 'envoi', false, 0]]);
  assert.equal(a.ctx.folderStored(path.join(ROOT, 'range1', 'src')), 'range1'); assert.equal(a.ctx.folderStored(path.join(ROOT, 'vieux')), '');
  await wait(5); write({ at: Date.now() + 1000 }); dir('range1'); await a.call('POST', '/api/rangement/garder', { name: 'range1' }); assert.deepEqual(a.asked().reprendre, [], 'revenu'); assert.ok(a.asked().usage.range1 > Date.now() - 5000, 'compté comme utilisé : pas rangé de nouveau aussitôt'); assert.equal(a.ctx.folderStored(path.join(ROOT, 'range1')), '');
});

test('prochains : annoncés, sauf ceux qui servent ou que l’on garde ; rien d’actif avant l’accord', async () => {
  const now = Date.now(); write({ actif: false, prochains: [{ nom: 'p1', le: now + DAY }, { nom: 'p2', le: now + DAY }, { nom: 'p3', le: now + DAY }] }); for (const n of ['p1', 'p2', 'p3']) dir(n);
  const a = app('prochains', [{ cwd: path.join(ROOT, 'p2'), usedAt: now - DAY }]); await a.call('POST', '/api/rangement/garder', { name: 'p3' }); const g = (await a.call('GET', '/api/rangement')).v;
  assert.equal(g.active, false); assert.equal(g.days, 7); assert.deepEqual(g.next, [{ name: 'p1', at: now + DAY }]); assert.deepEqual(g.keep, ['p3']);
});

test('session lancée alors que son projet est rangé : retour demandé une fois, elle repart seule une fois le projet revenu en entier', async () => {
  write({ projets: [{ nom: 'loin', etat: 'range' }] }); const s = { cwd: path.join(ROOT, 'loin', 'src') }, t = { cwd: path.join(ROOT, 'loin') }, a = app('lancer', [s, t, { cwd: path.join(ROOT, 'absent') }]);
  assert.equal(a.ctx.folderBack(s), true); const at = a.asked().reprendre[0].at; await wait(5); assert.equal(a.ctx.folderBack(t), true); assert.deepEqual(a.asked().reprendre, [{ nom: 'loin', at }], 'une seule demande'); assert.equal(a.ctx.folderBack(a.ctx.sessions.get('2')), false, 'dossier disparu, jamais rangé');
  write({ projets: [{ nom: 'loin', etat: 'retour' }] }); dir('loin'); await wait(120); assert.deepEqual(a.ctx.started, [], 'encore en train de revenir'); fs.rmSync(STATE); await wait(80); assert.deepEqual(a.ctx.started, [], 'état illisible : on attend');
  write({}); await wait(150); assert.deepEqual(a.ctx.started.sort(), ['0', '1']); await wait(100); assert.equal(a.ctx.started.length, 2, 'une seule fois');
  write({ projets: [{ nom: 'rate', etat: 'echec' }] }); const r = { cwd: path.join(ROOT, 'rate') }, b = app('rate', [r]); assert.equal(b.ctx.folderBack(r), true, 'retour raté : redemandé'); assert.equal(b.asked().reprendre[0].nom, 'rate');
});

test('état illisible, absent ou inattendu : fonction cachée, rien de faux à l’écran ; hors du Kalyxo en ligne : absente', async () => {
  const a = app('etat'); for (const v of ['', '{', '{"v":2}', '[]']) { write(v); assert.deepEqual((await a.call('GET', '/api/rangement')).v, { on: false }); assert.equal(a.ctx.folderStored(path.join(ROOT, 'x')), ''); } fs.rmSync(STATE); assert.deepEqual((await a.call('GET', '/api/rangement')).v, { on: false });
  const r = mod.readState(JSON.stringify({ v: 1, actif: 'oui', at: 'x', disque: { utilise: -1, total: '9' }, projets: [{ nom: '../a', etat: 'range' }, { nom: 'b', etat: 'autre' }, { nom: 'c', etat: 'echec', taille: '5', raison: 'a\u0000b'.repeat(200) }, null], prochains: 'x' }));
  assert.equal(r.active, false); assert.deepEqual(r.disk, { used: 0, total: 0 }); assert.deepEqual(r.projects.map(p => p.name), ['c']); assert.equal(r.projects[0].size, 0); assert.equal(r.projects[0].why.length, 200); assert.deepEqual(r.next, []);
  process.env.CSM_SERVER = ''; const b = app('bureau'); process.env.CSM_SERVER = '1'; assert.equal(b.routes.length, 0); assert.equal(b.ctx.folderStored, undefined);
});

test('session suivie sur un ordinateur : son projet sert encore ; nom avec espace ou accent : compté comme les autres', async () => {
  write({ projets: [{ nom: 'Été 2026', etat: 'range' }] }); dir('suivi'); dir('Mon site');
  const a = app('suivi', [{ cwd: path.join(ROOT, 'suivi'), usedAt: 5, homeOn: 'mac', paused: true }, { cwd: path.join(ROOT, 'Mon site', 'src'), usedAt: 7 }]); await a.call('POST', '/api/rangement/garder', { name: 'Mon site' });
  assert.deepEqual(a.asked().ouverts, ['suivi']); assert.deepEqual(a.asked().garder, ['Mon site']); assert.equal(a.asked().usage['Mon site'], 7); assert.deepEqual((await a.call('GET', '/api/rangement')).v.projects.map(p => p.name), ['Été 2026']);
  for (const name of ['.cache', '-rf', 'a/b', 'a\\b', ' x', 'x\u0000']) assert.equal((await a.call('POST', '/api/rangement/garder', { name })).code, 404, JSON.stringify(name));
});

test('nom d’un projet rangé : réservé jusqu’à son retour ; retour raté : raison dite à la session, puis elle repart quand même', async () => {
  write({ projets: [{ nom: 'pris', etat: 'range' }] }); const s = { cwd: path.join(ROOT, 'pris') }, a = app('pris', [s]), said = []; a.ctx.setStatus = (x, status, message) => said.push([x.id, status, message]);
  assert.equal(a.ctx.nameStored('pris'), true); assert.equal(a.ctx.nameStored('libre'), false);
  assert.equal(a.ctx.folderBack(s), true); write({ projets: [{ nom: 'pris', etat: 'echec', raison: 'le Drive est plein' }] }); await wait(120);
  assert.deepEqual(said, [['0', 'exited', 'son projet n’est pas revenu de Google Drive : le Drive est plein']], 'dit une fois');
  assert.equal(a.ctx.folderFailed(s.cwd), 'le Drive est plein'); assert.equal(a.ctx.folderFailed(path.join(ROOT, 'libre')), '');
  dir('pris'); write({}); await wait(120); assert.deepEqual(a.ctx.started, ['0']); assert.equal(a.ctx.nameStored('pris'), false);
});
