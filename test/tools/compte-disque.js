'use strict';
// Préchargé (--require) dans un serveur de test : compte ses accès au disque, écrits dans le fichier KX_COMPTE dix fois par seconde.
// Clé : « opération chemin ». Sert à test/repos.test.js.
const fs = require('node:fs');
const out = process.env.KX_COMPTE, count = {};
if (out && String(process.argv[1]).endsWith('server.js')) {
  const real = fs.writeFileSync;
  for (const name of ['statSync', 'existsSync', 'readdirSync', 'writeFileSync', 'readFileSync']) {
    const old = fs[name];
    fs[name] = Object.assign(function (p, ...a) { if (typeof p === 'string') { const k = `${name} ${p}`; count[k] = (count[k] || 0) + 1; } return old.call(this, p, ...a); }, old);
  }
  setInterval(() => real.call(fs, out, JSON.stringify(count)), 100).unref();
}
