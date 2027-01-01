'use strict';
// Mise en ligne automatique, en root sur le serveur : quand main avance (proposition approuvée par l'utilisateur) et que les tests
// GitHub d'un commit précis sont verts (le dernier, sinon le plus récent des précédents pas encore installés), installe l'application à côté de l'ancienne, puis la page « Mon compte » de la synchro.
// Attend qu'aucune session ne travaille ; l'ancienne version revient si la nouvelle ne répond pas. Le code vient d'un seul dépôt
// Espaces d'autres personnes (espaces.js) : même programme ; on attend aussi leurs sessions, six heures au plus par jour, puis on les relance. Un espace qui
// ne répond plus est signalé, sans retour en arrière : sinon une seule personne pourrait bloquer les correctifs de toutes les autres.
// (SOURCE), en avance rapide, et chaque commit doit être de vantaflow. La porte et ces programmes ne sont jamais touchés.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const GIT = process.platform === 'win32' ? 'git' : '/usr/bin/git'; // chemin complet : jamais un autre « git » du PATH
const APP = ['bin', 'lib', 'public', 'scripts', 'plugin', 'server.js', 'hook.js', 'statusline.js', 'package.json', 'package-lock.json', 'session-server'];
const PAGE = 'sync-worker/src/account-page.js', KEEP = 5, LATER = 'plus tard', OTHERS_WAIT = 6 * 3600e3, WAIT_DAY = 24 * 3600e3, STEP = 15 * 60e3, MUTE = 5, SPARE = 2 * 1024 ** 3;
const sleep = ms => new Promise(r => { setTimeout(r, ms); });

// lignes « auteur committer » : vantaflow, ou GitHub qui fusionne une proposition approuvée
// une ligne « auteur committer parents » par commit. approver : application GitHub de « À approuver » (Mon compte) ; d'elle, seule la fusion
// d'une proposition est admise (deux parents, faite par GitHub), et ce qu'elle fusionne est contrôlé comme le reste
// email : une adresse, ou plusieurs séparées par des virgules
const strangers = (authors, email, approver) => authors.split('\n').filter(l => {
  const own = String(email || '').split(/[\s,]+/).filter(Boolean);
  const [author, committer, ...parents] = l.trim().split(' ');
  if (!l || (own.includes(author) && [...own, 'noreply@github.com'].includes(committer))) return false;
  return !(approver && author === approver && committer === 'noreply@github.com' && parents.length === 2);
});
// commits de main après celui installé, du plus récent au plus ancien : seulement les états successifs de main (jamais l'intérieur d'une
// proposition), qui contiennent tous le commit installé (jamais de retour en arrière) et plus récents que la version refusée
function newer(git, from, head, refused) {
  const contains = c => { try { git('merge-base', '--is-ancestor', from, c); return true; } catch { return false; } };
  const all = git('rev-list', '--first-parent', `${from}..${head}`).split('\n').filter(Boolean), stop = all.indexOf(refused);
  return (stop < 0 ? all : all.slice(0, stop)).filter(contains);
}
// le plus récent dont les tests ont réussi ; sinon le dernier de main, avec le résultat de ses tests ('' : en cours ou inconnu)
function choose(list, verdicts) {
  const sha = list.find(c => verdicts.get(c) === 'success') || list[0] || '';
  return { sha, verdict: verdicts.get(sha) || '' };
}
const touches = (files, wanted) => files.some(f => wanted.some(w => f === w || f.startsWith(w + '/')));

// Kalyxo lu sans l'en-tête Sec-Fetch-Mode, que fetch ajoute : il le prendrait pour une fenêtre et, avec un mot de passe maître, refuserait (lib/master.js)
function plainGet(url, headers = {}, ms = 8000) {
  return new Promise((done, no) => {
    const q = http.get(url, { headers, agent: false, signal: AbortSignal.timeout(ms) }, r => {
      const parts = []; let n = 0;
      r.on('data', c => { n += c.length; if (n > 64e6) q.destroy(new Error('réponse trop longue')); else parts.push(c); });
      r.on('error', no);
      r.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); done({ ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, text: async () => text, json: async () => JSON.parse(text) }); });
    });
    q.on('error', no);
  });
}
const viaFetch = url => fetch(url, { signal: AbortSignal.timeout(4000) }); // synchro : adresse publique en https, redirections suivies
async function alive(url, ok, pause = 2000, get = viaFetch) {
  for (let i = 0; i < 20; i++) { // une réponse à la fois, 40 s au plus
    await sleep(pause);
    try { const r = await get(url); if (r.ok && await ok(r)) return true; } catch { /* démarre encore */ }
  }
  return false;
}

// espaces d'autres personnes : wait, délai maximal
function othersOf({ sh, read, save, say, wait, now = Date.now }) {
  // espaces éveillés, et ceux où une session travaille (programme lancé dans leur réseau, sans aucun droit)
  const others = () => { try { return [...sh('systemctl', ['list-units', '--state=active', '--plain', '--no-legend', '--no-pager', 'kalyxo-espace@*.service']).matchAll(/^kalyxo-espace@(\d{1,3})\.service\s/gm)].map(m => m[1]); } catch { return []; } };
  const probe = (n, what) => { try { return sh('nsenter', [`--net=/run/netns/espace${n}`, '--', 'setpriv', '--reuid=65534', '--regid=65534', '--clear-groups', '--no-new-privs', process.execPath, '--max-old-space-size=64', '/opt/kalyxo-espaces/sonde.js', ...what], { timeout: what.length ? 90e3 : 20e3 }).trim(); } catch { return ''; } };
  const othersBusy = () => others().some(n => probe(n, []) === 'oui') && patient();
  function patient() {
    // six heures de report au plus par 24 heures, toutes mises à jour confondues : une session gardée active ne repousse pas chacune d'elles.
    // cumul : temps vraiment attendu, compté d'un passage à l'autre (STEP au plus : entre deux, rien n'attendait peut-être)
    const s = read(), t = now(), had = s.attente, w = had?.debut && t - had.debut < WAIT_DAY ? had : { debut: t, vu: t, cumul: 0 };
    w.cumul += Math.min(STEP, Math.max(0, t - w.vu)); w.vu = t; save({ ...s, attente: w });
    return w.cumul < (wait ?? OTHERS_WAIT);
  }
  function restartOthers() {
    for (const n of others()) {
      try { sh('systemctl', ['restart', `kalyxo-espace@${n}`]); } catch (e) { console.error('espace', n, e.message); }
      if (probe(n, ['attendre']) !== 'pret') say('Kalyxo : un espace ne répond plus', `L’espace n° ${n} n’a pas redémarré avec la nouvelle version. Le tien marche.`);
    }
  }
  return { othersBusy, restartOthers, patient };
}

function deployer(o) {
  const sh = o.run || ((cmd, args, opt = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256e6, timeout: 180e3, ...opt }));
  const depot = path.join(o.state, 'depot.git'), git = (...a) => sh(GIT, ['-C', depot, ...a]).trim(), stateFile = path.join(o.state, 'etat.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const save = s => { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(s)); fs.renameSync(stateFile + '.tmp', stateFile); };
  const say = (title, text) => { console.log(title, text); try { sh('/usr/local/sbin/csm-dire', [title, '3', 'rocket', text]); } catch { /* alerte facultative */ } };
  // une seule alerte par commit bloqué
  const blocked = (s, sha, why) => { if (s.bloque !== sha + why) { save({ ...s, bloque: sha + why }); say('Kalyxo : mise en ligne bloquée', why); } };
  const app = p => plainGet(o.app + p, p.startsWith('/api/') ? { 'x-csm-token': token } : {});
  let token = '';
  // la page et la liste des sessions : une version qui n'affiche que sa page est cassée
  async function sessionsNow() {
    const html = await (await app('/')).text();
    token = (/name="csm-token" content="([^"]+)"/.exec(html) || /CSM_TOKEN\s*=\s*["']([^"']+)/.exec(html) || [])[1] || '';
    const r = await app('/api/sessions');
    if (!r.ok) throw new Error(`sessions illisibles (${r.status})`);
    const list = await r.json(); if (!Array.isArray(list)) throw new Error('sessions illisibles');
    return list;
  }
  // envoi ou retour de session en cours (moving) : coupé, il serait à refaire ; absent d'une version plus ancienne
  // waiting : question sans réponse, commande en arrière-plan ; la mise à jour patiente, pas pour toujours
  const moving = async () => { const r = await app('/api/server/state'), j = r.ok ? await r.json() : {}; return Number(j.moving) > 0 || (Number(j.waiting) > 0 && patient()); };
  // la version en service ne répond plus plusieurs passages de suite : elle est cassée, sa correction s'installe quand même
  async function busy() {
    let list;
    try { list = await sessionsNow(); } catch (e) {
      const muet = (read().muet || 0) + 1; save({ ...read(), muet });
      if (muet < MUTE) throw e;
      return false;
    }
    if (read().muet) save({ ...read(), muet: 0 });
    return list.some(s => ['working', 'starting'].includes(s.status)) || await moving().catch(() => false);
  }
  const { othersBusy, restartOthers, patient } = othersOf({ sh, read, save, say, wait: o.othersWait });
  // résultat des derniers tests de main, par commit : une seule demande à GitHub par passage (60 par heure sans compte)
  async function results() {
    const r = await fetch(`${o.api}/actions/workflows/brouillon.yml/runs?branch=main&event=push&per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'kalyxo-serveur' }, signal: AbortSignal.timeout(15000) });
    const by = new Map();
    if (!r.ok) return by;
    for (const w of (await r.json()).workflow_runs || []) if (!by.has(w.head_sha)) by.set(w.head_sha, w.status === 'completed' ? w.conclusion : '');
    return by;
  }
  // restes d'une installation ratée : recommencée toutes les trois minutes, elle remplirait le disque
  function dropHalves() {
    const all = path.join(o.opt, 'versions');
    for (const n of fs.readdirSync(all)) if (n.startsWith('.nouveau-')) fs.rmSync(path.join(all, n), { recursive: true, force: true });
  }
  async function installApp(sha) {
    // coupé entre la bascule et le contrôle (redémarrage, temps dépassé) : la version en place n'a jamais été vérifiée, l'ancienne est celle d'avant
    const link = path.join(o.opt, 'courant'), now = fs.readlinkSync(link), { precedent } = read(), old = precedent && fs.existsSync(path.join(o.opt, precedent)) ? precedent : now, name = `main-${sha.slice(0, 12)}`, dir = path.join(o.opt, 'versions', name);
    const point = to => { fs.rmSync(link + '.new', { force: true }); fs.symlinkSync(to, link + '.new'); fs.renameSync(link + '.new', link); sh('systemctl', ['restart', 'kalyxo']); };
    dropHalves();
    if (!fs.existsSync(dir)) try {
      const disk = fs.statfsSync(o.opt); if (disk.bavail * disk.bsize < (o.spare ?? SPARE)) throw new Error('pas assez de place sur le disque pour installer');
      const tmp = fs.mkdtempSync(path.join(o.opt, 'versions', '.nouveau-'));
      fs.writeFileSync(tmp + '.tar', execFileSync(GIT, ['-C', depot, 'archive', '--format=tar', sha, ...APP], { maxBuffer: 256e6 }));
      sh('tar', ['-xf', tmp + '.tar', '-C', tmp, '--no-same-owner']); fs.rmSync(tmp + '.tar');
      sh('cp', ['-R', path.join(o.opt, old, 'node_modules'), tmp + '/']);
      sh('chown', ['-R', 'root:root', tmp]); sh('chmod', ['-R', 'go-w,a+rX', tmp]);
      fs.renameSync(tmp, dir);
    } finally { dropHalves(); }
    if (await busy() || othersBusy()) return LATER;
    save({ ...read(), precedent: old }); point(`versions/${name}`);
    const settled = () => { const s = read(); delete s.precedent; save(s); };
    if (await alive(o.app + '/', async r => (await r.text()).includes('<html') && !!await sessionsNow(), o.pause, u => plainGet(u, {}, 4000))) { settled(); restartOthers(); return ''; }
    point(old); settled();
    return 'la nouvelle version ne répondait pas : l’ancienne est revenue';
  }
  async function installPage(from, sha) {
    const next = git('show', `${sha}:${PAGE}`) + '\n', now = fs.readFileSync(o.page, 'utf8');
    if (now === next) return '';
    if (now !== git('show', `${from}:${PAGE}`) + '\n') return 'la page Mon compte du serveur a été changée à la main : rien n’est remplacé';
    const { uid, gid, mode } = fs.statSync(o.page), put = t => { fs.writeFileSync(o.page + '.new', t, { mode }); fs.chownSync(o.page + '.new', uid, gid); fs.renameSync(o.page + '.new', o.page); sh('systemctl', ['restart', 'csm-sync']); };
    put(next);
    if (await alive(o.sync + '/health', async r => (await r.json()).ok === true, o.pause) && await alive(o.sync + '/compte', async r => (await r.text()).includes('<html'), o.pause)) return '';
    put(now);
    return 'la page Mon compte ne répondait plus : l’ancienne est revenue';
  }
  // réseau coupé, GitHub en panne : nouvel essai au passage suivant ; une alerte après une heure d'échecs de suite
  const failed = e => {
    const n = (read().echecs || 0) + 1;
    console.error('mise en ligne', e.message); save({ ...read(), echecs: n });
    if (n === 20) say('Kalyxo : mise en ligne impossible', String(e.message).slice(0, 300));
  };
  // commits de main à installer, le plus récent d'abord ; aucun : rien de neuf, ou historique et auteurs refusés
  function candidates(s) {
    const sha = sh(GIT, ['ls-remote', o.source, 'refs/heads/main']).split('\t')[0];
    if (!/^[0-9a-f]{40}$/.test(sha) || sha === s.sha || s.refuse === sha) return [];
    if (!fs.existsSync(depot)) sh(GIT, ['init', '-q', '--bare', depot]);
    git('fetch', '-q', '--no-tags', o.source, '+refs/heads/main:refs/heads/main');
    if (git('rev-parse', 'main') !== sha) return [];
    try { git('merge-base', '--is-ancestor', s.sha, sha); } catch { blocked(s, sha, 'l’historique de main a été réécrit'); return []; }
    if (!strangers(git('log', '--format=%ae %ce %P', `${s.sha}..${sha}`), o.email, o.approver).length) return newer(git, s.sha, sha, s.refuse);
    blocked(s, sha, 'un commit ne vient pas de vantaflow');
    return [];
  }
  const packagesChanged = (s, sha) => git('diff', '-U0', s.sha, sha, '--', 'package-lock.json').split('\n').some(l => /^[+-]\s+"(resolved|integrity)"/.test(l));
  // seulement les versions posées ici ; les plus récentes et celle en service restent
  function tidy() {
    const all = path.join(o.opt, 'versions'), used = fs.realpathSync(path.join(o.opt, 'courant'));
    const dirs = fs.readdirSync(all).filter(n => /^main-[0-9a-f]{12}$/.test(n)).map(n => path.join(all, n)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const d of dirs.slice(KEEP)) if (d !== used) fs.rmSync(d, { recursive: true, force: true });
  }
  // rend les parties installées, ou null : à reprendre plus tard, ou refusé (ancienne version revenue)
  // page : commit d'où vient la page en place, quand l'application a été installée à la main depuis (deploy/deployer.sh)
  async function install(s, sha, files) {
    const base = s.page || s.sha, done = [], steps = [
      [touches(files, APP.filter(f => f !== 'session-server')), 'application', () => installApp(sha)],
      [git('diff', '--name-only', base, sha, '--', PAGE) !== '', 'page Mon compte', () => installPage(base, sha)],
    ];
    for (const [wanted, name, go] of steps) {
      const no = wanted ? await go() : '';
      if (no === LATER) return null;
      if (no) { save({ ...read(), refuse: sha }); say(`Kalyxo : ${name} non mise à jour`, no); return null; }
      if (wanted) done.push(name);
    }
    return done;
  }
  const pass = async () => {
    const s = read();
    if (!s.sha) throw new Error('premier commit à écrire dans etat.json');
    const list = candidates(s);
    if (!list.length) return;
    const { sha, verdict } = choose(list, await results());
    if (!verdict) return; // tests en cours
    if (verdict !== 'success') { blocked(s, sha, 'les tests GitHub ont échoué'); return; }
    if (packagesChanged(s, sha)) { blocked(s, sha, 'des paquets ont changé : installation depuis l’ordinateur'); return; }
    const files = git('diff', '--name-only', s.sha, sha).split('\n'), done = await install(s, sha, files);
    if (!done) return;
    const { attente } = read(); save({ sha, at: new Date().toISOString(), ...(attente ? { attente } : {}) }); // le report déjà pris compte encore
    if (touches(files, ['session-server'])) say('Kalyxo : porte non changée', 'Le dossier session-server a changé : à installer depuis l’ordinateur.');
    if (files.some(f => f !== PAGE && /^(?:sync-worker\/src|memory-server)\//.test(f))) say('Kalyxo : synchro non changée', 'Le serveur de synchro ou de mémoire a changé : à installer depuis l’ordinateur.');
    if (done.length) say('Kalyxo : en ligne', `${done.join(' et ')} : version ${sha.slice(0, 7)} installée.`);
    tidy();
  };
  return () => pass().then(() => { const s = read(); if (s.echecs) save({ ...s, echecs: 0 }); }, failed);
}
module.exports = { deployer, othersOf, strangers, touches, newer, choose };

if (require.main === module) {
  const e = process.env;
  for (const k of ['STATE_DIRECTORY', 'SOURCE', 'API', 'EMAIL', 'APP', 'SYNC', 'PAGE_FILE']) if (!e[k]) { console.error(`variable manquante : ${k}`); process.exit(1); }
  void deployer({ state: e.STATE_DIRECTORY, source: e.SOURCE, api: e.API, email: e.EMAIL, approver: e.APPROVER, app: e.APP, sync: e.SYNC, page: e.PAGE_FILE, opt: '/opt/kalyxo' })();
}
