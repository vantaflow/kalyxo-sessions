'use strict';
// Anciennes copies de conversations (« <conversation>.jsonl.<date>.ancien », mises de côté par lib/serverkeep.js, serverwork.js et serverlink.js quand une
// version plus complète prend leur place) : effacées pour de bon après 30 jours (accord de l'utilisateur, 01/01/2027). Gardée si la conversation
// elle-même n'est plus là : ce serait la dernière trace. La date est celle du nom, posée par Kalyxo ; un lien ou un autre fichier n'est jamais touché.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const OLD = /^([\w-]{1,80}\.jsonl)\.(\d{13})\.ancien$/, KEEP = 30 * 86400e3, DAY = 86400e3;

// → nombre effacé
function sweep(root, now = Date.now()) {
  let n = 0, dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { return 0; } // pas encore de conversation
  for (const d of dirs) {
    const dir = path.join(root, d.name); let files = []; try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const f of files) {
      const m = f.isFile() && OLD.exec(f.name); if (!m || now - Number(m[2]) < KEEP) continue;
      if (!fs.statSync(path.join(dir, m[1]), { throwIfNoEntry: false })?.size) continue;
      try { fs.rmSync(path.join(dir, f.name)); n++; } catch (e) { console.error('[anciennes copies]', f.name, e.message); } // tenue par un autre programme : demain
    }
  }
  return n;
}
module.exports = ctx => {
  const go = () => { if (ctx.isWiping?.()) return; const n = sweep(path.join(os.homedir(), '.claude', 'projects')); if (n) console.log(`[anciennes copies] ${n} de plus de 30 jours effacée(s)`); };
  setTimeout(go, 5 * 60e3).unref(); setInterval(go, DAY).unref();
};
module.exports.sweep = sweep;
