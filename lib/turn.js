'use strict';
// Le tour d'une session (sync-worker/src/turns.js) : une seule machine y fait tourner Claude, jamais deux discussions.
// - lancer ou relancer une session demande d'abord le tour ; refusé, elle tourne ailleurs et reste arrêtée ici ;
// - serveur de synchro injoignable : la session à lancer attend, les messages de celles qui tournent aussi (une autre machine a pu prendre la
//   suite) ; à son retour tout repart seul, sans clic ;
// - écrire dans une session qui tourne ailleurs prend la main : l'autre machine finit la réponse en cours, envoie la conversation et passe le tour ;
// - tour perdu pendant la coupure : la session s'arrête ici, la suite est sur l'autre machine.
// Seul sur ce compte, serveur d'avant (404) ou machine sans clé (403) : rien ne change.
const RECENT_MS = 30 * 86400e3; // autre machine vue depuis moins longtemps : elle peut reprendre une session
const num = (name, def) => Number(process.env[name]) || def;

module.exports = function turn(ctx) {
  const { sessions, broadcast } = ctx;
  const mine = new Set();     // syncId dont on a le tour
  const waiting = new Map();  // id de session → relance, en attente du serveur
  const enter = new Set();    // Entrée retenue pendant la coupure : le texte est resté dans l'invite
  let ruled = null, contactAt = Date.now(), told = false, passing = null, relinked = false; // relinked : la connexion est revenue, les tours sont à confirmer
  const HOLD_MS = num('CSM_TURN_HOLD_MS', 30e3);

  const others = () => Object.values(ctx.syncMachines?.() || {}).some(m => Date.now() - (Number(m.seen) || 0) < RECENT_MS);
  const applies = s => !!s.syncId && ruled !== false && !!ctx.syncEnabled?.() && !ctx.isWiping?.() && others();
  const nameOf = dev => Object.values(ctx.syncMachines?.() || {}).find(m => m.dev === dev)?.name || 'une autre machine';
  const live = () => { if (ctx.syncLive?.()) contactAt = Date.now(); };
  const cut = () => { live(); return Date.now() - contactAt > HOLD_MS; };
  // messages retenus : le serveur ne répond plus depuis un moment, une autre machine a peut-être la suite
  const held = s => ruled === true && mine.has(s.syncId) && applies(s) && cut();
  ctx.turnHeld = held;

  // 'mine' | { on } (tourne ailleurs) | 'free' (pas d'arbitre ici) | 'wait' (serveur injoignable)
  async function ask(s, busy = s.status === 'working', want = false) {
    try {
      const r = await ctx.syncApi('POST', '/turn', { uid: s.syncId, busy, ...(want ? { want } : {}) }, { timeout: 8000 });
      ruled = true; contactAt = Date.now(); mine.add(s.syncId);
      return r.from ? 'taken' : 'mine';
    } catch (e) {
      if (e.status === 409) { ruled = true; contactAt = Date.now(); mine.delete(s.syncId); return { on: nameOf(e.dev) }; }
      if ([403, 404, 405].includes(e.status)) { ruled = false; return 'free'; }
      if ([400, 429].includes(e.status)) return 'free';
      return 'wait';
    }
  }
  function elsewhere(s, name) {
    s.wantRun = false; s.liveOn = name; ctx.persist();
    ctx.appendNote?.(s, `[Kalyxo] Cette session continue sur ${name}.`);
    ctx.setStatus(s, 'exited', `ouverte sur ${name}`);
  }
  // ---- prendre la main : l'utilisateur écrit ici, ou clique « Reprendre »
  const taking = new Map(); // id → { again, at } ; relancée quand l'autre machine passe le tour
  const wanted = new Set(); // demandes de l'utilisateur, pas une relance automatique
  ctx.turnTake = s => {
    const rule = applies(s) && ruled === true;
    if (rule && !s.pty) wanted.add(s.id);
    return rule;
  };
  async function reach(s, again, on) { // tourne ailleurs, et l'utilisateur la veut ici
    taking.set(s.id, { again, at: Date.now() }); s.liveOn = on;
    ctx.setStatus(s, 'starting', `prend la main, ${on} finit sa réponse…`);
    const r = await ask(s, false, true);
    if (r === 'mine' || r === 'taken') await arrive(s);
  }
  const refused = async (s, again, on) => { if (wanted.has(s.id)) await reach(s, again, on); else elsewhere(s, on); };
  async function arrive(s) {
    const t = taking.get(s.id);
    if (!t) return;
    taking.delete(s.id); wanted.delete(s.id); mine.add(s.syncId); delete s.liveOn;
    await ctx.prepareResume?.(s).catch(() => { }); // la suite écrite là-bas d'abord
    if (sessions.has(s.id) && !s.pty) t.again();
  }
  const giving = new Map(); // id → machine qui attend la main
  async function give(s) {
    const to = giving.get(s.id);
    if (!to || !s.pty || s.status !== 'idle' || s.queue?.length || ctx.isTyping?.(s)) return; // d'abord ce qui est commencé ici
    giving.delete(s.id);
    await ctx.pauseAndSave(s); // la conversation part avant le tour
    if (s.pty) return;
    delete s.paused; mine.delete(s.syncId);
    await ctx.syncApi('DELETE', '/turn', { uids: [s.syncId], to }, { timeout: 8000 }).catch(e => console.error('[tour] main passée', s.name, e.message));
    elsewhere(s, nameOf(to));
  }
  // « turn:{uid,dev,want} » reçu du serveur (lib/sync.js)
  ctx.onTurn = t => {
    const s = [...sessions.values()].find(x => x.syncId === t?.uid), me = ctx.syncInfo?.()?.dev;
    if (!s) return;
    if (t.want && t.dev === me && t.want !== me && s.pty) { giving.set(s.id, String(t.want)); give(s).catch(e => console.error('[tour]', e.message)); return; }
    if (t.dev === me) { arrive(s).catch(e => console.error('[tour]', e.message)); return; }
    if (!t.dev && taking.has(s.id)) reach(s, taking.get(s.id).again, s.liveOn || '').catch(() => { });
    else if (t.dev && !t.want && !s.pty && !taking.has(s.id) && s.liveOn !== nameOf(t.dev)) { s.liveOn = nameOf(t.dev); ctx.persist(); broadcast({ t: 'session', s: ctx.publicView(s) }); }
  };

  // lancement : vrai si on peut lancer tout de suite ; sinon again() est rappelé une fois le tour obtenu
  ctx.turnGate = (s, again) => {
    if (!applies(s) || mine.has(s.syncId)) return true;
    ctx.setStatus(s, 'starting', 'une seule machine à la fois…');
    ask(s).then(async r => {
      if (!sessions.has(s.id) || s.pty) return;
      if (r === 'wait') { waiting.set(s.id, again); ctx.setStatus(s, 'starting', 'en attente du serveur de synchro'); return; }
      waiting.delete(s.id);
      if (r.on) { await refused(s, again, r.on); return; }
      wanted.delete(s.id);
      if (r === 'free') mine.add(s.syncId); // pas d'arbitre : comme avant, sans redemander à chaque relance
      if (r === 'taken') await ctx.prepareResume?.(s).catch(() => { }); // la suite écrite là-bas d'abord
      if (sessions.has(s.id) && !s.pty) again();
    }).catch(e => console.error('[tour]', s.name, e.message));
    return false;
  };
  // Entrée tapée dans le terminal pendant la coupure : retenue, le texte reste dans l'invite et part au retour
  ctx.turnKeys = (s, d) => {
    if (!d.includes('\r') || !held(s) || ctx.asking(s)) return d;
    enter.add(s.id); return d.replaceAll('\r', '');
  };

  // tours de tout ce qui tourne ici, redemandés : au retour du serveur, et de temps en temps
  async function confirm(s) {
    const had = mine.has(s.syncId), r = await ask(s);
    if (!r.on || !s.pty || !sessions.has(s.id)) return;
    if (!had && ruled !== true) return;
    await ctx.pauseAndSave(s); // perdu pendant la coupure
    if (!s.pty) { delete s.paused; elsewhere(s, r.on); }
  }
  // demandes de main en cours : passées dès que possible, redemandées si le message s'est perdu ou si la machine a disparu entre-temps
  async function passHands() {
    for (const id of giving.keys()) {
      const s = sessions.get(id);
      if (s?.pty) await give(s); else giving.delete(id);
    }
    for (const [id, t] of taking) {
      const s = sessions.get(id);
      if (!s) taking.delete(id);
      else if (Date.now() - t.at > 20e3) await reach(s, t.again, s.liveOn || '');
    }
  }
  // Entrées et messages retenus pendant la coupure
  function sendKept(run) {
    for (const id of enter) {
      const s = sessions.get(id); enter.delete(id);
      if (s?.pty && mine.has(s.syncId) && !ctx.asking(s) && (s.draftLen || 0) > 0) ctx.typeKeys(s, '\r');
    }
    for (const s of run) if (s.queue?.length && s.status === 'idle' && mine.has(s.syncId)) ctx.resumeQueue?.(s);
  }
  async function pass() {
    live();
    if (ctx.shuttingDown || ruled === false || !ctx.syncEnabled?.()) return;
    const run = [...sessions.values()].filter(s => s.pty && applies(s)), all = relinked || told;
    relinked = false;
    for (const s of run) if (all || cut() || !mine.has(s.syncId) || !ctx.syncLive?.()) await confirm(s);
    const cutNow = run.some(held);
    if (cutNow !== told) { told = cutNow; broadcast({ t: 'turnHeld', on: told }); }
    await retry();
    if (cut()) return;
    await passHands();
    sendKept(run);
  }
  // sessions à lancer qui attendaient le serveur ; faux : il ne répond toujours pas
  async function retryOne(s, again) {
    const r = await ask(s);
    if (r === 'wait') return false;
    waiting.delete(s.id);
    if (r.on) { await refused(s, again, r.on); return true; }
    if (r === 'free') mine.add(s.syncId);
    await ctx.prepareResume?.(s).catch(() => { });
    if (sessions.has(s.id) && !s.pty) again();
    return true;
  }
  async function retry() {
    for (const [id, again] of waiting) {
      const s = sessions.get(id);
      if (!s || s.pty || s.paused) waiting.delete(id);
      else if (!await retryOne(s, again)) return;
    }
  }
  const go = () => { passing ||= pass().catch(e => console.error('[tour]', e.message)).finally(() => { passing = null; }); return passing; };
  ctx.turnPass = go;
  // ce serveur sait-il donner le tour ? Redemandé à chaque connexion : il a pu être mis à jour
  async function learn() {
    try { await ctx.syncApi('GET', '/turn', undefined, { timeout: 8000, tries: 1 }); ruled = true; } catch (e) { if ([403, 404].includes(e.status)) ruled = false; }
  }
  ctx.onSyncLive = () => { relinked = true; return learn().then(go); }; // relié de nouveau (lib/sync.js)

  // au travail ou au repos : une machine qui disparaît en plein travail garde son tour plus longtemps
  const busy = new Map();
  ctx.turnStatus = s => {
    if (giving.has(s.id) && s.status === 'idle') setTimeout(() => give(s).catch(e => console.error('[tour]', e.message)), 800).unref?.(); // la file d'ici passe d'abord
    if (!mine.has(s.syncId) || ruled !== true) return;
    clearTimeout(busy.get(s.id));
    const t = setTimeout(() => { busy.delete(s.id); if (s.pty && mine.has(s.syncId)) ask(s).catch(() => { }); }, num('CSM_TURN_BUSY_MS', 3000)); t.unref?.();
    busy.set(s.id, t);
  };
  // arrêtée ici : la conversation part d'abord, puis le tour est rendu
  async function giveBack(list) {
    const uids = list.filter(u => mine.has(u));
    if (!uids.length) return;
    for (const u of uids) mine.delete(u);
    if (ruled === true) await ctx.syncApi('DELETE', '/turn', { uids: uids.slice(0, 200) }, { timeout: 3000, tries: 1 }).catch(() => { });
  }
  ctx.turnRelease = () => giveBack([...mine]); // arrêt de l'application (server.js), après la dernière synchro
  ctx.on?.('exit', s => {
    waiting.delete(s.id); enter.delete(s.id);
    if (ctx.shuttingDown || !mine.has(s.syncId)) return;
    const t = setTimeout(async () => {
      if (s.pty || restarting(s)) return;
      await ctx.syncNow?.().catch(() => { });
      if (!s.pty && !restarting(s)) await giveBack([s.syncId]);
    }, num('CSM_TURN_BACK_MS', 5000));
    t.unref?.();
  });
  const restarting = s => s.status === 'starting';
  setInterval(go, num('CSM_TURN_PASS_MS', 15e3)).unref?.();
};
