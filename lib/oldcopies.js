'use strict';
// Anciennes copies de conversations (« <conversation>.jsonl.<date>.ancien », mises de côté par lib/serverkeep.js, serverwork.js et serverlink.js) :
// effacées après 30 jours, sur le Kalyxo en ligne seulement (jamais sur un ordinateur), et seulement si chacun de leurs messages est encore dans la
// conversation : une session écrite des deux côtés laisse une copie qui est la dernière trace des siens. Un fichier « .garder » dans le dossier de
// conversations protège tout ce dossier. Au moindre doute (fichier illisible, ligne abîmée, rien de reconnu), la copie reste.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), readline = require('node:readline');
const OLD = /^([\w-]{1,80}\.jsonl)\.(\d{13})\.ancien$/, KEEP = 30 * 86400e3, DAY = 86400e3, SAFE = '.garder';
const list = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } }; // pas encore de conversation, ou dossier refusé

// each(uuid) pour chaque message ; rend faux pour arrêter. Une ligne illisible lève une erreur
async function messages(file, each) {
  const input = fs.createReadStream(file), lines = readline.createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const l of lines) { const id = l.trim() ? JSON.parse(l)?.uuid : null; if (id && each(id) === false) return; }
  } finally { lines.close(); input.destroy(); }
}
// tous les messages de la copie sont-ils dans la conversation ?
async function isContained(copy, talk) {
  const left = new Set(); await messages(copy, id => { left.add(id); }); if (!left.size) return false;
  await messages(talk, id => { left.delete(id); return left.size > 0; });
  return !left.size;
}
async function drop(dir, name, talk) {
  const file = path.join(dir, name);
  try {
    if (!await isContained(file, path.join(dir, talk)) || fs.existsSync(path.join(dir, SAFE))) return 0;
    fs.rmSync(file); return 1;
  } catch (e) { console.error('[anciennes copies] gardée :', name, e.code || e.name); return 0; }
}
// → nombre effacé
async function sweep(root, now = Date.now()) {
  const due = list(root).filter(d => d.isDirectory()).map(d => path.join(root, d.name)).filter(dir => !fs.existsSync(path.join(dir, SAFE)))
    .flatMap(dir => list(dir).filter(f => f.isFile()).map(f => OLD.exec(f.name)).filter(m => m && now - Number(m[2]) >= KEEP).map(m => [dir, m[0], m[1]]));
  let n = 0; for (const d of due) n += await drop(...d); // une à la fois : des copies de plus de 100 Mo
  return n;
}
module.exports = function oldcopies(ctx) {
  if (process.env.CSM_SERVER !== '1') return;
  const go = async () => {
    if (ctx.isWiping?.()) return;
    const n = await sweep(path.join(os.homedir(), '.claude', 'projects'));
    if (n) console.log(`[anciennes copies] ${n} de plus de 30 jours effacée(s)`);
  };
  const run = () => { go().catch(e => console.error('[anciennes copies]', e.message)); };
  setTimeout(run, 5 * 60e3).unref(); setInterval(run, DAY).unref();
};
module.exports.sweep = sweep;
