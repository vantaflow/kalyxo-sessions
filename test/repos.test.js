'use strict';
// Kalyxo au repos : pas de travail répété pour rien. Sous Windows, chaque accès au disque passe par l'antivirus.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..'), wait = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

test('au repos : réglages, fichier d’état et dossiers de conversations ne sont pas relus en boucle', async () => {
  const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-repos-'))), HOME = path.join(TMP, 'home'), DATA = path.join(TMP, 'data'), PROJECTS = path.join(HOME, '.claude', 'projects'), compte = path.join(TMP, 'compte.json');
  fs.mkdirSync(DATA, { recursive: true }); for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(PROJECTS, 'projet-' + i), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ onboarded: true, lang: 'fr', autoUpdate: false }));
  const PORT = await freePort(), env = { ...process.env, HOME, USERPROFILE: HOME, TMPDIR: TMP, TEMP: TMP, TMP, CSM_PORT: String(PORT), CSM_DATA: DATA, CSM_SECRETS_FILE_ONLY: '1', CSM_NO_RTK: '1', CSM_NO_PLUGIN_INSTALL: '1', CSM_NO_GH_TOKEN: '1', CSM_SLEEP_PRESSURE: '0', CSM_NAME_POLL: '200',
    CSM_SHOP_URL: 'http://127.0.0.1:9/', CSM_DEFAULT_SYNC_SERVER: 'http://127.0.0.1:9', CSM_CLAUDE: process.execPath, CSM_CLAUDE_ARGS: `"${path.join(__dirname, 'fake-claude.js')}"`, KX_COMPTE: compte, NODE_OPTIONS: `--require "${path.join(__dirname, 'tools', 'compte-disque.js').replaceAll('\\', '/')}"` };
  for (const k of ['CSM_SERVER', 'KALYXO_URL', 'KALYXO_COMPTE', 'NODE_TEST_CONTEXT']) delete env[k];
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: 'ignore' }), url = `http://127.0.0.1:${PORT}`;
  try {
    let page = ''; for (let i = 0; i < 200 && !page; i++) { page = await fetch(url).then(r => r.text(), () => ''); if (!page) await wait(100); }
    const token = /csm-token" content="([^"]+)|TOKEN ?= ?"([^"]+)|token":"([^"]+)/.exec(page)?.slice(1).find(Boolean), headers = { 'x-csm-token': token, 'content-type': 'application/json' };
    const cwd = path.join(TMP, 'travail'); fs.mkdirSync(cwd);
    for (const name of ['a', 'b', 'c']) assert.equal((await fetch(url + '/api/sessions', { method: 'POST', headers, body: JSON.stringify({ cwd, name }) })).status, 200);
    await wait(9000); // démarrage passé
    // compteur réécrit dix fois par seconde par le serveur : lu à moitié écrit, il est relu
    const read = async () => { for (let i = 0; ; i++) try { return JSON.parse(fs.readFileSync(compte, 'utf8')); } catch (e) { if (i > 40) throw e; await wait(50); } }, before = await read(); await wait(6000); const after = await read();
    const sum = f => Object.keys(after).filter(f).reduce((n, k) => n + after[k] - (before[k] || 0), 0), seen = {
      reglages: sum(k => k === 'statSync ' + path.join(DATA, 'settings.json')), etat: sum(k => /^writeFileSync .*csm-engines/.test(k)), dossiers: sum(k => /^(existsSync|readdirSync) /.test(k) && k.includes(PROJECTS)) };
    console.log('en 6 s au repos :', JSON.stringify(seen));
    assert.ok(seen.reglages <= 7, `réglages : ${seen.reglages}`); assert.ok(seen.etat <= 1, `fichier d’état : ${seen.etat}`); assert.ok(seen.dossiers <= 200, `dossiers : ${seen.dossiers}`);
    // réglage changé à la main : vu dans la seconde
    fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')), lang: 'en' })); await wait(1200);
    assert.equal((await (await fetch(url + '/api/settings', { headers })).json()).lang, 'en');
  } finally { srv.kill(); await wait(500); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
