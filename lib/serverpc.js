'use strict';
// Une session, deux endroits, côté ordinateur (voir lib/serverkeep.js). s.serverCopy = { id, repos: [{ name, dir, plain, base, head, tree }], conv, size, ok,
// held } : copie endormie sur le Kalyxo en ligne. Toutes les quelques secondes : la suite de la discussion y part, et s'il redemande la main, la session
// finit sa réponse, s'endort ici et repart là-bas. s.leaving, en mémoire : elle est en train de partir, Claude ne redémarre pas ici.
// ok = { files, words, company } : ce que l'utilisateur a déjà accepté d'envoyer, au fichier et au mot près ; tout nouveau doute arrête l'envoi et le lui dit.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { tailHash, part } = require('./serverfiles');
const { treeOf, CHUNK } = require('./serverkeep');
const { COMPANY } = require('./hub/online');
const T = require('./servertext');
const EVERY = Number(process.env.CSM_KEEP_MS) || 5000, SLOWEST = 15e3, REST = EVERY * 12, UNSURE = 120e3, MAX_SEEN = 256 * 1024; // SLOWEST : sous le délai où le serveur croit l'ordinateur éteint ; REST : 1 min après un départ raté, puis le double

// accord donné pour ces avertissements : type, dépôt, fichier et son contenu exact. depots : dossier du paquet
function sealsOf(warn, depots) {
  return warn.flatMap(w => (w.files?.length ? w.files : ['']).map(f => {
    let h = ''; try { h = f && w.repo ? crypto.createHash('sha256').update(fs.readFileSync(path.join(depots, w.repo, f))).digest('hex').slice(0, 24) : ''; } catch { /* pas un fichier */ }
    return [w.what, w.repo || '', f, h].join('|');
  }));
}
const plain = seals => seals.slice(0, 3).map(d => d.split('|').slice(0, 3).filter(Boolean).join(', ')).join(' ; '); // en clair, pour l'utilisateur
// message envoyé à l'instant (file, chat, ou Entrée dans le terminal), pas encore pris par Claude : l'état dit encore « au repos »
function justAsked(s) {
  const last = Math.max(s.promptAt || 0, s.enterAt || 0);
  return last > (s.statusSince || 0) && Date.now() - last < 5000;
}
// ce qui empêche de la rendre tout de suite ; '' : rien
function busyWith(s) {
  if (s.status === 'starting') return 'works'; // relance en cours : pas encore de terminal
  if (!s.pty) return '';
  if (s.status === 'working' || s.queue?.length) return 'works';
  if (justAsked(s)) return 'works';
  if (s.status === 'attention') return 'asks';
  if (s.draftLen > 0) return 'types';
  return s.bgShells > 0 ? 'bg' : '';
}

// texte d'un écran sans ses commandes, ses cadres ni aucune espace : un mot peut y être coupé par un déplacement du curseur ou un retour à la ligne
const tight = v => String(v).replace(/\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)/g, '').normalize('NFKD').replace(/[\p{M}\p{Cf}\p{Cc}\s\u2500-\u259f]/gu, '').toLowerCase(); // eslint-disable-line no-control-regex
// adresse d'un dépôt d'entreprise : sans limites de mot, le texte est collé (lib/hub/online.js COMPANY les demande)
const companyOn = screen => /(?:dev\.azure|visualstudio)\.com|\/_git\//.test(tight(screen));
const screenHas = (screen, list) => { const text = tight(screen); return list.some(w => tight(w) && text.includes(tight(w))); };

// fin de la dernière ligne entière
// de vrais messages après cette position ? Un nom de session ou une relance n'ajoute que des lignes techniques
const wrote = (file, from) => fs.readFileSync(file).subarray(from).toString('utf8').split('\n').some(l => /"type":\s*"(?:user|assistant)"/.test(l));
function lastLine(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    for (let end = size; end > 0;) {
      const n = Math.min(65536, end), b = Buffer.alloc(n);
      fs.readSync(fd, b, 0, n, end - n);
      const i = b.lastIndexOf(10);
      if (i >= 0) return end - n + i + 1;
      end -= n;
    }
    return 0;
  } finally { fs.closeSync(fd); }
}

function keepOnPc(ctx, { call, error, transcript, show, busy, copyOne, sendPack, words }) {
  const { sessions } = ctx, wait = new Map(), missed = new Map(), unsure = new Map(); // session → pas de nouvel essai avant ; départs ratés de suite ; sans réponse jusqu'à
  const kept = () => [...sessions.values()].filter(s => s.serverCopy);
  const locked = s => !!s.lock || !!ctx.conversationLocked?.(s.claudeSessionId);
  const never = () => [...new Set([...words(), ...(ctx.hubNever?.() || [])])];
  const said = text => never().filter(w => T.banned(text, [w]));
  const tell = (s, what) => ctx.broadcast({ t: 'serverMoved', id: s.id, name: s.name, what });
  // accord de l'envoi que l'utilisateur vient de confirmer (lib/serverlink.js)
  const agreed = (s, warn, depots, full) => { const file = full && transcript(s), text = file ? fs.readFileSync(file, 'utf8') : ''; return { files: sealsOf(warn.filter(w => w.repo), depots), words: said(text), company: COMPANY.test(text) }; };
  const okOf = o => ({ files: [], words: [], company: false, ...(Array.isArray(o.ok) ? {} : o.ok) });
  // après « Reprendre ici » : r, réponse du serveur ({ kept, trees }), ou rien s'il ne sait pas garder la session
  function begin(s, o, r) {
    if (!r?.kept) return;
    const file = transcript(s);
    // née là-bas : toute sa discussion en vient, rien de ce qu'elle cite déjà n'est un secret pour lui
    const ok = o.born ? agreed(s, [], '', true) : okOf(o);
    s.serverCopy = { id: o.id, ...(o.born ? { born: true } : {}), repos: o.repos.map(x => ({ ...x, tree: String(r.trees?.[x.name] || '') })), conv: s.claudeSessionId, size: file ? fs.statSync(file).size : 0, ok };
    tell(s, 'kept');
  }
  function hold(s, why) { if (s.serverCopy.held !== why) { s.serverCopy.held = why; show(s); tell(s, 'held'); } return false; }
  // suite de la discussion → le serveur ; rend true quand tout y est. Verrouillée, mot à garder ou dépôt d'entreprise nouveaux : rien ne part, et c'est dit.
  // again : { size, total }, tout renvoyé depuis le début (conversation réécrite ici) ; l'ancienne est gardée là-bas
  async function mirror(s, again = null) {
    const o = s.serverCopy, file = transcript(s); if (!o || !file) return !!o;
    if (locked(s)) throw error(423, 'session verrouillée : elle ne quitte pas cet ordinateur');
    if (!again && o.conv !== s.claudeSessionId) { o.conv = s.claudeSessionId; o.size = 0; }
    const at = again ? again.size : o.size, { data } = part(file, at, CHUNK);
    if (!data.length || (again && at >= again.total)) return true;
    const why = refusal(data.toString('utf8'), okOf(o)); if (why) return hold(s, why);
    if (!await push(o, file, at, data, again)) { // réécrite ici depuis : tout est renvoyé
      const total = lastLine(file, fs.statSync(file).size);
      return total ? mirror(s, { size: 0, total }) : true;
    }
    if (s.serverCopy !== o) return false;
    const end = at + data.length;
    if (again && end < again.total) return mirror(s, { size: end, total: again.total });
    o.size = end; ctx.persist();
    return mirror(s);
  }
  // ce qui arrête l'envoi de ce passage ; '' : rien
  function refusal(text, ok) {
    if (said(text).some(w => !ok.words.includes(w))) return 'mot interdit';
    return !ok.company && COMPANY.test(text) ? 'dépôt d’entreprise' : '';
  }
  // un morceau part ; false : la copie de là-bas n'a pas le même début
  async function push(o, file, at, data, again) {
    const q = new URLSearchParams({ conv: o.conv, from: at, tail: at ? tailHash(file, at) : '', ...(again ? { total: again.total } : {}) });
    try { await call('POST', `/api/server/work/${o.id}/mirror?${q}`, { type: 'application/octet-stream', body: data, timeout: 5 * 60e3 }); return true; } catch (e) {
      if (!/divergé/.test(e.message) || again) throw e;
      return false;
    }
  }
  // code qui a changé depuis la dernière fois, et ce qu'il faudrait confirmer
  // née là-bas : son code y est déjà ; au moindre doute, celui d'ici reste ici et c'est dit à Claude (left), sans bloquer le retour
  async function changes(o, pack) {
    const repos = [], doubts = [], left = [], depots = path.join(pack, 'depots'), ok = okOf(o);
    const one = async r => {
      const to = path.join(depots, r.name), c = await copyOne(r, to), tree = await treeOf(to);
      if (tree && tree === r.tree) { fs.rmSync(to, { recursive: true, force: true }); return; }
      const seen = sealsOf(c.warn.map(w => ({ ...w, repo: r.name })), depots).filter(x => !ok.files.includes(x));
      if (o.born && seen.length) { left.push(`le code (${plain(seen)})`); fs.rmSync(to, { recursive: true, force: true }); return; }
      doubts.push(...seen); repos.push({ ...r, ...(o.born ? {} : { base: c.base, head: c.head }), tree });
    };
    await o.repos.reduce((before, r) => before.then(() => one(r)), Promise.resolve()); // un dossier à la fois : gros projets
    return { repos, doubts, left };
  }
  async function stop(s) {
    if (s.pty) await ctx.pauseAndSave(s, { wait: false });
    if (s.pty) throw error(409, 'Claude ne s’est pas arrêté sur l’ordinateur');
  }
  const stateOf = async id => (await call('POST', '/api/server/homes', { body: JSON.stringify({ ids: [id], leaving: [id] }), timeout: 10e3 })).sessions?.[id]?.state || '';
  // la main part : la session s'endort ici, la fin de la discussion et le code changé partent, le serveur la démarre. Échec : elle repart ici, mais
  // seulement si le serveur dit ne pas l'avoir prise ; sans réponse, elle reste endormie des deux côtés plutôt que deux fois debout
  let going = false; // un départ à la fois
  async function leave(s) {
    const o = s.serverCopy, ran = !!s.pty; let sent = [];
    going = true;
    try {
      const there = ran ? '' : await ctx.openElsewhereNow?.(s).catch(() => '');
      if (there) throw error(409, `ouverte sur « ${there} »`);
      s.leaving = ran ? 'ran' : 'rest'; show(s);
      await stop(s);
      if (!await mirror(s)) throw error(409, `${o.held || 'la discussion'} : à confirmer sur l’ordinateur`);
      const file = transcript(s), proof = { id: s.claudeSessionId, size: o.size, tail: file && o.size ? tailHash(file, o.size) : '' };
      const got = await sendPack(s, `/api/server/work/${o.id}/leave`, async pack => {
        const { repos, doubts, left } = await changes(o, pack);
        if (doubts.length) throw error(409, `à confirmer sur l’ordinateur : ${plain(doubts)}`);
        fs.writeFileSync(path.join(pack, 'envoi.json'), JSON.stringify({ format: 1, proof, repos: repos.map(r => ({ name: r.name, head: r.head })), ...(left.length ? { left: left.join(' ; ') } : {}) }));
        sent = repos;
      }, () => { if (locked(s)) throw error(423, 'session verrouillée : elle ne quitte pas cet ordinateur'); });
      missed.delete(s.id); await away(s, o, got?.ignored ? [] : sent); tell(s, got?.ignored ? 'late' : 'away');
    } catch (e) {
      const n = (missed.get(s.id) || 0) + 1; missed.set(s.id, n); wait.set(s.id, Date.now() + REST * 2 ** Math.min(n - 1, 5)); // un serveur qui redemande sans cesse n'arrête pas la session sans cesse
      const state = await stateOf(o.id).catch(() => '');
      if (state === 'here') { await away(s, o, sent); return; }
      if (state !== 'home' && state !== 'gone') { unsure.set(s.id, Date.now() + UNSURE); throw error(502, 'le serveur ne répond plus : la session reste en pause ici, relance-la si elle n’a pas démarré là-bas'); }
      await call('POST', `/api/server/work/${o.id}/refuse`, { body: JSON.stringify({ why: e.message }) }).catch(() => { });
      if (s.leaving) await stay(s);
      throw e;
    } finally { going = false; }
  }
  // elle travaille là-bas désormais. split : écrite ici aussi entre-temps, les deux discussions ne se suivent plus
  async function away(s, o, sent = [], split = false) {
    const repos = o.repos.map(r => sent.find(x => x.name === r.name) || r);
    s.onServer = { id: o.id, at: Date.now(), same: true, ...(o.born ? { born: true } : {}), repos, ok: o.ok, ...(split ? { split: true } : {}) }; // d'abord : Claude ne peut plus démarrer ici
    delete s.serverCopy; delete s.leaving; delete s.sleeping; unsure.delete(s.id); s.wantRun = false; s.paused = true;
    if (s.pty) await ctx.pauseAndSave(s, { wait: false });
    show(s);
  }
  // relancée là-bas pendant que cet ordinateur était éteint
  async function taken(s) {
    const o = s.serverCopy, file = transcript(s), more = !!file && (o.conv !== s.claudeSessionId || wrote(file, o.size));
    await away(s, o, [], more); tell(s, more ? 'split' : 'away');
  }
  // plus de copie là-bas : retirée de sa liste, son code y est gardé à part. Verrouillée : ses copies de conversation y sont effacées. Elle y a repris
  // entre-temps (409) : c'est elle qui a la main
  async function drop(s) {
    try { await call('POST', `/api/server/work/${s.serverCopy.id}/done`, { body: JSON.stringify({ copy: true, purge: locked(s) }) }); } catch (e) {
      if (/repris sur le serveur/.test(e.message)) return taken(s);
      if (e.code !== 404) throw e;
    }
    delete s.serverCopy; show(s);
    return undefined;
  }
  // le départ n'a pas eu lieu : elle reprend ici si elle y travaillait
  async function stay(s) {
    const ran = s.leaving === 'ran'; delete s.leaving; unsure.delete(s.id);
    if (ran) { delete s.paused; await ctx.restartSession(s).catch(e => console.error('[serveur] session gardée', s.name, e.message)); } else show(s);
  }
  // écran envoyé au Kalyxo en ligne pendant que quelqu'un l'y regarde. Un mot à garder ici, une session verrouillée : rien ne part
  const showing = new Set();
  const hides = (screen, ok) => screenHas(screen, never().filter(w => !ok.words.includes(w))) || (!ok.company && companyOn(screen));
  const BODY = 900e3; // le serveur refuse une demande de plus d'un Mo ; un écran très coloré grossit beaucoup une fois écrit en JSON
  function fits(d) {
    for (let keep = d.d.length; ; keep = Math.floor(keep / 2)) {
      const body = JSON.stringify(keep < d.d.length ? { ...d, d: d.d.slice(-keep), reset: true } : d);
      if (Buffer.byteLength(body) < BODY || keep < 1000) return body;
    }
  }
  async function present(s) {
    if (showing.has(s.id) || !s.pty) return;
    showing.add(s.id); let at = {};
    try {
      for (;;) {
        const o = s.serverCopy, d = o && !o.held && !locked(s) && await ctx.screenOf(s, at);
        if (!d || s.serverCopy !== o || locked(s) || hides(`${s.buf.slice(-MAX_SEEN)} ${d.message}`, okOf(o))) return;
        const r = await call('POST', `/api/server/work/${o.id}/screen`, { body: fits(d), timeout: 15e3 });
        if (!r.watch) return;
        at = r.reset ? {} : { from: String(d.p), born: d.born, key: d.key };
      }
    } catch (e) { if (e.code !== 404) console.error('[serveur] écran', s.name, e.message); } finally { showing.delete(s.id); }
  }
  async function follow(s, r) {
    if (r?.watch && r.state === 'home') void present(s);
    if (busy.has(s.id) || !s.serverCopy || !r) return;
    if (r.state === 'landing') { unsure.set(s.id, Date.now() + UNSURE); return; } // le serveur range ce qu'il a reçu
    if (s.leaving && r.state === 'home') { await stay(s); return; } // départ sans réponse : il n'a rien pris
    if (Date.now() < (wait.get(s.id) || 0) && r.state === 'home') return;
    busy.add(s.id);
    try {
      if (r.state === 'gone') {
        delete s.serverCopy;
        if (s.leaving) await stay(s); else show(s);
        return;
      }
      if (r.state === 'here') { await taken(s); return; }
      if (locked(s)) { await drop(s); return; } // verrouillée depuis : elle ne reste pas ailleurs
      const why = busyWith(s);
      if (r.want && !going && (!why || (r.sure && why !== 'works'))) { await leave(s); return; }
      if (!s.serverCopy.held) await mirror(s);
      wait.delete(s.id);
    } catch (e) {
      if (Date.now() >= (wait.get(s.id) || 0)) wait.set(s.id, Date.now() + EVERY * 6);
      console.error('[serveur] session gardée', s.name, e.message);
    } finally { busy.delete(s.id); }
  }
  let next = 0, fails = 0, running = false;
  async function tick() {
    const list = kept(); if (running || !list.length || Date.now() < next) return;
    running = true;
    try {
      const b = Object.fromEntries(list.map(s => [s.serverCopy.id, busyWith(s)]).filter(x => x[1]));
      const r = await call('POST', '/api/server/homes', { body: JSON.stringify({ ids: list.map(s => s.serverCopy.id), busy: b, leaving: list.filter(s => s.leaving).map(s => s.serverCopy.id) }), timeout: 10e3 });
      fails = 0; next = 0;
      for (const s of list) void follow(s, r.sessions?.[s.serverCopy?.id]); // sans attendre : un gros départ ne fait pas croire l'ordinateur éteint
    } catch {
      fails++; next = Date.now() + Math.min(SLOWEST, EVERY * 2 ** Math.min(fails, 6));
      // serveur muet depuis deux minutes après un départ : l'utilisateur peut la relancer ici
      for (const s of list) if (s.leaving && !busy.has(s.id) && Date.now() > (unsure.get(s.id) || 0)) { delete s.leaving; show(s); }
    } finally { running = false; }
  }
  setInterval(() => void tick(), EVERY).unref();
  ctx.on('start', s => { if (s.serverCopy) { next = 0; void tick(); } }); // rouverte ici : l'a-t-on reprise là-bas entre-temps ?
  // fermée ici : libre là-bas ; verrouillée : sa copie part aussi
  ctx.on('removed', s => {
    if (!s.serverCopy) return;
    const lock = locked(s), url = `/api/server/work/${s.serverCopy.id}/`; call('POST', url + (lock ? 'done' : 'free'), { body: JSON.stringify(lock ? { copy: true, purge: true } : {}) }).catch(() => { });
  });
  // l'utilisateur permet la suite : les mots présents, ou les dépôts d'entreprise, dans cette discussion seulement
  function allow(s) {
    const o = s.serverCopy, file = transcript(s); if (!o || !file) return;
    const text = fs.readFileSync(file, 'utf8'), ok = okOf(o);
    o.ok = { ...ok, words: [...new Set([...ok.words, ...said(text)])], company: ok.company || COMPANY.test(text) }; delete o.held; wait.delete(s.id); missed.delete(s.id); show(s); next = 0; void tick();
  }
  return { begin, drop, allow, agreed };
}
module.exports = { keepOnPc, sealsOf, busyWith, screenHas, companyOn, justAsked, wrote };
