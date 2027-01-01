#!/usr/bin/env node
'use strict';
// Rangement du serveur (Kalyxo en ligne du propriétaire). Un projet que personne n'a utilisé depuis une semaine part sur le Drive en un seul fichier,
// relu depuis le Drive, puis quitte le serveur ; « Reprendre » (lib/rangement.js) le ramène. Ce qui se refait tout seul (caches) est effacé après une
// semaine. Alerte quand le disque se remplit. Rien n'est jamais effacé du Drive ni d'un ordinateur.
// Lire, archiver, remettre et effacer un dossier : sous le compte des sessions (OWNER), jamais en administrateur ; un lien piégé n'atteint rien d'autre.
// demandes.json vient d'une session : il peut retarder un rangement ou demander un retour, jamais un effacement.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const NAME = /^[\p{L}\p{N}_][\p{L}\p{N} ._-]{0,79}$/u, /* comme lib/rangement.js */ DAY = 864e5, WEEK = 7 * DAY, SPARE = 2 * 1024 ** 3;
const oneLine = e => String(e?.message || e).replace(/\s+/g, ' ').slice(0, 200);

// commandes reliées par des tuyaux ; rend la sortie de la dernière. ok : codes acceptés pour la première
function pipe(list, { ok = [0], cap = 64 * 1024 * 1024, uid, gid } = {}) {
  return new Promise((resolve, reject) => {
    const procs = list.map(([cmd, args, mine]) => spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], ...(mine && uid ? { uid, gid } : {}), env: { PATH: process.env.PATH, HOME: process.env.HOME || '/', LC_ALL: 'C.UTF-8' } }));
    const out = [], errs = []; let size = 0, left = procs.length, bad = null;
    procs.forEach((p, i) => {
      p.on('error', e => { bad ||= e; }); p.stdin.on('error', () => { }); p.stderr.on('data', d => { if (errs.length < 50) errs.push(String(d)); });
      if (i) procs[i - 1].stdout.pipe(p.stdin); else p.stdin.end();
      p.on('close', code => {
        if (!(i ? [0] : ok).includes(code)) bad ||= new Error(`${path.basename(list[i][0])} : ${errs.join('').trim().slice(-160) || 'code ' + code}`);
        if (!--left) { if (bad) reject(bad); else resolve(Buffer.concat(out)); }
      });
    });
    procs.at(-1).stdout.on('data', d => { size += d.length; if (size <= cap) out.push(d); else bad ||= new Error('sortie trop longue'); });
  });
}
async function sha(file) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file)) h.update(c);
  return h.digest('hex');
}

// o : { projects, asked, state, remote, never, caches, active, uid, gid, say, now, drive } ; drive.put(fichier, nom), drive.get(nom, fichier)
function createRangement(o) {
  const now = o.now || Date.now, LOG = path.join(o.state, 'suivi.json'), SHOWN = path.join(o.state, 'etat.json'), TMP = path.join(o.state, 'tmp');
  const mine = (cmd, args, opt) => pipe([[cmd, args, true]], { uid: o.uid, gid: o.gid, ...opt }), at = n => path.join(o.projects, n);
  // où est chaque projet rangé : illisible n'est jamais pris pour « aucun » (il serait réécrit vide, et le lien avec le Drive perdu). Le passage s'arrête
  const log = (() => { try { return JSON.parse(fs.readFileSync(LOG, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`suivi du rangement illisible, rien n’est touché : ${oneLine(e)}`); } })();
  log.projects ||= {}; log.next ||= {}; log.alert ||= 0; log.left ||= []; // left : restes à effacer d'un projet déjà revenu du Drive
  const put = (file, text, mode) => { fs.writeFileSync(file + '.tmp', text, { mode }); fs.chmodSync(file + '.tmp', mode); fs.renameSync(file + '.tmp', file); };
  const disk = () => { const d = fs.statfsSync(o.projects); return { total: d.blocks * d.bsize, utilise: (d.blocks - d.bfree) * d.bsize, libre: d.bavail * d.bsize }; }; // libre : sans la part réservée à l'administrateur
  function save() {
    put(LOG, JSON.stringify(log), 0o600); const { total, utilise } = disk(), disque = { total, utilise };
    put(SHOWN, JSON.stringify({ v: 1, actif: o.active, at: now(), disque, projets: Object.entries(log.projects).map(([nom, p]) => ({ nom, etat: p.etat, taille: p.taille || 0, fichiers: p.fichiers || 0, at: p.at || 0, raison: p.raison || '' })),
      prochains: Object.entries(log.next).map(([nom, le]) => ({ nom, le })) }), 0o644);
  }
  // demandes de l'application : fichier simple et petit, formes vérifiées ; null : absent, abîmé ou vieux d'un jour, rien n'est rangé
  function asked() {
    try {
      const fd = fs.openSync(o.asked, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)); let v;
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > 1024 * 1024) return null;
        v = JSON.parse(fs.readFileSync(fd, 'utf8'));
      } finally { fs.closeSync(fd); }
      const names = l => new Set((Array.isArray(l) ? l : []).slice(0, 1000).map(x => (typeof x === 'string' ? x : x?.nom)).filter(n => NAME.test(n || '')));
      if (v?.v !== 1) return null;
      return { fresh: Math.abs(now() - Number(v.at)) < DAY, usage: v.usage && typeof v.usage === 'object' ? v.usage : {}, open: names(v.ouverts), keep: names(v.garder),
        back: new Map((Array.isArray(v.reprendre) ? v.reprendre : []).slice(0, 200).filter(r => NAME.test(r?.nom || '')).map(r => [r.nom, Number(r.at) || 0])) };
    } catch { return null; }
  }
  // empreinte d'un dossier : chemins, tailles et dates ; et la date la plus récente, le nombre de fichiers, la place
  async function look(n) {
    const rows = String(await mine('find', [at(n), '-xdev', '-printf', String.raw`%y %s %T@ %P\n`])).split('\n').filter(Boolean); let last = 0, size = 0, files = 0;
    for (const r of rows) { const [type, bytes, when] = r.split(' ', 3); last = Math.max(last, Number(when) * 1000 || 0); if (type === 'f') { files++; size += Number(bytes) || 0; } }
    rows.sort((a, b) => (a < b ? -1 : 1));
    return { mark: crypto.createHash('sha256').update(rows.join('\n')).digest('hex'), entries: rows.length, last, size, files };
  }
  const plainDir = n => { const st = fs.lstatSync(at(n), { throwIfNoEntry: false }); return !!st?.isDirectory(); };
  // un programme y travaille : dossier courant d'un processus
  const busy = n => { const d = at(n); let ids = []; try { ids = fs.readdirSync('/proc').filter(x => /^\d+$/.test(x)); } catch { /* pas Linux */ } return ids.some(id => { try { const c = fs.readlinkSync(`/proc/${id}/cwd`); return c === d || c.startsWith(d + '/'); } catch { return false; } }); };
  // copies : dossier d'anciennes copies (« projet-date ») ; celles d'un projet protégé le sont aussi
  const shielded = (n, names) => [...names].some(x => n === x || (!!o.copies && n.startsWith(x + '-')));
  const spared = (n, a) => shielded(n, o.never) || a.open.has(n) || shielded(n, a.keep) || a.back.has(n) || busy(n);
  // ancienne copie : mise de côté à la date de son nom ; celles de ses fichiers sont plus vieilles
  const aged = n => (o.copies ? Number(/-(\d{13})$/.exec(n)?.[1]) || 0 : 0);
  const used = (n, a, seen) => Math.max(seen.last, Number(a.usage[n]) || 0, aged(n));

  // dépôts git liés entre eux (git worktree) : ranger l'un casserait l'autre ; jamais rangés
  const linked = async n => String(await mine('find', [at(n), '-maxdepth', '6', '-name', 'node_modules', '-prune', '-o', '(', '-name', '.git', '-type', 'f', '-o', '-path', '*/.git/worktrees/*', '-type', 'd', ')', '-print', '-quit'])).trim() !== '';
  const move = async (from, to) => { await mine('mv', ['-T', '-n', '--', at(from), at(to)]); return !fs.existsSync(at(from)); };

  // un projet part : archive, envoi, relecture depuis le Drive, puis seulement effacement
  async function store(n) {
    const seen = await look(n); if (disk().libre < seen.size + SPARE) throw new Error('pas assez de place pour préparer l’archive');
    const name = `${n}-${new Date(now()).toISOString().slice(0, 19).replace(/[-:]/g, '')}.tar.zst`, file = path.join(TMP, name), back = file + '.relu';
    log.projects[n] = { etat: 'envoi', taille: seen.size, fichiers: seen.files, at: now() }; save();
    try {
      await pipe([['tar', ['-C', o.projects, '--one-file-system', '-cf', '-', '--', n], true], ['zstd', ['-q', '-T2', '-6', '-o', file], false]], { uid: o.uid, gid: o.gid });
      const entries = String(await pipe([['zstd', ['-q', '-dc', file], false], ['tar', ['-tf', '-'], false]])).split('\n').filter(Boolean).length, sum = await sha(file);
      if (entries !== seen.entries) throw new Error(`archive incomplète : ${entries} éléments sur ${seen.entries}`);
      await o.drive.put(file, name); fs.rmSync(file, { force: true });
      await o.drive.get(name, back); if (await sha(back) !== sum) throw new Error('la copie du Drive est différente');
      const a = asked(), later = await look(n); // servi pendant l'envoi : il reste, et sa copie ne fait pas de mal
      if (!a?.fresh || spared(n, a) || later.mark !== seen.mark || now() - used(n, a, later) < WEEK) { delete log.projects[n]; delete log.next[n]; return; }
      // mis de côté, sous un nom noté d'abord : coupé ici, le passage suivant le remet en place (recover)
      const aside = `.range-${n}-${now()}`; log.projects[n] = { ...log.projects[n], aside }; save();
      if (!await move(n, aside)) { delete log.projects[n].aside; throw new Error('le dossier n’a pas pu être retiré'); }
      try {
        if ((await look(aside)).mark !== seen.mark) { await restore(n); return; } // touché au dernier moment : il reste
        log.projects[n] = { etat: 'range', taille: seen.size, fichiers: seen.files, at: now(), archive: name, sum, aside }; save();
      } catch (e) { await restore(n); throw e; }
      delete log.next[n]; await finish(n);
    } finally { for (const f of [file, back]) fs.rmSync(f, { force: true }); }
  }
  // remis en place, comme s'il n'était jamais parti
  async function restore(n) {
    const { aside } = log.projects[n] || {};
    if (aside && fs.existsSync(at(aside)) && !await move(aside, n)) throw new Error(`à remettre à la main : ${aside}`);
    delete log.projects[n]; delete log.next[n];
  }
  // dossiers en lecture seule compris (modules Go…) ; faux : il en reste, le passage suivant recommence
  async function wipe(name) {
    try {
      if (plainDir(name)) await mine('find', [at(name), '-xdev', '-type', 'd', '-exec', 'chmod', 'u+rwx', '{}', '+']); // dossiers seuls : un fichier peut être relié à un autre projet
      await mine('rm', ['-rf', '--', at(name)]); return true;
    } catch (e) { console.error('[rangement] reste', name, oneLine(e)); return false; }
  }
  // copie du Drive relue et notée : le dossier mis de côté s'en va. Même effacé à moitié, il n'est jamais remis en place : il paraîtrait complet
  async function finish(n) {
    const { aside, ...p } = log.projects[n]; log.projects[n] = { ...p, etat: 'range', aside };
    if (await wipe(aside)) log.projects[n] = { ...p, etat: 'range' };
    save();
  }
  // un projet revient, au même endroit, sans jamais remplacer un dossier déjà là ; l'archive reste sur le Drive
  async function bring(n) {
    const p = log.projects[n], file = path.join(TMP, 'retour.tar.zst'), part = `.retour-${n}-${now()}`;
    if (!p.archive) { delete log.projects[n]; return; } // échec d'un envoi : il n'est jamais parti
    if (fs.existsSync(at(n))) throw new Error('un dossier de ce nom est déjà sur le serveur');
    if (disk().libre < (p.taille || 0) + SPARE) throw new Error('pas assez de place pour le ramener');
    log.projects[n] = { ...p, etat: 'retour', raison: '' }; save();
    try {
      await o.drive.get(p.archive, file); if (await sha(file) !== p.sum) throw new Error('l’archive reçue est abîmée');
      await mine('mkdir', ['-m', '700', '--', at(part)]);
      await pipe([['zstd', ['-q', '-dc', file], false], ['tar', ['-C', at(part), '-xpf', '-'], true]], { uid: o.uid, gid: o.gid });
      if (!fs.lstatSync(path.join(at(part), n)).isDirectory()) throw new Error('l’archive ne contient pas ce projet');
      await mine('mv', ['-T', '-n', '--', path.join(at(part), n), at(n)]); if (fs.existsSync(path.join(at(part), n))) throw new Error('un dossier de ce nom est déjà sur le serveur');
      if (p.aside) log.left.push(p.aside);
      delete log.projects[n]; save(); // tout de suite : une session l'attend peut-être
    } finally { fs.rmSync(file, { force: true }); await mine('rm', ['-rf', '--', at(part)]).catch(() => { }); }
  }
  const failed = (n, e) => { const p = log.projects[n]; log.projects[n] = { ...p, etat: 'echec', at: now(), raison: oneLine(e) }; console.error(`[rangement] ${n} : ${oneLine(e)}`); };

  // un dossier de cache est jugé en entier : en retirer les fichiers un à un casserait un programme qui y est installé
  async function tidyCaches() {
    for (const d of o.caches) {
      if (!fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory()) continue;
      for (const x of fs.readdirSync(d).filter(y => !(o.keepCaches || []).includes(y))) await tidyOne(path.join(d, x)).catch(e => console.error('[rangement] caches', x, oneLine(e)));
    }
  }
  async function tidyOne(p) {
    const dates = String(await mine('find', [p, '-xdev', '-type', 'f', '-printf', String.raw`%A@ %T@\n`])).split(/\s+/).map(Number), last = dates.reduce((a, b) => Math.max(a, b), 0) * 1000;
    if (last && now() - last > WEEK) await mine('rm', ['-rf', '--', p]);
  }
  async function watchDisk() {
    const d = disk(), pct = Math.round(d.utilise / d.total * 100);
    if (pct < 70) { log.alert = 0; return; }
    if (now() - log.alert < DAY) return;
    await o.say(`Disque du serveur : ${pct} %`, `${Math.round(d.libre / 1024 ** 3)} Go libres sur ${Math.round(d.total / 1024 ** 3)}.`); log.alert = now();
  }
  // passage d'avant coupé en route : un envoi est annulé et son dossier remis en place, un rangement noté est fini, un retour se redemande
  async function recover() {
    fs.mkdirSync(TMP, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(TMP)) fs.rmSync(path.join(TMP, f), { force: true });
    for (const n of fs.readdirSync(o.projects).filter(x => x.startsWith('.retour-'))) await mine('rm', ['-rf', '--', at(n)]).catch(e => console.error('[rangement] reste', oneLine(e)));
    const left = []; for (const n of log.left) if (!await wipe(n)) left.push(n);
    log.left = left;
    for (const [n, p] of Object.entries(log.projects)) try {
      if (p.aside && p.archive) await finish(n);
      else if (p.etat === 'retour') log.projects[n] = { ...p, etat: 'range' };
      else if (p.etat === 'envoi' || p.aside) await restore(n);
    } catch (e) { failed(n, e); }
    if (o.active && !log.active) log.next = {}; // on vient de l'allumer : annoncé un jour avant, comme toujours
    log.active = !!o.active;
  }
  // demandés ; après un échec, un essai par heure, ou tout de suite si l'utilisateur vient de redemander
  async function bringAll(wanted) {
    for (const [n, when] of wanted) {
      const p = Object.hasOwn(log.projects, n) ? log.projects[n] : null;
      if (!p || (p.etat === 'echec' && when <= p.at && now() - p.at < 3600e3)) continue;
      try { await bring(n); } catch (e) { failed(n, e); }
    }
  }
  // ce projet sert-il encore ? Non depuis une semaine : annoncé un jour avant ; vrai quand son jour est venu
  async function waits(n, a) {
    const p = log.projects[n];
    if (!plainDir(n) || spared(n, a) || p?.etat === 'range') { delete log.next[n]; return false; }
    if (p?.etat === 'echec' && now() - p.at < DAY) return false; // un essai par jour
    const seen = await look(n).catch(() => null);
    if (!seen || now() - used(n, a, seen) < WEEK || await linked(n)) { delete log.next[n]; return false; }
    log.next[n] ||= now() + DAY;
    return o.active && log.next[n] <= now();
  }
  async function plan(a) {
    if (!a?.fresh) { log.next = {}; return []; }
    const due = [];
    for (const n of fs.readdirSync(o.projects).filter(x => NAME.test(x))) if (await waits(n, a)) due.push(n);
    for (const n of Object.keys(log.next)) if (!plainDir(n)) delete log.next[n];
    return due;
  }
  async function run() {
    await recover();
    const a = asked();
    await watchDisk().catch(e => console.error('[rangement] alerte', oneLine(e)));
    await bringAll(a?.back || new Map());
    const due = await plan(a); save();
    for (const n of due) try { await store(n); } catch (e) { failed(n, e); }
    if (o.active && now() - (log.caches || 0) > DAY) { await tidyCaches(); log.caches = now(); }
    save(); return log;
  }
  return { run, look };
}
module.exports = { createRangement, NAME };

if (require.main === module) {
  const e = process.env; for (const k of ['STATE_DIRECTORY', 'PROJECTS', 'ASKED', 'REMOTE', 'OWNER_UID', 'OWNER_GID']) if (!e[k]) { console.error(`variable manquante : ${k}`); process.exit(1); }
  const list = v => (v || '').split(' ').filter(Boolean), rclone = (...a) => pipe([['rclone', [...a, '--log-level', 'ERROR'], false]]), uid = Number(e.OWNER_UID), gid = Number(e.OWNER_GID);
  if (!(uid > 0 && gid > 0)) { console.error('OWNER_UID et OWNER_GID : un compte ordinaire, jamais root'); process.exit(1); }
  const names = v => ((v || '').includes('/') ? v.split('/').map(x => x.trim()).filter(Boolean) : list(v)); // « a b/c » : un nom avec une espace
  const common = { asked: e.ASKED, never: names(e.NEVER), active: e.ACTIVE === '1', uid, gid,
    drive: { put: (file, name) => rclone('copyto', file, `${e.REMOTE}/${name}`), get: (name, file) => rclone('copyto', `${e.REMOTE}/${name}`, file) },
    say: (title, text) => pipe([[e.SAY || '/bin/true', [title, '4', 'warning', text], false]]) };
  const old = path.join(e.PROJECTS, '.anciens'), plain = fs.lstatSync(old, { throwIfNoEntry: false })?.isDirectory();
  // anciennes copies de projets (lib/serverwork.js, lib/serverkeep.js) : même règle, suivi à part ; elles se reprennent à la main depuis le Drive
  const copies = () => createRangement({ ...common, projects: old, copies: true, caches: [], state: path.join(e.STATE_DIRECTORY, 'anciens'), say: async () => { } }).run();
  // arrêté net (suivi abîmé, Drive refusé…) : dit une fois par jour, sinon les projets rangés ne reviendraient plus sans que personne le sache
  const told = path.join(e.STATE_DIRECTORY, 'arret-dit'), lately = () => Date.now() - (fs.statSync(told, { throwIfNoEntry: false })?.mtimeMs || 0) < DAY;
  const stopped = async error => {
    console.error('[rangement]', oneLine(error)); process.exitCode = 1;
    if (lately()) return;
    await common.say('Kalyxo : rangement arrêté', oneLine(error)); fs.writeFileSync(told, '');
  };
  const main = async () => {
    await createRangement({ ...common, projects: e.PROJECTS, state: e.STATE_DIRECTORY, caches: list(e.CACHES), keepCaches: list(e.KEEP_CACHES) }).run();
    if (plain) await copies();
  };
  main().catch(stopped).catch(error => { console.error('[rangement]', oneLine(error)); process.exitCode = 1; });
}
