'use strict';
// Jeton de la CLI GitHub (lib/ghtoken.js) : gardé quand il existe, redemandé quand il manque ou qu'il est refusé
const { test } = require('node:test'), assert = require('node:assert/strict');
delete process.env.CSM_NO_GH_TOKEN;
const { reader } = require('../lib/ghtoken');

test('pas de jeton : redemandé un peu plus tard, pas à chaque lecture ; trouvé : gardé ; refusé : oublié', async () => {
  let now = 0, n = 0, out = ''; const get = reader({ now: () => now, run: async () => { n++; if (!out) throw new Error('pas connecté'); return out + '\n'; } });
  assert.equal(await get(), ''); assert.equal(await get(), ''); assert.equal(n, 1); now += 31e3; out = 'jeton-1'; assert.equal(await get(), 'jeton-1', '« gh auth login » fait entre-temps'); now += 864e5; assert.equal(await get(), 'jeton-1'); assert.equal(n, 2);
  out = 'jeton-2'; get.refused('un autre'); assert.equal(await get(), 'jeton-1'); get.refused('jeton-1'); assert.equal(await get(), 'jeton-2');
  assert.deepEqual(await Promise.all([get(), get()]), ['jeton-2', 'jeton-2']); assert.equal(n, 3, 'une seule commande à la fois');
});
