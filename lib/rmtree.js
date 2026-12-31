'use strict';
// Efface un dossier de travail de Kalyxo, même s'il contient des fichiers en lecture seule : les objets de git le sont, et Windows refuse alors.
// Jamais à travers un lien : seul ce qui est réellement dans le dossier est rendu modifiable.
const fs = require('node:fs'), path = require('node:path');
const OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
function writable(p) {
  let st; try { st = fs.lstatSync(p); } catch { return; }
  if (st.isSymbolicLink()) return;
  try { fs.chmodSync(p, st.isDirectory() ? 0o700 : 0o600); } catch { /* l'effacement dira pourquoi */ }
  if (st.isDirectory()) for (const f of fs.readdirSync(p)) writable(path.join(p, f));
}
function rmTree(dir) {
  try { fs.rmSync(dir, OPTS); } catch (e) {
    if (!['EPERM', 'EACCES', 'ENOTEMPTY'].includes(e.code)) throw e;
    writable(dir); fs.rmSync(dir, OPTS);
  }
}
// restes d'un envoi coupé, ou refusés par une ancienne version : un jour plus tard, plus personne ne s'en sert
function sweep(parent, prefix, olderThan = 86400e3) {
  let names = []; try { names = fs.readdirSync(parent); } catch { return 0; }
  let n = 0;
  for (const f of names) {
    if (!f.startsWith(prefix)) continue;
    const p = path.join(parent, f);
    try { const st = fs.lstatSync(p); if (st.isDirectory() && Date.now() - st.mtimeMs > olderThan) { rmTree(p); n++; } } catch { /* repris au prochain démarrage */ }
  }
  return n;
}
module.exports = { rmTree, sweep };
