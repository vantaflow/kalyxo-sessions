'use strict';
process.env.CSM_STORE_RETRY_MS = '60'; delete process.env.CSM_SERVER; // lancé depuis le Kalyxo en ligne : il impose ses propres réglages
// Fichiers de données (lib/store.js) : rien n'est remis à zéro après une lecture ou une écriture ratée
const { test, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-store-')), at = n => path.join(TMP, n), store = require('../lib/store'); after(() => fs.rmSync(TMP, { recursive: true, force: true }));
// fait échouer une fonction de fs pour un fichier, n fois (Infinity : toujours)
async function failing(name, file, code, n, run) {
  const real = fs[name]; let left = n;
  fs[name] = (f, ...a) => { if (String(f) === file && left > 0) { left--; throw Object.assign(new Error(code), { code }); } return real(f, ...a); };
  try { return await run(); } finally { fs[name] = real; }
}

test('abîmé : mis de côté, jamais écrasé ; absent : valeur par défaut', () => {
  const f = at('a.json'), why = []; assert.deepEqual(store.load(f, []), []); fs.writeFileSync(f, '{abîmé');
  assert.deepEqual(store.load(f, [], w => why.push(w)), []); assert.deepEqual(why, ['bad']); store.write(f, '[1]');
  const kept = fs.readdirSync(TMP).filter(n => n.startsWith('a.json.bad-')); assert.equal(kept.length, 1); assert.equal(fs.readFileSync(at(kept[0]), 'utf8'), '{abîmé'); assert.deepEqual(store.load(f, []), [1]);
});
test('refusé un instant : relu ; refusé plus longtemps : rien n’est écrit par-dessus tant qu’il n’a pas été relu', async () => {
  const f = at('b.json'); fs.writeFileSync(f, '{"code":"vrai"}');
  assert.deepEqual(await failing('readFileSync', f, 'EBUSY', 2, () => store.load(f, {})), { code: 'vrai' }); assert.equal(store.isHeld(f), false);
  await failing('readFileSync', f, 'EPERM', Infinity, () => { assert.deepEqual(store.load(f, {}), {}); assert.throws(() => store.write(f, '{}'), /tenu par un autre programme/); });
  assert.equal(fs.readFileSync(f, 'utf8'), '{"code":"vrai"}'); assert.deepEqual(store.load(f, {}), { code: 'vrai' }); store.write(f, '{"code":"neuf"}'); assert.deepEqual(store.load(f, {}), { code: 'neuf' });
});
test('disque plein : l’ancien fichier reste entier ; renommage refusé : écrit quand même', async () => {
  const f = at('c.json'); store.write(f, '[1]'); await failing('writeFileSync', f + '.tmp', 'ENOSPC', 1, () => assert.throws(() => store.write(f, '[2]'), /ENOSPC/));
  assert.equal(fs.readFileSync(f, 'utf8'), '[1]'); assert.equal(fs.existsSync(f + '.tmp'), false);
  await failing('renameSync', f + '.tmp', 'EPERM', 1, () => store.write(f, '[3]')); assert.equal(fs.readFileSync(f, 'utf8'), '[3]'); assert.equal(fs.existsSync(f + '.tmp'), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});
test('réglages : lecture refusée au moment d’un changement → le code de synchro et les autres réglages restent', async () => {
  const DATA = at('reglages'), f = path.join(DATA, 'settings.json'), routes = []; fs.mkdirSync(DATA);
  const ctx = { DATA, sessions: new Map(), route: (m, re, fn) => routes.push({ m, re, fn }), json: (res, code, v) => Object.assign(res, { code, v }), readBody: async q => q.body, publicView: s => s, persist() { }, broadcast() { }, on() { }, emit() { } };
  require('../lib/settings')(ctx); ctx.patchSettings({ syncCode: 'mon-code', theme: 'dark' }); await new Promise(r => { setTimeout(r, 1100); });
  await failing('readFileSync', f, 'EBUSY', Infinity, () => { fs.utimesSync(f, new Date(), new Date()); assert.equal(ctx.getSettings().syncCode, 'mon-code', 'gardés en mémoire'); assert.throws(() => ctx.patchSettings({ theme: 'light' }), /tenu par un autre programme/); });
  await new Promise(r => { setTimeout(r, 1100); }); assert.equal(ctx.getSettings().theme, 'dark'); ctx.patchSettings({ theme: 'light' }); const v = JSON.parse(fs.readFileSync(f, 'utf8')); assert.equal(v.syncCode, 'mon-code'); assert.equal(v.theme, 'light');
});
test('fichier lu une seule fois et refusé au démarrage : rendu dès qu’il redevient lisible, puis on peut y écrire', async () => {
  const f = at('d.json'); fs.writeFileSync(f, '{"n":1}'); let got = null;
  await failing('readFileSync', f, 'EBUSY', Infinity, async () => { assert.equal(store.load(f, null, undefined, v => { got = v; }), null); await new Promise(r => { setTimeout(r, 150); }); assert.equal(got, null); });
  await new Promise(r => { setTimeout(r, 200); }); assert.deepEqual(got, { n: 1 }); store.write(f, '{"n":2}'); assert.deepEqual(store.load(f, null), { n: 2 });
});
