'use strict';
require('../lib/tz').alignTimezone();
// Contacts et sessions partagées (lib/salons.js) : application d'ordinateur seulement. Deux Kalyxo réels, l'un en ligne (CSM_SERVER=1).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..'), TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-contacts-'))), P = 23200 + Math.floor(Math.random() * 1500), procs = [], WHY = /Les contacts s’utilisent dans l’application d’ordinateur/;
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
let online, pc;
function start(name, port, server) {
  const home = path.join(TMP, name, 'home'), data = path.join(TMP, name, 'data'); for (const d of [home, data]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ friendMessages: true })); // allumé à la main dans le fichier : ne doit rien ouvrir en ligne
  const env = { ...process.env, CSM_SERVER: server, CSM_PORT: String(port), CSM_DATA: data, HOME: home, USERPROFILE: home, CSM_SECRETS_FILE_ONLY: '1', CSM_HARDWARE_FILE: path.join(TMP, name, 'materiel.txt'), CSM_NO_PLUGIN_INSTALL: '1', CSM_NO_RTK: '1', CSM_NO_DEVTOOLS: '1', CSM_CLAUDE: process.execPath, CSM_CLAUDE_ARGS: `"${path.join(__dirname, 'fake-claude.js')}"`, CSM_WIPE_DEPS: path.join(__dirname, 'fake-wipe-deps.js') };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_)|^AZURE_DEVOPS/.test(k)) delete env[k];
  procs.push(spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: 'ignore' }));
  const token = () => fs.readFileSync(path.join(data, 'token'), 'utf8').trim();
  const api = (method, p, body) => new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { Host: `127.0.0.1:${port}`, 'X-CSM-Token': token(), 'Content-Type': 'application/json' } }, res => { let b = ''; res.on('data', c => { b += c; }); res.on('end', () => { let j = b; try { j = JSON.parse(b); } catch { /* page */ } resolve({ status: res.statusCode, body: j }); }); }); r.on('error', reject); r.end(body ? JSON.stringify(body) : undefined); });
  return { api, port, token };
}
before(async () => {
  online = start('ligne', P, '1'); pc = start('pc', P + 1, '');
  for (const x of [online, pc]) for (let i = 0; ; i++) { try { if ((await x.api('GET', '/api/version')).status === 200) break; } catch { /* démarre */ } if (i > 150) throw new Error('pas démarré'); await sleep(200); }
});
after(async () => { for (const p of procs) p.kill(); await sleep(600); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); });

const id = 'a'.repeat(32), CALLS = [['GET', '/api/salons'], ['GET', '/api/salons/mine'], ['POST', '/api/salons', { name: 'x' }], ['POST', '/api/salons/join', { code: 'x' }], ['POST', '/api/salons/contacts', { fp: 'AAAA-AAAA-AAAA-AAAA', name: 'x' }], ['PUT', '/api/salons/identity', { name: 'x' }], ['POST', '/api/salons/send', { message: 'x' }], ['POST', `/api/salons/${id}/ask`, { text: 'x' }], ['POST', `/api/salons/${id}/file`, {}], ['POST', `/api/salons/${id}/review`, {}], ['GET', `/api/salons/${id}/feed`], ['PATCH', `/api/salons/${id}`, {}], ['DELETE', `/api/salons/${id}`]];
test('en ligne : inviter, accepter, lister, écrire, recevoir : tout est refusé, avec l’explication ; le réglage ne s’allume pas', async () => {
  for (const [m, p, b] of CALLS) { const r = await online.api(m, p, b); assert.equal(r.status, 403, `${m} ${p}`); assert.match(r.body.error, WHY); }
  assert.equal((await online.api('GET', '/api/settings')).body.friendMessages, false); assert.equal((await online.api('PUT', '/api/settings', { friendMessages: true })).status, 403); assert.equal((await online.api('GET', '/api/settings')).body.friendMessages, false);
});
test('sur ordinateur : rien ne change', async () => {
  assert.equal((await pc.api('GET', '/api/settings')).body.friendMessages, true); const r = await pc.api('GET', '/api/salons'); assert.equal(r.status, 200); assert.equal(r.body.on, true);
  for (const [m, p, b] of CALLS) { const x = await pc.api(m, p, b); assert.doesNotMatch(String(x.body?.error || ''), WHY, `${m} ${p}`); }
});
test('outils des sessions : « ami » et « amis » absents en ligne, présents sur ordinateur', () => {
  const ask = (CSM_SERVER, msgs) => spawnSync(process.execPath, [path.join(ROOT, 'lib', 'memai', 'mcp.js')], { input: msgs.map((m, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...m })).join('\n') + '\n', env: { ...process.env, CSM_SERVER, CSM_PORT: '1' }, encoding: 'utf8', timeout: 15000 }).stdout.trim().split('\n').map(l => JSON.parse(l));
  const list = { method: 'tools/list' }, names = o => o.result.tools.map(t => t.name), here = names(ask('', [list])[0]), there = names(ask('1', [list])[0]);
  assert.ok(here.includes('ami') && here.includes('amis')); assert.deepEqual(here.filter(n => !there.includes(n)), ['ami', 'amis']);
  for (const x of ask('1', [{ method: 'tools/call', params: { name: 'ami', arguments: { message: 'x' } } }, { method: 'tools/call', params: { name: 'amis', arguments: {} } }])) assert.match(JSON.stringify(x), WHY);
});
