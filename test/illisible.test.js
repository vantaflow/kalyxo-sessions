'use strict';
// Un fichier de Kalyxo illisible (tenu par un autre programme, abîmé) n'est jamais pris pour « rien » : le mot de passe reste demandé, les conversations
// verrouillées le restent, les secrets ne sont pas écrasés.
const { test, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { makeLock } = require('../lib/lock');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-illisible-')); after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const fresh = () => fs.mkdtempSync(path.join(TMP, 'd-')), none = () => { /* rien */ }, win = { headers: { 'sec-fetch-mode': 'cors' } };
const master = DATA => { const ctx = { DATA, route: none, json: none, readBody: none }; require('../lib/master')(ctx); return ctx; };

test('mot de passe maître en ligne : la porte retire Origin, le temps réel le demande quand même', () => {
  const d = fresh(), old = process.env.CSM_SERVER; fs.writeFileSync(path.join(d, 'master.json'), JSON.stringify(makeLock('bon-mot'))); const m = master(d), no = { headers: {} }, url = new URL('http://x/ws?token=t');
  try { delete process.env.CSM_SERVER; assert.equal(m.masterWsBlocked(no, url), false); process.env.CSM_SERVER = '1'; assert.equal(m.masterWsBlocked(no, url), true); } finally { if (old === undefined) delete process.env.CSM_SERVER; else process.env.CSM_SERVER = old; }
});
test('mot de passe maître : demande passée par la porte, jamais prise pour un appel d’ici ; fichier abîmé, sa copie sert', () => {
  const d = fresh(), f = path.join(d, 'master.json'); fs.writeFileSync(f, JSON.stringify(makeLock('bon-mot'))); let m = master(d); assert.equal(m.masterBlocked({ headers: {} }, '/api/sessions'), false); assert.equal(m.masterBlocked({ headers: { 'x-kalyxo-porte': '1' } }, '/api/sessions'), true);
  fs.writeFileSync(f, '{"ha'); m = master(d); assert.equal(m.masterCheck('bon-mot').ok, true);
});
test('conversations verrouillées : liste abîmée, sa copie sert ; ses anciennes conversations restent cachées', () => {
  const d = fresh(), s = { id: 's', name: 'S', claudeSessionId: 'neuve', lock: makeLock('secret') }, load = () => { const ctx = { DATA: d, sessions: new Map([['s', s]]), route: none, json: none, readBody: none, on: none, persistHooks: [], broadcast: none, publicView: x => x }; require('../lib/lock')(ctx); return ctx; };
  const f = path.join(d, 'conversations-verrouillees.json'); fs.writeFileSync(f, JSON.stringify({ hist: { s: ['vieille'] }, locked: { autre: 'fermee' }, locks: {} })); let c = load(); assert.equal(c.conversationLocked('vieille'), true); assert.equal(c.conversationLocked('autre'), true);
  fs.writeFileSync(f, '{"hi'); c = load(); assert.equal(c.conversationLocked('vieille'), true); assert.equal(c.conversationLocked('autre'), true); assert.equal(c.conversationHidden('inconnue'), false);
  c = load(); assert.equal(c.conversationLocked('vieille'), true, 'démarrage suivant'); assert.equal(c.conversationLocked('autre'), true); fs.rmSync(f); c = load(); assert.equal(c.conversationLocked('autre'), true, 'disparu');
  // tenu par un autre programme (ici un dossier à sa place) : tout est caché, rien n'est dit verrouillé, et la synchro de la mémoire n'efface rien
  fs.rmSync(f); fs.mkdirSync(f); c = load(); assert.equal(c.locksUnread(), true); assert.equal(c.conversationHidden('inconnue'), true); assert.equal(c.conversationLocked('inconnue'), false);
  const { plan } = require('../lib/memai/central'); assert.deepEqual(plan({ local: [], remote: [{ id: 'inconnue', updated: 1, forgotten: false }], hidden: c.conversationLocked }).tombs, []);
});
test('mot de passe maître : absent, rien n’est demandé ; abîmé ou illisible, tout reste fermé, puis rouvre une fois relu', () => {
  assert.equal(master(fresh()).masterOn(), false);
  const d = fresh(), f = path.join(d, 'master.json'); fs.writeFileSync(f, '{"ha'); const m = master(d);
  assert.equal(m.masterOn(), true); assert.equal(m.masterBlocked(win, '/api/sessions'), true); assert.equal(m.masterCheck('bon-mot').code, 503); assert.equal(fs.readFileSync(f, 'utf8'), '{"ha', 'pas mis de côté : il serait ouvert au démarrage suivant');
  fs.writeFileSync(f, JSON.stringify(makeLock('bon-mot'))); assert.equal(m.masterCheck('faux').code, 403); assert.equal(m.masterCheck('bon-mot').ok, true);
  const dir = fresh(); fs.mkdirSync(path.join(dir, 'master.json')); assert.equal(master(dir).masterOn(), true, 'refusé par le système');
});
