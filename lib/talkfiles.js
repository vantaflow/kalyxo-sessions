'use strict';
// Fichiers d'une conversation de Claude et leur empreinte, calculée de la même façon par le Kalyxo en ligne (lib/talkserve.js) et par l'ordinateur qui en
// garde une copie (lib/talkkeep.js) : <id>.jsonl, et son dossier <id>/ (sous-agents, résultats d'outils). Un lien, ou un nom impossible sur un autre
// système, est une erreur, jamais ignoré : la copie passerait pour complète.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, NAME = /^\w[\w.@+=, ()-]{0,149}$/, WINDOWS = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const okName = n => NAME.test(n) && !/[. ]$/.test(n) && !WINDOWS.test(n);
const okPath = (p, id) => { const parts = String(p).split('/'); return p === `${id}.jsonl` || (parts.length > 1 && parts.length <= 8 && parts[0] === id && parts.every(okName)); };

// [{ path, size, mtime }], dans l'ordre des chemins
function filesOf(dir, id) {
  const out = [], add = p => {
    const st = fs.lstatSync(path.join(dir, p));
    if (!(p === id ? st.isDirectory() : okPath(p, id) && (st.isFile() || st.isDirectory()))) throw new Error('fichier que les autres ordinateurs ne pourraient pas garder');
    if (st.isDirectory()) for (const n of fs.readdirSync(path.join(dir, p))) add(`${p}/${n}`); else out.push({ path: p, size: st.size, mtime: st.mtimeMs });
  };
  add(`${id}.jsonl`);
  if (fs.lstatSync(path.join(dir, id), { throwIfNoEntry: false })) add(id);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}
// empreinte des premiers octets (size), ou du fichier entier
async function hashFile(file, size = Infinity) {
  const h = crypto.createHash('sha256');
  if (size > 0) for await (const b of fs.createReadStream(file, { end: size - 1 })) h.update(b);
  return h.digest('hex');
}
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
// une ligne « sha256 taille chemin » par fichier, dans l'ordre des chemins
const sumOf = files => sha(files.map(f => `${f.sha256} ${f.size} ${f.path}\n`).join(''));
// taille et date de chaque fichier : a-t-elle bougé, sans tout relire ?
const stampOf = files => sha(files.map(f => `${f.size} ${f.mtime} ${f.path}\n`).join(''));
// relit tout sur le disque
async function manifest(dir, paths) {
  const files = [];
  for (const p of paths) files.push({ path: p, size: fs.statSync(path.join(dir, p)).size, sha256: await hashFile(path.join(dir, p)) }); // eslint-disable-line no-await-in-loop -- un fichier à la fois
  return { files, sum: sumOf(files) };
}
// fichier d'état : écrit d'un coup ; absent ou illisible : vide (tout sera prouvé de nouveau)
const readJson = f => { try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f + '.tmp', JSON.stringify(v), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); }
module.exports = { ID, okPath, filesOf, hashFile, sumOf, stampOf, manifest, readJson, writeJson };
