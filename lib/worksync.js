'use strict';
// Travail pas encore envoyé (commits et modifications en cours), présent aussi sur les autres ordinateurs du compte. À la fin d'un tour, les
// dépôts de la session donnent un paquet git, rangé dans le dossier partagé (chiffré par la synchro, lib/sync.js). Les autres ordinateurs le
// lisent dans leur copie du même dépôt, sous refs/kalyxo/<machine>/… : jamais dans une branche, un index ou un fichier de l'utilisateur.
// Fichiers de secrets jamais ajoutés à git (.env, clés) : laissés ici. Rien ne part vers GitHub ni vers le Kalyxo d'un serveur. Une session verrouillée ou partagée avec un contact n'envoie rien.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { git } = require('./git');
const { rmTree, sweep } = require('./rmtree');
const { shadow } = require('./serverborn');
const { copyIndex } = require('./gitindex');

const NAME = '.travail', MAX = 25 * 1024 * 1024, LOOSE_MAX = 10 * 1024 * 1024; // le partage s'arrête à 30 Mo par fichier
const SEND_MS = Number(process.env.CSM_WORK_MS) || 20e3, READ_MS = Number(process.env.CSM_WORK_READ_MS) || 60e3, FETCH_MS = 30 * 60e3;
const RECENT_MS = 14 * 86400e3, BRANCHES = 20, REPOS = 6;
const FILE = /^([0-9a-f]{16})-([0-9a-f]{12})\.json$/, SHA = /^[0-9a-f]{40,64}$/;
const IN = 'refs/kalyxo-envoi/', KEPT = 'refs/kalyxo/';
// fichiers nouveaux qui ressemblent à un secret : pas pris
const SECRETS = ['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', '.dev.vars', '.envrc', '.npmrc', '.netrc', '.pypirc', '.git-credentials', 'credentials', 'credentials.*', 'secret.*', 'secrets.*', 'service-account*.json', '*.ppk', '*.tfvars'].map(x => `:(exclude,glob,icase)**/${x}`);
const quiet = (dir, args) => git(dir, args, { allowFail: true });
const lines = r => (r.code ? '' : r.out).split('\n').filter(Boolean);
const realDir = d => { try { return fs.realpathSync.native(d); } catch { return ''; } };

// même dépôt sur deux ordinateurs : même adresse d'origine, écrite en https ou en ssh, avec ou sans identifiant
function trimEnd(v, chars) {
  let n = v.length;
  while (n && chars.includes(v[n - 1])) n--;
  return v.slice(0, n);
}
const noGit = v => (v.toLowerCase().endsWith('.git') ? v.slice(0, -4) : v);
function repoKey(url) {
  let u = String(url || '').trim().slice(0, 2000);
  const at = u.indexOf('://'), scheme = at > 0;
  if (scheme) u = u.slice(at + 3);
  const slash = u.indexOf('/'), colon = u.indexOf(':'), scp = !scheme && colon > 0 && (slash < 0 || colon < slash); // « git@serveur:chemin »
  const cut = scp ? colon : slash;
  if (cut < 1 || (!scheme && !scp)) return '';
  const host = u.slice(u.lastIndexOf('@', cut) + 1, cut).split(':')[0], rest = u.slice(cut + 1).split('/').filter(Boolean).join('/');
  if (host.length < 2 || !rest) return ''; // disque Windows (« C:\… ») : pas une adresse
  return crypto.createHash('sha256').update(`${host}/${noGit(rest)}`.toLowerCase()).digest('hex').slice(0, 16);
}
const slug = v => String(v || '').normalize('NFD').replace(/\p{M}/gu, '').split(/[^A-Za-z0-9]/).filter(Boolean).join('-').slice(0, 40) || 'autre';

async function repoAt(dir) {
  const url = lines(await quiet(dir, ['config', '--get', 'remote.origin.url']))[0], key = repoKey(url);
  if (!key) return null;
  const top = lines(await quiet(dir, ['rev-parse', '--show-toplevel']))[0], common = lines(await quiet(dir, ['rev-parse', '--git-common-dir']))[0];
  return top && common ? { key, dir: realDir(top), common: realDir(path.resolve(dir, common)), name: noGit(path.basename(trimEnd(url, '/\\'))) } : null;
}

// commits d'une branche absents du serveur git
const count = async (dir, sha) => Number(lines(await quiet(dir, ['rev-list', '--count', sha, '--not', '--remotes=origin']))[0]) || 0;
async function branchesOf(dir, now) {
  const all = lines(await quiet(dir, ['for-each-ref', '--sort=-committerdate', '--format=%(objectname) %(committerdate:unix) %(refname:lstrip=2)', 'refs/heads'])), out = [];
  for (const l of all) {
    const [sha, at, ...name] = l.split(' ');
    if (now - Number(at) * 1000 > RECENT_MS || out.length >= BRANCHES) break; // triées : les suivantes sont plus vieilles
    const n = await count(dir, sha);
    if (n) out.push({ kind: 'branche', name: name.join(' '), sha, n });
  }
  return out;
}
// modifications pas encore commitées d'un dossier de travail : un commit à part, dans le dépôt temporaire seulement
async function pendingOf(dir, tmp) {
  const st = (await git(dir, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])).out.split('\0').filter(Boolean);
  const head = lines(await quiet(dir, ['rev-parse', '-q', '--verify', 'HEAD']))[0];
  if (!st.length || !head) return null;
  const loose = st.filter(l => l.startsWith('??')).map(l => { try { return fs.statSync(path.join(dir, l.slice(3))).size; } catch { return 0; } }), big = loose.reduce((a, b) => a + b, 0) > LOOSE_MAX;
  const at = fs.mkdtempSync(path.join(tmp, 'd-')), g = await shadow(dir, at), index = path.resolve(dir, lines(await quiet(dir, ['rev-parse', '--git-path', 'index']))[0] || '');
  const add = async () => { await g(['add', '-u']); if (!big) await g(['add', '-A', '--', '.', ...SECRETS]); }; // secret déjà suivi par git : suivi comme le reste
  // index recopié : git ne relit que les fichiers changés ; refusé (index partagé, conflit en cours) : repris du dernier commit
  try { copyIndex(index, path.join(at, 'copie.git', 'index')); await add(); await g(['write-tree']); } catch { await g(['read-tree', head]); await add(); }
  const tree = (await g(['write-tree'])).out.trim();
  if (tree === (await g(['rev-parse', `${head}^{tree}`])).out.trim()) return null;
  const branch = lines(await quiet(dir, ['symbolic-ref', '-q', '--short', 'HEAD']))[0] || 'sans-branche';
  return { kind: 'en-cours', name: branch, tree, head, n: st.length, big, objects: path.join(at, 'copie.git', 'objects'), g };
}

// tout ce qu'un dépôt a de pas encore envoyé, dossiers de travail (worktrees) compris
// hidden : dossiers de travail de sessions verrouillées ou partagées ; null : le dossier principal en est un, rien ne part de ce dépôt
async function collect(repo, tmp, hidden = []) {
  let items = await branchesOf(repo.dir, Date.now());
  const places = lines(await quiet(repo.dir, ['worktree', 'list', '--porcelain'])).filter(l => l.startsWith('worktree ')).map(l => l.slice(9)).filter(d => fs.existsSync(d));
  const secret = places.filter(d => hidden.includes(realDir(d)));
  if (secret.includes(places[0])) return null;
  const kept = await Promise.all(secret.map(async d => lines(await quiet(d, ['symbolic-ref', '-q', '--short', 'HEAD']))[0]));
  items = items.filter(x => !kept.includes(x.name));
  for (const d of places.filter(x => !secret.includes(x)).slice(0, 8)) { const p = await pendingOf(d, tmp); if (p && !items.some(x => x.kind === p.kind && x.name === p.name)) items.push(p); }
  return items;
}

// taille et date des deux fichiers, et dossier d'ici ; '' : moitié arrivée
function stamp(file, pack, here) {
  try { const a = fs.statSync(file), b = fs.statSync(pack); return [a.size, a.mtimeMs, b.size, b.mtimeMs, here].join(':'); } catch { return ''; }
}

module.exports = function worksync(ctx) {
  setTimeout(() => sweep(os.tmpdir(), 'kalyxo-travail-'), 60e3).unref?.(); // restes laissés sous Windows par les versions d'avant la 3.160
  if (process.env.CSM_SERVER === '1') return; // Kalyxo d'un serveur : n'est pas une machine du compte
  const { route, json, sessions, DATA } = ctx, STATE = path.join(DATA, 'travail.json'), home = os.homedir();
  // repos : clé → dossiers d'ici ; by : session → clés ; sent : clé → empreinte envoyée ; got : « clé-machine » → ce qui est arrivé
  let state = { repos: {}, by: {}, sent: {}, got: {} };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch { /* première fois */ }
  const save = () => { fs.writeFileSync(STATE + '.tmp', JSON.stringify(state), { mode: 0o600 }); fs.renameSync(STATE + '.tmp', STATE); };
  const settings = () => ctx.getSettings?.() || {};
  const root = () => { const share = ctx.syncEnabled?.() && settings().syncWork !== false && !ctx.isWiping?.() && ctx.shareDir?.(); return share ? path.join(share, NAME) : ''; };
  const me = () => String(ctx.syncInfo?.()?.dev || '').replace(/[^0-9a-f]/g, '').slice(-12);
  const machine = () => String(settings().syncMachine || '').trim() || os.hostname();
  const hidden = s => !!(s.lock || s.hookOnly || ctx.collabOf?.(s) || ctx.salonShared?.(s));
  const shared = s => !!(ctx.collabOf?.(s) || ctx.salonShared?.(s));
  // dépôts (dossier de travail et dossier git commun) des sessions d'ici qui répondent à pick
  async function placesOf(pick) {
    const all = await Promise.all([...sessions.values()].filter(s => s.cwd && pick(s) && fs.existsSync(s.cwd)).map(s => repoAt(s.cwd)));
    return all.filter(Boolean);
  }
  let chain = Promise.resolve();
  const inTurn = fn => { chain = chain.then(fn).catch(e => console.error('[travail]', e.message)); return chain; }; // un dépôt à la fois : le disque reste libre

  // dépôts où la session travaille : le sien, puis ceux cités dans sa conversation
  async function learn(s) {
    const { reposOf } = require('./serverlink'), found = await reposOf(ctx.transcriptPath?.(s.claudeSessionId), s.cwd, home), out = [];
    for (const f of found.filter(x => !x.plain).slice(0, REPOS)) {
      const r = await repoAt(f.dir);
      if (!r) continue;
      out.push(r);
      const known = (state.repos[r.key] || []).filter(d => d !== r.dir && fs.existsSync(path.join(d, '.git')));
      state.repos[r.key] = [r.dir, ...known].slice(0, 8);
    }
    state.by[s.id] = [...new Set(out.map(r => r.key))];
    return out.filter((r, i) => out.findIndex(x => x.common === r.common) === i);
  }

  // ---------------------------------------------------------------- envoi
  const print = items => crypto.createHash('sha256').update(items.map(x => `${x.kind} ${x.name} ${x.sha || x.tree + x.head}`).join('\n')).digest('hex');
  async function bundle(repo, items, tmp) {
    const at = path.join(tmp, 'paquet'); fs.mkdirSync(at);
    const g = await shadow(repo.dir, at), file = path.join(at, 'travail.bundle'), alt = path.join(at, 'copie.git', 'objects', 'info', 'alternates');
    for (const x of items.filter(i => i.tree)) {
      fs.appendFileSync(alt, x.objects.replaceAll('\\', '/') + '\n');
      x.sha = (await g(['commit-tree', x.tree, '-p', x.head, '-m', `Travail en cours sur ${machine()}`])).out.trim();
    }
    for (const x of items) await g(['update-ref', `${IN}${x.kind}/${x.name}`, x.sha]);
    const base = lines(await quiet(repo.dir, ['for-each-ref', '--format=%(objectname)', 'refs/remotes/origin']));
    await g(['bundle', 'create', '-q', file, '--stdin'], { input: [...items.map(x => `${IN}${x.kind}/${x.name}`), ...[...new Set(base)].map(x => '^' + x)].join('\n') + '\n' });
    return file;
  }
  function drop(dir, stem) { for (const e of ['.json', '.bundle']) fs.rmSync(path.join(dir, stem + e), { force: true }); }
  async function send(repo) {
    const dir = root(), dev = me();
    if (!dir || !dev) return;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kalyxo-travail-')), stem = `${repo.key}-${dev}`;
    try {
      let items = await collect(repo, tmp, (await placesOf(s => s.lock || shared(s))).map(r => r.dir));
      if (!items) return;
      const h = items.length ? print(items) : '';
      if (h === (state.sent[repo.key] || '') && (!h || fs.existsSync(path.join(dir, stem + '.json')))) return;
      if (!h) { drop(dir, stem); delete state.sent[repo.key]; save(); return; } // tout est envoyé au serveur git
      let file = await bundle(repo, items, tmp), big = fs.statSync(file).size > MAX;
      if (big && items.some(x => x.sha && !x.tree)) { // les commits d'abord : les modifications en cours sont peut-être le plus lourd
        items = items.filter(x => !x.tree); rmTree(path.join(tmp, 'paquet'));
        file = await bundle(repo, items, tmp);
      }
      if (fs.statSync(file).size > MAX) { console.error(`[travail] ${repo.name} : plus de ${MAX / 1048576} Mo, pas envoyé aux autres ordinateurs`); state.sent[repo.key] = h; save(); return; }
      fs.mkdirSync(dir, { recursive: true });
      const about = { v: 1, machine: machine(), repo: repo.name, at: Date.now(), partial: big || items.some(x => x.big), refs: items.map(x => ({ kind: x.kind, name: x.name, sha: x.sha, n: x.n })) };
      for (const [ext, put] of [['.bundle', t => fs.copyFileSync(file, t)], ['.json', t => fs.writeFileSync(t, JSON.stringify(about))]]) {
        const to = path.join(dir, stem + ext); put(to + '.partage-tmp'); fs.renameSync(to + '.partage-tmp', to);
      }
      state.sent[repo.key] = h; save();
    } finally { try { rmTree(tmp); } catch (e) { console.error('[travail] dossier temporaire gardé :', e.message); } } // l'envoi, lui, a réussi
  }
  async function turnEnd(s) {
    if (!sessions.has(s.id) || !root() || hidden(s)) return;
    const repos = await learn(s);
    save(); // même sans rien à envoyer : c'est là que se range ce qui arrive
    for (const r of repos) await send(r);
    await read();
  }
  const waiting = new Map(); // session → minuterie
  function later(s) {
    if (!root() || hidden(s)) return;
    clearTimeout(waiting.get(s.id));
    const t = setTimeout(() => { waiting.delete(s.id); void inTurn(() => turnEnd(s)); }, SEND_MS);
    t.unref?.(); waiting.set(s.id, t);
  }

  // ---------------------------------------------------------------- arrivée
  // annonce d'une autre machine : rien n'en est cru sans contrôle (noms de branches compris)
  async function readAbout(file) {
    const d = JSON.parse(fs.readFileSync(file, 'utf8')), refs = [];
    if (d?.v !== 1 || !Array.isArray(d.refs)) return null;
    for (const r of d.refs.slice(0, BRANCHES + 8)) {
      const name = String(r?.name || '');
      if (!['branche', 'en-cours'].includes(r?.kind) || !SHA.test(r.sha) || name.length > 200 || name.startsWith('-') || name.includes('`')) continue; // ni option de git, ni sortie de la consigne
      if (!(await quiet(home, ['check-ref-format', 'refs/heads/' + name])).code) refs.push({ kind: r.kind, name, sha: r.sha, n: Math.max(0, Math.min(1e6, Number(r.n) || 0)) });
    }
    return { machine: String(d.machine || '').replace(/[\p{C}`«»]/gu, '').slice(0, 60) || 'autre ordinateur', repo: String(d.repo || '').replace(/[\p{C}`«»]/gu, '').slice(0, 80), when: Number(d.at) || 0, partial: d.partial === true, refs };
  }
  const fetched = new Map(); // paquet → dernier « git fetch » fait pour lui : un par paquet reçu, puis un par demi-heure
  async function bring(dir, file, about, dev, id) {
    const at = `${KEPT}${slug(about.machine)}-${dev.slice(0, 4)}/`, specs = about.refs.map(r => `+${IN}${r.kind}/${r.name}:${at}${r.kind}/${r.name}`);
    const take = () => quiet(dir, ['-c', 'fetch.fsckObjects=true', '-c', 'core.hooksPath=' + os.devNull, 'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance', file, ...specs]);
    let r = await take();
    if (r.code && Date.now() - (fetched.get(id) || 0) > FETCH_MS) { // commit de départ pas encore ici
      if (fetched.size > 200) fetched.clear();
      fetched.set(id, Date.now());
      await quiet(dir, ['fetch', '-q', '--no-tags', '--no-recurse-submodules', 'origin']);
      r = await take();
    }
    if (r.code) return '';
    const keep = new Set(about.refs.map(x => `${at}${x.kind}/${x.name}`));
    for (const old of lines(await quiet(dir, ['for-each-ref', '--format=%(refname)', at]))) if (!keep.has(old)) await quiet(dir, ['update-ref', '-d', old]);
    return at;
  }
  // un paquet reçu : rangé dans le dépôt d'ici ; rend true s'il est nouveau, false s'il est à revoir plus tard
  async function receive(dir, n, open) {
    const [, key, dev] = FILE.exec(n), file = path.join(dir, n), pack = path.join(dir, `${key}-${dev}.bundle`), k = `${key}-${dev}`;
    const here = (state.repos[key] || []).find(d => fs.existsSync(path.join(d, '.git')) && !open.has(key)), id = here && stamp(file, pack, here);
    if (!id || state.got[k]?.id === id) return false;
    const about = await readAbout(file).catch(() => null), at = about?.refs.length ? await bring(here, pack, about, dev, id) : '';
    if (!at) return false;
    // les commits annoncés sont bien ceux du paquet (les deux fichiers voyagent séparément)
    const have = new Set(lines(await quiet(here, ['for-each-ref', '--format=%(objectname) %(refname)', at])));
    if (!about.refs.every(r => have.has(`${r.sha} ${at}${r.kind}/${r.name}`))) return false;
    state.got[k] = { id, key, at, dir: here, ...about };
    ctx.broadcast?.({ t: 'work', machine: about.machine, repo: about.repo, branches: about.refs.map(r => r.name) });
    return true;
  }
  // paquet retiré par l'autre machine : copies retirées si le serveur git a tout ; sinon elles restent
  async function forget(k) {
    const g = state.got[k], here = fs.existsSync(g.dir), left = here ? await Promise.all(g.refs.filter(r => r.kind === 'branche').map(r => count(g.dir, r.sha))) : [];
    if (left.some(Boolean)) return false;
    if (here) for (const r of g.refs) await quiet(g.dir, ['update-ref', '-d', `${g.at}${r.kind}/${r.name}`]);
    delete state.got[k];
    return true;
  }
  // dépôt où un contact est invité : son Claude lit tout le dossier git. Les copies reçues en sortent, et reviennent à la fin du partage
  async function clear(k) {
    const g = state.got[k];
    if (fs.existsSync(g.dir)) for (const r of g.refs) await quiet(g.dir, ['update-ref', '-d', `${g.at}${r.kind}/${r.name}`]);
    delete state.got[k];
  }
  async function read() {
    const dir = root(), mine = me(); if (!dir || !mine) return;
    let names = [], changed = false; try { names = fs.readdirSync(dir).filter(n => FILE.test(n)); } catch { /* rien reçu */ }
    const open = new Set((await placesOf(shared)).map(r => r.key));
    for (const k of Object.keys(state.got).filter(x => open.has(state.got[x].key))) { await clear(k); changed = true; }
    for (const n of names.filter(x => FILE.exec(x)[2] !== mine)) changed = await receive(dir, n, open) || changed;
    for (const k of Object.keys(state.got).filter(x => !names.includes(x + '.json'))) changed = await forget(k) || changed;
    if (changed) save();
  }

  // ---------------------------------------------------------------- session et interface
  const forSession = s => Object.values(state.got).filter(g => (state.by[s.id] || []).includes(g.key));
  // consigne donnée au démarrage d'une session (lib/csmcontext.js)
  ctx.workNote = s => {
    const list = hidden(s) ? [] : forSession(s).slice(0, 4);
    if (!list.length) return '';
    const size = r => `${r.n} ${r.kind === 'branche' ? 'commit' : 'fichier'}${r.n > 1 ? 's' : ''}${r.kind === 'branche' ? '' : ' en cours'}`;
    const refs = g => g.refs.slice(0, 6).map(r => '`' + g.at + r.kind + '/' + r.name + '` (' + size(r) + ')').join(', ');
    const one = g => `${g.repo} (\`${g.dir}\`), depuis « ${g.machine} » : ${refs(g)}`;
    return `- Travail pas encore envoyé, arrivé d'un autre ordinateur de l'utilisateur : ${list.map(one).join(' ; ')}. Ne le refais pas : lis-le avec \`git log\` ou \`git diff\`, et reprends-le dans une nouvelle branche (\`git branch <nom> <référence>\`). Ces références sont tenues à jour par Kalyxo : ne les modifie pas.`;
  };
  route('GET', /^\/api\/sessions\/(\w+)\/work$/, async ({ res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    json(res, 200, { on: !!root(), list: hidden(s) ? [] : forSession(s).map(g => ({ machine: g.machine, repo: g.repo, dir: g.dir, when: g.when, partial: g.partial, refs: g.refs.map(r => ({ ...r, ref: `${g.at}${r.kind}/${r.name}` })) })) });
  });
  // « Reprendre ici » : une branche de plus, sans changer de branche ni toucher aux fichiers
  route('POST', /^\/api\/sessions\/(\w+)\/work\/take$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]), { ref } = await ctx.readBody(req) || {};
    const g = s && !hidden(s) && forSession(s).find(x => x.refs.some(r => `${x.at}${r.kind}/${r.name}` === ref));
    if (!g) return json(res, 404, { error: 'ce travail n’est plus là' });
    const r = g.refs.find(x => `${g.at}${x.kind}/${x.name}` === ref), exists = async n => !(await quiet(g.dir, ['show-ref', '--verify', '-q', 'refs/heads/' + n])).code;
    const base = r.kind === 'branche' ? r.name : `${r.name}-en-cours`; let name = base;
    for (let i = 1; await exists(name) && i < 50; i++) name = `${base}-${slug(g.machine)}${i > 1 ? '-' + i : ''}`;
    await git(g.dir, ['branch', '--no-track', '--', name, ref]);
    json(res, 200, { branch: name, dir: g.dir });
  });

  ctx.on?.('idle', later);
  ctx.on?.('removed', s => { clearTimeout(waiting.get(s.id)); waiting.delete(s.id); delete state.by[s.id]; });
  ctx.workRead = () => inTurn(read);
  // au démarrage : dépôts des sessions les plus récentes, pour savoir où ranger ce qui arrive
  setTimeout(() => {
    for (const s of [...sessions.values()].filter(x => !hidden(x)).sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0)).slice(0, 10)) void inTurn(async () => { if (root()) { await learn(s); save(); } });
    void ctx.workRead();
  }, READ_MS).unref?.();
  setInterval(() => { void ctx.workRead(); }, READ_MS).unref?.();
};
Object.assign(module.exports, { repoKey, slug, NAME });
