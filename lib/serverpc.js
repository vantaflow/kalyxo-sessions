'use strict';
// Une session, deux endroits, côté ordinateur (voir lib/serverkeep.js). s.serverCopy = { id, repos: [{ name, dir, plain, base, head, tree }], conv, size, ok,
// held } : copie endormie sur le Kalyxo en ligne. Toutes les quelques secondes : la suite de la discussion y part, et s'il redemande la main, la session
// finit sa réponse, s'endort ici et repart là-bas. ok : ce que l'utilisateur a déjà accepté d'envoyer ; tout nouveau doute arrête l'envoi et le lui dit.
const fs = require('node:fs'), path = require('node:path');
const { tailHash, part } = require('./serverfiles');
const { treeOf, CHUNK } = require('./serverkeep');
const T = require('./servertext');
const EVERY = Number(process.env.CSM_KEEP_MS) || 5000, SLOWEST = 120e3;
const doubtOf = w => `${w.what}|${w.repo || ''}`;

function keepOnPc(ctx, { call, error, transcript, show, busy, copyOne, sendPack, words }) {
  const { sessions } = ctx;
  const kept = () => [...sessions.values()].filter(s => s.serverCopy);
  // après « Reprendre ici » : r, réponse du serveur ({ kept, trees }), ou rien s'il ne sait pas garder la session
  function begin(s, o, r) {
    if (!r?.kept) return;
    const file = transcript(s);
    s.serverCopy = { id: o.id, repos: o.repos.map(x => ({ ...x, tree: String(r.trees?.[x.name] || '') })), conv: s.claudeSessionId, size: file ? fs.statSync(file).size : 0, ok: o.ok || [] };
  }
  // suite de la discussion → le serveur ; rend true quand tout y est. Un mot interdit, nouveau : rien ne part, et c'est dit
  async function mirror(s, fresh = false) {
    const o = s.serverCopy, file = transcript(s); if (!file) return true;
    if (o.conv !== s.claudeSessionId) { o.conv = s.claudeSessionId; o.size = 0; }
    if (fresh) o.size = 0;
    const { data } = part(file, o.size, CHUNK); if (!data.length) return true;
    if (!o.ok.includes('mot interdit|') && T.banned(data.toString('utf8'), words())) { if (!o.held) { o.held = 'mot interdit'; show(s); } return false; }
    const q = new URLSearchParams({ conv: o.conv, from: o.size, tail: o.size ? tailHash(file, o.size) : '', ...(fresh ? { fresh: 1 } : {}) });
    try { await call('POST', `/api/server/work/${o.id}/mirror?${q}`, { type: 'application/octet-stream', body: data, timeout: 5 * 60e3 }); } catch (e) {
      if (/divergé/.test(e.message) && !fresh) return mirror(s, true); // renommée ou réécrite ici : renvoyée en entier, l'ancienne est gardée là-bas
      throw e;
    }
    if (s.serverCopy !== o) return false;
    o.size += data.length; ctx.persist();
    return mirror(s);
  }
  // code qui a changé depuis la dernière fois, et ce qu'il faudrait confirmer
  async function changes(o, pack) {
    const repos = [], doubts = [];
    const one = async r => {
      const to = path.join(pack, 'depots', r.name), c = await copyOne(r, to), tree = await treeOf(to);
      if (tree && tree === r.tree) { fs.rmSync(to, { recursive: true, force: true }); return; }
      doubts.push(...c.warn.map(w => ({ ...w, repo: r.name })).filter(w => !o.ok.includes(doubtOf(w)))); repos.push({ ...r, base: c.base, head: c.head, tree });
    };
    await o.repos.reduce((before, r) => before.then(() => one(r)), Promise.resolve()); // un dossier à la fois : gros projets
    return { repos, doubts };
  }
  // la main part : la session s'endort ici, la fin de la discussion et le code changé partent, le serveur la démarre. Au moindre échec, elle repart ici
  async function leave(s) {
    const o = s.serverCopy, ran = !!s.pty;
    try {
      if (ran) await ctx.pauseAndSave(s);
      if (!await mirror(s)) throw error(409, 'un mot interdit dans la discussion : à confirmer sur l’ordinateur');
      const file = transcript(s), proof = { id: s.claudeSessionId, size: o.size, tail: file && o.size ? tailHash(file, o.size) : '' };
      const sent = await sendPack(s, `/api/server/work/${o.id}/leave`, async pack => {
        const { repos, doubts } = await changes(o, pack);
        if (doubts.length) throw error(409, `à confirmer sur l’ordinateur : ${doubts.slice(0, 3).map(d => `${d.repo ? d.repo + ', ' : ''}${d.what}`).join(' ; ')}`);
        fs.writeFileSync(path.join(pack, 'envoi.json'), JSON.stringify({ format: 1, proof, repos: repos.map(r => ({ name: r.name, head: r.head })) }));
        return repos;
      });
      away(s, o, sent);
    } catch (e) {
      await call('POST', `/api/server/work/${o.id}/refuse`, { body: JSON.stringify({ why: e.message }) }).catch(() => { });
      if (ran && s.serverCopy === o) { delete s.paused; await ctx.restartSession(s); }
      throw e;
    }
  }
  // elle travaille là-bas désormais. split : écrite ici aussi entre-temps, les deux discussions ne se suivent plus
  function away(s, o, sent = [], split = false) {
    const repos = o.repos.map(r => sent.find(x => x.name === r.name) || r);
    s.onServer = { id: o.id, at: Date.now(), same: true, repos, ok: o.ok, ...(split ? { split: true } : {}) };
    delete s.serverCopy; s.wantRun = false; s.paused = true; delete s.sleeping; show(s);
  }
  // relancée là-bas pendant que cet ordinateur était éteint
  async function taken(s) {
    const o = s.serverCopy, file = transcript(s), more = !!file && (o.conv !== s.claudeSessionId || fs.statSync(file).size > o.size);
    if (s.pty) await ctx.pauseAndSave(s);
    away(s, o, [], more);
  }
  async function drop(s) { // plus de copie là-bas : retirée de sa liste, ses fichiers y sont gardés à part
    await call('POST', `/api/server/work/${s.serverCopy.id}/done`, { body: '{}' }).catch(e => { if (e.code !== 404) throw e; });
    delete s.serverCopy; show(s);
  }
  async function follow(s, r) {
    if (busy.has(s.id) || !s.serverCopy) return;
    busy.add(s.id);
    try {
      if (s.lock) return await drop(s); // verrouillée depuis : elle ne reste pas ailleurs
      if (r?.state === 'gone') { delete s.serverCopy; show(s); return; }
      if (r?.state === 'here') return await taken(s);
      const calm = !s.pty || !['working', 'starting'].includes(s.status);
      if (r?.want && calm) return await leave(s);
      if (!s.serverCopy.held) await mirror(s);
    } catch (e) { console.error('[serveur] session gardée', s.name, e.message); } finally { busy.delete(s.id); }
  }
  let next = 0, fails = 0, running = false;
  async function tick() {
    const list = kept(); if (running || !list.length || Date.now() < next) return;
    running = true;
    try {
      const working = list.filter(s => s.pty && ['working', 'starting'].includes(s.status)).map(s => s.serverCopy.id);
      const r = await call('POST', '/api/server/homes', { body: JSON.stringify({ ids: list.map(s => s.serverCopy.id), busy: working }) });
      fails = 0; next = 0;
      await Promise.all(list.map(s => follow(s, r.sessions?.[s.serverCopy?.id])));
    } catch { fails++; next = Date.now() + Math.min(SLOWEST, EVERY * 2 ** Math.min(fails, 6)); } finally { running = false; }
  }
  setInterval(() => void tick(), EVERY).unref();
  ctx.on('start', s => { if (s.serverCopy) { next = 0; void tick(); } }); // rouverte ici : l'a-t-on reprise là-bas entre-temps ?
  ctx.on('removed', s => { if (s.serverCopy) call('POST', `/api/server/work/${s.serverCopy.id}/free`, { body: '{}' }).catch(() => { }); }); // fermée ici : libre là-bas
  function allow(s) { if (s.serverCopy) { s.serverCopy.ok = [...new Set([...s.serverCopy.ok, 'mot interdit|'])]; delete s.serverCopy.held; show(s); next = 0; void tick(); } }
  return { begin, drop, allow, doubtOf };
}
module.exports = { keepOnPc };
