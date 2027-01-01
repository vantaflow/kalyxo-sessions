'use strict';
// Copie de l'index de git, avec sa date. Git s'en sert : un fichier changé dans la même seconde que l'index est relu, au lieu d'être cru inchangé
// quand sa taille est la même. Une copie datée de maintenant lui cachait ce changement.
const fs = require('node:fs');

function copyIndex(from, to) {
  const st = fs.statSync(from);
  fs.copyFileSync(from, to);
  fs.utimesSync(to, st.atime, st.mtime);
}
module.exports = { copyIndex };
