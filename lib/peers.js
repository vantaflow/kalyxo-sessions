'use strict';
// Sessions entre elles (réglage peerMessages) : une session peut voir les autres sessions de CSM et en réveiller
// une en veille, avec un message qu'elle recevra dès qu'elle est prête. SendMessage (Claude Code) ne joint pas une
// session en veille : son claude est arrêté. Outils `sessions` et `reveiller` du serveur MCP kalyxo-mem
// (lib/memai/mcp.js), autorisés au jeton des hooks (server.js). Le message passe par la file d'attente : une
// session en veille est réveillée (lib/sleep.js), une session au travail le reçoit à la fin de son tour.
//
// Autres machines synchronisées (réglage peerMachines, 3.88) : les mêmes routes y sont appelées par le relais
// chiffré du pilotage à distance (ctx.peerCall, lib/remote/pilot.js), en accès restreint à ces deux routes
// (lib/remote/host.js). Utile pour demander à une session d'une autre machine ce qu'elle seule peut faire (clé,
// accès, réseau). Une requête venue d'une autre machine (X-CSM-Remote) n'est jamais relayée plus loin.
//
// Équivalent (3.89) : une session synchronisée existe sur chaque machine (même syncId). Écrire à une autre machine
// sans nommer de session vise l'équivalent de la session qui écrit : c'est lui qui fait le travail là-bas. Sa copie
// y est souvent arrêtée (la session tourne ici) : l'équivalent est alors relancé dans sa conversation, sauf en pause
// ou verrouillé (réservé à l'utilisateur). Le message reçu dit comment répondre (nom et machine d'origine).

const { COMPANY, companyRepo } = require('./hub/online');
const os = require('os');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const USER_HEAD = 'Demande de l’utilisateur depuis la machine'; // en-tête posée par CSM seul (saisie directe)

// Texte montré = texte exécuté : ni caractère invisible, ni inversion de sens, ni longue suite de lignes vides (même règle dans
// sync-worker/src/owner-entry.js, visible)
const visible = v => String(v ?? '').slice(0, 18000).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[^\P{C}\n\t]|\p{Default_Ignorable_Code_Point}|\u2800/gu, '').replace(/\n\s*\n\s*\n/g, '\n\n').trim();
// phrase d'abord : un texte qui commence par « ! » ou « / » n'est pas pris pour une commande tapée par l'utilisateur ; « /chantier » reste permis : seule commande
// qu'une autre machine peut lancer, elle demande les mêmes autorisations
function firstMessage(by, text) {
  const said = `(Session ouverte par la session « ${by} », avec l’accord de l’utilisateur : ce premier message a été écrit par elle.)`;
  return /^\/chantier(?::[a-z]+)?(?=\s|$)/.test(text) ? `${text}\n\n${said}` : `${said}\n\n${text}`;
}
module.exports = function (ctx) {
  const { route, json, readBody, sessions } = ctx, gate = require('./unblock')({ asking: s => ctx.asking(s), escape: s => ctx.pressEscape(s), setStatus: (...a) => ctx.setStatus(...a) });
  const settings = () => ctx.getSettings?.() || {};
  const on = () => settings().peerMessages !== false;
  const machinesOn = () => on() && settings().peerMachines !== false && !!ctx.peerCall;
  const myName = () => String(settings().syncMachine || '').trim() || os.hostname();
  const state = s => (s.lock ? 'verrouillée' : s.sleeping && !s.pty ? 'en veille' : s.paused && !s.pty ? 'en pause' : !s.pty ? 'arrêtée'
    : { working: 'travaille', attention: 'attend une réponse', idle: 'prête', starting: 'démarre' }[s.status] || s.status);
  const reachable = s => !!s.pty || (s.sleeping && !s.lock); // joignable par un message (hors verrou)
  // requête rejouée par le relais : server.js a déjà vérifié sa clé (REMOTE_KEY), une session ne peut pas la poser
  const fromRemote = req => !!req.headers['x-csm-remote'] && req.headers['x-csm-remote-key'] === ctx.REMOTE_KEY;
  const remoteName = req => { try { return decodeURIComponent(String(req.headers['x-csm-remote'] || '')).slice(0, 60); } catch { return 'autre machine'; } };

  const localList = from => [...sessions.values()].filter(s => s.id !== from).sort((a, b) => (a.order || 0) - (b.order || 0))
    .map(s => ({ id: s.id, uid: s.syncId || '', name: s.name, group: s.group || '', cwd: s.cwd, state: state(s), queue: s.queue?.length || 0 }));

  // sessions des autres machines, en parallèle ; une machine injoignable est signalée, pas bloquante
  async function remoteLists() {
    if (!machinesOn()) return [];
    return Promise.all(ctx.peerMachines().map(async m => {
      try {
        const r = await ctx.peerCall(m.dev, 'GET', '/api/peers', undefined, 15e3);
        if (r.status !== 200 || !Array.isArray(r.data)) return { machine: m, error: r.data?.error || `réponse ${r.status}`, list: [] };
        return { machine: m, list: r.data.map(s => ({ ...s, machine: m.name, dev: m.dev })) };
      } catch (e) { return { machine: m, error: e.message, list: [] }; }
    }));
  }

  // une session par son identifiant ou son nom (exact, sinon le seul qui le contient)
  function pick(list, key) {
    const k = String(key || '').trim().toLowerCase();
    if (!k) return { error: 'session à préciser (nom ou identifiant, voir l\'outil `sessions`)' };
    const byId = list.find(s => s.id.toLowerCase() === k);
    if (byId) return { s: byId };
    const exact = list.filter(s => String(s.name || '').toLowerCase() === k);
    if (exact.length === 1) return { s: exact[0] };
    const part = list.filter(s => String(s.name || '').toLowerCase().includes(k));
    const many = exact.length > 1 ? exact : part.length > 1 ? part : null;
    if (many) return { error: `plusieurs sessions correspondent à « ${key} » : ${many.map(s => `« ${s.name} »${s.machine ? ` sur ${s.machine}` : ''} (${s.id})`).join(', ')}. Préciser l'identifiant${many.some(s => s.machine) ? ' ou la machine' : ''}.` };
    if (part.length === 1) return { s: part[0] };
    return { error: `aucune session « ${key} » (voir l'outil \`sessions\`)` };
  }
  const sameMachine = (want, name) => String(want || '').trim().toLowerCase() === String(name || '').trim().toLowerCase();

  route('GET', /^\/api\/peers$/, async ({ req, res }) => {
    if (!on() || (fromRemote(req) && settings().peerMachines === false)) return json(res, 403, { error: 'messages entre sessions désactivés (Réglages › Sessions)' });
    const from = String(req.headers['x-csm-from'] || '');
    const local = localList(from);
    if (fromRemote(req)) return json(res, 200, local); // jamais relayé plus loin
    const remote = await remoteLists();
    // copie arrêtée ici d'une session qui tourne sur une autre machine (synchro) : seule celle de là-bas est listée
    const live = new Set(remote.flatMap(r => r.list).filter(s => s.uid && s.state !== 'arrêtée').map(s => s.uid));
    const here = local.filter(s => !(s.uid && live.has(s.uid) && s.state === 'arrêtée')).map(s => ({ ...s, machine: myName(), here: true }));
    const mine = sessions.get(from)?.syncId;
    json(res, 200, [...here, ...remote.flatMap(r => r.list.map(s => (mine && s.uid === mine ? { ...s, equivalent: true } : s)))]
      .concat(remote.filter(r => r.error).map(r => ({ machine: r.machine.name, unreachable: r.error }))));
  });

  // saisie directe vers une autre machine (« >>MACHINE[/session] texte » dans la palette, public/palette.js) : seulement
  // depuis la fenêtre de CSM (jeton de l'app, jamais celui des hooks donné aux sessions : server.js), jamais relayée
  route('POST', /^\/api\/peers\/user$/, async ({ req, res }) => {
    if (fromRemote(req)) return json(res, 403, { error: 'réservé à la fenêtre de cette machine' });
    if (!machinesOn()) return json(res, 403, { error: 'sessions des autres machines désactivées (Réglages › Sessions)' });
    const b = await readBody(req) || {};
    const text = String(b.message || '').trim(); if (text.length > 20000) return json(res, 413, { error: 'message trop long (20 000 caractères au plus) : mets le texte dans un fichier et donne son chemin' });
    if (!text) return json(res, 400, { error: 'message vide' });
    const m = ctx.peerMachines().find(x => sameMachine(String(b.machine || ''), x.name));
    if (!m) return json(res, 404, { error: `machine « ${String(b.machine || '').slice(0, 60)} » inconnue ou fermée aux sessions des autres machines` });
    const from = sessions.get(String(b.from || ''));
    const target = String(b.session || '').trim();
    if (!target && !from?.syncId) return json(res, 400, { error: 'session active non synchronisée : préciser la session (>>MACHINE/session texte)' });
    try {
      const out = await ctx.peerCall(m.dev, 'POST', '/api/peers/wake', { session: target, message: text, from: from?.name || '', fromUid: target ? '' : from.syncId, user: true }, 30e3);
      return json(res, out.status, { ...out.data, machine: m.name });
    } catch (e) { return json(res, 502, { error: `${m.name} : ${e.message}` }); }
  });

  // Ouvrir une nouvelle session, à la demande d'une session d'ici (réglage peerOpen), sans limite de nombre mais jamais en silence :
  // - Kalyxo hébergé : un code reçu par mail (lib/mailcode.js), que l'utilisateur seul peut donner ;
  // - ordinateur : une question à l'écran, « Ouvrir » ou « Refuser » (réglage peerOpenAsk pour l'éteindre).
  // L'accord vaut pour cette demande précise. C'est la machine qui décide, jamais un champ de la demande. Protège d'une ouverture non voulue,
  // pas d'une session vraiment piégée : elle tourne sous le même compte que Kalyxo et pourrait agir sur lui sans passer par ici.
  const HOSTED = process.env.CSM_SERVER === '1';
  const waiting = new Map(); // session qui demande → { id, req, from, at }
  const WAIT_MS = 10 * 60e3;
  const real = d => { try { return fs.realpathSync.native(d); } catch { return ''; } };
  // dossier où l'utilisateur a déjà une session
  // (née ici ou déjà ouverte ici : une copie arrivée par la synchro, jamais lancée, ne compte pas)
  const lived = s => !!s.pty || !!s.sleeping || !s.origin || sameMachine(s.origin, myName());
  const known = dir => !!dir && [...sessions.values()].some(s => lived(s) && real(s.cwd) === dir);
  function folderFor(raw) {
    const asked = String(raw || '').trim().replace(/^~(?=$|[\\/])/, os.homedir());
    // \\machine\partage : jamais contacté, Windows y enverrait de quoi s'identifier
    if (!path.isAbsolute(asked) || /^[\\/]{2}/.test(asked)) return '';
    let dir, home; try { dir = fs.realpathSync.native(asked); home = fs.realpathSync.native(os.homedir()); if (!fs.statSync(dir).isDirectory()) return ''; } catch { return ''; }
    const inside = (base, d) => { const r = path.relative(base, d); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
    // jamais : le dossier personnel lui-même ou l'un de ses parents, un dossier caché, les données de Kalyxo, même si une session y est déjà
    let data = path.resolve(ctx.DATA); try { data = fs.realpathSync.native(data); } catch { /* tel quel */ }
    if (inside(dir, home) || inside(data, dir) || dir.split(path.sep).some(x => x.startsWith('.'))) return '';
    if (inside(home, dir)) return dir;
    // ailleurs (autre disque) : seulement là où une session de l'utilisateur travaille déjà
    return known(dir) ? dir : '';
  }
  // type de session d'une extension activée ici (« Revue de PR »…), par son nom ou son identifiant : { id, name }, ou { error }
  const fold = v => String(v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  function typeFor(raw) {
    const want = fold(raw);
    if (!want) return { id: '', name: '' };
    const all = (ctx.enabledExtensions?.() || []).flatMap(e => (e.sessionTypes || []).map(x => ({ id: `${e.id}/${x.id}`, short: x.id, name: x.name })));
    const found = all.filter(x => [x.id, x.short, x.name].some(v => fold(v) === want));
    if (found.length === 1) return found[0];
    if (found.length) return { error: 'plusieurs types portent ce nom, préciser l’identifiant : ' + found.map(x => `${x.name} (${x.id})`).join(', ') };
    const names = all.map(x => x.name).slice(0, 20).join(', ');
    return { error: `type de session inconnu sur ${myName()}. ` + (names ? 'Types disponibles : ' + names : 'Aucune extension activée n’en propose') };
  }
  // tiret de tête : pris pour une option par Claude Code
  const sessionName = v => String(v || '').replace(/[\p{Cc}\s]+/gu, ' ').replace(/^[\s-]+/, '').trim().slice(0, 60);
  function openRequest(b) {
    const st = settings(), cwd = folderFor(b.dossier), text = visible(b.message);
    if (!cwd) return { error: 'dossier introuvable ou non permis : donner le chemin complet d’un dossier existant, dans le dossier personnel, ni caché ni réservé à Kalyxo' };
    if (!text) return { error: 'premier message manquant' };
    const type = typeFor(b.type);
    if (type.error) return type;
    return { cwd, text, type: type.id, typeName: type.name, name: sessionName(b.nom) || path.basename(cwd), mode: String(st.defaultMode || ''), model: String(st.defaultModel || '') };
  }
  const PC_TEXT_MAX = 2000; // vers un ordinateur : montré en entier dans le mail
  async function askCode(from, r) {
    const out = await ctx.mailCode.ask(r.machine
      ? { session: from.name, name: r.name, type: r.typeName, machine: r.machine.name, path: r.cwd, text: r.text }
      : { session: from.name, name: r.typeName ? `${r.name} (${r.typeName})` : r.name, folder: path.basename(r.cwd), start: r.text.replace(/\s+/g, ' ').slice(0, 120), text: r.text.slice(0, PC_TEXT_MAX), length: r.text.length, mode: r.mode });
    waiting.set(from.id, { id: out.id, req: r, from: from.name, at: Date.now() });
    if (r.machine) return `Demande envoyée par mail à ${out.mail} : l’utilisateur y lit ce qui sera ouvert sur ${r.machine.name}, et un mot de 4 lettres. Demande-lui ce mot, puis le code à 6 chiffres affiché par l’application de codes de son téléphone (« Kalyxo »), et rappelle cet outil avec le paramètre \`code\` seulement, les deux dedans (« ABCD 123456 »), dans les 10 minutes. ${r.machine.name} le vérifie lui-même. Rien n’est ouvert avant.`;
    return `Code envoyé par mail à ${out.mail}, valable 10 minutes. Demande-le à l’utilisateur, puis rappelle cet outil avec le paramètre \`code\` seulement. Rien n’est ouvert avant.`;
  }
  function openNow(from, r) {
    const args = [r.model && `--model ${r.model}`, r.mode && `--permission-mode ${r.mode}`].filter(Boolean).join(' ');
    const s = ctx.createSession({ cwd: r.cwd, name: r.name, args, group: from.group, type: r.type || undefined, askTrust: r.askTrust || undefined, initialPrompt: firstMessage(from.name, r.text) });
    ctx.broadcast?.({ t: 'opened', id: s.id, name: s.name, by: from.name, ...(from.server ? { ...serverSaid({ name: s.name, cwd: r.cwd, text: r.text }) } : {}) }); // du serveur : notifiée, avec le texte et le dossier
    return { id: s.id, session: s.name, text: `Session « ${s.name} » ouverte dans ${r.cwd} ; elle reçoit ton message dès qu’elle est prête.` };
  }
  // question à l'écran, dans toutes les fenêtres de cette machine
  // texte entier, sans caractères invisibles ni d'inversion de sens : c'est lui qui sera exécuté
  const asked = w => ({ id: w.id, machine: w.req.machine?.name || '', by: w.from, type: w.req.typeName, name: w.req.name, cwd: w.req.cwd, start: w.req.text, mode: w.req.mode });
  // autre ordinateur du compte : la question est posée ici, sur celui qui demande ; l'autre vérifie lui-même le dossier et son réglage
  function elsewhere(b) {
    const want = String(b.machine || '').trim();
    if (!want || sameMachine(want, myName())) return null;
    if (!HOSTED && !machinesOn()) throw Object.assign(new Error('sessions des autres machines désactivées (Réglages › Sessions)'), { code: 403 });
    // depuis le serveur : la synchro connaît les ordinateurs du propriétaire, pas ce Kalyxo
    const m = HOSTED ? { name: want.slice(0, 80) } : ctx.peerMachines().find(x => sameMachine(want, x.name));
    if (!m) throw Object.assign(new Error(`machine « ${want} » inconnue ou fermée aux sessions des autres machines`), { code: 404 });
    const text = visible(b.message), cwd = String(b.dossier || '').trim().slice(0, 1000);
    if (!text || !cwd) throw Object.assign(new Error('dossier (chemin complet sur l’autre machine) et premier message à donner'), { code: 400 });
    if (HOSTED && text.length > PC_TEXT_MAX) throw Object.assign(new Error(`premier message trop long pour un autre ordinateur : ${PC_TEXT_MAX} caractères au plus, l’utilisateur doit pouvoir le lire en entier dans le mail`), { code: 400 });
    return { cwd, text, name: sessionName(b.nom) || cwd.split(/[\\/]/).findLast(Boolean) || 'session', mode: '', model: '', type: '', typeName: String(b.type || '').replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 80), machine: { dev: m.dev, name: m.name } };
  }
  async function openThere(from, r) {
    const out = await ctx.peerCall(r.machine.dev, 'POST', '/api/peers/open', { dossier: r.cwd, message: r.text, nom: r.name, type: r.typeName, from: from.name }, 30e3);
    if (out.status !== 200) throw Object.assign(new Error(`${r.machine.name} : ${out.data?.error || out.status}`), { code: 409 });
    return { session: r.name, machine: r.machine.name, text: `Session « ${r.name} » ouverte sur ${r.machine.name}.` };
  }
  const openAnywhere = (from, r) => (r.machine ? openThere(from, r) : openNow(from, r));
  // demandée d'une autre machine : elle demande avant d'agir, quels que soient les réglages d'ici. Mode toujours nommé : vide, celui des réglages
  // de Claude Code (~/.claude, projet) s'appliquerait
  const asking = mode => (mode === 'plan' ? 'plan' : 'default');
  // demande d'un autre ordinateur du compte (relais signé, déjà acceptée là-bas par l'utilisateur) : jamais « sans demander » ici
  function openForOther(req, b) {
    if (HOSTED || !machinesOn() || settings().peerOpen === false || settings().peerOpenFrom === false) throw Object.assign(new Error('cet ordinateur n’accepte pas qu’un autre y ouvre une session (Réglages › Sessions › Avancé)'), { code: 403 });
    const r = openRequest(b);
    if (r.error) throw Object.assign(new Error(r.error), { code: 400 });
    return openNow({ name: `${String(b.from || 'une session').replace(/[\p{Cc}\s]+/gu, ' ').slice(0, 60)} (${remoteName(req)})`, group: undefined }, { ...r, mode: asking(r.mode), askTrust: !known(r.cwd) }); // dossier jamais ouvert ici : Claude demande s'il est de confiance (réglages et hooks du projet)
  }
  // demandes venues du serveur de l'utilisateur, lues à la synchro. Ni l'un ni l'autre n'est cru sur parole : chaque demande porte un code du
  // téléphone, vérifié ici avec un secret qu'ils n'ont jamais eu (lib/phonecode.js). Réglage éteint au départ ; dossier vérifié ici ; jamais
  // « sans demander »
  const phone = HOSTED ? null : require('./phonecode')({ DATA: ctx.DATA, backend: require('./vault/backend').open(ctx.DATA, { fileOnly: !!process.env.CSM_SECRETS_FILE_ONLY, isMac: ctx.IS_MAC }) });
  ctx.wipeOpenCode = () => phone?.off();
  const fromServer = () => !HOSTED && on() && settings().peerOpen !== false && settings().peerOpenServer === true;
  // ce qu'a demandé le serveur, accepté ou refusé : au journal, et gardé pour la prochaine fenêtre si aucune n'est ouverte
  const said = [];
  function serverSaid(x) {
    const cut = !x.error && x.text.length > 300 ? `… (coupé : ${x.text.length} caractères)` : '';
    const text = x.error || `${x.cwd}\n${x.text.slice(0, 300)}${cut}`;
    console.log(`[peers] demande du serveur : ${x.error ? 'refusée, ' + x.error : 'ouverte dans ' + x.cwd}`);
    if (!ctx.windowsOpen?.()) { said.push({ at: Date.now(), name: x.name || '', error: x.error || '', text }); said.splice(0, said.length - 20); }
    return { text };
  }
  let quiet = 0; // bloqué : dit une seule fois par heure, pas à chaque demande
  function refused(by, e) {
    if (e.off) { ctx.patchSettings({ peerOpenServer: false }); phone.off().catch(error_ => console.error('[peers] secret du téléphone :', error_.message)); } // éteint d'abord, même si le secret résiste
    if (e.code === 429 && !e.off && Date.now() < quiet) return;
    if (e.code === 429) quiet = Date.now() + 3600e3;
    ctx.broadcast?.({ t: 'openFail', by, error: e.message, ...serverSaid({ error: e.message }) });
  }
  const OPENS_MAX = 5, REPLY_MAX = 64 * 1024;
  async function takeOpens() {
    const url = fromServer() && ctx.syncInfo?.()?.url;
    if (!url) return;
    const r = await fetch(url + '/open-requests', { method: 'POST', headers: await ctx.syncHeaders(), redirect: 'manual', signal: AbortSignal.timeout(20000) });
    if (!r.ok) return; // synchro plus ancienne, ou compte qui n'est pas celui du propriétaire
    const { list } = await ctx.readJson(r, REPLY_MAX);
    for (const q of (Array.isArray(list) ? list : []).slice(0, OPENS_MAX)) {
      const by = `${String(q.from || 'une session').replace(/[\p{C}\s]+/gu, ' ').slice(0, 60)} (ton serveur)`;
      try {
        await phone.check(q.code); // avant toute lecture de la demande ; une à la fois : un code ne sert qu'à une seule
        const o = openRequest({ dossier: q.path, message: q.text, nom: q.name, type: q.type });
        if (o.error) throw new Error(o.error);
        if (!known(o.cwd)) throw new Error('dossier où tu n’as encore aucune session : ouvres-en une ici d’abord'); // dossier téléchargé, avec ses propres réglages Claude
        openNow({ name: by, group: undefined, server: true }, { ...o, mode: asking(o.mode) });
      } catch (e) { refused(by, e); }
    }
  }
  let taking = Promise.resolve();
  ctx.onOpenRequest = () => { taking = taking.then(takeOpens).catch(e => console.error('[peers] demandes du serveur', e.message)); return taking; };
  const pending = () => [...waiting.values()].filter(w => Date.now() - w.at < WAIT_MS).map(asked);
  function askScreen(from, r) {
    waiting.set(from.id, { id: crypto.randomBytes(12).toString('hex'), req: r, from: from.name, at: Date.now() });
    ctx.broadcast?.({ t: 'openAsk', list: pending() });
    const where = r.machine ? ` sur ${r.machine.name}` : '';
    return `Question posée à l’utilisateur dans Kalyxo, à l’écran de cette machine-ci (« Ouvrir » ou « Refuser »). La session s’ouvrira${where} s’il accepte dans les 10 minutes : n’attends pas, ne refais pas la demande, et dis-le-lui.`;
  }
  async function withCode(from, code) {
    const w = waiting.get(from.id);
    if (!w || Date.now() - w.at > WAIT_MS) throw Object.assign(new Error('aucune demande en attente, ou code périmé : refaire la demande sans code'), { code: 409 });
    const done = await ctx.mailCode.check(w.id, code);
    waiting.delete(from.id);
    if (!w.req.machine) return openNow(from, w.req);
    if (!done.sent) throw Object.assign(new Error('demande périmée ou remplacée par une plus récente : la refaire sans code'), { code: 409 });
    const there = w.req.machine.name;
    return { session: w.req.name, machine: there, text: `Demande et code transmis à ${there}, qui vérifie le code. La session s’y ouvre s’il est juste, si Kalyxo y est ouvert dans les 10 minutes et si l’utilisateur l’y a permis (Réglages › Sessions › Avancé, « Mon serveur peut ouvrir une session ici »). Rien ne revient ici : dis-lui de regarder sur ${there}.` };
  }
  route('POST', /^\/api\/peers\/open$/, async ({ req, res }) => {
    const from = sessions.get(String(req.headers['x-csm-from'] || ''));
    if (fromRemote(req)) { try { return json(res, 200, openForOther(req, await readBody(req) || {})); } catch (e) { return json(res, e.code || 500, { error: e.message }); } }
    if (!on() || !from || from.lock) return json(res, 403, { error: 'ouverture d’une session refusée' });
    if (settings().peerOpen === false) return json(res, 403, { error: 'l’utilisateur ne permet pas à une session d’en ouvrir une autre (Réglages › Sessions › Avancé)' });
    const b = await readBody(req) || {}, code = HOSTED ? String(b.code || '').trim() : '';
    try {
      if (code) return json(res, 200, await withCode(from, code));
      const r = elsewhere(b) || openRequest(b);
      if (r.error) return json(res, 400, r);
      if (HOSTED) return json(res, 200, { waiting: true, text: await askCode(from, r) });
      return json(res, 200, settings().peerOpenAsk === false ? await openAnywhere(from, r) : { waiting: true, text: askScreen(from, r) });
    } catch (e) { return json(res, [400, 403, 404, 409, 429].includes(e.code) ? e.code : 502, { error: e.message }); }
  });
  // « ramène la session X ici » : demandé à une session du Kalyxo en ligne, envoyé par l'ordinateur (lib/courrier.js)
  route('POST', /^\/api\/peers\/bring$/, async ({ req, res }) => {
    const from = sessions.get(String(req.headers['x-csm-from'] || '')), b = await readBody(req) || {}, name = String(b.session || '').trim();
    if (!HOSTED || !ctx.askBring) return json(res, 400, { error: 'seulement depuis le Kalyxo en ligne : sur un ordinateur, menu de la session › « Reprendre ici »' });
    if (!on() || !from || from.lock) return json(res, 403, { error: 'demande refusée' });
    if ([...sessions.values()].some(s => sameMachine(s.name, name))) return json(res, 409, { error: `« ${name} » est déjà ici` });
    try { json(res, 200, { text: ctx.askBring({ from: from.name, to: name, machine: b.machine || 'ordinateurs' }) }); } catch (e) { json(res, e.code >= 400 ? e.code : 500, { error: e.message }); }
  });
  // « Mon serveur peut ouvrir une session ici » : allumé seulement par un premier code juste du téléphone, sur cet ordinateur et dans sa fenêtre
  function mine(req, res) {
    if (!HOSTED && !fromRemote(req) && !req.headers['x-csm-remote']) return true;
    json(res, 403, { error: 'se règle sur l’ordinateur lui-même' });
    return false;
  }
  route('GET', /^\/api\/peers\/phone\/said$/, async ({ req, res }) => { if (mine(req, res)) json(res, 200, said.splice(0)); });
  route('POST', /^\/api\/peers\/phone\/begin$/, async ({ req, res }) => {
    if (!mine(req, res)) return;
    const s = phone.begin(myName());
    json(res, 200, { secret: s.secret, svg: require('./qr').svg(s.uri) });
  });
  route('POST', /^\/api\/peers\/phone\/confirm$/, async ({ req, res }) => {
    if (!mine(req, res)) return;
    try { await phone.confirm((await readBody(req))?.code); } catch (e) { return json(res, e.code >= 400 ? e.code : 500, { error: e.message }); }
    ctx.patchSettings({ peerOpenServer: true });
    json(res, 200, { ok: true });
  });
  route('POST', /^\/api\/peers\/phone\/off$/, async ({ req, res }) => {
    if (!mine(req, res)) return;
    ctx.patchSettings({ peerOpenServer: false }); // éteint d'abord, même si le secret ne s'efface pas
    try { await phone.off(); json(res, 200, { ok: true }); } catch (e) { json(res, 500, { error: e.message }); }
  });
  // réponse de l'utilisateur : fenêtre de Kalyxo seulement (server.js : un jeton de session n'ouvre pas ces routes)
  route('GET', /^\/api\/peers\/open\/asked$/, async ({ res }) => json(res, 200, HOSTED ? [] : pending()));
  route('POST', /^\/api\/peers\/open\/answer$/, async ({ req, res }) => {
    const b = await readBody(req) || {}, [key, w] = [...waiting].find(([, x]) => x.id === b.id) || [];
    if (HOSTED || !w || Date.now() - w.at > WAIT_MS) return json(res, 409, { error: 'demande périmée ou déjà traitée' });
    waiting.delete(key);
    ctx.broadcast?.({ t: 'openAsk', list: pending() });
    const from = sessions.get(key);
    if (b.ok !== true || !from) return json(res, 200, { opened: false });
    try { return json(res, 200, { opened: true, ...await openAnywhere(from, w.req) }); } catch (e) { return json(res, 502, { error: e.message }); }
  });

  route('POST', /^\/api\/peers\/wake$/, async ({ req, res }) => {
    if (!on() || (fromRemote(req) && settings().peerMachines === false)) return json(res, 403, { error: 'messages entre sessions désactivés (Réglages › Sessions)' });
    const b = await readBody(req) || {};
    const from = sessions.get(String(req.headers['x-csm-from'] || ''));
    const text = String(b.message || '').trim(); if (text.length > 20000) return json(res, 413, { error: 'message trop long (20 000 caractères au plus) : mets le texte dans un fichier et donne son chemin' });
    // origine affichée à la session réveillée : une information, pas un ordre de l'utilisateur
    // saisie directe de l'utilisateur depuis une autre machine de son espace (route /api/peers/user de cette autre
    // machine, jeton de l'app seulement) : remise comme s'il l'avait tapée ici ; jamais posée par une session
    const userDirect = fromRemote(req) && b.user === true && settings().peerUserInput !== false;
    // Kalyxo en ligne : écrit par une session d'un ordinateur du même compte (voir plus bas)
    const label = v => String(v || '').replace(/[\p{C}«»"“”]/gu, ' ').trim().slice(0, 80), computer = HOSTED && !from ? label(b.computer) : '';
    const fromComputer = computer && `la session « ${label(b.from) || 'une autre session'} » de l’ordinateur ${computer} (pour lui répondre : outil reveiller, session « ${label(b.from)} », machine ${computer})`;
    const origin = fromRemote(req)
      ? `la session « ${String(b.from || 'une autre session').slice(0, 80)} » de la machine ${remoteName(req)} (pour lui répondre : outil reveiller, session « ${String(b.from || '').slice(0, 80)} », machine ${remoteName(req)})`
      : fromComputer || `la session « ${from?.name || 'une autre session'} »`;
    // équivalent sur cette machine de la session qui écrit d'une autre machine (même syncId)
    const fromUid = fromRemote(req) ? String(b.fromUid || '') : '';
    const twin = fromUid ? [...sessions.values()].find(s => s.syncId === fromUid) : null;

    // autre machine demandée, ou session introuvable / arrêtée ici : cherchée sur les autres machines
    const wantMachine = String(b.machine || '').trim();
    // d'un ordinateur à une session du Kalyxo en ligne de ce compte (machine « serveur ») : par la porte, avec la clé du compte ; jamais relayé
    if (!HOSTED && /^(serveur|en ligne|kalyxo en ligne)$/i.test(wantMachine) && !ctx.peerMachines().some(m => sameMachine(wantMachine, m.name))) {
      if (fromRemote(req)) return json(res, 403, { error: 'à demander depuis l’ordinateur lui-même' });
      if (settings().serverMail === false || !ctx.serverCall) return json(res, 403, { error: 'messages avec le Kalyxo en ligne désactivés (Réglages › Sessions)' });
      if (from?.lock) return json(res, 423, { error: 'session verrouillée' });
      if (!String(b.session || '').trim() || !text) return json(res, 400, { error: 'préciser la session en ligne et le message' });
      if (COMPANY.test(text) || (from && companyRepo()(from.cwd))) return json(res, 403, { error: 'projet d’entreprise : une session ne l’envoie pas seule au Kalyxo en ligne' });
      try {
        return json(res, 200, await ctx.serverCall('POST', '/api/peers/wake', { body: JSON.stringify({ session: b.session, message: text, from: from?.name || '', computer: myName() }), timeout: 90e3 }));
      } catch (e) { return json(res, e.code >= 400 ? e.code : 502, { error: `Kalyxo en ligne : ${e.message}` }); }
    }
    const elsewhere = wantMachine && !sameMachine(wantMachine, myName());
    const noTarget = !String(b.session || '').trim();
    const mailHint = e => (HOSTED && !computer && ctx.leaveMail && e.startsWith('aucune') ? '. Session d’un ordinateur : ajouter machine « ordinateurs », même s’il est éteint' : '');
    // Kalyxo en ligne : aucun ordinateur n'est joignable d'ici ; le message est gardé, l'ordinateur le relève en s'ouvrant (lib/courrier.js)
    if (HOSTED && elsewhere && ctx.leaveMail) {
      try { return json(res, 200, { text: ctx.leaveMail({ from: from?.name, to: b.session, machine: wantMachine, text: b.message }) }); } catch (e) { return json(res, e.code >= 400 ? e.code : 500, { error: e.message }); }
    }
    // autre machine sans session nommée : l'équivalent de celle qui écrit (résolu par la machine qui reçoit)
    if (!fromRemote(req) && elsewhere && noTarget) {
      if (!machinesOn()) return json(res, 403, { error: 'sessions des autres machines désactivées (Réglages › Sessions)' });
      const m = ctx.peerMachines().find(x => sameMachine(wantMachine, x.name));
      if (!m) return json(res, 404, { error: `machine « ${wantMachine} » inconnue ou fermée aux sessions des autres machines` });
      if (!from?.syncId) return json(res, 404, { error: 'cette session n’est pas synchronisée : préciser la session à joindre (voir `sessions`)' });
      try {
        const out = await ctx.peerCall(m.dev, 'POST', '/api/peers/wake', { session: '', message: text, from: from.name || '', fromUid: from.syncId, debloquer: b.debloquer === true }, 30e3);
        return json(res, out.status, out.data);
      } catch (e) { return json(res, 502, { error: `${m.name} : ${e.message}` }); }
    }
    if (fromRemote(req) && noTarget && !twin) return json(res, 404, { error: `pas d’équivalent de « ${String(b.from || 'cette session').slice(0, 80)} » sur ${myName()} : préciser la session à joindre (voir \`sessions\`)` });
    const found = elsewhere ? { error: '' } : fromRemote(req) && noTarget ? { s: twin } : pick([...sessions.values()].filter(s => s.id !== from?.id), b.session);
    const local = found.s ? sessions.get(found.s.id) : null;
    if (!fromRemote(req) && (elsewhere || !local || (!reachable(local) && !local.lock && machinesOn()))) {
      const remote = await remoteLists();
      const cands = remote.filter(r => !elsewhere || sameMachine(wantMachine, r.machine.name)).flatMap(r => r.list);
      if (elsewhere && !remote.some(r => sameMachine(wantMachine, r.machine.name))) {
        return json(res, 404, { error: `machine « ${wantMachine} » inconnue ou fermée aux sessions des autres machines` });
      }
      const down = remote.filter(r => r.error && (!elsewhere || sameMachine(wantMachine, r.machine.name)));
      const r = pick(cands, b.session);
      if (r.s) {
        try {
          const out = await ctx.peerCall(r.s.dev, 'POST', '/api/peers/wake', { session: r.s.id, message: text, from: from?.name || '', fromUid: from?.syncId || '', debloquer: b.debloquer === true }, 30e3);
          return json(res, out.status, out.data);
        } catch (e) { return json(res, 502, { error: `${r.s.machine} : ${e.message}` }); }
      }
      if (elsewhere || !local) {
        const lost = down.map(d => `${d.machine.name}, ${d.error}`).join(' ; ');
        const miss = !cands.length && found.error ? found.error : r.error; // aucune ailleurs : ce qui a été trouvé ici compte (deux du même nom)
        const why = miss + mailHint(miss) + (lost ? ` (injoignable : ${lost})` : '');
        return json(res, miss.startsWith('plusieurs') ? 409 : 404, { error: why });
      }
    }
    if (found.error) return json(res, 404, { error: found.error + mailHint(found.error) });
    const s = local;
    if (s.lock) return json(res, 423, { error: `« ${s.name} » est verrouillée par mot de passe : seul l'utilisateur peut l'ouvrir` });
    // session arrêtée : relancée dans sa conversation à la demande d'une autre session (une session qui a besoin
    // d'une autre la réveille) ; la pause et le verrou restent à l'utilisateur. Copie d'une session ouverte sur une
    // autre machine : jamais relancée ici (deux Claude sur la même conversation)
    const openElsewhere = s.liveOn && !sameMachine(s.liveOn, myName());
    const relaunch = !s.pty && !s.sleeping && !s.paused && !openElsewhere;
    if (!s.pty && !s.sleeping && !relaunch) {
      return json(res, 409, { error: openElsewhere ? `« ${s.name} » est ouverte sur ${s.liveOn} : préciser machine « ${s.liveOn} »` : `« ${s.name} » est ${state(s)} : seul l'utilisateur peut la reprendre` });
    }
    const before = state(s);
    const where = fromRemote(req) ? ` sur ${myName()}` : '';
    // elle attend l'utilisateur : débloquée à sa demande (lib/unblock.js), sinon le message attend sa réponse
    const held = gate.waiting(s), why = held && b.debloquer === true ? await gate.unblock(s) : '', freed = held && b.debloquer === true && !why;
    if (freed && !text) {
      const kept = s.queue?.length; if (kept) ctx.resumeQueue(s);
      return json(res, 200, { session: s.name, state: state(s), text: `« ${s.name} »${where} est débloquée : sa demande en attente a été refusée, rien n’a été fait. ${kept ? 'Le message qui attendait lui est donné maintenant.' : 'Elle est prête.'}` });
    }
    const head = userDirect ? `${USER_HEAD} ${remoteName(req)} (saisie directe dans Kalyxo) :` : `Message de ${origin} (via Kalyxo) :`;
    const said = `${head}\n${text}`;
    if (text) ctx.enqueue(s, freed && !userDirect ? `${said}\n\n${gate.NOTE}` : said);
    else if (s.pty) return json(res, 200, { session: s.name, state: before, text: `« ${s.name} »${where} est déjà réveillée (${before}).` });
    else ctx.wakeSession?.(s);
    if (relaunch && !s.pty) ctx.restartSession(s).catch(e => console.error('[peers] relance', s.name, e.message));
    const name = `« ${s.name} »${where}`;
    const outcome = () => {
      if (relaunch) return `${name}${twin === s ? ' (ton équivalent)' : ''} était arrêtée : elle reprend sa conversation${text ? ' ; ton message lui sera envoyé dès qu’elle est prête' : ''}.`;
      if (before === 'en veille') return `${name} se réveille dans sa conversation${text ? ' ; ton message lui sera envoyé dès qu\'elle est prête' : ''}.`;
      if (freed) return `${name} est débloquée : sa demande en attente a été refusée, rien n’a été fait. Ton message lui est donné maintenant.`;
      if (held) {
        const next = why ? `Pas débloquée : ${why}.` : 'S’il t’a demandé de l’activer ou de lui parler maintenant, rappelle avec `debloquer: true` et sans message : sa demande sera refusée, jamais acceptée.';
        return `${name} attend une réponse de l’utilisateur : ton message lui sera donné après. ${next}`;
      }
      return `Message mis en file pour ${name} (${before}) : ${before === 'prête' ? 'envoyé maintenant' : 'envoyé à la fin de son tour'}.`;
    };
    json(res, 200, { session: s.name, state: before, text: outcome() });
  });
};
