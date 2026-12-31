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
  const owed = new Map();     // syncId → machine à qui le rendre ('' : personne) ; le serveur n'a pas encore répondu
  // plus long que l'écart entre deux signes de vie (45 s), plus court que l'absence tolérée par le serveur (90 s, src/turns.js)
  const HOLD_MS = num('CSM_TURN_HOLD_MS', 75e3), CALM_MS = num('CSM_TURN_CALM_MS', 5000), IDLE_MS = num('CSM_TURN_IDLE_MS', 30e3), AGAIN_MS = 10e3;

  const others = () => Object.values(ctx.syncMachines?.() || {}).some(m => Date.now() - (Number(m.seen) || 0) < RECENT_MS);
  // sans la synchro des conversations, une autre machine repartirait d'une vieille copie : pas de tour
  const applies = s => !!s.syncId && ruled !== false && !!ctx.syncEnabled?.() && ctx.getSettings?.().syncTranscripts !== false && !ctx.isWiping?.() && others();
  const nameOf = dev => Object.values(ctx.syncMachines?.() || {}).find(m => m.dev === dev)?.name || 'une autre machine';
  // dernier signe de vie REÇU : au réveil d'un ordinateur, une connexion morte paraît encore ouverte
  const cut = () => Date.now() - Math.max(contactAt, ctx.syncHeard?.() || 0) > HOLD_MS;
  // ordinateur qui a dormi (ou programme figé) : les signes de vie arrivés avant paraissent récents au réveil. Chaque tour est alors à
  // confirmer avant le moindre envoi
  const doubt = new Set(); // syncId
  let beatAt = Date.now();
  const beat = () => {
    if (Date.now() - beatAt > HOLD_MS) for (const u of mine) doubt.add(u);
    beatAt = Date.now();
  };
  setInterval(beat, Math.min(5000, HOLD_MS / 4)).unref?.();
  // messages retenus : le serveur ne répond plus depuis un moment, une autre machine a peut-être la suite
  const held = s => { beat(); return ruled === true && mine.has(s.syncId) && applies(s) && (doubt.has(s.syncId) || cut()); };
  ctx.turnHeld = s => {
    const h = held(s);
    if (h && doubt.size) setTimeout(go, 50).unref?.();
    return h;
  }; // réveil : confirmé tout de suite

  // 'mine' | 'taken' | { on } (tourne ailleurs) | 'free' (ce serveur ne donne pas de tour) | 'wait' (injoignable, ou il refuse : dans le doute, on attend)
  async function ask(s, busy = s.status === 'working', want = false) {
    try {
      const r = await ctx.syncApi('POST', '/turn', { uid: s.syncId, busy, ...(want ? { want } : {}) }, { timeout: 8000 });
      ruled = true; contactAt = Date.now(); mine.add(s.syncId); doubt.delete(s.syncId); owed.delete(s.syncId); unsaid.delete(s.id);
      return r.from ? 'taken' : 'mine';
    } catch (e) {
      if (e.status === 409) { ruled = true; contactAt = Date.now(); mine.delete(s.syncId); doubt.delete(s.syncId); return { on: nameOf(e.dev), retry: e.retry }; }
      if (ruled !== true && [403, 404, 405].includes(e.status)) { ruled = false; return 'free'; }
      return 'wait';
    }
  }
  const unsaid = new Set(); // état « au travail » que le serveur n'a pas encore reçu
  // rend le tour, ou le passe ; sans réponse : refait au passage suivant, sinon il resterait pris par une machine où rien ne tourne
  async function release(uids, to = '') {
    for (const u of uids) { mine.delete(u); owed.set(u, to); }
    for (let k = 0; k < uids.length; k += 200) {
      const part = uids.slice(k, k + 200);
      try { await ctx.syncApi('DELETE', '/turn', { uids: part, to }, { timeout: 5000, tries: 1 }); for (const u of part) owed.delete(u); } catch { return; }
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
    // partagée là-bas avec un contact : ce partage et ses protections n'existent pas ici
    const rule = applies(s) && ruled === true && !s.sharedOn;
    if (rule && !s.pty) wanted.add(s.id);
    return rule;
  };
  const dropWish = s => { taking.delete(s.id); wanted.delete(s.id); };
  async function reach(s, again, on) { // tourne ailleurs, et l'utilisateur la veut ici
    if (s.paused) { dropWish(s); return; }
    const first = !taking.has(s.id);
    taking.set(s.id, { again, at: Date.now() }); s.liveOn = on;
    if (first || s.status !== 'starting') ctx.setStatus(s, 'starting', `prend la main, ${on} finit sa réponse…`);
    const r = await ask(s, false, true);
    if (r === 'mine' || r === 'taken') { await arrive(s); return; }
    // l'autre machine est absente : redemandé dès que son délai est passé
    const t = taking.get(s.id), wait = Math.min(Math.max(r.retry || AGAIN_MS, 500) + 300, AGAIN_MS);
    if (t) t.next = Date.now() + wait;
    setTimeout(go, wait + 50).unref?.();
  }
  const refused = async (s, again, on) => { if (wanted.has(s.id)) await reach(s, again, on); else elsewhere(s, on); };
  // le tour est à nous : lancée seulement une fois la dernière version de la conversation reçue, jamais sur une vieille copie
  async function arrive(s) {
    const t = taking.get(s.id);
    if (!t || t.busy) return;
    mine.add(s.syncId); t.busy = true;
    const ready = await fresh(s);
    t.busy = false; t.at = Date.now();
    if (!sessions.has(s.id) || s.pty || s.paused) { dropWish(s); return; }
    if (!ready) { ctx.setStatus(s, 'starting', 'récupération de la conversation…'); return; } // nouvel essai au passage suivant
    dropWish(s); delete s.liveOn;
    t.again();
  }
  const fresh = s => (ctx.turnReady ? ctx.turnReady(s).catch(() => false) : Promise.resolve(true));
  const giving = new Map(); // id → machine qui attend la main
  const stuck = new Map();  // id → pas avant (sa conversation ne part pas)
  // d'abord ce qui est commencé ici : réponse, file, texte tapé ou envoyé à l'instant, commandes en arrière-plan
  const settled = s => s.pty && s.status === 'idle' && !s.queue?.length && !ctx.isTyping?.(s) && (s.bgShells || 0) <= 0
    && Date.now() - Math.max(s.promptAt || 0, s.inputAt || 0) > CALM_MS;
  const sent = async s => { await ctx.syncNow?.().catch(() => { }); return !ctx.turnSent || ctx.turnSent(s); };
  async function give(s) {
    const to = giving.get(s.id);
    if (!to || !settled(s) || ctx.collabOf?.(s) || Date.now() < (stuck.get(s.id) || 0)) return;
    if (!await sent(s)) { stuck.set(s.id, Date.now() + 60e3); return; } // rien d'arrêté : elle continue ici
    if (!settled(s) || giving.get(s.id) !== to) return;
    giving.delete(s.id);
    await ctx.pauseAndSave(s); delete s.paused;
    if (s.pty) return;
    if (!await sent(s)) { stuck.set(s.id, Date.now() + 60e3); giving.set(s.id, to); ctx.restartSession(s).catch(() => { }); return; }
    elsewhere(s, nameOf(to));
    await release([s.syncId], to);
  }
  // demandée alors que rien ne tourne ici (redémarrage, veille, lancement abandonné) : le tour est rendu aussitôt
  const resting = s => !s.pty && s.status !== 'starting' && !taking.has(s.id) && !waiting.has(s.id);
  async function wantedBy(s, to) {
    if (resting(s)) {
      if (await sent(s)) await release([s.syncId], to);
      return;
    }
    giving.set(s.id, to); await give(s);
  }
  // « turn:{uid,dev,want} » reçu du serveur (lib/sync.js)
  ctx.onTurn = t => {
    const s = [...sessions.values()].find(x => x.syncId === t?.uid), me = ctx.syncInfo?.()?.dev;
    if (!s) return;
    if (t.want) {
      if (t.dev === me && t.want !== me) wantedBy(s, String(t.want)).catch(e => console.error('[tour]', e.message));
      return;
    }
    if (t.dev === me) { arrive(s).catch(e => console.error('[tour]', e.message)); return; }
    if (!t.dev && taking.has(s.id)) reach(s, taking.get(s.id).again, s.liveOn || '').catch(() => { });
    else if (t.dev && !s.pty && !taking.has(s.id) && s.liveOn !== nameOf(t.dev)) { s.liveOn = nameOf(t.dev); ctx.persist(); broadcast({ t: 'session', s: ctx.publicView(s) }); }
  };

  // lancement : vrai si on peut lancer tout de suite ; sinon again() est rappelé une fois le tour obtenu
  ctx.turnGate = (s, again) => {
    if (!applies(s) || mine.has(s.syncId)) { wanted.delete(s.id); return true; }
    ctx.setStatus(s, 'starting', 'une seule machine à la fois…');
    waiting.set(s.id, again);
    retryOne(s, again).catch(e => console.error('[tour]', s.name, e.message));
    return false;
  };
  // Entrée tapée dans le terminal pendant la coupure : retenue, le texte reste dans l'invite et part au retour, sauf s'il est retouché.
  // Collage de plusieurs lignes : ses retours à la ligne restent, sans rien envoyer
  ctx.turnKeys = (s, d) => {
    if (d !== '\r') enter.delete(s.id);
    if (!d.includes('\r') || !held(s) || ctx.asking(s) || d.startsWith('\x1b[200~')) return d;
    if (d === '\r') { enter.add(s.id); return ''; }
    return d.replaceAll('\r', '\n');
  };

  // tours de tout ce qui tourne ici, redemandés : au retour du serveur, et de temps en temps
  async function confirm(s) {
    const r = await ask(s);
    if (r.on && s.pty && sessions.has(s.id)) await lost(s, r.on);
  }
  // perdu pendant la coupure : arrêtée ici sans rien envoyer par-dessus la suite de l'autre ; ce qui a été écrit ici est gardé en copie
  // (lib/sync.js). Un message attendait : il prend la main, comme s'il venait d'être écrit
  async function lost(s, on) {
    const text = enter.has(s.id) ? String(s.draft?.text || '').trim() : '';
    enter.delete(s.id); s.yielded = true;
    s.wantRun = false; ctx.killSession(s);
    for (let i = 0; i < 50 && s.pty; i++) await new Promise(r => { setTimeout(r, 100); });
    if (s.pty || !sessions.has(s.id)) return;
    elsewhere(s, on);
    if (text) ctx.enqueue(s, text);
    if (s.queue?.length && ctx.turnTake(s)) await ctx.restartSession(s).catch(e => console.error('[tour]', s.name, e.message));
  }
  // demandes de main en cours : passées dès que possible, redemandées si le message s'est perdu ou si la machine a disparu entre-temps
  async function passHands() {
    for (const id of giving.keys()) {
      const s = sessions.get(id);
      if (s?.pty) await give(s);
      else if (s && resting(s)) { const to = giving.get(id); giving.delete(id); await wantedBy(s, to); } else if (!s) giving.delete(id);
    }
    for (const [id, t] of taking) {
      const s = sessions.get(id);
      if (!s || s.paused || s.pty) { taking.delete(id); wanted.delete(id); } else if (mine.has(s.syncId)) await arrive(s);
      else if (Date.now() >= (t.next || 0)) await reach(s, t.again, s.liveOn || '');
    }
  }
  // Entrées et messages retenus pendant la coupure
  function sendKept(run) {
    for (const id of enter) {
      const s = sessions.get(id); enter.delete(id);
      if (s?.pty && mine.has(s.syncId) && !ctx.asking(s) && (s.draftLen || 0) > 0) ctx.ptyInput(s, '\r');
    }
    for (const s of run) if (s.queue?.length && s.status === 'idle' && mine.has(s.syncId)) ctx.resumeQueue?.(s);
  }
  // tours gardés pour rien : session retirée, arrêtée, ou lancement abandonné
  const restAt = new Map();
  async function tidy() {
    for (const [u, to] of owed) await release([u], to);
    const by = new Map([...sessions.values()].map(s => [s.syncId, s])), done = [];
    for (const u of mine) {
      const s = by.get(u);
      if (s && !resting(s)) { restAt.delete(u); continue; }
      if (!restAt.has(u)) restAt.set(u, Date.now());
      if (Date.now() - restAt.get(u) > IDLE_MS && (!s || await sent(s))) { restAt.delete(u); done.push(u); }
    }
    if (done.length) await release(done);
  }
  async function pass() {
    if (ctx.shuttingDown || ruled === false || !ctx.syncEnabled?.()) return;
    const run = [...sessions.values()].filter(s => s.pty && applies(s)), all = relinked || told;
    relinked = false;
    beat();
    for (const s of run) if (all || cut() || doubt.has(s.syncId) || unsaid.has(s.id) || !mine.has(s.syncId) || !ctx.syncLive?.()) await confirm(s);
    const cutNow = run.some(held);
    if (cutNow !== told) { told = cutNow; broadcast({ t: 'turnHeld', on: told }); }
    await retry();
    if (cut()) return;
    await passHands();
    sendKept(run);
    await tidy();
  }
  // sessions à lancer qui attendaient le serveur ; faux : il ne répond toujours pas
  async function retryOne(s, again) {
    const r = await ask(s);
    if (waiting.get(s.id) !== again || s.pty || !sessions.has(s.id)) return true;
    if (r === 'wait') { ctx.setStatus(s, 'starting', 'en attente du serveur de synchro'); return false; }
    waiting.delete(s.id);
    if (r === 'free') { mine.add(s.syncId); again(); return true; }
    if (r.on) { await refused(s, again, r.on); return true; }
    taking.set(s.id, { again, at: Date.now() }); // tour obtenu : la conversation d'abord
    await arrive(s);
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
    let r; try { r = await ctx.syncApi('GET', '/turn', undefined, { timeout: 8000, tries: 1 }); } catch (e) {
      if (e.status === 404 || (e.status === 403 && ruled !== true)) ruled = false;
      return;
    }
    ruled = true; contactAt = Date.now();
    // tours restés à notre nom (arrêt brutal, réponse perdue) : à nous si elle tourne ici, sinon rendus par tidy()
    const me = ctx.syncInfo?.()?.dev;
    for (const t of Array.isArray(r?.turns) ? r.turns : []) if (t?.dev === me && typeof t.uid === 'string' && !owed.has(t.uid)) mine.add(t.uid);
  }
  ctx.onSyncLive = () => { relinked = true; return learn().then(go); }; // relié de nouveau (lib/sync.js)

  // au travail ou au repos : une machine qui disparaît en plein travail garde son tour plus longtemps
  const busy = new Map();
  ctx.turnStatus = s => {
    if (giving.has(s.id) && s.status === 'idle') setTimeout(() => give(s).catch(e => console.error('[tour]', e.message)), 1000).unref?.(); // la file d'ici passe d'abord
    if (!mine.has(s.syncId) || ruled !== true) return;
    clearTimeout(busy.get(s.id));
    const t = setTimeout(() => { busy.delete(s.id); if (s.pty && mine.has(s.syncId)) ask(s).catch(() => { }); }, num('CSM_TURN_BUSY_MS', 3000)); unsaid.add(s.id); t.unref?.();
    busy.set(s.id, t);
  };
  // arrêt de l'application (server.js), après la dernière synchro : seulement les sessions dont la conversation est partie, les autres attendent
  // l'absence de cette machine
  ctx.turnRelease = () => {
    const by = new Map([...sessions.values()].map(s => [s.syncId, s]));
    return ruled === true ? release([...mine].filter(u => !by.has(u) || !ctx.turnSent || ctx.turnSent(by.get(u)))) : null;
  };
  ctx.on?.('exit', s => {
    enter.delete(s.id);
    if (ctx.shuttingDown || !mine.has(s.syncId)) return;
    const t = setTimeout(async () => { if (resting(s) && await sent(s) && resting(s) && mine.has(s.syncId)) await release([s.syncId]); }, num('CSM_TURN_BACK_MS', 5000));
    t.unref?.();
  });
  setInterval(go, num('CSM_TURN_PASS_MS', 15e3)).unref?.();
};
