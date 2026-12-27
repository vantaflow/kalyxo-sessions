'use strict';
// Aperçu en images (lib/shots.js) : adresses locales seulement ; vraies captures si un navigateur est installé.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), http = require('node:http');
const shots = require('../lib/shots');

test('adresse locale seulement, jamais Kalyxo lui-même ni un autre site', () => {
  assert.equal(shots.localUrl('http://localhost:5173/a?b=1', 7890), 'http://localhost:5173/a?b=1'); assert.equal(shots.localUrl('https://127.0.0.1:3000', '7890'), 'https://127.0.0.1:3000/');
  for (const v of ['http://localhost:7890/', 'http://127.0.0.1:7890/api', 'http://exemple.fr:80/', 'http://localhost.exemple.fr:3000/', 'http://moi:mdp@localhost:3000/', 'http://169.254.169.254:80/', 'file:///etc/passwd', 'javascript:1', 'http://localhost/', '', null, {}]) assert.equal(shots.localUrl(v, 7890), '', String(v));
  assert.ok(shots.candidates('win32', { ProgramFiles: 'C:\\P' }).every(p => p.startsWith('C:\\P\\'))); assert.equal(shots.candidates('win32', {}).length, 0);
});

test('vraies captures : téléphone et ordinateur, page trop large signalée, page éteinte expliquée, aucun dossier laissé', { skip: !shots.browser() && 'aucun navigateur ici', timeout: 120000 }, async () => {
  const srv = http.createServer((q, r) => r.end('<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;background:#fa0"><div style="width:700px">large</div>')), old = process.env.CSM_SERVER; await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${srv.address().port}/`, left = () => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('kalyxo-images-')).length, before = left();
  if (process.platform === 'linux') process.env.CSM_SERVER = '1';
  try {
    const r = await shots.take(url, shots.browser()); assert.deepEqual(r.map(x => [x.name, x.width, x.overflow]), [['phone', 390, 700], ['desktop', 1280, 0]]);
    for (const x of r) { const b = Buffer.from(x.image.split(',')[1], 'base64'); assert.equal(b.readUInt16BE(0), 0xffd8); assert.ok(b.length > 1000); }
    srv.closeAllConnections(); await new Promise(ok => srv.close(ok)); await assert.rejects(shots.take(url, shots.browser()), /ne répond pas/); assert.equal(left(), before);
    if (process.platform === 'linux') assert.ok(!require('node:child_process').execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n').some(l => l.includes('--user-data-dir=' + require('node:path').join(os.tmpdir(), 'kalyxo-images-'))), 'aucun navigateur laissé');
  } finally { srv.close(); if (old === undefined) delete process.env.CSM_SERVER; else process.env.CSM_SERVER = old; }
});
