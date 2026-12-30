'use strict';
// Dossiers ordinaires (sans git) d'une session envoyée sur le serveur (lib/serverlink.js, lib/serverwork.js). Pour le voyage, un
// dossier devient un petit dépôt git à un seul commit : mêmes contrôles et même retour que les projets. Au retour, rien n'est
// jamais remplacé ici : un fichier nouveau est ajouté, un fichier changé arrive à côté, sous « nom (serveur) ».
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { git } = require('./git');

const SKIP = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', 'desktop.ini']);
const MAX_FILES = 60000, MAX_BYTES = 10 * 1024 ** 3; // comme un envoi entier (MAX, lib/serverlink.js)
const NO_HOOKS = ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'user.name=Kalyxo', '-c', 'user.email=kalyxo@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.symlinks=false'];
// réglages d'outils : ajoutés dans un dossier d'ici, ils pourraient lancer des commandes ; jamais déposés, seulement signalés
const CONFIG = [/(^|\/)\.(claude|husky|vscode|github|idea)\//i, /(^|\/)(CLAUDE|CLAUDE\.local|AGENTS)\.md$/i, /(^|\/)\.(mcp\.json|envrc|gitattributes|gitmodules|npmrc)$/i];
const isDir = d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const read = f => { try { return fs.readFileSync(f); } catch { return null; } };

// fichiers d'un dossier, chemins avec « / » ; liens et dossiers techniques laissés de côté
function walk(root) {
  const out = []; let bytes = 0;
  const go = rel => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const f = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) go(f);
      else if (e.isFile()) { out.push(f); bytes += fs.statSync(path.join(root, f)).size; }
      if (out.length > MAX_FILES || bytes > MAX_BYTES) throw Object.assign(new Error(`« ${path.basename(root)} » est trop gros (10 Go ou 60 000 fichiers au plus)`), { code: 413 });
    }
  };
  go('');
  return out;
}
// contenu enregistré à l'octet près : aucune conversion de fins de ligne ni filtre, quoi que disent les fichiers du dossier
async function newRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (args, o) => git(dir, [...NO_HOOKS, ...args], o);
  await g(['init', '-q', '--template=']);
  fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true }); fs.writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '* -text -filter -diff -merge\n');
  return g;
}
async function commitAll(g, message) {
  await g(['add', '-A', '-f']);
  await g(['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
  return (await g(['rev-parse', 'HEAD'])).out.trim();
}
// dossier copié en petit dépôt ; refuse(f) : fichier laissé ici. Rend { head, skipped }
async function packFolder(root, to, refuse = () => false) {
  const files = walk(root), g = await newRepo(to), skipped = files.filter(refuse), left = new Set(skipped);
  for (const f of files) if (!left.has(f)) { fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true }); fs.copyFileSync(path.join(root, f), path.join(to, f)); }
  const head = await commitAll(g, 'Dossier au départ vers le serveur');
  fs.writeFileSync(path.join(to, '.git', PLAIN), '');
  return { head, skipped };
}
// dépôt d'un simple dossier arrivé sans ses fichiers (lib/serverlink.js, slim) : ressortis de son dépôt, à l'octet près
const PLAIN = 'kalyxo-dossier';
async function unfold(depots) {
  const dirs = isDir(depots) ? fs.readdirSync(depots).map(n => path.join(depots, n)).filter(d => fs.existsSync(path.join(d, '.git', PLAIN)) && fs.readdirSync(d).length === 1) : [];
  await dirs.reduce((before, d) => before.then(() => git(d, [...NO_HOOKS, 'reset', '-q', '--hard', 'HEAD'])), Promise.resolve());
}
// poids de ce qui partirait, pour choisir : fichiers suivis et nouveaux d'un projet, ou tout le dossier ; estimé en quelques secondes au plus
async function weigh(root, repo) {
  const end = Date.now() + 4000; let total = 0;
  const add = async list => { for (let i = 0; i < list.length && Date.now() < end; i += 200) total += (await Promise.all(list.slice(i, i + 200).map(f => fs.promises.lstat(f).then(s => (s.isFile() ? s.size : 0), () => 0)))).reduce((a, b) => a + b, 0); };
  if (repo) await add((await git(root, ['ls-files', '-z', '-c', '-o', '--exclude-standard'], { allowFail: true })).out.split('\0').filter(Boolean).map(f => path.join(root, f)));
  else for (const todo = [root]; todo.length && Date.now() < end;) {
    const at = todo.pop(), list = (await fs.promises.readdir(at, { withFileTypes: true }).catch(() => [])).filter(e => !SKIP.has(e.name));
    todo.push(...list.filter(e => e.isDirectory()).map(e => path.join(at, e.name))); await add(list.filter(e => e.isFile()).map(e => path.join(at, e.name)));
  }
  return total;
}

function beside(dst) {
  const { dir, name, ext } = path.parse(dst); let n = 1, f = path.join(dir, `${name} (serveur)${ext}`);
  while (fs.existsSync(f)) { n++; f = path.join(dir, `${name} (serveur ${n})${ext}`); }
  return f;
}
// un fichier revenu, déposé dans `target` sans jamais rien remplacer ni en sortir (liens compris) ; rend le nom écrit, '' si déjà là
function place(src, target, f) {
  const dst = path.join(target, ...f.split('/')), body = read(src), here = read(dst);
  if (!body) throw new Error('illisible');
  if (here?.equals(body)) return '';
  const real = fs.realpathSync(target);
  let up = path.dirname(dst);
  while (!fs.existsSync(up)) up = path.dirname(up);
  const inside = fs.realpathSync(up);
  if (inside !== real && !inside.startsWith(real + path.sep)) throw new Error('hors du dossier');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const to = fs.existsSync(dst) ? beside(dst) : dst;
  fs.writeFileSync(to, body, { flag: 'wx' });
  return path.relative(target, to);
}
// dossier revenu du serveur : { dir, added, refused }. base : état envoyé ('' : tout est nouveau)
async function bringFolder(bundle, tmp, target, base) {
  const g = await newRepo(tmp);
  await g(['fetch', '-q', '--no-tags', bundle, 'refs/heads/kalyxo-retour']);
  await g(['checkout', '-q', '-f', '--detach', 'FETCH_HEAD']);
  const args = base ? ['diff', '--name-only', '--no-renames', '--diff-filter=AMT', '-z', base, 'HEAD'] : ['ls-files', '-z'];
  const files = (await g(args)).out.split('\0').filter(Boolean), added = [], refused = [];
  fs.mkdirSync(target, { recursive: true });
  for (const f of files) {
    if (CONFIG.some(r => r.test(f)) || !fs.lstatSync(path.join(tmp, f), { throwIfNoEntry: false })?.isFile()) { refused.push(f); continue; }
    try { const to = place(path.join(tmp, f), target, f); if (to) added.push(to); } catch { refused.push(f); }
  }
  return { dir: target, added, refused };
}

// dossiers ordinaires cités dans la conversation : ni un projet git, ni dans un projet git, ni un dossier général (Téléchargements…)
function foldersOf(cited, cwd, home, isRepo) {
  const inRepo = d => {
    for (let x = d; x !== home && path.dirname(x) !== x; x = path.dirname(x)) {
      if (isRepo(x)) return true;
    }
    return false;
  };
  const ok = d => {
    const rel = path.relative(home, d).split(path.sep);
    return rel.length >= 2 && !rel.some(x => x === '..' || x.startsWith('.') || SKIP.has(x)) && !['Library', 'AppData'].includes(rel[0]) && isDir(d) && !inRepo(d);
  };
  const out = [];
  for (const p of [cwd, ...cited]) {
    const d = isDir(p) ? p : path.dirname(p);
    if (out.length < 6 && ok(d) && !out.some(x => d === x || d.startsWith(x + path.sep) || x.startsWith(d + path.sep))) out.push(d);
  }
  return out;
}
// partie d'un fichier : { data, size } ; data finit toujours sur une ligne entière, et n'est vide que s'il n'en reste aucune (une ligne
// plus longue que max, image ou document collé, est lue en entier)
const LINE_MAX = 128 * 1024 * 1024;
function part(file, from, max) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    for (let want = max; ; want *= 4) {
      const b = Buffer.alloc(Math.max(0, Math.min(want, size - from))), n = b.length ? fs.readSync(fd, b, 0, b.length, from) : 0, end = n ? b.lastIndexOf(10, n - 1) + 1 : 0;
      if (end || from + want >= size) return { size, data: b.subarray(0, end) };
      if (want >= LINE_MAX) throw new Error('un message de cette conversation est trop gros pour être envoyé');
    }
  } finally { fs.closeSync(fd); }
}
// empreinte de la fin de la partie déjà connue de l'autre côté : même conversation, ou non
const TAIL = 4096;
function tailHash(file, end) {
  const from = Math.max(0, end - TAIL), fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(end - from); const n = fs.readSync(fd, b, 0, b.length, from); return n === b.length ? crypto.createHash('sha256').update(b).digest('hex') : ''; } finally { fs.closeSync(fd); }
}

module.exports = { part, tailHash, PLAIN, unfold, weigh, CONFIG, SKIP, packFolder, bringFolder, foldersOf, isDir, walk, commitAll, newRepo };
