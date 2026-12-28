'use strict';
// Lien « À approuver » du Kalyxo hébergé (public/panel.js) : l'administration, jamais l'accueil de Mon compte
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

test('proposition à approuver : ouverte dans l’administration ; ailleurs, ou branche ordinaire : GitHub', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'panel.js'), 'utf8').replaceAll('\r\n', '\n'), from = src.indexOf('  function approveUrl('), to = src.indexOf('  F.approveUrl'); assert.ok(from > 0 && to > from);
  const url = (compte, branch) => vm.runInNewContext(`${src.slice(from, to)}; approveUrl(${JSON.stringify(branch)})`, { URL, document: { documentElement: { dataset: compte ? { compte } : {} } } });
  assert.equal(url('https://compte.exemple.test/', 'vps/essai'), 'https://admin.exemple.test/#approuver');
  assert.equal(url('https://exemple.test/compte', 'vps/essai'), 'https://exemple.test/compte?vers=approuver');
  assert.equal(url('https://compte.exemple.test/', 'ma-branche'), ''); assert.equal(url('', 'vps/essai'), '');
});
