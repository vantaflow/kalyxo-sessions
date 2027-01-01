'use strict';
// Anciennes copies de conversations (« <conversation>.jsonl.<date>.ancien », mises de côté par lib/serverkeep.js, serverwork.js et serverlink.js quand une
// version plus complète prend leur place) : effacées pour de bon après 30 jours (accord de l'utilisateur, 01/01/2027). Gardée si la conversation
// elle-même n'est plus là : ce serait la dernière trace. La date est celle du nom, posée par Kalyxo ; un lien ou un autre fichier n'est jamais touché.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const OLD = /^([\w-]{1,80}\.jsonl)\.(\d{13})\.ancien$/, KEEP = 30 * 86400e3, DAY = 86400e3;

const list = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } }; // pas encore de conversation, ou dossier refusé
// copie à effacer ? vieille de 30 jours, et sa conversation est toujours là
function isDone(dir, f, now) {
  const m = f.isFile() && OLD.exec(f.name);
  return !!m && now - Number(m[2]) >= KEEP && !!fs.statSync(path.join(dir, m[1]), { throwIfNoEntry: false })?.size;
}
function drop(file) {
  try { fs.rmSync(file); return 1; } catch (e) { console.error('[anciennes copies]', path.basename(file), e.message); return 0; } // tenue par un autre programme : demain
}
// → nombre effacé
function sweep(root, now = Date.now()) {
  const dirs = list(root).filter(d => d.isDirectory()).map(d => path.join(root, d.name));
  return dirs.flatMap(dir => list(dir).filter(f => isDone(dir, f, now)).map(f => drop(path.join(dir, f.name)))).reduce((a, b) => a + b, 0);
}
module.exports = function oldcopies(ctx) {
  const go = () => {
    if (ctx.isWiping?.()) return;
    const n = sweep(path.join(os.homedir(), '.claude', 'projects'));
    if (n) console.log(`[anciennes copies] ${n} de plus de 30 jours effacée(s)`);
  };
  setTimeout(go, 5 * 60e3).unref(); setInterval(go, DAY).unref();
};
module.exports.sweep = sweep;
