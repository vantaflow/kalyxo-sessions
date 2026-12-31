'use strict';
// Version anglaise : aucun texte français oublié dans la page, les messages d'erreur du serveur et la description des skills fournis.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ROOT = path.join(__dirname, '..'), read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const box = { document: { addEventListener() { } }, localStorage: { getItem: () => null }, navigator: { language: 'en' }, location: {} };
vm.runInNewContext(read('public', 'i18n.js') + '\n' + read('public', 'i18n-serveur.js') + '\nthis.EN = EN; this.SKILL_EN = SKILL_EN; this.tErr = tErr; this.skillText = skillText;', box);
const { EN } = box, has = s => s in EN || s.trim() in EN;

test('messages d’erreur du serveur : tous traduits', () => {
  // codes internes, jamais montrés tels quels
  const CODES = new Set(['token', 'csm-master', 'route', 'exit', 'absent', 'guard', 'aborted', 'timeout']);
  const files = ['server.js', ...fs.readdirSync(path.join(ROOT, 'lib'), { recursive: true }).filter(f => f.endsWith('.js')).map(f => path.join('lib', f))], missing = [];
  for (const f of files) for (const m of read(f).matchAll(/\berror: (['"])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const s = m[2].replace(/\\'/g, "'").replace(/\\u2019/g, '’').trim();
    if (/\p{L}/u.test(s) && !s.startsWith('+') && !CODES.has(s) && !has(s) && !has(s.replace(/ :$/, ''))) missing.push(`${f} : ${s}`);
  }
  assert.deepEqual(missing, []);
});

test('page : aucun texte français sans traduction', () => {
  const html = read('public', 'index.html').replace(/<!--[\s\S]*?-->|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<(pre|code|kbd)\b[^>]*>[\s\S]*?<\/\1>/g, '<x>');
  const decode = s => s.replace(/&nbsp;/g, '\u00a0').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
  const FR = /[éèêàùçôîœ]|(?<![\p{L}])(les?|la|des|du|une|est|pour|avec|dans|sur|sans|cette|ton|ta|tes|aucune?|par|pas|toute?s?|chaque|depuis|vers)(?![\p{L}])/iu;
  const KEEP = new Set(['Français', 'Português']); // noms de langues, dans leur langue
  const texts = [...html.split(/<[^>]*>/), ...[...html.matchAll(/\s(?:title|placeholder|aria-label)="([^"]*)"/g)].map(m => m[1])].map(decode);
  assert.deepEqual([...new Set(texts.filter(s => s.length > 2 && FR.test(s) && !KEEP.has(s) && !has(s)))], []);
});

test('skills et agents fournis : description anglaise pour chacun ; erreur « début : détail » traduite, détail gardé', () => {
  const missing = [];
  for (const p of ['kalyxo', 'chantier']) for (const [kind, name] of [['skills', d => d], ['agents', d => d.replace(/\.md$/, '')]]) for (const d of fs.readdirSync(path.join(ROOT, 'plugin', p, kind))) if (!box.SKILL_EN[`${p}:${name(d)}`]) missing.push(`${p}:${d}`);
  assert.deepEqual(missing, []);
  assert.equal(box.tErr('session inconnue'), 'unknown session'); assert.equal(box.tErr('enregistrement impossible : EACCES'), 'could not save: EACCES'); assert.equal(box.tErr('tout autre texte : détail'), 'tout autre texte : détail'); assert.equal(box.tErr(undefined), '');
  const { speaksEnglish } = require('../lib/settings'); assert.deepEqual([['en', 'fr'], ['fr', 'en-US'], ['auto', 'en-US,en'], ['', 'fr-FR,fr'], ['auto', '*'], ['auto', undefined]].map(a => speaksEnglish(...a)), [true, false, true, false, false, false], 'prompts de départ');
  assert.match(box.skillText({ plugin: 'kalyxo', name: 'commit', description: 'Écrit' }), /^Writes/); assert.equal(box.skillText({ plugin: 'autre', name: 'commit', description: 'Écrit' }), 'Écrit');
});
