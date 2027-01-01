'use strict';
// Module des mises à jour chargé comme dans l'app empaquetée : sans la section « build » de package.json (retirée
// par electron-builder) et avec un faux module electron. De 3.59.1 à 3.64.3, il plantait au lancement : plus
// aucune mise à jour proposée, sur Mac comme sur Windows.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');

test('mises à jour : le module démarre sans la section build de package.json et vérifie la dernière version', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-maj-'));
  const asked = [];
  const electron = {
    app: { isPackaged: true, getVersion: () => '1.0.0', getPath: () => tmp, quit: () => { } },
    net: { fetch: async u => { asked.push(u); return { ok: true, json: async () => ({ tag_name: 'v1.0.0', html_url: 'https://x' }) }; } },
    shell: { openExternal: () => { } }, Notification: { isSupported: () => false },
  };
  const realLoad = Module._load, realPkg = require.resolve('../package.json');
  const pkg = JSON.parse(fs.readFileSync(realPkg, 'utf8')); delete pkg.build; // comme dans l'app empaquetée
  Module._load = function (req, parent, ...rest) {
    if (req === 'electron') return electron;
    if (req === 'electron-updater') throw new Error('absent du test');
    if (req === '../package.json' && parent && /electron[\\/]updater\.js$/.test(parent.filename)) return pkg;
    return realLoad.call(this, req, parent, ...rest);
  };
  const plat = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const logs = [];
  try {
    delete require.cache[require.resolve('../electron/updater')];
    const up = require('../electron/updater')({ enabled: async () => true, onState: () => { }, log: m => logs.push(m) });
    await up.check();
    assert.equal(up.state.status, 'uptodate', logs.join('\n'));
    assert.match(asked[0], /api\.github\.com\/repos\/vantaflow\/kalyxo-sessions\/releases\/latest/);
  } finally {
    Module._load = realLoad;
    Object.defineProperty(process, 'platform', plat);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// 3.71.3 sur macOS : installation au lancement + bouton « Redémarrer » pendant l'arrêt du serveur = deux scripts de
// remplacement en même temps, l'app a disparu du dossier Applications. Une seule installation doit partir.
test('mises à jour : deux demandes d’installation simultanées n’en lancent qu’une', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-maj-'));
  let opened = 0, quits = 0, stops = 0;
  const electron = {
    app: { isPackaged: true, getVersion: () => '1.0.0', getPath: () => tmp, quit: () => { quits++; } },
    net: { fetch: async () => ({ ok: true, json: async () => ({ tag_name: 'v1.0.0', html_url: 'https://x' }) }) },
    shell: { openExternal: () => { opened++; } }, Notification: { isSupported: () => false },
  };
  const realLoad = Module._load;
  Module._load = function (req, parent, ...rest) {
    if (req === 'electron') return electron;
    if (req === 'electron-updater') throw new Error('absent du test');
    return realLoad.call(this, req, parent, ...rest);
  };
  try {
    delete require.cache[require.resolve('../electron/updater')];
    const up = require('../electron/updater')({ enabled: async () => true, onState: () => { }, log: () => { }, beforeInstall: async () => { stops++; } });
    // pas de version prête : lien vers la page, à chaque demande (rien ne reste bloqué)
    await Promise.all([up.install(), up.install()]);
    await up.install();
    assert.equal(opened, 2, 'deux demandes simultanées = un seul lien ; une demande suivante en rouvre un');
    assert.equal(stops + quits, 0);
  } finally {
    Module._load = realLoad;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// 3.72.1 sur macOS : téléchargement coupé par le réseau (Wi-Fi, VPN), nouvel essai seulement 30 min plus tard.
test('mises à jour macOS : coupure réseau pendant le téléchargement, nouvel essai dans la foulée', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-maj-'));
  let ymlTries = 0, last = '2.0.0';
  const electron = {
    app: { isPackaged: true, getVersion: () => '1.0.0', getPath: () => tmp, quit: () => { } },
    net: { fetch: async u => {
      if (/releases\/latest$/.test(u)) return { ok: true, json: async () => ({ tag_name: 'v' + last, html_url: 'https://x', assets: [{ name: 'x-arm64.dmg', size: 1 }, { name: 'x-x64.dmg', size: 1 }, { name: 'latest-mac.yml' }] }) };
      if (/latest-mac\.yml$/.test(u)) { ymlTries++; if (ymlTries <= 2) throw new Error('net::ERR_NETWORK_CHANGED'); return { ok: true, text: async () => 'version: 2.0.0\nfiles: []' }; }
      return { ok: false, status: 404, text: async () => '' }; // .sig absente : « version non signée », pas de nouvel essai
    } },
    shell: { openExternal: () => { } }, Notification: { isSupported: () => false },
  };
  const realLoad = Module._load;
  Module._load = function (req, parent, ...rest) {
    if (req === 'electron') return electron;
    if (req === 'electron-updater') throw new Error('absent du test');
    return realLoad.call(this, req, parent, ...rest);
  };
  const plat = Object.getOwnPropertyDescriptor(process, 'platform'), exe = process.execPath;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  process.execPath = path.join(tmp, 'Claude Sessions.app', 'Contents', 'MacOS', 'Claude Sessions');
  process.env.CSM_UPDATE_RETRY_MS = '1';
  const logs = [];
  try {
    delete require.cache[require.resolve('../electron/updater')];
    const up = require('../electron/updater')({ enabled: async () => true, onState: () => { }, log: m => logs.push(m) });
    await up.check();
    assert.equal(ymlTries, 3, logs.join('\n'));
    assert.match(up.state.error || '', /non signée/, 'erreur finale : la vraie cause, sans nouvel essai');
    // refusée pour de bon : pas retéléchargée à chaque contrôle, même après une relance ; à la main ou pour une version plus récente, oui
    await up.check(); assert.equal(ymlTries, 3); assert.deepEqual([up.state.status, /non signée/.test(up.state.error)], ['available', true]);
    const held = () => JSON.parse(fs.readFileSync(path.join(tmp, 'update-held.json'), 'utf8')), wait = () => Math.round((held().until - Date.now()) / 3600e3); assert.deepEqual([held().n, wait()], [1, 1]);
    await up.check(true); assert.equal(ymlTries, 4); assert.deepEqual([held().n, wait()], [2, 2]); last = '3.0.0'; await up.check(); assert.equal(ymlTries, 5); assert.deepEqual([held().version, held().n], ['3.0.0', 1]);
  } finally {
    Module._load = realLoad;
    Object.defineProperty(process, 'platform', plat); process.execPath = exe;
    delete process.env.CSM_UPDATE_RETRY_MS;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('mises à jour macOS : version minimale du système comparée nombre par nombre', () => {
  const realLoad = Module._load; Module._load = function (req, ...rest) { return req === 'electron' ? {} : realLoad.call(this, req, ...rest); };
  try {
    delete require.cache[require.resolve('../electron/updater')]; const { olderOs } = require('../electron/updater');
    for (const [have, need, old] of [['11.7.10', '12.0', true], ['12.0', '12.0', false], ['26.1', '12.0', false], ['10.15.7', '10.9', false], ['', '12.0', false], ['13.2', '', false]]) assert.equal(olderOs(have, need), old, `${have} / ${need}`);
  } finally { Module._load = realLoad; delete require.cache[require.resolve('../electron/updater')]; }
});

// 3.95.2 sous Windows : installation silencieuse qui ne prend pas ; relancée dans l'ancienne version, l'app réinstallait
// au lancement et se refermait en boucle. L'échec est reconnu au lancement suivant ; une réussite efface la trace.
test('mises à jour : installation qui n’a pas pris reconnue au lancement (pas de boucle), réussite effacée', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-maj-'));
  let version = '1.0.0';
  const electron = {
    app: { isPackaged: true, getVersion: () => version, getPath: () => tmp, quit: () => { } },
    net: { fetch: async () => ({ ok: true, json: async () => ({ tag_name: 'v1.0.0', html_url: 'https://x' }) }) },
    shell: { openExternal: () => { } }, Notification: { isSupported: () => false },
  };
  const realLoad = Module._load;
  Module._load = function (req, parent, ...rest) {
    if (req === 'electron') return electron;
    if (req === 'electron-updater') throw new Error('absent du test');
    return realLoad.call(this, req, parent, ...rest);
  };
  const file = path.join(tmp, 'update-attempt.json');
  const load = () => { const logs = []; delete require.cache[require.resolve('../electron/updater')]; require('../electron/updater')({ enabled: async () => false, onState: () => { }, log: m => logs.push(m) }); return logs.join('\n'); };
  try {
    fs.writeFileSync(file, JSON.stringify({ version: '1.1.0', from: '1.0.0', at: Date.now(), tries: 1 }));
    assert.match(load(), /l'installation de la version 1\.1\.0 n'a pas pris \(toujours en 1\.0\.0, essai 1\) : pas de nouvelle installation au lancement/);
    assert.ok(fs.existsSync(file), 'trace gardée (essais comptés)');
    fs.writeFileSync(file, JSON.stringify({ version: '1.1.0', from: '1.0.0', at: Date.now(), tries: 2 }));
    assert.match(load(), /seul le bouton/, 'deux échecs : plus d’installation automatique');
    version = '1.1.0';
    assert.match(load(), /installation de la version 1\.1\.0 réussie/);
    assert.ok(!fs.existsSync(file), 'trace effacée après réussite');
  } finally {
    Module._load = realLoad;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// Windows, 27/12 : mise à jour lancée quelques secondes après un réveil, ratée, sans rien à l'écran ni dans le journal.
test('mises à jour (Windows) : fenêtre avant l’arrêt des sessions, installeur noté ; pas au lancement juste après un réveil', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-maj-')), steps = [], logs = [];
  const { EventEmitter } = require('events');
  const updater = new EventEmitter();
  Object.assign(updater, { installerPath: path.join(tmp, 'Setup-1.1.0.exe'), checkForUpdates: async () => { }, quitAndInstall: (silent, run) => steps.push(`installeur ${silent} ${run}`) });
  const electron = {
    app: { isPackaged: true, getVersion: () => '1.0.0', getPath: () => tmp, quit: () => { } }, net: { fetch: async () => { throw new Error('non'); } },
    shell: { openExternal: () => { } }, Notification: { isSupported: () => false }, powerMonitor: new EventEmitter(),
  };
  const wininstall = require('../electron/wininstall'), real = { ...wininstall };
  let wake = Date.now() - 60e3;
  wininstall.lastWake = async () => wake;
  wininstall.showWindow = o => steps.push(`fenêtre ${o.version} ${o.lang} ${o.relaunch}`);
  const realLoad = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? electron : req === 'electron-updater' ? { autoUpdater: updater } : realLoad.call(this, req, ...rest); };
  const plat = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const pause = () => new Promise(r => setTimeout(r, 50));
  const load = () => { delete require.cache[require.resolve('../electron/updater')]; updater.removeAllListeners(); return require('../electron/updater')({ enabled: async () => true, beforeInstall: async () => { steps.push('sessions arrêtées'); }, onState: () => { }, lang: async () => 'en-US', log: m => logs.push(m) }); };
  try {
    const u = load();
    updater.emit('update-downloaded', { version: '1.1.0' }); await pause();
    assert.deepEqual(steps, [], 'réveil il y a 1 min : rien au lancement');
    assert.match(logs.join('\n'), /réveillé il y a moins de 5 min : version 1\.1\.0 installée plus tard/);
    await u.install(); // le bouton, lui, installe tout de suite
    assert.deepEqual(steps, ['fenêtre 1.1.0 en true', 'sessions arrêtées', 'installeur true true']);
    const a = JSON.parse(fs.readFileSync(path.join(tmp, 'update-attempt.json'), 'utf8'));
    assert.equal(a.installer, 'Setup-1.1.0.exe'); assert.equal(a.tries, 1);
    // resté dans l'ancienne version : la raison est dans le journal
    fs.writeFileSync(path.join(tmp, 'update-result.json'), JSON.stringify({ version: '1.1.0', why: 'failed', code: 2, seconds: 9, left: ['Claude Sessions.exe (mcp.js)'] }));
    load();
    assert.match(logs.join('\n'), /installeur 1\.1\.0 : fichiers non remplacés, code de sortie 2, 9 s, .*mcp\.js/);
    // réveil ancien : installée au lancement, comme avant ; une fenêtre qui échoue n'arrête rien
    fs.rmSync(path.join(tmp, 'update-attempt.json')); steps.length = 0; wake = Date.now() - 3600e3;
    wininstall.showWindow = () => { throw new Error('PowerShell interdit'); };
    load(); updater.emit('update-downloaded', { version: '1.1.0' }); await pause();
    assert.deepEqual(steps, ['sessions arrêtées', 'installeur true true']);
  } finally {
    Object.defineProperty(process, 'platform', plat); Module._load = realLoad; Object.assign(wininstall, real);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
