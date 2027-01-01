'use strict';
// Session envoyée sur le Kalyxo en ligne, vue de TOUS les ordinateurs du compte. Avant, seul celui qui l'avait envoyée suivait sa discussion et
// pouvait la ramener : lui éteint, les autres gardaient une vieille copie, et y écrire faisait deux discussions. Le serveur dit quelles sessions il a
// reçues (GET /api/server/works, lib/serverwork.js) ; chaque ordinateur reconnaît les siennes à leur identité de synchro.
const fs = require('node:fs'), path = require('node:path');
const { busyWith } = require('./serverpc'), { tailHash } = require('./serverfiles');

const TAIL = 4 * 1024 * 1024, isId = v => typeof v === 'string' && ID.test(v), ID = /^\w{1,40}$/, NAME = /^\w[\w.-]{0,99}$/, SHA = /^[0-9a-f]{40,64}$/;
// liste donnée par le serveur : formes vérifiées, le reste est ignoré
function cleanWorks(r) {
  const works = (Array.isArray(r?.works) ? r.works : []).slice(0, 500).filter(w => isId(w?.id) && typeof w.origin === 'string' && w.origin).map(w => ({
    id: w.id, origin: w.origin, at: Number(w.at) || 0, same: w.same === true, home: String(w.home || ''),
    repos: (Array.isArray(w.repos) ? w.repos : []).slice(0, 30).filter(x => NAME.test(x?.name || '')).map(x => ({ name: x.name, plain: x.plain === true, head: SHA.test(x.head || '') ? x.head : '', base: SHA.test(x.base || '') ? x.base : '' })),
  }));
  return { works, ended: new Set((Array.isArray(r?.ended) ? r.ended : []).filter(isId)) };
}
// de vrais messages écrits ici depuis cette date ? (une relance n'ajoute que des lignes techniques)
function wroteSince(file, at) {
  const size = fs.statSync(file).size, from = Math.max(0, size - TAIL), b = Buffer.alloc(size - from), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, b.length, from); } finally { fs.closeSync(fd); }
  return b.toString('utf8').split('\n').some(l => {
    if (!l.includes('"user"') && !l.includes('"assistant"')) return false;
    try { const o = JSON.parse(l); return (o.type === 'user' || o.type === 'assistant') && Date.parse(o.timestamp) > at; } catch { return false; }
  });
}

// deps : { call, busy, transcript, show, pullSafe, reposOf, nameOf, home, DIR }
function followAll(ctx, { call, busy, transcript, show, pullSafe, reposOf, nameOf, home, DIR }) {
  const { sessions } = ctx, told = new Set();
  const tell = (s, what) => ctx.broadcast({ t: 'serverMoved', id: s.id, name: s.name, what });
  const taken = s => busy.has(s.id) || s.serverCopy || s.homeOn || s.leaving || s.lock || s.hookOnly;
  // dossiers d'ici pour le code du retour : même nom, dans ceux que la conversation cite. Introuvable : ce code sera gardé à côté, jamais perdu
  async function places(s, w) {
    const found = w.repos.length ? await reposOf(transcript(s), s.cwd, home) : [];
    return w.repos.map(r => ({ ...r, dir: found.find(f => !!f.plain === r.plain && nameOf(f.dir) === r.name)?.dir || path.join(DIR, 'absent', r.name) }));
  }
  // écrite des deux côtés ? Le serveur compare : la copie d'ici est-elle le début de la sienne ? Les dates, de deux horloges, seulement si elle ne l'est pas
  async function split(s, w, file) {
    if (!wroteSince(file, w.at) && !await ctx.talkUnsent?.(s)) return false; // rien d'écrit ici depuis, et rien resté en arrière
    const { size } = fs.statSync(file); if (!size) return false;
    try { return (await call('GET', `/api/server/work/${w.id}/conversation?id=${encodeURIComponent(s.claudeSessionId)}&from=${size}&tail=${tailHash(file, size)}`))?.id !== s.claudeSessionId; } catch (e) {
      if (e.http === 409) return true;
      throw e;
    }
  }
  async function adopt(s, w) {
    if (taken(s) || busyWith(s)) return; // au repos seulement : nouvel essai au passage suivant
    const file = transcript(s);
    if (w.same && file && await split(s, w, file)) { // écrite des deux côtés : on ne choisit pas à la place de l'utilisateur
      const key = `${s.id}.${w.id}.${w.at}`; if (!told.has(key)) { told.add(key); tell(s, 'split'); }
      return;
    }
    busy.add(s.id);
    try {
      const repos = await places(s, w);
      if (s.pty) await ctx.pauseAndSave(s, { wait: false });
      if (s.pty || s.onServer || !sessions.has(s.id)) return;
      s.wantRun = false; s.paused = true; delete s.sleeping; delete s.sendKey;
      s.onServer = { id: w.id, at: w.at || Date.now(), same: w.same, adopted: true, repos };
      show(s); tell(s, 'away');
    } finally { busy.delete(s.id); }
    if (w.same) await pullSafe(s);
  }
  // ramenée ou abandonnée par un autre ordinateur : plus rien à suivre là-bas, la suite arrive par la synchro
  function release(s) {
    delete s.onServer; delete s.awayOn; show(s);
  }
  async function pass() {
    const list = [...sessions.values()].filter(s => s.syncId && !s.onServer?.born);
    if (!list.length) return;
    const { works, ended } = cleanWorks(await call('GET', '/api/server/works'));
    const one = async s => {
      const w = works.find(x => x.origin === s.syncId), o = s.onServer;
      if (o && !o.arrived && !busy.has(s.id) && (ended.has(o.id) || (w?.id === o.id && w.home))) release(s);
      else if (!o && w && !w.home) await adopt(s, w);
      else if (!o && s.awayOn && !taken(s) && (w?.home || !w)) { delete s.awayOn; show(s); } // déjà revenue
    };
    let failed = null; // une session à la fois ; un échec n'arrête pas les suivantes
    await list.reduce((before, s) => before.then(() => one(s)).catch(e => { failed = e; }), Promise.resolve());
    if (failed) throw failed;
  }
  return { pass };
}
module.exports = { followAll, cleanWorks, wroteSince };
