'use strict';
// Rapporteur de `node --test` : note chaque essai (pas ceux qu'il contient : il échoue avec eux) dans CSM_TEST_RELEVE, pour test/tools/lance.js.
// Écrit aussitôt : l'arrêt forcé ne coupe rien. Pas le fichier : Node donne celui où test() est appelé, tools/part.js pour les plus gros
const fs = require('node:fs');
module.exports = async function* releve(source) {
  for await (const { type, data } of source) {
    if ((type !== 'test:pass' && type !== 'test:fail') || data.nesting > 0) continue;
    fs.appendFileSync(process.env.CSM_TEST_RELEVE, JSON.stringify([data.name, type === 'test:pass' || data.todo !== undefined]) + '\n');
  }
  yield '';
};
