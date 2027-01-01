'use strict';
// File d'attente de prompts (#17) : « quand cette session a fini, envoyer ce prompt ».
// Envoi en « collage entre crochets » (bracketed paste) : le texte multiligne arrive d'un bloc dans Claude.
//
// Quota (réglages queueQuotaPause, queueQuotaThreshold, queueResumeAfterLimit) : près de la limite des 5 h
// (barre d'état : event « quota ») ou quand Claude affiche « limite atteinte · reset 15h », la file d'attente
// n'envoie plus rien (s.quotaWait = heure de reprise) ; à la réinitialisation (+1 min) elle repart, et les
// sessions coupées par la limite reçoivent « continue ».

const { stripAnsi } = require('./ansi');
const { renamed } = require('./skills');
const { type, send } = require('./typing');
// messages de Claude Code (en début de ligne, pas une phrase d'une réponse) : « 5-hour limit reached ∙ resets 3pm »,
// « Claude usage limit reached. Your limit will reset at 3pm », « You've hit your limit · resets 7pm (Europe/Paris) », et leurs variantes
// (« your session limit », « your weekly limit · resets Jan 5, 3pm »…)
const LIMITS = [/^(?:\d+-hour|weekly|session) limit reached/i, /^Claude (?:AI )?usage limit reached/i, /^You['’]ve (?:hit|reached) your (?:[\w-]+ ){0,3}limit/i];
const MODEL = /\b(?:opus|sonnet|haiku|fable)\b/i, LONGEST = 2 ** 31 - 1;
// première ligne qui annonce une limite, ou undefined
const limitLine = txt => txt.split(/[\n\r\u2028\u2029]/).find(l => { const said = l.replace(/^\s*(?:⎿\s*)?/, ''); return LIMITS.some(r => r.test(said)); });
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// « resets 3pm », « reset at 15:30 », « resets 7:45 PM (Europe/Paris) » → prochaine occurrence de cette heure,
// dans le fuseau indiqué entre parenthèses s'il y en a un (Claude Code l'écrit selon le compte), sinon l'heure locale
function parseReset(text, now = new Date()) {
  // « resets Jan 5, 3pm (Europe/Paris) », limite de la semaine : la même heure, ce jour-là
  const day = /resets?\s+(?:on\s+)?([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,|\s+at)?\s+(\d.*)/i.exec(text), month = day ? MONTHS.indexOf(day[1].toLowerCase()) : -1;
  if (month >= 0) {
    const at = parseReset('resets ' + day[3], now), t = new Date(now.getFullYear(), month, Number(day[2]), 12);
    if (t.getTime() < now.getTime() - 40 * 864e5) t.setFullYear(t.getFullYear() + 1);
    return at && at + Math.max(0, Math.round((t.getTime() - at) / 864e5)) * 864e5;
  }
  const m = /resets?\s*(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(?:(am|pm)\s*)?(?:\(([\w+\-/]+)\))?/i.exec(text);
  if (!m) return 0;
  let h = Number(m[1]) % 24; const min = Number(m[2] || 0), ap = (m[3] || '').toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return 0;
  const t = m[4] ? inZone(m[4], h, min, now) : 0;
  if (t) return t;
  const d = new Date(now); d.setHours(h, min, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}
// prochaine fois où il est h:min dans le fuseau tz (0 si fuseau inconnu)
function inZone(tz, h, min, now) {
  let f;
  try { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch { return 0; }
  const wall = t => { const o = Object.fromEntries(f.formatToParts(new Date(t)).map(p => [p.type, Number(p.value)])); return Date.UTC(o.year, o.month - 1, o.day, o.hour % 24, o.minute, o.second); };
  const base = new Date(wall(now.getTime())); // date du jour dans ce fuseau (champs UTC)
  for (let i = 0; i < 3; i++) {
    const target = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + i, h, min);
    // décalage du fuseau à cette heure-là (deux passes : changement d'heure)
    let t = target - (wall(target) - target);
    t = target - (wall(t) - t);
    if (t > now.getTime()) return t;
  }
  return 0;
}
// Texte collé dans claude : sans Échap ni caractères de contrôle (C0/C1, sauf \n et \t) ; un « \x1b[201~ » glissé
// dans le texte fermerait le collage entre crochets et la suite serait lue comme des touches
const pasteSafe = t => String(t ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

const CONTACT = 'Message de « '; // début d'un message de contact (server.js FROM_CONTACT, lib/salons.js)
// plus long message accepté : au-delà, c'est dit, jamais coupé en silence
const TEXT_MAX = 100000, TOO_LONG = 'message trop long (100 000 caractères au plus) : enregistre-le dans un fichier et joins-le';
module.exports = function (ctx) {
  const { route, on, json, readBody, sessions, publicView, persist, broadcast } = ctx;
  const settings = () => ctx.getSettings?.() || {};
  // dernier quota connu (barre d'état), et limite atteinte (texte de Claude) : jusqu'à quand attendre
  const quota = { pct: null, resetAt: 0, at: 0, blockedUntil: 0 };
  ctx.quota = quota;
  // Prévision : rythme moyen (points de %/h) sur la dernière heure de la fenêtre en cours ; limite atteinte avant
  // la réinitialisation ? (null : pas assez de mesures, ou rythme nul)
  function forecast() {
    const h = (quota.hist || []).filter(x => x.resetAt === quota.resetAt && Date.now() - x.t < 3600e3);
    if (h.length < 2 || quota.pct === null) return null;
    const a = h[0], b = h[h.length - 1], dt = (b.t - a.t) / 3600e3;
    if (dt < 0.05) return null;
    const perHour = (b.pct - a.pct) / dt;
    if (perHour <= 0) return { perHour: 0, limitAt: 0 };
    const limitAt = Date.now() + ((100 - quota.pct) / perHour) * 3600e3;
    return { perHour, limitAt: quota.resetAt && limitAt > quota.resetAt ? 0 : limitAt };
  }
  route('GET', /^\/api\/quota$/, async ({ res }) => json(res, 200, {
    five: quota.pct === null ? null : { pct: quota.pct, resetAt: quota.resetAt }, seven: quota.seven ? { pct: quota.seven.pct, resetAt: quota.seven.resetAt } : null, at: quota.at,
    forecast: forecast(), pause: { on: settings().queueQuotaPause !== false, threshold: Number(settings().queueQuotaThreshold) || 95 }, hist: (quota.hist || []).filter(x => x.resetAt === quota.resetAt).map(x => ({ t: x.t, pct: x.pct })),
    ...(ctx.quota7?.() || {}), // hist7 et forecast7 (lib/usage.js)
  }));
  const waitUntil = (now = Date.now()) => {
    if (settings().queueQuotaPause === false) return 0;
    if (quota.blockedUntil > now) return quota.blockedUntil;
    const th = Number(settings().queueQuotaThreshold) || 95;
    if (quota.pct !== null && quota.pct >= th && quota.resetAt > now && now - quota.at < 6 * 3600e3) return quota.resetAt;
    return 0;
  };
  let resumeTimer = null;
  function planResume(until) {
    clearTimeout(resumeTimer);
    const margin = Number(process.env.CSM_QUOTA_MARGIN) || 60e3; // reprise 1 min après la réinitialisation
    resumeTimer = setTimeout(resumeAll, Math.min(LONGEST, Math.max(200, until - Date.now() + margin))); // plus long, la minuterie partirait aussitôt : replanifiée en route
    resumeTimer.unref?.();
  }
  // limite d'un seul modèle (« your Opus limit ») : les sessions des autres modèles continuent
  const modelHeld = s => ((s.modelWait || 0) > Date.now() ? s.modelWait : 0);
  const planModel = until => { setTimeout(resumeAll, Math.min(LONGEST, Math.max(200, until - Date.now() + (Number(process.env.CSM_QUOTA_MARGIN) || 60e3)))).unref?.(); };
  const cutAt = new Map(); // session → heure de sa coupure par la limite ; absente après un redémarrage
  let draftTimer = null; // une seule minuterie pour toutes : chacune la sienne, elles doublaient à chaque passage
  function resumeAll() {
    const until = waitUntil();
    if (until) return planResume(until);
    let later = false, changed = false;
    for (const s of sessions.values()) {
      if (!s.quotaWait && !s.limitHit) continue;
      if (modelHeld(s)) continue;
      delete s.modelWait;
      // Kalyxo vient de redémarrer, elle n'est pas encore relancée : « continue » quand elle sera prête (on('start'))
      const cut = s.limitHit, soon = cut && (s.status === 'starting' || (!s.pty && s.wantRun && !s.paused && !s.sleeping));
      // texte commencé, même depuis des heures : « continue » partirait collé derrière, sans que l'utilisateur ait rien validé
      const typed = cut && s.pty && s.status === 'idle' && !s.queue?.length && (s.draftLen || 0) > 0;
      if (soon || typed) {
        later ||= !!typed;
        if (s.quotaWait) { delete s.quotaWait; changed = true; broadcast({ t: 'session', s: publicView(s) }); }
        continue;
      }
      delete s.quotaWait; delete s.limitHit; changed = true;
      broadcast({ t: 'session', s: publicView(s) });
      const sent = (s.promptAt || 0) > (cutAt.get(s.id) || 0) && Date.now() - s.promptAt < 5000; // un message est parti depuis la coupure : il suffit à reprendre
      if (!s.pty || s.status !== 'idle' || sent) continue;
      if (s.queue?.length) next(s);
      // coupé pendant un partage : la suite est peut-être la demande d'un contact, jamais reprise d'office une fois sortie du bac à sable
      else if (cut && (cut !== 'contact' || s.hookOnly) && settings().queueResumeAfterLimit !== false) sendPrompt(s, 'continue');
    }
    if (later) draftTimer ||= setTimeout(() => { draftTimer = null; resumeAll(); }, DRAFT_RETRY_MS);
    draftTimer?.unref?.();
    if (changed) persist();
  }
  // diffusion à l'interface au plus toutes les 20 s, mais la dernière valeur part toujours (envoi différé)
  let tellTimer = null;
  function tellLater() {
    if (tellTimer) return;
    const wait = Math.max(0, 20e3 - (Date.now() - (quota.sentAt || 0)));
    tellTimer = setTimeout(() => { tellTimer = null; quota.sentAt = Date.now(); broadcast({ t: 'quota' }); }, wait);
    tellTimer.unref?.();
  }
  // Fraîcheur d'un relevé : dernier échange de la session avec Claude (début ou fin de tour). Le quota de la barre
  // d'état est celui de la dernière réponse reçue par cette session.
  const apiAt = new Map();
  on('working', s => apiAt.set(s.id, Date.now()));
  on('idle', s => apiAt.set(s.id, Date.now()));
  on('quota', (s, d) => {
    const pct = Number(d.pct), r = Number(d.resetAt);
    if (!Number.isFinite(pct) || pct < 0 || pct > 1000) return;
    // Chaque session rapporte le quota de sa dernière réponse : une session restée inactive renvoie une valeur
    // ancienne, plus basse. Dans une même fenêtre (même réinitialisation), le quota ne fait que monter : on garde
    // le plus haut ; une réinitialisation plus tardive ouvre une nouvelle fenêtre. Sauf si ce relevé est plus
    // récent que celui gardé (session qui vient d'échanger avec Claude) : il gagne, même plus bas — le quota peut
    // être remis à zéro avant sa date de réinitialisation, qui reste alors la même.
    const fresh = apiAt.get(s.id) || 0;
    const reset = Number.isFinite(r) && r > 0 ? r : 0;
    const sameWin = (a, b) => a && b && Math.abs(a - b) < 5 * 60e3;
    // plus récent que le relevé gardé : pris ; plus ancien : écarté (même plus haut : une session inactive ne
    // réimpose pas un quota d'avant la remise à zéro) ; sans pouvoir les départager : la règle de la fenêtre
    const older = (f, src) => (f !== (src || 0) ? f < (src || 0) : null);
    const byWin = (p, r, cur) => r < cur.resetAt - 5 * 60e3 || (sameWin(r, cur.resetAt) && p < cur.pct);
    const stale = quota.pct !== null && (older(fresh, quota.src) ?? byWin(pct, reset, { pct: quota.pct, resetAt: quota.resetAt }));
    if (!stale) { quota.pct = pct; quota.resetAt = reset || quota.resetAt; quota.src = Math.max(quota.src || 0, fresh); }
    quota.at = Date.now();
    // quota sur 7 jours (barre latérale), même règle
    const p7 = Number(d.seven?.pct), r7 = Number(d.seven?.resetAt), q7 = quota.seven;
    if (Number.isFinite(p7) && p7 >= 0 && p7 <= 1000) {
      const rr7 = Number.isFinite(r7) && r7 > 0 ? r7 : 0;
      const old7 = q7 && (older(fresh, q7.src) ?? byWin(p7, rr7, q7));
      if (!old7) quota.seven = { pct: p7, resetAt: rr7 || q7?.resetAt || 0, src: Math.max(q7?.src || 0, fresh) };
    }
    if (stale) return void tellLater();
    // historique (6 h) pour la prévision du tableau d'usage
    const hist = quota.hist || (quota.hist = []);
    if (!hist.length || hist[hist.length - 1].pct !== pct || Date.now() - hist[hist.length - 1].t > 5 * 60e3) hist.push({ t: Date.now(), pct, resetAt: quota.resetAt });
    while (hist.length > 400 || (hist.length && Date.now() - hist[0].t > 6 * 3600e3)) hist.shift();
    tellLater();
    // nouvelle fenêtre de quota (réinitialisation plus tardive que la reprise prévue) : la limite est passée.
    // Une autre session qui affiche encore l'ancienne fenêtre ne lève pas la pause.
    if (quota.blockedUntil && quota.resetAt > quota.blockedUntil + 5 * 60e3) quota.blockedUntil = 0;
    const until = waitUntil();
    if (until) planResume(until); else if ([...sessions.values()].some(x => x.quotaWait)) resumeAll();
  });
  // texte de Claude : « limite atteinte … reset 15h » ; retenu si la session s'arrête juste après (pas une
  // simple mention dans une réponse), et ignoré si la barre d'état indique encore du quota
  const tail = new Map(), seen = new Map();
  on('data', (s, d) => {
    const txt = ((tail.get(s.id) || '') + stripAnsi(d)).slice(-600);
    tail.set(s.id, txt);
    // la ligne du message doit aussi annoncer la réinitialisation (« resets 3pm », « reset at 3pm »)
    const line = limitLine(txt);
    if (!line || !/\bresets?\b/i.test(line)) return;
    seen.set(s.id, { at: Date.now(), until: parseReset(line), model: MODEL.test(line) });
    tail.set(s.id, '');
    // la fin du tour (hook Stop) peut arriver avant cette ligne (machine chargée) : appliquée tout de suite
    if (s.status === 'idle' && Date.now() - (idleAt.get(s.id) || 0) < 5e3 && !s.quotaWait) pauseForLimit(s);
  });
  const idleAt = new Map();
  const DRAFT_HOLD_MS = 10 * 60e3, DRAFT_RETRY_MS = Number(process.env.CSM_DRAFT_RETRY_MS) || 3000;
  function pauseForLimit(s) {
    if (!limitHitNow(s)) return false;
    delete s.retryAt; // nouvel essai prévu après une erreur : la limite décide maintenant
    s.quotaWait = Math.max(modelHeld(s), waitUntil()) || quota.blockedUntil;
    persist(); broadcast({ t: 'session', s: publicView(s) }); if (modelHeld(s)) planModel(s.modelWait); else planResume(s.quotaWait);
    return true;
  }
  function limitHitNow(s) {
    const h = seen.get(s.id);
    if (!h || Date.now() - h.at > 15e3) return false;
    seen.delete(s.id);
    if (h.model) s.modelWait = h.until || Date.now() + 30 * 60e3;
    else { delete s.modelWait; quota.blockedUntil = Math.max(quota.blockedUntil, h.until || (quota.resetAt > Date.now() ? quota.resetAt : Date.now() + 30 * 60e3)); } // limite générale : c'est elle qui compte
    cutAt.set(s.id, Date.now());
    s.limitHit = s.hookOnly || ctx.collabOf?.(s) ? 'contact' : true; // tour coupé pendant un partage : voir resumeAll
    return true;
  }
  const clean = q => (Array.isArray(q) ? q : []).slice(0, 50)
    .map(x => ({ id: /^[\w-]{1,40}$/.test(x.id || '') ? x.id : Math.random().toString(36).slice(2, 10), text: String(x.text || '').slice(0, TEXT_MAX), ...(x.from === 'party' ? { from: 'party' } : {}) }))
    .filter(x => x.text.trim());

  // message pour une session arrêtée ici : ouverte sur une autre machine, la main passe ici (lib/turn.js) ; en veille, elle se réveille
  const rouse = s => {
    if (s.liveOn && !s.paused && ctx.turnTake?.(s)) ctx.restartSession(s).catch(e => console.error('[file]', s.name, e.message));
    else ctx.wakeSession?.(s);
  };
  function sendPrompt(s, text) {
    if (!s.pty || s.onServer) return false; // onServer : continue en ligne, ce claude ne fait que finir sa réponse (lib/serverlink.js)
    if (ctx.turnHeld?.(s)) { ctx.enqueue(s, text); return true; } // serveur de synchro coupé : gardé (lib/turn.js)
    s.promptAt = Date.now(); // envoi en cours : pas de mise en veille entre-temps (lib/sleep.js)
    send(s, pasteSafe(renamed(text)));
    return true;
  }
  ctx.sendPrompt = sendPrompt;
  ctx.pasteSafe = pasteSafe;

  route('PUT', /^\/api\/sessions\/(\w+)\/queue$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    let list = await readBody(req);
    // verrouillée : ses textes ne sont pas donnés à l'écran (publicView), ils reviennent vides ; ceux d'ici restent
    if (s.lock && Array.isArray(list)) list = list.map(x => (!x?.text && s.queue?.find(q => q.id === x?.id)) || x);
    if (Array.isArray(list) && list.some(x => String(x?.text || '').length > TEXT_MAX)) return json(res, 413, { error: TOO_LONG });
    // l'écran renvoie toute la file : ce qui est parti entre-temps n'y revient pas
    const q = clean(list).filter(x => !s.gone?.includes(x.id));
    s.queue = q.length ? q : undefined;
    persist(); broadcast({ t: 'session', s: publicView(s) });
    if (q.length && !s.pty) rouse(s); // en veille : réveillée, la file part à son démarrage
    // session déjà prête : on envoie tout de suite le premier
    if (q.length && s.pty && s.status === 'idle') next(s);
    json(res, 200, publicView(s));
  });
  // un message ajouté à la file, sans la réécrire : un ajout fait ailleurs entre-temps reste
  route('POST', /^\/api\/sessions\/(\w+)\/queue$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const text = String((await readBody(req))?.text || '');
    if (text.length > TEXT_MAX) return json(res, 413, { error: TOO_LONG });
    if (!text.trim()) return json(res, 400, { error: 'message vide' });
    if ((s.queue?.length || 0) >= 50) return json(res, 409, { error: 'file d’attente pleine (50 messages)' });
    s.queue = [...(s.queue || []), ...clean([{ text }])];
    persist(); broadcast({ t: 'session', s: publicView(s) });
    if (!s.pty) rouse(s);
    else if (s.status === 'idle') next(s);
    json(res, 200, publicView(s));
  });

  // Ajoute un message à la file (autre session, lib/peers.js) : session en veille réveillée, session prête servie tout
  // de suite, session au travail servie à la fin de son tour
  // opts.from : origine affichée dans la file (« party mode » : synthèse d'un débat, lib/party.js)
  // 30 000 : message d'un contact (20 000 au plus) et ses consignes de sécurité, écrites à la fin (lib/salons.js)
  ctx.enqueue = (s, text, opts = {}) => {
    s.queue = [...(s.queue || []), { id: Math.random().toString(36).slice(2, 10), text: String(text).slice(0, TEXT_MAX), ...(opts.from === 'party' ? { from: 'party' } : {}) }].slice(-50);
    persist(); broadcast({ t: 'session', s: publicView(s) });
    if (!s.pty) ctx.wakeSession?.(s);
    else if (s.status === 'idle') next(s);
  };

  // session débloquée par une autre (lib/unblock.js) : la file, retenue après un Échap, repart
  ctx.resumeQueue = s => { if (s.status === 'idle') next(s); };

  // Envoi direct d'un prompt (bibliothèque, envoi groupé, modèle de session)
  route('POST', /^\/api\/sessions\/(\w+)\/prompt$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const { text, submit } = await readBody(req);
    const t = String(text || ''); if (t.length > TEXT_MAX) return json(res, 413, { error: TOO_LONG });
    if ((s.pty ? s.pty.csmKilled || (submit !== false && ctx.turnHeld?.(s)) : s.sleeping) && t.trim()) { // en veille, ou en train de s'arrêter : mis en file (elle part au démarrage), réveil si elle est en veille
      s.queue = [...(s.queue || []), { id: Math.random().toString(36).slice(2, 10), text: t }].slice(-50);
      persist(); broadcast({ t: 'session', s: publicView(s) }); if (!s.pty) rouse(s);
      return json(res, 200, { ok: true, queued: true });
    }
    if (!s.pty) return json(res, 409, { error: 'session arrêtée' });
    if (s.onServer) return json(res, 409, { error: 'cette session continue en ligne : elle s’arrête ici dès que Claude a fini sa réponse' });
    // Claude attend une autorisation : ce texte y répondrait. Brouillon en cours : il partirait collé. Gardé en file, il part ensuite
    if (submit !== false && t.trim() && (ctx.asking?.(s) || typing(s))) { ctx.enqueue(s, t); return json(res, 200, { ok: true, queued: true }); }
    if (submit === false) type(s, `\x1b[200~${pasteSafe(renamed(t))}\x1b[201~`); else sendPrompt(s, t);
    json(res, 200, { ok: true });
  });

  const typing = s => s.draftLen > 0 && Date.now() - (s.inputAt || 0) < DRAFT_HOLD_MS; // texte tapé, pas encore envoyé
  ctx.isTyping = typing; // pour les autres envois automatiques (lib/quotastop.js)
  function next(s) {
    if (!s.queue?.length || !s.pty || s.onServer || s.pty.csmKilled) return; // csmKilled : ce claude s'arrête, il ne lira plus rien
    if (ctx.turnHeld?.(s)) return; // serveur de synchro coupé : repris à son retour (lib/turn.js)
    const until = Math.max(waitUntil(), settings().queueQuotaPause === false ? 0 : modelHeld(s));
    if (until) { // quota : en pause jusqu'à la réinitialisation
      if (s.quotaWait !== until) { s.quotaWait = until; persist(); broadcast({ t: 'session', s: publicView(s) }); }
      return waitUntil() ? planResume(waitUntil()) : undefined; // limite d'un modèle : sa reprise est déjà prévue (pauseForLimit)
    }
    if (s.quotaWait) delete s.quotaWait;
    // l'utilisateur tape dans le terminal sans avoir envoyé : le message attend, sinon il partait collé à son texte
    // inachevé. Repris dès que l'invite est vide (envoyée ou effacée), au plus tard après 10 min sans frappe.
    const contact = s.queue[0].text.startsWith(CONTACT); // message d'une autre personne : jamais collé à un brouillon, même vieux (B4)
    if (typing(s) || (contact && s.draftLen > 0)) {
      if (!s.draftTimer) s.draftTimer = setTimeout(() => { s.draftTimer = null; if (s.status === 'idle') next(s); }, DRAFT_RETRY_MS);
      return;
    }
    const [first, ...rest] = s.queue;
    s.gone = [...(s.gone || []), first.id].slice(-50);
    s.queue = rest.length ? rest : undefined;
    persist(); broadcast({ t: 'session', s: publicView(s) });
    s.promptAt = Date.now(); // envoi imminent : pas de mise en veille entre-temps (lib/sleep.js)
    if (contact) s.collabTurn = true; // message d'un contact : garde-fous dès maintenant (server.js)
    s.fromQueue = true; // temps de travail « sans toi » (tableau d'usage, lib/usage.js)
    const { pty } = s;
    setTimeout(() => { // laisse Claude afficher son invite
      // message d'un contact : tapé seulement si rien n'a changé (même claude, au repos, invite vide), jamais en réponse à une
      // demande d'autorisation apparue entre-temps ; sinon il reprend la tête de la file (M5)
      const same = s.pty === pty && !s.onServer && !pty.csmKilled, calm = same && s.status === 'idle' && (s.draftLen || 0) <= 0;
      // les autres : seulement si ce claude est toujours là et que l'utilisateur ne s'est pas mis à écrire entre-temps
      if (contact ? calm : same && s.status !== 'attention' && !typing(s)) { sendPrompt(s, first.text); return; }
      s.collabTurn = false; s.gone = s.gone.filter(x => x !== first.id); s.queue = [first, ...(s.queue || [])]; persist(); broadcast({ t: 'session', s: publicView(s) });
      if (s.pty && s.status === 'idle') next(s); // sinon à la fin du tour, ou au démarrage du nouveau claude
    }, 600);
  }
  // ---- tour coupé par une erreur de Claude (signal StopFailure) : sans lui, la session restait « au travail » et sa file bloquée.
  // Service en panne ou surchargé : « continue » cinq minutes après, puis dix, puis quinze ; ensuite, ou pour une autre erreur (compte à
  // reconnecter, demande refusée), l'utilisateur est prévenu. La file attend : ses messages ne partent pas l'un après l'autre dans le vide.
  const FAIL_RETRY = new Set(['server_error', 'overloaded', 'rate_limit', 'unknown']), FAIL_ACCOUNT = new Set(['authentication_failed', 'billing_error', 'oauth_org_not_allowed']);
  const FAIL_MS = Number(process.env.CSM_FAIL_RETRY_MS) || 5 * 60e3, FAIL_MAX = 3, fails = new Map();
  function retryFailed(s, pty) {
    if (s.pty !== pty || s.status !== 'idle' || !s.retryAt) return;
    if (modelHeld(s)) { delete s.retryAt; return; }
    if (waitUntil()) { delete s.retryAt; s.limitHit = true; persist(); return planResume(waitUntil()); } // limite atteinte entre-temps : à la réinitialisation
    if ((s.draftLen || 0) > 0) { s.retryAt = Date.now() + DRAFT_RETRY_MS; setTimeout(retryFailed, DRAFT_RETRY_MS, s, pty).unref?.(); return; }
    delete s.retryAt; sendPrompt(s, 'continue');
  }
  // genre d'erreur ; shared : demande d'un contact, jamais reprise d'office. → état et message de la session
  ctx.turnFailed = (s, kind, shared) => {
    idleAt.set(s.id, Date.now());
    if (kind === 'rate_limit' && !seen.has(s.id) && quota.pct >= 90 && quota.resetAt > Date.now()) seen.set(s.id, { at: Date.now(), until: quota.resetAt });
    if (pauseForLimit(s)) return { status: 'idle', message: 'terminé' };
    const n = (fails.get(s.id) || 0) + 1; fails.set(s.id, n);
    if (FAIL_ACCOUNT.has(kind)) return { status: 'attention', message: 'arrêtée : compte Claude à vérifier (connexion ou paiement)' };
    if (shared || s.hookOnly || ctx.collabOf?.(s) || !FAIL_RETRY.has(kind) || n > FAIL_MAX || settings().queueResumeAfterLimit === false) return { status: 'attention', message: 'arrêtée par une erreur de Claude : écris « continue » pour reprendre' };
    s.retryAt = Date.now() + FAIL_MS * n;
    setTimeout(retryFailed, FAIL_MS * n, s, s.pty).unref?.();
    return { status: 'idle', message: 'erreur du service de Claude : nouvel essai dans quelques minutes' };
  };
  // Claude a répondu en entier depuis la limite (usage supplémentaire, autre modèle, remise à zéro) : elle est passée, pour toutes les sessions
  const again = new Set(), LIFT_MS = Number(process.env.CSM_LIFT_MS) || 2000;
  function lifted(s) {
    delete s.limitHit; delete s.quotaWait; quota.blockedUntil = 0;
    persist(); broadcast({ t: 'session', s: publicView(s) });
    resumeAll();
    if (s.status === 'idle') next(s); // ses marques retirées, resumeAll ne la voit plus
  }
  on('working', s => { delete s.retryAt; if (s.limitHit) again.add(s.id); });
  on('idle', (s, d) => {
    if (d?.failed) return; // voir turnFailed
    fails.delete(s.id); delete s.retryAt;
    idleAt.set(s.id, Date.now());
    const back = again.delete(s.id);
    if (pauseForLimit(s)) return;
    delete s.modelWait; // tour fini en entier : autre modèle choisi, ou limite levée
    // le message de limite arrive parfois un peu après la fin du tour : attendu avant de conclure
    if (back) setTimeout(() => { if (sessions.has(s.id) && s.limitHit && !pauseForLimit(s)) lifted(s); }, LIFT_MS).unref?.();
    next(s);
  });
  ctx.parseReset = parseReset;
  ctx.quotaUntil = waitUntil; // limite atteinte : 0, ou l'heure de reprise (lib/courrier.js)
  // redémarrage pendant une pause : reprise replanifiée, ou pause périmée retirée (la file repart au repos)
  setTimeout(() => {
    for (const s of sessions.values()) if (modelHeld(s)) planModel(s.modelWait);
    const later = Math.max(0, ...[...sessions.values()].filter(s => !s.modelWait).map(s => s.quotaWait || 0));
    if (later > Date.now()) { quota.blockedUntil = later; planResume(later); }
    else if ([...sessions.values()].some(s => s.quotaWait)) resumeAll();
  }, 1000).unref?.();
  // compactage ou /clear (SessionStart du même claude, souvent en plein tour) : ni file ni premier prompt
  const restart = d => !(d && (d.source === 'compact' || d.source === 'clear'));
  // session revenue au repos (après une relance) avec une file en attente et sans pause : on la vide
  on('start', (s, d) => { if (restart(d)) s.readyAt = Date.now() + 1200; }); // un message envoyé avant attend (lib/typing.js)
  // quota presque épuisé : next() la met en pause et prévoit la reprise ; sans lui, le message restait en file pour toujours
  on('start', (s, d) => { if (restart(d) && s.queue?.length) setTimeout(() => { if (s.status === 'idle') next(s); }, 2500); });
  // coupée par la limite avant un redémarrage de Kalyxo, et la pause est passée : « continue » (la marque est gardée avec la session)
  on('start', (s, d) => { if (restart(d) && s.limitHit && !waitUntil()) setTimeout(resumeAll, 2600); });

  // Premier prompt d'un modèle de session : envoyé dès que la session est prête.
  on('start', (s, d) => { if (restart(d) && s.initialPrompt) { const t = s.initialPrompt; delete s.initialPrompt; setTimeout(() => sendPrompt(s, t), 1200); } });
  // endormie avec un message arrivé pendant son arrêt : réveillée pour lui
  on('exit', s => { if (s.sleeping && s.queue?.length) setTimeout(() => { if (!s.pty) ctx.wakeSession?.(s); }, 300); });
  // session supprimée : plus rien gardé pour elle
  on('removed', s => { apiAt.delete(s.id); tail.delete(s.id); seen.delete(s.id); idleAt.delete(s.id); again.delete(s.id); cutAt.delete(s.id); });
};
module.exports.parseReset = parseReset;
Object.assign(module.exports, { TEXT_MAX, TOO_LONG });
module.exports.pasteSafe = pasteSafe;
