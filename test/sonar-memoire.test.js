'use strict';
// Kalyxo hébergé : l'analyseur Sonar est borné en mémoire ; sur un ordinateur, rien ne change
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { engineLimits } = require('../lib/sonar');

test('analyseur Sonar : mémoire bornée sur un serveur, inchangée sur un ordinateur', () => {
  const pc = engineLimits(false, {}), serveur = engineLimits(true, {});
  assert.deepEqual([pc.java, pc.env], ['-Xmx768m', {}]);
  assert.deepEqual([serveur.java, serveur.env], ['-Xmx512m', { NODE_OPTIONS: '--max-old-space-size=900' }]);
  assert.ok(serveur.file === 400e3 && serveur.file < pc.file, 'fichier trop gros pour l’analyseur borné : écarté');
});
test('analyseur Sonar : options Node déjà posées gardées, plafond réglable', () => {
  assert.equal(engineLimits(true, { NODE_OPTIONS: '--no-warnings', CSM_SONAR_NODE_MB: '600' }).env.NODE_OPTIONS, '--no-warnings --max-old-space-size=600');
});
