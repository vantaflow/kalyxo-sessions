'use strict';
// Rapporteur de `node --test` : note chaque résultat dans CSM_TEST_RELEVE, pour test/tools/lance.js. Écrit aussitôt : l'arrêt forcé ne coupe rien
const fs = require('node:fs');
module.exports = async function* releve(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    fs.appendFileSync(process.env.CSM_TEST_RELEVE, JSON.stringify({ ok: type === 'test:pass' && data.skip === undefined, bad: type === 'test:fail' && data.todo === undefined, name: data.name, deep: data.nesting > 0, file: data.file }) + '\n');
  }
  yield '';
};
