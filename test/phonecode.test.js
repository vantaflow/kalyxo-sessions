'use strict';
// Code du téléphone pour une session demandée par le serveur (lib/phonecode.js) et son QR code (lib/qr.js)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { totp } = require('../lib/vault/totp');
const T0 = 1800000000000, MIN = 60e3;
function bench(t) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'kx-code-')), kept = new Map(), clock = { at: T0 }; t.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
  const backend = { put: async (k, v) => { kept.set(k, v); }, drop: async k => { kept.delete(k); }, load: async ids => new Map(ids.filter(i => kept.has(i)).map(i => [i, kept.get(i)])), left: async ids => ids.filter(i => kept.has(i)).length };
  const boot = () => require('../lib/phonecode')({ DATA, backend, now: () => clock.at });
  const x = { DATA, kept, clock, boot, p: boot(), code: (d = 0) => totp(x.secret, clock.at + d), wrong: () => { const ok = new Set(Array.from({ length: 30 }, (_, i) => x.code((i - 25) * 30e3))); let n = 0; while (ok.has(String(n).padStart(6, '0'))) n++; return String(n).padStart(6, '0'); } };
  x.link = async () => { x.secret = x.p.begin('Mac').secret; await x.p.confirm(x.code()); clock.at += MIN; };
  return x;
}
test('code du téléphone : relié par un premier code juste seulement, QR code périmé après dix minutes', async t => {
  const x = bench(t); await assert.rejects(x.p.check('123456'), /pas encore réglé/); await assert.rejects(x.p.confirm('123456'), /périmé/);
  const { secret, uri } = x.p.begin('Mac d’Été n°1 très long'); x.secret = secret; assert.match(secret, /^[A-Z2-7]{32}$/); assert.match(uri, /^otpauth:\/\/totp\/Kalyxo:[\w%.-]+\?secret=[A-Z2-7]{32}&issuer=Kalyxo$/); assert.ok(uri.length <= require('../lib/qr').MAX, String(uri.length)); assert.notEqual(x.boot().begin('Mac').secret, secret);
  await assert.rejects(x.p.confirm(x.wrong()), /faux/); assert.equal(x.kept.size, 0); x.clock.at += 11 * MIN; await assert.rejects(x.p.confirm(x.code()), /périmé/);
  await x.link(); assert.equal(x.kept.size, 1); await assert.rejects(x.p.check(x.code(-MIN)), /déjà utilisé/, 'le code qui a relié ne sert plus');
});
test('code du téléphone : une seule fois, dix minutes au plus, à l’horloge d’ici ; gardé après un redémarrage', async t => {
  const x = bench(t); await x.link(); x.clock.at += 20 * MIN; const c = x.code();
  await x.p.check(` ${c.slice(0, 3)} ${c.slice(3)} `); await assert.rejects(x.p.check(c), /déjà utilisé/); await assert.rejects(x.boot().check(c), /déjà utilisé/, 'après redémarrage');
  await assert.rejects(x.p.check(x.code(-5 * MIN)), /déjà utilisé/, 'plus ancien que le dernier accepté'); x.clock.at += 30 * MIN; const old = x.code(); x.clock.at += 9 * MIN; await x.p.check(old);
  x.clock.at += 30 * MIN; const late = x.code(); x.clock.at += 11 * MIN; await assert.rejects(x.p.check(late), /faux ou trop vieux/);
  x.clock.at += 30 * MIN; const both = x.code(), r = await Promise.allSettled([x.p.check(both), x.p.check(both)]); assert.deepEqual(r.map(y => y.status).sort(), ['fulfilled', 'rejected']);
});
test('code du téléphone : cinq codes faux ou absents, plus rien pendant une heure, même un code juste, même après redémarrage', async t => {
  const x = bench(t); await x.link(); for (const c of [undefined, '', 'abcdef', x.wrong()]) await assert.rejects(x.p.check(c), /sans code|faux/); await assert.rejects(x.boot().check(x.wrong()), /une heure/);
  await assert.rejects(x.p.check(x.code()), /bloqué encore/); x.clock.at += 59 * MIN; await assert.rejects(x.boot().check(x.code()), /bloqué/); x.clock.at += 2 * MIN; await x.p.check(x.code());
  const f = path.join(x.DATA, 'open-code.json'); assert.ok(!fs.readFileSync(f, 'utf8').includes(x.secret)); fs.writeFileSync(f, '{"last":'); x.clock.at += MIN; await assert.rejects(x.p.check(x.code()), /bloqué/, 'fichier abîmé : jamais remis à zéro'); fs.rmSync(f); await assert.rejects(x.p.check(x.code()), /bloqué/, 'fichier effacé : pareil'); 
  await x.p.off(); assert.equal(x.kept.size, 0); assert.ok(!fs.existsSync(f)); await assert.rejects(x.p.check(x.code()), /pas encore réglé/);
});
test('code du téléphone : dix codes faux depuis le dernier juste, blocages compris : éteint, téléphone à relier de nouveau', async t => {
  const x = bench(t); await x.link(); const five = async () => { for (let i = 0; i < 4; i++) await assert.rejects(x.p.check(x.wrong()), e => !e.off); };
  await five(); x.clock.at += MIN; await x.p.check(x.code()); await five(); await assert.rejects(x.p.check(x.wrong()), /une heure/, 'un code juste remet le compte à zéro'); x.clock.at += 61 * MIN; x.p = x.boot();
  await five(); await assert.rejects(x.p.check(x.wrong()), e => e.off && /Relie ton téléphone/.test(e.message)); x.clock.at += 61 * MIN; x.p = x.boot(); await assert.rejects(x.p.check(x.code()), e => e.off, 'même un code juste, tant que le secret n’est pas effacé'); await x.p.off(); assert.equal(x.kept.size, 0); await assert.rejects(x.p.check(x.code()), /pas encore réglé/); await x.link(); await x.p.check(x.code());
});
test('QR code : identique à celui de qrencode (version 5, correction L)', () => {
  const { matrix, svg } = require('../lib/qr'), text = 'otpauth://totp/Kalyxo:Mac?secret=ABCDEFGHIJKLMNOPQRSTUVWXYZ234567&issuer=Kalyxo';
  const sums = [0, 1, 2, 3, 4, 5, 6, 7].map(k => crypto.createHash('sha256').update(matrix(text, k).map(r => r.join('')).join('\n')).digest('hex'));
  assert.ok(sums.includes('d5bdcd1bb02b57fe3502eab7c41f1adfea929cdce3bfb9c3d99f7b9c736da24a')); const best = crypto.createHash('sha256').update(matrix(text).map(r => r.join('')).join('\n')).digest('hex'); assert.ok(sums.includes(best));
  assert.match(svg(text), /^<svg [^>]+><path fill="#fff"/); assert.throws(() => matrix('x'.repeat(107)), /trop long/);
});
