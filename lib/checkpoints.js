'use strict';
// « Revenir avant cette demande » (3.109) : avant chaque demande envoyée à Claude (hook UserPromptSubmit, attendu par
// Claude Code avant de commencer), l'état des fichiers du dépôt de la session est copié dans un objet git caché :
// index temporaire (jamais l'index de l'utilisateur), `git add -A` (fichiers suivis, nouveaux non ignorés), arbre et
// commit neutre rangés sous refs/csm/turns/<session>/<horodatage> (le texte de la demande reste dans les données de
// CSM, jamais dans git). Ni l'index, ni les branches, ni les fichiers ne bougent. Dépôts git (2.40+) seulement.
//
// Garde-fous (relecture du 13/12) :
// - volume : trop de fichiers non suivis (ou trop gros), ou `status.showUntrackedFiles=no` (dépôt de dotfiles) →
//   pas de copie pour cette demande (jamais de copie partielle : un retour supprimerait un fichier non copié) ;
// - délai : au-delà de 3 s la demande part ; la copie arrivée en retard est jetée (ref supprimée, rien d'inscrit) ;
// - une seule copie ou un seul retour à la fois par session ;
// - dépôts git imbriqués (lien 160000) jamais touchés par un retour ;
// - fins de ligne : un fichier inchangé depuis son commit est remis par git comme à un checkout (conversions du
//   dépôt) ; un fichier modifié ou nouveau est copié et remis à l'octet près (sans autocrlf ni .gitattributes).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { copyIndex } = require('./gitindex');

const MAX = 40; // copies gardées par session (les plus récentes)
const TAKE_MS = 3000;
const LIMIT_FILES = () => Number(process.env.CSM_CHECKPOINT_MAX_FILES) || 5000; // fichiers non suivis au plus
const LIMIT_BYTES = () => Number(process.env.CSM_CHECKPOINT_MAX_BYTES) || 100 * 1024 * 1024; // leur taille totale
const LIMIT_ONE = 50 * 1024 * 1024; // un fichier non suivi plus gros : pas de copie
const SUBMODULE = '160000';

module.exports = function (ctx) {
  const { route, json, sessions, DATA } = ctx;

  // git 2.40+ (--attr-source) : sinon, fonction coupée (dit une fois dans le journal du serveur)
  let gitOk = null;
  async function gitReady(root) {
    if (gitOk === null) {
      const v = (await ctx.gitRun(root, ['--version'], { allowFail: true })).out.match(/(\d{1,6})\.(\d{1,6})/);
      gitOk = !!v && (Number(v[1]) > 2 || (Number(v[1]) === 2 && Number(v[2]) >= 40));
      if (!gitOk) console.error('[copie] git 2.40 ou plus récent requis pour « Revenir avant cette demande » : fonction coupée');
    }
    return gitOk;
  }
  // sans conversion des fins de ligne ni attributs du dépôt (attributs lus dans un arbre vide)
  const empties = new Map();
  async function rawArgs(root) {
    if (!empties.has(root)) {
      const r = await ctx.gitRun(root, ['mktree'], { input: '', allowFail: true });
      empties.set(root, r.code ? '' : r.out.trim());
    }
    const empty = empties.get(root);
    return ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...(empty ? [`--attr-source=${empty}`] : [])];
  }
  const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };
  const git = async (root, args, o = {}) => ctx.gitRun(root, [...await rawArgs(root), ...args], { ...o, env: { ...LITERAL, ...o.env } });
  const DIR = path.join(DATA, 'checkpoints');
  const metaFile = id => path.join(DIR, `${id}.json`);
  const readMeta = id => store.load(metaFile(id), []) || [], writeMeta = (id, list) => { fs.mkdirSync(DIR, { recursive: true }); store.write(metaFile(id), JSON.stringify(list)); };
  // une opération à la fois par session (copie, retour)
  const locks = new Map();
  function locked(id, fn) {
    const prev = locks.get(id) || Promise.resolve();
    const run = prev.catch(() => { }).then(fn);
    locks.set(id, run.catch(() => { }));
    return run;
  }

  // trop de fichiers non suivis (ou trop gros), ou dépôt réglé pour les ignorer → raison du refus, sinon ''
  async function tooBig(root) {
    const show = (await ctx.gitRun(root, ['config', '--get', 'status.showUntrackedFiles'], { allowFail: true })).out.trim().toLowerCase();
    if (show === 'no') return 'dépôt réglé pour ignorer les fichiers non suivis';
    const list = (await git(root, ['ls-files', '-o', '--exclude-standard', '-z'])).out.split('\0').filter(Boolean);
    if (list.length > LIMIT_FILES()) return `${list.length} fichiers non suivis`;
    let total = 0;
    for (const f of list) {
      let size = 0; try { size = fs.statSync(path.join(root, f)).size; } catch { continue; }
      if (size > LIMIT_ONE) return `fichier non suivi trop gros : ${f}`;
      total += size;
      if (total > LIMIT_BYTES()) return 'fichiers non suivis trop volumineux';
    }
    return '';
  }
  // arbre de l'état actuel des fichiers (index temporaire copié de l'index réel : seuls les fichiers changés sont relus)
  async function treeOf(root) {
    const gd = (await git(root, ['rev-parse', '--git-dir'])).out.trim();
    const real = path.resolve(root, gd, 'index');
    const tmp = path.join(os.tmpdir(), `csm-idx-${crypto.randomBytes(6).toString('hex')}`);
    try {
      try { copyIndex(real, tmp); } catch { /* dépôt sans index : vide */ }
      const env = { GIT_INDEX_FILE: tmp };
      await git(root, ['add', '-A'], { env });
      return (await git(root, ['write-tree'], { env })).out.trim();
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  async function take(s, label, token = {}, dir = s.cwd) {
    const info = await ctx.gitRepoInfo(dir);
    if (!info || !(await gitReady(info.root))) return null;
    const why = await tooBig(info.root);
    if (why) { console.error(`[copie] pas de copie pour « ${s.name || s.id} » : ${why}`); return null; }
    const tree = await treeOf(info.root);
    if (token.late) return null;
    const head = (await git(info.root, ['rev-parse', '--verify', 'HEAD'], { allowFail: true })).out.trim();
    const list = readMeta(s.id);
    if (list[0]?.tree === tree && list[0]?.root === info.root) return list[0]; // rien n'a changé depuis la dernière copie
    const commit = (await git(info.root, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'Kalyxo checkpoint'],
      { env: { GIT_AUTHOR_NAME: 'Kalyxo', GIT_AUTHOR_EMAIL: 'kalyxo@localhost', GIT_COMMITTER_NAME: 'Kalyxo', GIT_COMMITTER_EMAIL: 'kalyxo@localhost' } })).out.trim();
    if (token.late) return null;
    let at = Date.now();
    if (list.some(x => x.at === at)) at += 1;
    const ref = `refs/csm/turns/${s.id}/${at}`;
    await git(info.root, ['update-ref', ref, commit]);
    if (token.late) { await git(info.root, ['update-ref', '-d', ref], { allowFail: true }); return null; } // arrivée trop tard : jetée
    const item = { at, ref, tree, commit, head, root: info.root, branch: info.branch, label: label.slice(0, 300) };
    list.unshift(item);
    for (const old of list.splice(MAX)) await git(old.root, ['update-ref', '-d', old.ref], { allowFail: true });
    writeMeta(s.id, list);
    return item;
  }
  // appelé par le hook « demande envoyée » (server.js) : attendu au plus 3 s, jamais bloquant pour la session
  ctx.checkpointTake = (s, prompt) => {
    if (ctx.getSettings?.().checkpoints === false || !s?.cwd || typeof prompt !== 'string') return Promise.resolve(null);
    const token = { late: false };
    const job = locked(s.id, () => take(s, prompt.replace(/\s+/g, ' ').trim() || 'demande', token)).catch(e => { console.error('[copie] ', e.message); return null; });
    return Promise.race([job, new Promise(r => setTimeout(() => { token.late = true; r(null); }, TAKE_MS))]);
  };

  // fichiers qui changeraient : A = créé depuis (retiré), M = modifié (remis), D = supprimé depuis (remis) ;
  // un dépôt imbriqué (160000) n'est jamais touché, ni un fichier que git ignore depuis (ignored : « D », mais toujours sur le disque) : sa version
  // d'aujourd'hui n'est dans aucune copie
  // vrai chemin du projet, sans passer par un lien ni par un fichier devenu dossier : ce qui est au bout est bien dans le projet
  const within = (root, rel) => {
    let at = root;
    for (const p of rel.split('/').slice(0, -1)) { at = path.join(at, p); const st = lstat(at); if (!st?.isDirectory()) return false; }
    return true;
  };
  const lstat = f => { try { return fs.lstatSync(f); } catch { return null; } };
  // fichier ou lien, jamais un dossier. Pas rmSync : avec certaines versions de Node, il refuse un lien vers un dossier
  const unlink = f => { try { fs.unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; } };
  async function changes(item) {
    const cur = await treeOf(item.root);
    const out = (await git(item.root, ['diff', '--raw', '--no-renames', '-z', '--abbrev=40', item.tree, cur])).out.split('\0').filter(Boolean);
    const files = [];
    for (let i = 0; i < out.length; i += 2) {
      const [oldMode, newMode, oldSha, , st] = out[i].replace(/^:/, '').split(' ');
      const nested = oldMode === SUBMODULE || newMode === SUBMODULE;
      files.push({ st, path: out[i + 1], sha: oldSha, nested });
    }
    // « supprimé » mais encore sur le disque : git l'ignore depuis, et il le confirme
    const still = files.filter(f => !f.nested && f.st === 'D' && within(item.root, f.path) && lstat(path.join(item.root, f.path))?.isDirectory() === false).map(f => f.path), ign = new Set(still.length ? await ignoredIn(item.root, still) : []);
    for (const f of files) f.ignored = ign.has(f.path);
    return files;
  }
  // chemins que git ignore en ce moment ; « ./ » : un nom n'est jamais pris pour une commande, et check-ignore refuse les chemins littéraux
  const ignoredIn = async (root, paths) => (await ctx.gitRun(root, ['check-ignore', '-z', '--stdin'], { input: paths.map(p => `./${p}`).join('\0') + '\0', allowFail: true })).out.split('\0').filter(Boolean).map(p => p.replace(/^\.\//, ''));
  const find = (s, at) => readMeta(s.id).find(x => String(x.at) === String(at));
  const sess = id => { const s = sessions.get(id); if (!s) throw Object.assign(new Error('session inconnue'), { code: 404 }); return s; };
  const fail = (res, e) => json(res, e.code === 404 ? 404 : e.code === 409 ? 409 : 500, { error: e.message });

  route('GET', /^\/api\/sessions\/(\w+)\/checkpoints$/, async ({ res, m }) => {
    try { const s = sess(m[1]); json(res, 200, readMeta(s.id).map(({ at, label, branch }) => ({ at, label, branch }))); } catch (e) { fail(res, e); }
  });
  route('GET', /^\/api\/sessions\/(\w+)\/checkpoints\/(\d+)$/, async ({ res, m }) => {
    try {
      const s = sess(m[1]), item = find(s, m[2]);
      if (!item) return json(res, 404, { error: 'copie introuvable (trop ancienne ?)' });
      const files = await changes(item);
      json(res, 200, { at: item.at, label: item.label, files: files.filter(f => !f.nested && !f.ignored).map(({ st, path: p }) => ({ st, path: p })), nested: files.filter(f => f.nested).map(f => f.path), ignored: files.filter(f => f.ignored).map(f => f.path) });
    } catch (e) { fail(res, e); }
  });
  // remet des chemins depuis l'arbre de la copie ; `normal` : avec les conversions du dépôt (comme un checkout)
  async function restorePaths(item, paths, normal) {
    if (!paths.length) return;
    const args = ['restore', `--source=${item.tree}`, '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'];
    const input = paths.join('\0') + '\0';
    if (normal) await ctx.gitRun(item.root, args, { input, env: LITERAL });
    else await git(item.root, args, { input });
  }
  route('POST', /^\/api\/sessions\/(\w+)\/checkpoints\/(\d+)\/restore$/, async ({ res, m }) => {
    try {
      const s = sess(m[1]), item = find(s, m[2]);
      if (!item) return json(res, 404, { error: 'copie introuvable (trop ancienne ?)' });
      if (s.status === 'working') return json(res, 409, { error: 'Claude travaille dans cette session : attends la fin de son tour' });
      const r = await locked(s.id, async () => {
        const all = await changes(item), files = all.filter(f => !f.nested && !f.ignored);
        if (!files.length) return { ok: true, files: 0, nested: all.length };
        // l'état actuel d'abord : le retour se défait. Sans cette copie (dossier trop gros…), rien n'est remis ni retiré
        const why = await tooBig(item.root), saved = !why && await take(s, `retour avant « ${item.label.slice(0, 120)} »`, {}, item.root); // le dossier qui va changer, même si la session en a changé depuis
        const because = why ? ` (${why})` : '';
        if (saved?.root !== item.root) throw Object.assign(new Error(`impossible de faire une copie de l’état actuel${because} : rien n’a été changé, pour ne pas perdre ce travail`), { code: 409 });
        // fichier identique au commit de la copie : remis comme un checkout (fins de ligne du dépôt) ; sinon à l'octet près
        const headSha = new Map();
        if (item.head) {
          const ls = (await git(item.root, ['ls-tree', '-r', '-z', item.head])).out.split('\0').filter(Boolean);
          for (const l of ls) { const tab = l.indexOf('\t'); headSha.set(l.slice(tab + 1), l.slice(0, tab).split(' ')[2]); }
        }
        const back = files.filter(f => f.st !== 'A');
        await restorePaths(item, back.filter(f => headSha.get(f.path) === f.sha).map(f => f.path), true);
        await restorePaths(item, back.filter(f => headSha.get(f.path) !== f.sha).map(f => f.path), false);
        // créés depuis : les .gitignore d'abord, les autres une fois ceux de la copie remis ; un fichier qu'ils ignorent n'est pas retiré (copie faite
        // quand il l'était déjà : elle ne le contient pas, et rien ne le rendrait)
        const made = files.filter(f => f.st === 'A'), rule = f => path.basename(f.path) === '.gitignore';
        for (const f of made.filter(x => rule(x) && within(item.root, x.path))) unlink(path.join(item.root, f.path));
        const rest = made.filter(f => !rule(f)), kept = new Set(rest.length ? await ignoredIn(item.root, rest.map(f => f.path)) : []);
        const removed = made.filter(f => !kept.has(f.path));
        // within : un lien remis mènerait hors du projet
        for (const f of removed.filter(x => !rule(x) && within(item.root, x.path))) { try { unlink(path.join(item.root, f.path)); } catch (e) { console.error('[copie] ', e.message); } }
        return { ok: true, files: files.length, removed: removed.length, nested: all.length - files.length };
      });
      json(res, 200, r);
    } catch (e) { fail(res, e); }
  });
  // session supprimée : ses copies aussi
  ctx.on?.('removed', s => { ctx.checkpointsDrop(s.id).catch(() => { }); });
  ctx.checkpointsDrop = async id => {
    for (const x of readMeta(id)) await git(x.root, ['update-ref', '-d', x.ref], { allowFail: true }).catch(() => { });
    fs.rmSync(metaFile(id), { force: true });
  };
};
