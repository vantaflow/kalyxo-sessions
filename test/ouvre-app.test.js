'use strict';
// Ouverture de l'application fabriquée avant publication (scripts/ouvre-app.js) : ce qui ne demande pas de fenêtre
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { built, open } = require('../scripts/ouvre-app'), { build } = require('../package.json');

test('application fabriquée trouvée dans dist, celle de ce processeur d’abord ; rien : dit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-dist-')), put = (...p) => { const f = path.join(dir, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
  try {
    for (const p of ['win32', 'darwin', 'linux']) assert.equal(built(dir, p, 'x64'), '');
    const win = put('win-unpacked', `${build.win.executableName}.exe`), x64 = put('mac', 'Une App.app', 'Contents', 'MacOS', 'Une App'); put('win-unpacked', 'autre.exe');
    assert.equal(built(dir, 'win32', 'x64'), win); assert.equal(built(dir, 'darwin', 'arm64'), x64, 'à défaut'); const arm = put('mac-arm64', 'Une App.app', 'Contents', 'MacOS', 'Une App'); assert.equal(built(dir, 'darwin', 'arm64'), arm); assert.equal(built(dir, 'darwin', 'x64'), x64);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('application qui s’arrête toute seule, ou introuvable : échec tout de suite, avec ce qu’elle a dit ; rien ne reste', { timeout: 30000 }, async () => {
  const left = () => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('kalyxo-ouvre-')).length, before = left(), t0 = Date.now(), bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-mort-')), 'mort.js'); fs.writeFileSync(bad, "console.error('module manquant'); process.exit(3);");
  await assert.rejects(open(process.execPath, [bad]), e => /arrêtée toute seule : arrêtée \(code 3\)/.test(e.message) && /module manquant/.test(e.message));
  await assert.rejects(open(path.join(os.tmpdir(), 'pas-de-programme')), /arrêtée toute seule/); assert.ok(Date.now() - t0 < 20000); assert.equal(left(), before); fs.rmSync(path.dirname(bad), { recursive: true });
});
