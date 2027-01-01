'use strict';
// Kalyxo en ligne : projets inutilisés depuis une semaine rangés sur le Google Drive du propriétaire, un fichier chacun, puis retirés du serveur ; un
// bouton « Reprendre » les ramène. L'envoi, la vérification, l'effacement et le retour sont faits par le serveur, sous un compte que les sessions
// n'ont pas. Ici, l'application lui dit seulement ce qui sert (donnees/rangement/demandes.json) et montre ce qu'il répond (etat.json, lecture seule).
// Elle ne peut que retarder un rangement ou demander un retour : jamais un effacement.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');

// mêmes noms que ceux qu'on peut créer ici (lib/serverfolders.js) ; session-server/rangement.js doit avoir la même règle (à faire depuis l'ordinateur)
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N} ._-]{0,79}$/u, WEEK = 7 * 864e5, EVERY = 10 * 60e3, STATES = new Set(['range', 'envoi', 'retour', 'echec']);
const num = v => (Number.isFinite(v) && v >= 0 ? v : 0), text = (v, n) => String(v ?? '').replace(/\p{C}/gu, ' ').trim().slice(0, n);
// état écrit par le serveur : relu avec soin, un champ inattendu n'arrive jamais à l'écran
function readState(raw) {
  let v; try { v = JSON.parse(raw); } catch { return null; }
  if (v?.v !== 1) return null;
  const list = a => (Array.isArray(a) ? a.slice(0, 500) : []).filter(p => NAME.test(p?.nom || ''));
  return {
    active: v.actif === true, // faux : rien n'est rangé, l'écran montre seulement ce qui le serait
    at: num(v.at), disk: v.disque ? { used: num(v.disque.utilise), total: num(v.disque.total) } : null,
    projects: list(v.projets).filter(p => STATES.has(p.etat)).map(p => ({ name: p.nom, state: p.etat, size: num(p.taille), files: num(p.fichiers), at: num(p.at), why: text(p.raison, 200) })),
    next: list(v.prochains).map(p => ({ name: p.nom, at: num(p.le) })),
  };
}

module.exports = function rangement(ctx) {
  const { route, json, readBody, sessions, DATA } = ctx;
  if (process.env.CSM_SERVER !== '1') return;
  const ROOT = path.join(os.homedir(), 'projets'), STATE = process.env.CSM_RANGEMENT_ETAT || '/var/lib/kalyxo-rangement/etat.json';
  const DIR = path.join(DATA, 'rangement'), FILE = path.join(DIR, 'demandes.json');
  let kept = { garder: [], reprendre: [], repris: {} }; // repris : date du dernier retour demandé, compté comme une utilisation (pas rangé de nouveau aussitôt)
  try { const v = JSON.parse(fs.readFileSync(FILE, 'utf8')); kept = { garder: (v.garder || []).filter(n => NAME.test(n)), reprendre: (v.reprendre || []).filter(r => NAME.test(r?.nom || '')), repris: Object.fromEntries(Object.entries(v.repris || {}).filter(([n, at]) => NAME.test(n) && num(at) > Date.now() - 2 * WEEK)) }; } catch { /* première fois */ }
  const state = () => { try { return readState(fs.readFileSync(STATE, 'utf8')); } catch { return null; } };
  // projet d'un dossier : premier niveau de ~/projets, sinon ''
  const projectOf = cwd => { const r = path.relative(ROOT, String(cwd || '')), n = r.split(path.sep)[0]; return r && !r.startsWith('..') && !path.isAbsolute(r) && NAME.test(n) ? n : ''; };
  // ce qui sert : dernière utilisation de chaque projet par ses sessions ; ouverts : un claude y tourne, un message y attend, ou du travail en fond
  function usage() {
    const used = { ...kept.repris }, open = new Set();
    for (const s of sessions.values()) {
      const n = projectOf(s.cwd); if (!n) continue;
      used[n] = Math.max(used[n] || 0, s.usedAt || 0, s.promptAt || 0, s.inputAt || 0);
      // homeOn : suivie sur un ordinateur, qui rendra ici le code changé ; sans son dossier, il reviendrait incomplet
      if (s.pty || s.queue?.length || s.initialPrompt || s.quotaWait || s.homeOn || ctx.bgPending?.(s)) open.add(n);
    }
    return { usage: used, ouverts: [...open] };
  }
  function save() {
    const st = state(), back = new Set((st?.projects || []).filter(p => p.state === 'range' || p.state === 'retour' || p.state === 'echec').map(p => p.name));
    if (st) kept.reprendre = kept.reprendre.filter(r => back.has(r.nom) || r.at > st.at); // revenu : la demande est finie
    try {
      fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(FILE + '.tmp', JSON.stringify({ v: 1, at: Date.now(), ...usage(), ...kept }), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
    } catch (e) { console.error('[rangement]', e.message); } // sans ce fichier à jour, le serveur ne range rien
  }
  setTimeout(save, 5000).unref?.(); setInterval(save, EVERY).unref?.();

  // session lancée alors que son projet est rangé : on le fait revenir, elle repart seule ensuite (server.js, spawnSession)
  const stored = n => state()?.projects.find(p => p.name === n), waiting = new Set();
  let watch = null;
  const bring = n => { kept.reprendre = [...kept.reprendre.filter(r => r.nom !== n), { nom: n, at: Date.now() }].slice(-50); kept.repris[n] = Date.now(); save(); };
  ctx.nameStored = n => !!stored(n); // nom réservé : sinon le projet rangé ne pourrait plus revenir
  ctx.folderStored = cwd => { const n = projectOf(cwd); return n && !fs.existsSync(path.join(ROOT, n)) && stored(n) ? n : ''; };
  // vrai : ce dossier est rangé, son retour est demandé (une fois)
  ctx.folderBring = cwd => {
    const n = ctx.folderStored(cwd); if (!n) return false;
    if (!kept.reprendre.some(r => r.nom === n) && stored(n).state !== 'retour') bring(n);
    return true;
  };
  ctx.folderFailed = cwd => { const p = stored(ctx.folderStored(cwd)); return p?.state === 'echec' ? p.why || 'raison inconnue' : ''; }; // retour raté : la raison
  ctx.folderBack = s => {
    if (!ctx.folderBring(s.cwd)) return false;
    waiting.add(s.id); watch ??= setInterval(back, Number(process.env.CSM_RANGEMENT_POLL_MS) || 10e3); watch.unref?.();
    return true;
  };
  // revenu en entier : le dossier est là et le serveur ne le compte plus parmi les projets rangés
  const told = new Map(); // session → raison déjà dite
  function back() {
    for (const id of waiting) {
      const s = sessions.get(id); if (!s || s.pty) { waiting.delete(id); told.delete(id); continue; }
      const n = projectOf(s.cwd), p = stored(n);
      if (p?.state === 'echec' && told.get(id) !== p.why) { told.set(id, p.why); ctx.setStatus?.(s, 'exited', `son projet n’est pas revenu de Google Drive : ${p.why || 'nouvel essai dans une heure'}`); }
      if (!fs.existsSync(path.join(ROOT, n)) || !state() || p) continue;
      told.delete(id);
      waiting.delete(id); Promise.resolve(ctx.restartSession(s)).catch(e => console.error('[rangement] reprise', s.name, e.message));
    }
    if (!waiting.size) { clearInterval(watch); watch = null; }
  }

  route('GET', /^\/api\/rangement$/, ({ res }) => {
    const st = state(); if (!st) return json(res, 200, { on: false });
    const asked = new Set(kept.reprendre.map(r => r.nom)), { usage: used, ouverts } = usage();
    json(res, 200, { on: true, active: st.active, at: st.at, disk: st.disk, days: WEEK / 864e5, projects: st.projects.map(p => ({ ...p, asked: asked.has(p.name) })), keep: kept.garder, next: st.next.filter(p => !kept.garder.includes(p.name) && !ouverts.includes(p.name) && (used[p.name] || 0) <= Date.now() - WEEK) });
  });
  const known = n => NAME.test(n || '') && (state()?.projects.some(p => p.name === n) || fs.existsSync(path.join(ROOT, n)));
  route('POST', /^\/api\/rangement\/(garder|reprendre)$/, async ({ req, res, m }) => {
    const b = await readBody(req) || {}, n = String(b.name || '');
    if (!known(n)) return json(res, 404, { error: 'projet inconnu' });
    if (m[1] === 'garder') kept.garder = b.keep === false ? kept.garder.filter(x => x !== n) : [...new Set([...kept.garder, n])].slice(-200);
    else {
      if (!state()?.projects.some(p => p.name === n && ['range', 'echec'].includes(p.state))) return json(res, 409, { error: 'ce projet est déjà sur le serveur' });
      bring(n); return json(res, 200, { ok: true });
    }
    save(); return json(res, 200, { ok: true });
  });
};
module.exports.readState = readState;
