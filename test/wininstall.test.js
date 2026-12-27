'use strict';
// Installation d'une mise à jour sous Windows (electron/wininstall.js, install-window.ps1) : résultat noté, app rouverte
// pendant l'installation, échec suivi d'une réouverture. Faux installeur (copie de node), dans un dossier jetable.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const W = require('../electron/wininstall');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'csm-inst-'));
const drop = d => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
const attempt = (dir, a) => fs.writeFileSync(W.files(dir).attempt, JSON.stringify(a));

test('installation : app rouverte pendant l’installeur → refermée ; jamais après, ni dans la nouvelle version', () => {
  const dir = tmpDir(), now = Date.now(), on = () => true, off = () => false, f = W.files(dir);
  const open = o => W.reopenedDuringInstall({ dir, version: '1.0.0', running: on, now, waitMs: 300, ...o });
  try {
    assert.equal(open(), '', 'aucune installation notée');
    attempt(dir, { version: '1.1.0', from: '1.0.0', at: now - 60e3, installer: 'Setup-1.1.0.exe' });
    assert.equal(open({ running: off }), '', 'installeur fini');
    assert.equal(open({ version: '1.1.0' }), '', 'nouvelle version : elle s’ouvre');
    assert.equal(open({ now: now + 11 * 60e3 }), '', 'installeur bloqué : l’app reste ouvrable');
    assert.equal(fs.existsSync(f.signal), false);
    assert.equal(open(), 'alone', 'pas de fenêtre : l’app le dit elle-même');
    assert.equal(fs.existsSync(f.signal), false, 'demande retirée');
    fs.writeFileSync(f.result, JSON.stringify({ version: '1.1.0', why: 'failed' }));
    assert.equal(open(), '', 'échec déjà noté : l’app rouverte par la fenêtre reste ouverte');
    fs.rmSync(f.result);
    attempt(dir, { version: '1.1.0', from: '1.0.0', at: now - 60e3 }); // noté par une version précédente
    assert.equal(open(), '');
    assert.equal(W.stillInstalling(dir, on), false);
    attempt(dir, { version: '1.1.0', from: '1.0.0', at: now, installer: 'Setup-1.1.0.exe' });
    assert.equal(W.stillInstalling(dir, on), true); assert.equal(W.stillInstalling(dir, off), false);
  } finally { drop(dir); }
});

test('installation : résultat de l’installeur écrit une fois dans le journal', () => {
  const dir = tmpDir(), put = r => fs.writeFileSync(W.files(dir).result, JSON.stringify(r));
  try {
    assert.equal(W.takeResult(dir, '1.1.0'), '');
    put({ version: '1.1.0', why: 'failed', code: 2, seconds: 12, left: ['Claude Sessions.exe (mcp.js)', 'Claude Sessions.exe *'] });
    assert.equal(W.takeResult(dir, '1.2.0'), '', 'autre version');
    assert.equal(W.takeResult(dir, '1.1.0'), 'fichiers non remplacés, code de sortie 2, 12 s, programmes de Kalyxo encore ouverts (* : après l\'échec) : Claude Sessions.exe (mcp.js), Claude Sessions.exe *');
    assert.equal(W.takeResult(dir, '1.1.0'), '', 'lu une seule fois');
    put({ version: '1.1.0', why: 'ok', code: 0, seconds: 80, left: [] });
    assert.equal(W.takeResult(dir, '1.1.0'), 'terminée, code de sortie 0, 80 s');
  } finally { drop(dir); }
});

const win = { skip: process.platform !== 'win32' && 'Windows seulement', timeout: 90e3 };
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
const until = async (fn, ms = 40e3) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { try { const v = fn(); if (v) return v; } catch { /* pas encore */ } } return null; };
// app et installeur factices, dans un dossier au nom difficile ; « to » = version laissée par l'installeur ('' : aucune)
async function scenario({ code, to, start = true, relaunch = true, during } = {}) {
  const top = tmpDir(), dir = path.join(top, "Été d'essai & co (1)"), appDir = path.join(dir, 'app'), meta = path.join(appDir, 'resources', 'app');
  fs.mkdirSync(meta, { recursive: true });
  const pkg = path.join(meta, 'package.json'), app = path.join(appDir, 'faux-kalyxo.cmd'), opened = path.join(dir, 'rouverte'), repaired = path.join(dir, 'reparee');
  const installer = path.join(dir, `faux-setup-${process.pid}-${Math.random().toString(36).slice(2, 8)}.exe`), hook = path.join(top, 'hook.js');
  fs.writeFileSync(pkg, JSON.stringify({ version: '1.0.0' }));
  fs.copyFileSync(process.execPath, installer);
  fs.writeFileSync(app, '@echo oui> "%~dp0..\\rouverte"\r\n@exit\r\n');
  fs.writeFileSync(hook, `require('fs').writeFileSync(${JSON.stringify(repaired)}, 'oui'); process.exit(0);`); // installeur relancé par la fenêtre
  const old = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require "${hook.replaceAll('\\', '/')}"`;
  try { W.showWindow({ dir, version: '1.1.0', installer, exe: app, relaunch, lang: 'fr', headless: true, startMs: 5000 }); }
  finally { if (old === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = old; }
  await sleep(1500);
  attempt(dir, { version: '1.1.0', from: '1.0.0', at: Date.now(), installer: path.basename(installer) });
  const act = to ? `f.writeFileSync(p, JSON.stringify({ version: '${to}' }))` : 'f.rmSync(p)';
  if (start) spawn(installer, ['-e', `const f = require('fs'), p = ${JSON.stringify(pkg)}; setTimeout(() => { ${act}; process.exit(${code}); }, 12000)`], { stdio: 'ignore', env: { ...process.env, NODE_OPTIONS: '' } });
  let seen = '';
  if (during) { await sleep(1000); seen = W.reopenedDuringInstall({ dir, version: '1.0.0', waitMs: 15e3 }); }
  const r = await until(() => JSON.parse(fs.readFileSync(W.files(dir).result, 'utf8')));
  if (r && !r.ok) await until(() => fs.existsSync(opened) || fs.existsSync(repaired), relaunch || !to ? 20e3 : 2000); else if (during) await until(() => fs.existsSync(opened), 20e3); else await sleep(1500);
  const out = { ...r, seen, opened: fs.existsSync(opened), repaired: fs.existsSync(repaired) };
  await sleep(300); drop(top);
  return out;
}
const pick = (o, ...k) => k.map(x => o[x]);
// chacun a sa fenêtre (dossier différent) : lancés ensemble
test('installation (Windows) : fin de l’installeur, résultat noté et suite donnée', win, async () => {
  const [ok, ko, broken, never, quit, reopened] = await Promise.all([
    scenario({ code: 0, to: '1.1.0' }), scenario({ code: 2, to: '1.0.0' }), scenario({ code: 2, to: '' }),
    scenario({ start: false }), scenario({ code: 2, to: '1.0.0', relaunch: false }), scenario({ code: 0, to: '1.1.0', relaunch: false, during: true }),
  ]);
  assert.deepEqual(pick(ok, 'why', 'ok', 'code', 'found', 'opened'), ['ok', true, 0, '1.1.0', false], 'réussie : l’installeur rouvre l’app lui-même');
  assert.deepEqual(pick(ko, 'why', 'ok', 'code', 'found', 'opened', 'repaired'), ['failed', false, 2, '1.0.0', true, false], 'échec : app rouverte');
  assert.deepEqual(pick(broken, 'why', 'found', 'opened', 'repaired'), ['failed', '', false, true], 'app à moitié remplacée : installeur relancé');
  assert.deepEqual(pick(never, 'why', 'opened'), ['not-started', true], 'installeur bloqué : app rouverte');
  assert.deepEqual(pick(quit, 'why', 'opened'), ['failed', false], 'en quittant : pas rouverte');
  assert.deepEqual(pick(reopened, 'seen', 'why', 'opened'), ['shown', 'ok', true], 'ouverte pendant une installation en quittant : rouverte à la fin');
});
test('installation (Windows) : dernier réveil lu sans erreur, installeur absent reconnu', win, async () => {
  const at = await W.lastWake();
  assert.ok(at >= 0 && at <= Date.now() + 1000, String(at));
  assert.equal(W.isRunning('aucun-programme-de-ce-nom.exe'), false);
});
