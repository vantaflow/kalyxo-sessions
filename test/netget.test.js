'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { getWhole } = require('../lib/netget');

async function serve(t, fn) {
  const s = http.createServer(fn); await new Promise(r => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${s.address().port}/`;
}
test('réponse figée après les en-têtes : abandonnée vite, au lieu de bloquer la synchro', async t => {
  const u = await serve(t, (q, r) => { r.writeHead(200, { 'content-length': '10' }); r.write('abc'); });
  const at = Date.now(); await assert.rejects(getWhole(u, {}, { idle: 150, max: 5000 }), { name: 'TimeoutError' }); assert.ok(Date.now() - at < 2000);
});
test('réponse lente mais qui avance : gardée, plus longue que le délai de silence ; jamais plus que le maximum', async t => {
  const u = await serve(t, (q, r) => { let n = 0; const i = setInterval(() => { r.write('x'); if (++n === 6) { clearInterval(i); r.end(); } }, 100); r.on('close', () => clearInterval(i)); });
  assert.equal(await (await getWhole(u, {}, { idle: 400, max: 5000 })).text(), 'xxxxxx');
  await assert.rejects(getWhole(u, {}, { idle: 400, max: 250 }), { name: 'TimeoutError' });
});
test('statut, en-têtes et contenu binaire rendus tels quels ; redirection et réponse vide comprises', async t => {
  const u = await serve(t, (q, r) => { if (q.url === '/vide') { r.writeHead(204); return r.end(); } if (q.url === '/ici') { r.writeHead(302, { location: '/' }); return r.end(); } r.writeHead(429, { 'retry-after': '7' }); r.end(Buffer.from([0, 255, 1])); });
  const o = { redirect: 'manual' }, d = { idle: 1000, max: 2000 }, r = await getWhole(u, o, d);
  assert.deepEqual([r.status, r.headers.get('retry-after'), [...Buffer.from(await r.arrayBuffer())]], [429, '7', [0, 255, 1]]);
  assert.equal((await getWhole(u + 'vide', o, d)).status, 204); assert.equal((await getWhole(u + 'ici', o, d)).status, 302);
});
