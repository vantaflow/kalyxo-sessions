'use strict';
// Tests de lib/tz.js : l'heure affichée suit le fuseau du système, même si celui d'Electron est périmé.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseOffset, fixZone, winBias } = require('../lib/tz');
const { localeLang, replyLanguage } = require('../lib/locale');

test('langue des réponses : un serveur sans langue choisie (« C.UTF-8 ») n’impose jamais l’anglais', () => {
  assert.deepEqual(['fr_FR.UTF-8', 'fr-FR', 'fr', 'EN_us', 'C.UTF-8', 'C', 'POSIX', '', undefined].map(localeLang), ['fr', 'fr', 'fr', 'en', '', '', '', '', '']);
  const auto = { lang: 'auto', replyLanguage: 'app' };
  assert.deepEqual(['C.UTF-8', 'fr_FR.UTF-8', 'de_DE'].map(l => replyLanguage(auto, localeLang(l))), ['', 'french', 'english']);
  assert.equal(replyLanguage({ lang: 'fr' }, ''), 'french'); assert.equal(replyLanguage({ replyLanguage: 'ar' }, 'en'), 'arabic'); assert.equal(replyLanguage({ replyLanguage: 'claude' }, 'fr'), '');
});

test('langue de la page : celle du serveur dès le départ ; jamais rechargée sans fin si le navigateur ne garde rien', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/i18n.js'), 'utf8'), code = src.slice(src.indexOf('const PAGE_LANG'), src.indexOf('function t(s)'));
  const page = (meta, store, full) => { const o = { loads: 0 }; require('node:vm').runInNewContext(code + '\nout.set = p => { setLang(p); return LANG; }; out.first = LANG;', { out: o, navigator: { language: 'en-US' }, document: { querySelector: () => (meta === null ? null : { content: meta }) }, location: { reload: () => { o.loads++; } }, localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { if (full) throw new Error('plein'); store[k] = v; } } }); return o; };
  let p = page('fr', {}); assert.deepEqual([p.first, p.set('fr'), p.loads], ['fr', 'fr', 0], 'connue dès le départ');
  p = page('', { 'csm.lang': 'fr' }); assert.deepEqual([p.first, p.set('auto'), p.loads], ['fr', 'en', 1], 'revenue en automatique : rechargée une fois');
  p = page(null, {}, true); assert.deepEqual([p.first, p.set('fr'), p.loads], ['en', 'fr', 0], 'rien de gardé : pas de boucle');
});

test('fuseau : lecture du décalage système (+HHMM)', () => {
  assert.equal(parseOffset('+0000\n'), 0);
  assert.equal(parseOffset('+0100'), 60);
  assert.equal(parseOffset('-0330'), -210);
  assert.equal(parseOffset('n/a'), null);
});

test('fuseau : correction seulement si Electron et le système divergent', () => {
  // Casablanca : le système dit GMT, les données d'Electron disent GMT+1.
  assert.equal(fixZone(0, 60), 'Etc/GMT');
  assert.equal(fixZone(60, 0), 'Etc/GMT-1'); // signe inversé dans les noms Etc
  assert.equal(fixZone(-300, -240), 'Etc/GMT+5');
  assert.equal(fixZone(60, 60), null);        // d'accord : rien à faire
  assert.equal(fixZone(330, 300), null);      // demi-heure : pas de zone Etc, on laisse
  assert.equal(fixZone(null, 60), null);
});

test('Windows : décalage lu dans le registre (ActiveTimeBias, minutes à l’ouest d’UTC, DWORD non signé)', () => {
  assert.equal(winBias('    ActiveTimeBias    REG_DWORD    0x0'), 0);
  assert.equal(winBias('ActiveTimeBias    REG_DWORD    0xffffffc4'), 60); // UTC+1
  assert.equal(winBias('ActiveTimeBias    REG_DWORD    0x12c'), -300); // UTC-5
  assert.equal(winBias('rien'), null);
});