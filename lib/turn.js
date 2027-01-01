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
  // plus long que l'écart entre deux signes de vie (45 s), plus court que l'absence tolérée par le serveur (2 min 30, src/turns.js) : lui compte
  // depuis le dernier signe de vie reçu d'ici, nous depuis le dernier reçu de lui, jusqu'à 45 s plus tard
  const HOLD_MS = num('CSM_TURN_HOLD_MS', 75e3), CALM_MS = num('CSM_TURN_CALM_MS', 5000), IDLE_MS = num('CSM_TURN_IDLE_MS', 30e3), AGAIN_MS = 10e3, WANT_MS = 45e3;

  const others = () => Object.values(ctx.syncMachines?.() || {}).some(m => Date.now() - (Number(m.seen) || 0) < RECENT_MS);
  // sans la synchro des conversations, une autre machine repartirait d'une vieille copie : pas de tour
  const applies = s => !!s.syncId && ruled !== false && !!ctx.syncEnabled?.() && ctx.getSettings?.().syncTranscripts !== false && !ctx.isWiping?.() && others();
  const nameOf = dev => Object.values(ctx.syncMachines?.() || {}).find(m => m.dev === dev)?.name || 'une autre machine';
  // dernier signe de vie REÇU : au réveil d'un ordinateur, une connexion morte paraît encore ouverte
  const lastContact = () => Math.max(contactAt, ctx.syncHeard?.() || 0), cut = () => Date.now() - lastContact() > HOLD_MS;
  // ordinateur qui a dormi (ou programme figé) : les signes de vie arrivés avant paraissent récents au réveil. Chaque tour est alors à
  // confirmer avant le moindre envoi
  const doubt = new Set(); // syncId
  // tour confirmé après un doute : une autre machine a pu travailler puis le rendre entre-temps. Rien ne part avant d'avoir vu si la conversation du
  // serveur est plus récente (confirm)
  const unread = new Set(); // syncId
  const away = new Map(); // syncId → machine qui a le tour, dit par le serveur
  let beatAt = Date.now();
  const beat = () => {
    const before = doubt.size;
    if (Date.now() - beatAt > HOLD_MS || cut()) for (const u of mine) doubt.add(u); // le retour de la connexion ne suffit pas : seule la réponse à ask() lève le doute
    beatAt = Date.now();
    if (doubt.size > before) setTimeout(go, 50).unref?.();
    for (const s of sessions.values()) expire(s);
  };
  // Claude travaille ici, et le serveur ne répond plus depuis presque aussi longtemps que le délai après lequel il donne le tour à une autre :
  // interrompu avant, jamais deux en même temps. « continue » part au retour, si la main est restée ici
  const LEASE_MS = num('CSM_TURN_LEASE_MS', 85e3), LEASE_BUSY_MS = num('CSM_TURN_LEASE_BUSY_MS', 9.5 * 60e3), stopped = new Set();
  function expire(s) {
    if (ruled !== true || !s.pty || s.status !== 'working' || !mine.has(s.syncId) || stopped.has(s.id) || !applies(s)) return;
    if (Date.now() - lastContact() < (unsaid.has(s.id) ? LEASE_MS : LEASE_BUSY_MS)) return;
    stopped.add(s.id); ctx.pressEscape?.(s);
    ctx.appendNote?.(s, '[Kalyxo] Serveur de synchro injoignable : Claude est mis en attente, il reprendra tout seul.');
  }
  setInterval(beat, Math.min(5000, HOLD_MS / 4)).unref?.();
  // messages retenus : le serveur ne répond plus depuis un moment, une autre machine a peut-être la suite
  // away : le serveur vient de dire que le tour est ailleurs, et le Claude d'ici n'est pas encore arrêté (lost) : rien ne part dedans
  const held = s => { beat(); return ruled === true && applies(s) && (mine.has(s.syncId) ? doubt.has(s.syncId) || unread.has(s.syncId) || cut() : !!s.pty && away.has(s.syncId)); };
  ctx.turnHeld = s => {
    const h = held(s);
    if (h && doubt.size) setTimeout(go, 50).unref?.();
    return h;
  }; // réveil : confirmé tout de suite

  // le tour est à nous ; après un doute, la conversation du serveur reste à comparer (reread)
  function gained(s) {
    if (ruled === true && s.pty && (doubt.has(s.syncId) || !mine.has(s.syncId))) unread.add(s.syncId);
    mine.add(s.syncId); away.delete(s.syncId); doubt.delete(s.syncId);
  }
  // 'mine' | 'taken' | { on } (tourne ailleurs) | 'free' (ce serveur ne donne pas de tour) | 'wait' (injoignable, ou il refuse : dans le doute, on attend)
  async function ask(s, busy = s.status === 'working', want = false) {
    try {
      const r = await ctx.syncApi('POST', '/turn', { uid: s.syncId, busy, why: whyNot(s), ...(want ? { want } : {}) }, { timeout: 8000 });
      gained(s); ruled = true; contactAt = Date.now(); owed.delete(s.syncId);
      said.set(s.syncId, busy); tell(s);
      if (r.want) setTimeout(() => wantedBy(s, String(r.want)).catch(e => console.error('[tour]', e.message)), 0); // demandée pendant qu'on n'écoutait pas
      return r.from ? 'taken' : 'mine';
    } catch (e) {
      if (e.status === 409) {
        ruled = true; contactAt = Date.now(); mine.delete(s.syncId); doubt.delete(s.syncId); said.delete(s.syncId); away.set(s.syncId, e.dev);
        if (s.pty) setTimeout(go, 50).unref?.(); // arrêtée ici sans attendre le passage suivant
        return { on: nameOf(e.dev), retry: e.retry, why: e.why };
      }
      if (ruled !== true && [403, 404, 405].includes(e.status)) { ruled = false; return 'free'; }
      if (e.ended || e.blocked || e.status === 401 || e.status === 426) { ruled = false; return 'free'; } // plus de synchro du tout (code refusé, compte en lecture seule ou bloqué) : comme sans synchro
      return 'wait';
    }
  }
  const asks = s => s.status === 'attention' && ctx.asking(s) && !String(s.message || '').startsWith('arrêtée'); // arrêtée par une erreur : rien n'y attend de réponse
  // ce qui retient la main ici, dit à celle qui l'attend
  const whyNot = s => {
    if (asks(s)) return 'ask';
    if ((s.bgShells || 0) > 0) return 'bg';
    if (Date.now() < (stuck.get(s.id) || 0)) return 'send';
    return s.quotaWait ? 'quota' : '';
  };
  const WHY = { send: 'sa conversation ne part pas encore (réseau, ou espace plein)', ask: 'Claude y attend ta réponse', bg: 'une commande y tourne encore', quota: 'elle attend la fin de la limite de Claude' };
  // « au travail » ou non : dernier état reçu par le serveur (syncId → vrai ou faux), et sessions où il diffère de l'état d'ici. Chaque outil de
  // Claude redit « au travail » : rien de nouveau pour le serveur, qui sait déjà
  const said = new Map(), unsaid = new Set();
  function tell(s) { if ((s.status === 'working') === said.get(s.syncId)) unsaid.delete(s.id); else unsaid.add(s.id); }
  // rend le tour, ou le passe ; sans réponse : refait au passage suivant, sinon il resterait pris par une machine où rien ne tourne
  async function release(uids, to = '') {
    for (const u of uids) { mine.delete(u); said.delete(u); owed.set(u, to); }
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
    // ouverte sur une machine dont la version ne connaît pas les tours : elle ne le demande pas, donc personne ne l'a, et pourtant elle tourne
    const old = s.liveOn && Object.values(ctx.syncMachines?.() || {}).some(m => m.name === s.liveOn && !m.turns);
    const rule = applies(s) && ruled === true && !s.sharedOn && !old;
    if (rule && !s.pty) wanted.add(s.id);
    return rule;
  };
  const dropWish = s => { taking.delete(s.id); wanted.delete(s.id); if (s.askedHand) { delete s.askedHand; ctx.persist(); } };
  // Kalyxo relancé pendant l'attente : la demande est refaite, sinon son message resterait en file sans rien dire
  function askAgain() {
    for (const s of sessions.values()) if (s.askedHand && !taking.has(s.id)) {
      if (!s.pty && !s.paused && !s.onServer && !s.homeOn && ctx.turnTake(s)) ctx.restartSession(s).catch(e => console.error('[tour]', s.name, e.message)); else if (s.pty || s.paused) dropWish(s);
    }
  }
  async function reach(s, again, on) { // tourne ailleurs, et l'utilisateur la veut ici
    if (s.paused) { dropWish(s); return; }
    const first = !taking.has(s.id);
    taking.set(s.id, { again, at: Date.now() }); s.liveOn = on;
    if (!s.askedHand) { s.askedHand = true; ctx.persist(); }
    if (first || s.status !== 'starting') ctx.setStatus(s, 'starting', `prend la main, ${on} finit sa réponse…`);
    const r = await ask(s, false, true);
    if (r === 'mine' || r === 'taken') { await arrive(s, r === 'taken' ? on : ''); return; }
    if (r.on) ctx.setStatus(s, 'starting', WHY[r.why] ? `main demandée à ${r.on} : ${WHY[r.why]}` : `prend la main, ${r.on} finit sa réponse…`);
    // l'autre machine est absente : redemandé dès que son délai est passé
    const t = taking.get(s.id), wait = Math.min(Math.max(r.retry || AGAIN_MS, 500) + 300, AGAIN_MS);
    if (t) t.next = Date.now() + wait;
    setTimeout(go, wait + 50).unref?.();
  }
  const refused = async (s, again, on) => { if (wanted.has(s.id)) await reach(s, again, on); else elsewhere(s, on); };
  // le tour est à nous : lancée seulement une fois la dernière version de la conversation reçue, jamais sur une vieille copie
  async function arrive(s, from = '') {
    const t = taking.get(s.id);
    gained(s); // annoncé par le serveur avant sa réponse à ask() : le doute ne se lève pas tout seul pour autant
    if (!t) { // demande oubliée ici entre-temps : un message l'attend encore ? Sinon le tour est rendu par tidy()
      if (s.queue?.length && !s.pty && !s.paused && s.status !== 'starting') await ctx.restartSession(s).catch(e => console.error('[tour]', s.name, e.message));
      return;
    }
    if (t.busy) return;
    t.busy = true;
    if (from) ctx.appendNote?.(s, `[Kalyxo] ${from} ne répond plus : la suite continue ici. Ce qu'elle n'avait pas encore envoyé sera gardé en copie sur elle.`);
    let ready = await fresh(s);
    t.busy = false; t.at = Date.now();
    if (ready === 'illisible') { // abîmée sur le serveur, pour tout le monde : après trois essais, la copie d'ici
      t.bad = (t.bad || 0) + 1; ready = t.bad >= 3;
      if (ready) ctx.appendNote?.(s, '[Kalyxo] La dernière version de cette conversation est illisible sur le serveur : elle continue avec la copie de cet ordinateur.');
    }
    if (!sessions.has(s.id) || s.pty || s.paused) { dropWish(s); return; }
    if (!ready) { ctx.setStatus(s, 'starting', 'récupération de la conversation…'); return; } // nouvel essai au passage suivant
    dropWish(s); delete s.liveOn; unread.delete(s.syncId);
    t.again();
  }
  const fresh = s => (ctx.turnReady ? ctx.turnReady(s).catch(() => false) : Promise.resolve(true));
  const giving = new Map(); // id → machine qui attend la main
  const stuck = new Map();  // id → pas avant (sa conversation ne part pas)
  // d'abord ce qui est commencé ici : réponse, file, texte tapé ou envoyé à l'instant, commandes en arrière-plan
  const calm = s => s.status === 'idle' || (s.status === 'attention' && !asks(s));
  const settled = s => s.pty && calm(s) && !s.queue?.length && !ctx.isTyping?.(s) && (s.bgShells || 0) <= 0
    && Date.now() - Math.max(s.promptAt || 0, s.inputAt || 0) > CALM_MS;
  const isSent = async s => !ctx.turnSent || await ctx.turnSent(s);
  // cette conversation seulement ; la synchro complète si ça n'a pas suffi
  const sent = async s => {
    if (ctx.syncOne) { await ctx.syncOne(s).catch(() => { }); if (await isSent(s)) return true; }
    await ctx.syncNow?.().catch(() => { }); return isSent(s);
  };
  // arrêtée pour passer la main ; pas « en pause » : cet état est synchronisé, l'autre machine renoncerait
  async function halt(s) {
    s.wantRun = false; ctx.killSession(s);
    for (let i = 0; i < 50 && s.pty; i++) await new Promise(r => { setTimeout(r, 100); });
    return !s.pty;
  }
  const leaving = new Set(); // syncId en train d'être passé : une relance d'ici attend
  const later = s => { stuck.set(s.id, Date.now() + 60e3); };
  async function give(s) {
    const g = giving.get(s.id);
    if (!g) return;
    if (Date.now() - g.at > WANT_MS) { giving.delete(s.id); return; } // plus redemandée : l'autre machine a renoncé, ou s'est éteinte
    if (!settled(s) || leaving.has(s.syncId) || ctx.collabOf?.(s) || Date.now() < (stuck.get(s.id) || 0)) return;
    if (!await sent(s)) { later(s); return; } // rien d'arrêté : elle continue ici
    if (!settled(s) || giving.get(s.id) !== g) return;
    giving.delete(s.id); leaving.add(s.syncId);
    try {
      const text = (s.draftLen || 0) > 0 ? String(s.draft?.text || '').trim() : '';
      if (text) s.keptDraft = text.slice(0, 20000); // commencé il y a longtemps, jamais envoyé : remis dans l'invite à la prochaine ouverture ici
      if (!await halt(s)) return;
      if (!await sent(s)) { later(s); leaving.delete(s.syncId); ctx.restartSession(s).catch(() => { }); return; }
      elsewhere(s, nameOf(g.to));
      await release([s.syncId], g.to);
    } finally { leaving.delete(s.syncId); }
  }
  // texte commencé, rendu à l'invite quand plus rien n'attend : avant, le message qui a fait revenir la main serait collé derrière lui
  const BACK_MS = num('CSM_TURN_DRAFT_MS', 2000), restoring = new Set();
  function giveBack(s) {
    if (!s.pty || !s.keptDraft || !sessions.has(s.id)) { restoring.delete(s.id); return; }
    const free = s.status === 'idle' && !s.queue?.length && !s.initialPrompt && (s.draftLen || 0) <= 0 && Date.now() - (s.promptAt || 0) > 2 * BACK_MS && !held(s);
    if (!free) { setTimeout(giveBack, BACK_MS, s).unref?.(); return; }
    const text = s.keptDraft; delete s.keptDraft; restoring.delete(s.id); ctx.persist();
    ctx.ptyInput(s, `\x1b[200~${text}\x1b[201~`);
  }
  ctx.on?.('start', s => { if (s.keptDraft && !restoring.has(s.id)) { restoring.add(s.id); setTimeout(giveBack, BACK_MS, s).unref?.(); } });
  // demandée alors que rien ne tourne ici (redémarrage, veille, lancement abandonné) : le tour est rendu aussitôt
  const resting = s => !s.pty && s.status !== 'starting' && !taking.has(s.id) && !waiting.has(s.id);
  // tours de sessions au repos : la conversation part, puis ils sont rendus ; une relance d'ici pendant ce temps attend, puis redemande
  async function yieldIdle(list, to = '') {
    const free = list.filter(s => !leaving.has(s.syncId));
    for (const s of free) leaving.add(s.syncId);
    try {
      if (free.length > 1 || !ctx.syncOne) await ctx.syncNow?.().catch(() => { });
      else if (free.length) await sent(free[0]);
      const ok = [];
      for (const s of free) if (resting(s) && await isSent(s)) ok.push(s.syncId);
      if (ok.length) await release(ok, to);
    } finally { for (const s of free) leaving.delete(s.syncId); }
  }
  async function wantedBy(s, to) {
    if (resting(s)) { await yieldIdle([s], to); return; }
    const old = giving.get(s.id)?.why, why = whyNot(s);
    const g = giving.get(s.id); // même demande, redite toutes les dix secondes : gardée, sinon un envoi plus long ne finirait jamais (give)
    if (g && g.to !== to && Date.now() - g.at < num('CSM_TURN_FIRST_MS', 25e3)) return; // une autre l'a demandée avant, et la redemande : elle d'abord, sinon aucune ne l'aurait
    if (g?.to === to) Object.assign(g, { at: Date.now(), why }); else giving.set(s.id, { to, at: Date.now(), why });
    if (why !== (old || '')) ask(s).catch(() => { }); // la raison de l'attente, pour l'autre écran
    await give(s);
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
    if (t.dev) away.set(s.syncId, t.dev); else away.delete(s.syncId);
    if (t.dev && s.pty) { confirm(s).catch(e => console.error('[tour]', e.message)); return; } // elle tourne pourtant ici
    if (!t.dev && taking.has(s.id)) reach(s, taking.get(s.id).again, s.liveOn || '').catch(() => { });
    else if (t.dev && !s.pty && !taking.has(s.id) && s.liveOn !== nameOf(t.dev)) { s.liveOn = nameOf(t.dev); ctx.persist(); broadcast({ t: 'session', s: ctx.publicView(s) }); }
  };

  // lancement : vrai si on peut lancer tout de suite ; sinon again() est rappelé une fois le tour obtenu
  ctx.turnGate = (s, again) => {
    const t = taking.get(s.id);
    if (t && mine.has(s.syncId) && applies(s)) { t.again = again; return false; } // tour obtenu, conversation pas encore reçue : un second clic ne la lance pas sur la vieille copie
    if (!applies(s) || (mine.has(s.syncId) && !leaving.has(s.syncId) && !unread.has(s.syncId))) { wanted.delete(s.id); return true; }
    if (s.paused) { delete s.paused; ctx.persist(); } // relancée exprès : plus en pause. Redemandée pendant l'attente, la pause revient et l'emporte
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
    else if (unread.has(s.syncId)) await reread(s);
  }
  // une autre machine a continué puis rendu le tour pendant notre absence : ce Claude ne connaît pas la suite. Il s'arrête, la suite est reçue (ce qui
  // a été écrit ici sans partir est gardé en copie), puis la session repart dessus, avec ses messages en attente
  // arrêtée avant la comparaison : une suite écrite ailleurs passe devant celle d'ici, gardée en copie (lib/sync.js). Reprise ici, elle est d'abord reçue (turnGate)
  function behindMaybe(s) {
    if (unread.has(s.syncId) && !s.yielded) { s.yielded = true; ctx.persist(); }
  }
  async function reread(s) {
    const behind = ctx.turnBehind ? await ctx.turnBehind(s).catch(e => ([401, 403, 404, 426].includes(e?.status) ? false : null)) : false; // refusée pour de bon : comme sans synchro
    if (behind === null) return; // pas de réponse : rien ne part, nouvel essai au passage suivant
    if (!sessions.has(s.id)) { unread.delete(s.syncId); return; }
    if (!s.pty) return; // arrêtée entre-temps : comparée à sa reprise (turnGate)
    if (!behind) { unread.delete(s.syncId); return; }
    const draft = (s.draftLen || 0) > 0 ? String(s.draft?.text || '').trim() : '', text = enter.has(s.id) ? draft : '';
    if (draft && !text) s.keptDraft = draft.slice(0, 20000);
    enter.delete(s.id); stopped.delete(s.id); s.yielded = true;
    if (!await halt(s) || !sessions.has(s.id)) return;
    unread.delete(s.syncId); mine.delete(s.syncId); wanted.add(s.id);
    if (text) ctx.enqueue(s, text);
    await ctx.restartSession(s).catch(e => console.error('[tour]', s.name, e.message));
  }
  // perdu pendant la coupure : arrêtée ici sans rien envoyer par-dessus la suite de l'autre ; ce qui a été écrit ici est gardé en copie
  // (lib/sync.js). Un message attendait : il prend la main, comme s'il venait d'être écrit
  async function lost(s, on) {
    const draft = (s.draftLen || 0) > 0 ? String(s.draft?.text || '').trim() : '', text = enter.has(s.id) ? draft : '';
    if (draft && !text) s.keptDraft = draft.slice(0, 20000); // pas envoyé : remis dans l'invite à la prochaine ouverture ici
    enter.delete(s.id); stopped.delete(s.id); s.yielded = true;
    if (!await halt(s) || !sessions.has(s.id)) return;
    elsewhere(s, on);
    if (text) ctx.enqueue(s, text);
    if (s.queue?.length && ctx.turnTake(s)) await ctx.restartSession(s).catch(e => console.error('[tour]', s.name, e.message));
  }
  // demandes de main en cours : passées dès que possible, redemandées si le message s'est perdu ou si la machine a disparu entre-temps
  async function passHands() {
    for (const id of giving.keys()) {
      const s = sessions.get(id);
      if (s?.pty) await give(s);
      else if (s && resting(s)) { const { to } = giving.get(id); giving.delete(id); await wantedBy(s, to); } else if (!s) giving.delete(id);
    }
    for (const [id, t] of taking) {
      const s = sessions.get(id);
      if (!s) { taking.delete(id); wanted.delete(id); } else if (s.paused || s.pty) dropWish(s); else if (mine.has(s.syncId)) await arrive(s);
      else if (Date.now() >= (t.next || 0)) await reach(s, t.again, s.liveOn || '');
    }
  }
  // Entrées et messages retenus pendant la coupure
  function sendKept(run) {
    for (const id of [...enter]) { // copie : une Entrée encore retenue revient dans la liste
      const s = sessions.get(id);
      if (s?.pty && held(s)) continue; // pas encore confirmée : au passage suivant
      enter.delete(id);
      if (s?.pty && mine.has(s.syncId) && !ctx.asking(s) && (s.draftLen || 0) > 0) ctx.ptyInput(s, '\r');
    }
    for (const id of stopped) {
      const s = sessions.get(id);
      if (s?.pty && (doubt.has(s.syncId) || unread.has(s.syncId) || !mine.has(s.syncId))) continue;
      stopped.delete(id);
      if (s?.pty) s.queue = [{ id: 'reprise' + Date.now().toString(36), text: 'continue' }, ...(s.queue || [])].slice(0, 50);
    }
    for (const s of run) if (s.queue?.length && s.status === 'idle' && mine.has(s.syncId) && !unread.has(s.syncId)) ctx.resumeQueue?.(s);
  }
  // tours gardés pour rien : session retirée, arrêtée, ou lancement abandonné
  const restAt = new Map();
  async function tidy() {
    for (const [u, to] of owed) await release([u], to);
    const by = new Map([...sessions.values()].map(s => [s.syncId, s])), done = [], idle = [];
    for (const u of mine) {
      const s = by.get(u);
      if (s && !resting(s)) { restAt.delete(u); continue; }
      if (!restAt.has(u)) restAt.set(u, Date.now());
      if (Date.now() - restAt.get(u) <= IDLE_MS) continue;
      restAt.delete(u);
      if (s) idle.push(s); else done.push(u);
    }
    if (done.length) await release(done);
    if (idle.length) await yieldIdle(idle);
  }
  async function pass() {
    if (ctx.shuttingDown || ruled === false || !ctx.syncEnabled?.()) return;
    const run = [...sessions.values()].filter(s => s.pty && applies(s)), all = relinked || told;
    relinked = false;
    beat();
    for (const s of sessions.values()) if (!s.pty) behindMaybe(s); // arrêtée sans signal : relance qui n'a pas abouti
    for (const s of run) if (all || cut() || doubt.has(s.syncId) || unread.has(s.syncId) || unsaid.has(s.id) || !mine.has(s.syncId) || !ctx.syncLive?.()) await confirm(s);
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
    for (let i = 0; i < 300 && leaving.has(s.syncId); i++) await new Promise(r => { setTimeout(r, 100); });
    const r = await ask(s);
    if (waiting.get(s.id) !== again || s.pty || !sessions.has(s.id)) return true;
    if (r === 'wait') { ctx.setStatus(s, 'starting', 'en attente du serveur de synchro'); return false; }
    waiting.delete(s.id);
    if (r === 'free') { mine.add(s.syncId); again(); return true; }
    if (r.on) { await refused(s, again, r.on); return true; }
    taking.set(s.id, { again, at: Date.now() }); // tour obtenu : la conversation d'abord
    await arrive(s, r === 'taken' ? s.liveOn || '' : '');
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
    away.clear();
    for (const t of Array.isArray(r?.turns) ? r.turns : []) {
      if (typeof t?.uid !== 'string') continue;
      if (t.dev !== me) away.set(t.uid, String(t.dev)); else if (!owed.has(t.uid)) mine.add(t.uid);
    }
  }
  // la synchro n'envoie pas une conversation dont une autre machine a la suite, ou dont le tour est à confirmer (lib/sync.js)
  let learning = null;
  ctx.turnKnown = () => {
    if (ruled !== null || !others()) return null;
    if (!learning) learning = learn().finally(() => { learning = null; });
    return learning;
  };
  ctx.turnElsewhere = async s => {
    if (ruled !== true || !applies(s)) return false;
    if (doubt.has(s.syncId) && mine.has(s.syncId)) await ask(s); // dans le doute, demandé au serveur (à l'arrêt de l'application aussi)
    return away.has(s.syncId) || doubt.has(s.syncId) || (unread.has(s.syncId) && !!s.pty); // arrêtée : sa conversation peut partir
  };
  ctx.onSyncLive = () => { relinked = true; return learn().then(() => {
    if (ruled === true) askAgain();
    return go();
  }); }; // relié de nouveau (lib/sync.js)

  // au travail ou au repos : une machine qui disparaît en plein travail garde son tour plus longtemps
  const busy = new Map();
  ctx.turnStatus = s => {
    if (giving.has(s.id) && s.status === 'idle') setTimeout(() => give(s).catch(e => console.error('[tour]', e.message)), 1000).unref?.(); // la file d'ici passe d'abord
    if (ruled !== true || !(s.pty && applies(s))) return;
    clearTimeout(busy.get(s.id));
    const t = setTimeout(() => { busy.delete(s.id); if (s.pty) confirm(s).catch(() => { }); }, num('CSM_TURN_BUSY_MS', 3000)); tell(s); t.unref?.();
    busy.set(s.id, t);
  };
  // arrêt de l'application (server.js), après la dernière synchro : seulement les sessions dont la conversation est partie, les autres attendent
  // l'absence de cette machine
  ctx.turnRelease = async () => {
    if (ruled !== true) return;
    const by = new Map([...sessions.values()].map(s => [s.syncId, s])), ok = [];
    for (const u of mine) if (!by.has(u) || await isSent(by.get(u))) ok.push(u);
    await release(ok);
  };
  ctx.on?.('exit', s => {
    enter.delete(s.id);
    behindMaybe(s);
    if (ctx.shuttingDown || !mine.has(s.syncId)) return;
    const t = setTimeout(() => { if (resting(s) && mine.has(s.syncId)) yieldIdle([s]).catch(() => { }); }, num('CSM_TURN_BACK_MS', 5000));
    t.unref?.();
  });
  setInterval(go, num('CSM_TURN_PASS_MS', 15e3)).unref?.();
};
