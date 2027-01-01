'use strict';
// Porte des sessions du serveur : seule entrée depuis Internet vers un Kalyxo qui tourne sur un serveur Linux et n'écoute
// que lui-même. Deux adresses, derrière un serveur web qui porte le HTTPS (deploy/Caddyfile.exemple) :
// - LOGIN_URL (page Mon compte) : seul endroit où se tape le code ; LOGIN_ALSO (adresse de la synchro) : même entrée pour les
//   applications installées. Sans accès, APP_URL y renvoie puis revient. APP_OLD : ancienne adresse des sessions, redirigée.
// - /serveur : page du code à part. La clé d'accès tirée du code est comparée aux empreintes
//   admises (KEYS_FILE), ou au compte du propriétaire si son code a changé depuis, puis vérifiée auprès du serveur de synchro (code retiré :
//   refusé) ; elle n'est jamais gardée. Son empreinte l'est : le code change, les accès ouverts avec l'ancien se ferment dans la minute.
// - APP_URL : les sessions. Ouvertes par un billet à usage unique, puis un cookie HttpOnly dont seule l'empreinte est écrite.
// - SPACES_FILE (facultatif) : espaces d'autres personnes, écrit par root seul (espaces.js). Une empreinte → un espace et son adresse à lui.
//   Le propriétaire n'entre que dans le sien, les autres jamais dans le sien ; au moindre doute (doublon, ligne illisible) : refus.
// Kalyxo ne voit ni la clé, ni le cookie. Autre compte Linux que Kalyxo : ce que Claude exécute là-bas ne peut pas la modifier.
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PAGE, HEADERS } = require('./page');

const HEX64 = /^[0-9a-f]{64}$/;
// page où revenir après le code : « Mes fichiers » et ses téléchargements seulement, jamais une autre adresse
const NEXT = /^\/fichiers(\/d(\/[\w%.~!'()*-]{1,600}){1,12})?$/;
const COOKIE = '__Host-kalyxo-porte';
const DAY = 86400e3, TICKET_MS = 60e3, TRY_MS = 15 * 60e3, TRY_MAX = 10, SESSIONS_MAX = 50, TRIES_KEPT = 20000;
// espace d'une autre personne : sa part, comptée à part de celle du propriétaire, qui garde toujours la sienne. parts : demandes en cours et connexions
// en direct à la fois, demandes et entrées par minute, billets en attente. IDLE : demande sans un octet dans aucun sens, abandonnée
const PARTS = { requests: 128, sockets: 32, perMin: 3000, entries: 20, tickets: 10 }, IDLE_MS = 10 * 60e3, IDLE_MINE = 30 * 60e3, BODY_MS = 10e3;
const SILENT_MS = 60 * 60e3; // synchro muette : au bout d'une heure, les accès des autres personnes se ferment. Jamais ceux du propriétaire
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', WAKE_MS = 100e3; // un espace endormi met jusqu'à 90 s à répondre
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

// Jamais depuis la porte : arrêter Kalyxo, l'effacer, le brancher à la synchro du compte (toutes les sessions et le coffre
// y descendraient), le piloter par le relais.
function forbidden(method, rawPath) {
  let p; try { p = decodeURIComponent(rawPath).toLowerCase().replace(/\/{2,}/g, '/'); } catch { return true; }
  if (/^\/api\/(shutdown|wipe|transfer)/.test(p)) return true; // transfer : un export complet amènerait toutes les sessions, travail compris
  return !['GET', 'HEAD'].includes(method) && /^\/api\/(sync|claude-sync|remote|share)(\/|$)/.test(p);
}

// espaces d'autres personnes : lignes entières et sans ambiguïté seulement. taken : empreintes du propriétaire ; hosts : adresses déjà prises
const LOCAL_NET = /^(10|127)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
function readSpaces(text, taken = [], hosts = []) {
  let l; try { l = JSON.parse(text).espaces; } catch { return []; }
  const good = (Array.isArray(l) ? l : []).flatMap(x => {
    if (!x || typeof x !== 'object' || !HEX64.test(x.k) || !LOCAL_NET.test(x.host) || !net.isIPv4(x.host) || !Number.isInteger(x.port) || x.port < 1 || x.port > 65535) return [];
    let u; try { u = new URL(x.app); } catch { return []; }
    return u.protocol === 'https:' && u.origin === x.app ? [{ k: x.k, origin: u.origin, name: u.host, up: { host: x.host, port: x.port }, reused: x.reprise === true }] : [];
  });
  const twice = (x, f) => good.filter(y => f(y) === f(x)).length > 1;
  return good.filter(x => !twice(x, y => y.k) && !twice(x, y => y.name) && !twice(x, y => `${y.up.host}:${y.up.port}`) && !taken.includes(x.k) && !hosts.includes(x.name));
}

function createPorte(o) {
  const login = new URL(o.loginUrl), app = new URL(o.appUrl), logins = new Map([o.loginUrl, o.loginAlso].filter(Boolean).map(u => [new URL(u).host, new URL(u).origin])), oldApp = o.appOld ? new URL(o.appOld).host : '', up = { host: o.upstreamHost, port: Number(o.upstreamPort) }, kalyxoHost = o.kalyxoHost || '127.0.0.1:7890';
  const now = o.now || Date.now, tickets = new Map(), tries = new Map(), live = new Map(), loads = new Map(), heard = new Map(), born = now(), parts = { ...PARTS, ...o.parts };
  // ce qu'un espace occupe : { requests, sockets } en cours, { all, entries } dans la minute. Une ligne par espace connu, jamais par visiteur
  function load(name) {
    let l = loads.get(name); if (!l) { l = { requests: 0, sockets: 0, all: 0, entries: 0, until: 0 }; loads.set(name, l); }
    if (now() >= l.until) { l.all = 0; l.entries = 0; l.until = now() + 60e3; }
    return l;
  }
  // une demande ou une connexion de plus pour cet espace ? Rend la fonction qui la libère, ou null : sa part est prise
  function hold(dest, kind) {
    if (!dest.name) return () => { };
    const l = load(dest.name); if (l.all >= parts.perMin || l[kind] >= parts[kind]) return null;
    l.all++; l[kind]++; let held = true;
    return () => { if (held) { held = false; l[kind]--; } };
  }
  let open = {};
  try { open = JSON.parse(fs.readFileSync(o.stateFile, 'utf8')); } catch { /* premier démarrage */ }
  const stateUrl = new URL('/porte/compte', o.checkUrl).href;
  const save = () => {
    const tmp = o.stateFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(open), { mode: 0o600 });
    fs.renameSync(tmp, o.stateFile);
  };
  const cut = id => {
    for (const s of live.get(id) || []) s.destroy();
    live.delete(id);
  };
  let pruned = -1e15;
  const prune = () => { // au plus une fois par seconde : chaque durée est aussi vérifiée à l'usage
    const t = now(); if (t - pruned < 1000) return;
    pruned = t;
    for (const [k, v] of Object.entries(open)) if (v.until <= t) { delete open[k]; cut(k); }
    for (const [k, v] of tickets) if (v.until <= t) tickets.delete(k);
    for (const [k, v] of tries) if (v.until <= t) tries.delete(k);
  };
  // page Mon compte : clé gardée dans ce navigateur, rien à taper ; sinon le code, puis retour ici
  const ask = to => `${login.origin}/compte?vers=${encodeURIComponent(to)}`;
  const allowed = () => fs.readFileSync(o.keysFile, 'utf8').split(/\s+/).filter(k => HEX64.test(k));
  // où mène une adresse : l'espace du propriétaire (name ''), ou celui d'une autre personne. Relu à chaque fois : un retrait compte tout de suite
  const mine = { name: '', k: '', origin: app.origin, up };
  // Kalyxo du propriétaire, par le relais ou en direct : jamais l'espace de quelqu'un. Son adresse réseau entière est exclue, sauf quand tout tourne
  // sur la même machine (127…), où seul le port distingue
  const ownerAt = a => `${a.host}:${a.port}` === kalyxoHost || (a.host === up.host && (a.port === up.port || !a.host.startsWith('127.')));
  function spaces() {
    if (!o.spacesFile) return [];
    let text; try { text = fs.readFileSync(o.spacesFile, 'utf8'); } catch { return []; }
    return readSpaces(text, allowed(), [app.host, oldApp, ...logins.keys()]).filter(x => !ownerAt(x.up));
  }
  const destOf = host => (host === app.host ? mine : spaces().find(x => x.name === host));
  // IPv6 : tout le /64 compte pour une adresse (écriture développée d'abord : « :: » peut être n'importe où)
  const ipOf = req => {
    const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
    if (!net.isIPv6(ip)) return ip;
    const [a, b] = ip.split('::'), left = a ? a.split(':') : [], right = b ? b.split(':') : [];
    const all = b === undefined ? left : [...left, ...new Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    return all.slice(0, 4).map(x => Number.parseInt(x, 16).toString(16)).join(':');
  };
  const reply = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }); res.end(JSON.stringify(body)); };
  const body = req => new Promise((resolve, reject) => {
    const parts = []; let n = 0; const late = setTimeout(() => { req.destroy(); reject(new Error('trop lent')); }, BODY_MS); req.on('close', () => clearTimeout(late));
    req.on('data', c => { n += c.length; if (n > 2048) { req.destroy(); reject(new Error('trop long')); } else parts.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8')) || {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
  // compte d'une empreinte : { on : code toujours valable, owner : propriétaire du serveur, cut : date de la dernière machine coupée ou effacée } ; null : pas de réponse sûre, on ne ferme rien
  async function account(print) {
    try {
      const r = await fetch(stateUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ space: print }), redirect: 'error', signal: AbortSignal.timeout(8000) }), j = r.ok ? await r.json() : null;
      return typeof j?.on === 'boolean' ? { on: j.on, owner: j.owner === true, place: j.place === true, cut: Number(j.cut) || 0 } : null;
    } catch { return null; }
  }
  // ferme tout ce qui répond à la condition, connexions en direct et billets compris (h : adresse de l'espace d'une autre personne)
  function closeAll(which) {
    let n = 0;
    for (const [id, v] of Object.entries(open)) if (which(v)) { delete open[id]; cut(id); n++; }
    for (const [id, v] of tickets) if (which(v)) tickets.delete(id);
    if (n) save();
  }
  // accès ouverts avec un code changé, retiré ou bloqué depuis : fermés
  async function sweep() {
    const keys = allowed(), list = spaces();
    // espace retiré, ou passé à une autre empreinte : fermé sans attendre la synchro. Accès sans empreinte (versions de 2026) : plus admis
    closeAll(v => !v.k || (v.h && !list.some(x => x.name === v.h && x.k === v.k)));
    const used = [...new Set([...Object.values(open), ...tickets.values()].map(v => v.k))]; for (const k of heard.keys()) if (!used.includes(k)) heard.delete(k);
    await Promise.all(used.map(async k => {
      const a = await account(k);
      if (!a) { // pas de réponse sûre : une place retirée entre-temps ne se saurait pas
        if (now() - (heard.get(k) || born) >= SILENT_MS) closeAll(v => v.k === k && v.h);
        return;
      }
      heard.set(k, now());
      // ouvert avant qu'une machine soit coupée : c'est peut-être elle. À redemander, avec un nouveau code (known)
      closeAll(v => v.k === k && (v.at < a.cut || !(a.on && (v.h ? a.place && !a.owner : keys.includes(k) || a.owner))));
    }));
  }
  // espace où mène cette clé ; false : refusée ; null : serveur de synchro injoignable ; 'attente' : place accordée, espace pas encore prêt ;
  // 'machine' : une machine du compte est coupée ou à effacer, et elle connaît aussi ce code
  async function known(key) {
    if (!HEX64.test(key)) return false;
    const k = sha(key); let dest = mine;
    if (!allowed().includes(k)) {
      const own = spaces().find(x => x.k === k), a = await account(k);
      if (!a?.owner) {
        if (!a) return own ? null : false;
        if (!a.on || !a.place) return false;
        // la synchro vient de reconnaître ce compte. Lui demander encore, sans machine, serait refusé à tout autre que le propriétaire (src/signup.js)
        if (a.cut) return 'machine';
        return own || 'attente';
      }
    }
    try {
      const r = await fetch(o.checkUrl, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(8000) });
      await r.arrayBuffer();
      if (r.ok) return dest;
      if (r.status === 426) return 'machine';
      return r.status === 401 || r.status === 403 ? false : null;
    } catch { return null; }
  }
  async function loginRoute(req, res, p) {
    if (req.method === 'GET' && (p === '/serveur' || p === '/serveur/')) { res.writeHead(200, HEADERS); return res.end(PAGE); }
    if (req.method === 'GET' && p === '/serveur/info') return reply(res, 200, { app: app.origin }); // l'application y trouve l'adresse des sessions
    if (req.method !== 'POST' || !['/serveur/entrer', '/serveur/fermer'].includes(p)) return reply(res, 404, { error: 'introuvable' });
    if (req.headers.origin !== logins.get(String(req.headers.host).toLowerCase())) return reply(res, 403, { error: 'origine' });
    const ip = ipOf(req), was = tries.get(ip), t = was && was.until > now() ? was : { n: 0, until: now() + TRY_MS };
    if (t.n >= TRY_MAX) return reply(res, 429, { error: 'essais' });
    if (tries.size >= TRIES_KEPT) tries.delete(tries.keys().next().value); // la plus ancienne : jamais tout le monde bloqué
    t.n++; tries.set(ip, t); // compté avant la vérification : des essais lancés ensemble ne passent pas à travers
    let b; try { b = await body(req); } catch { return res.destroyed ? undefined : reply(res, 400, { error: 'demande' }); }
    // déjà trop d'entrées dans cet espace : refusé avant de déranger la synchro
    const print = sha(String(b.key || '')), own = spaces().find(x => x.k === print), l = own && load(own.name);
    if (l && l.entries >= parts.entries) { t.n--; return reply(res, 429, { error: 'essais' }); }
    if (l) l.entries++;
    const at = now(), ok = await known(String(b.key || '')); // at : une machine coupée pendant ou après ceci ferme aussi ce billet et son accès
    // code juste, ou synchro muette : rien d'un essai raté, sinon une application qui réessaie fermait la porte à toute la maison
    if (ok === null || typeof ok === 'string') t.n--;
    if (ok === 'machine') return reply(res, 409, { error: 'machine' });
    if (ok === 'attente') return reply(res, 409, { error: 'preparation' }); // NOSONAR known() rend bien 'attente' : place accordée, espace pas encore prêt
    if (ok === null) return reply(res, 503, { error: 'synchro' });
    if (!ok) return reply(res, 403, { error: 'code' });
    t.n--; // un code juste ne compte pas, mais n'efface pas les essais ratés de cette adresse
    if (p === '/serveur/fermer') {
      closeAll(v => (v.h || '') === ok.name); // les accès de cet espace, jamais ceux d'un autre
      return reply(res, 200, { ok: true });
    }
    const waiting = [...tickets].filter(([, v]) => (v.h || '') === ok.name); if (waiting.length >= parts.tickets) tickets.delete(waiting[0][0]); // le plus ancien, de cet espace seulement
    const ticket = crypto.randomBytes(32).toString('hex');
    tickets.set(sha(ticket), { at, until: now() + TICKET_MS, days: b.remember === true ? 30 : 0, k: sha(String(b.key)), ...(ok.name ? { h: ok.name } : {}) });
    return reply(res, 200, { url: `${ok.origin}/__porte?t=${ticket}${NEXT.test(String(b.next || '')) ? '&vers=' + encodeURIComponent(b.next) : ''}` });
  }
  // accès ouvert pour cette adresse-là seulement : un cookie copié sur l'adresse d'un autre espace n'y vaut rien
  const sessionOf = (req, dest) => {
    const m = String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
    const v = m ? m.slice(COOKIE.length + 1) : '';
    const id = HEX64.test(v) ? sha(v) : '';
    const s = id && Object.hasOwn(open, id) ? open[id] : null;
    return s && s.until > now() && (s.h || '') === dest.name && (!dest.name || s.k === dest.k) ? id : '';
  };
  // billet échangé contre un cookie : 30 jours si demandé, sinon 12 h et oublié à la fermeture du navigateur
  function enter(res, url, dest) {
    const k = sha(String(url.searchParams.get('t') || '')), t = tickets.get(k);
    tickets.delete(k);
    if (!t || t.until <= now() || (t.h || '') !== dest.name || (dest.name && t.k !== dest.k)) { res.writeHead(302, { Location: ask('/'), 'Cache-Control': 'no-store' }); return res.end(); }
    const v = crypto.randomBytes(32).toString('hex'), ms = t.days ? t.days * DAY : DAY / 2;
    const old = Object.entries(open).filter(([, v]) => (v.h || '') === dest.name).sort((a, b) => a[1].at - b[1].at);
    while (old.length >= SESSIONS_MAX) { const [id] = old.shift(); delete open[id]; cut(id); }
    heard.set(t.k, now()); // la synchro vient de confirmer ce compte
    open[sha(v)] = { at: t.at, until: now() + ms, k: t.k, ...(t.h ? { h: t.h } : {}) }; save();
    const age = t.days ? `; Max-Age=${ms / 1000}` : '';
    const next = String(url.searchParams.get('vers') || '');
    res.writeHead(302, { Location: NEXT.test(next) ? next : '/', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...(dest.reused ? { 'Clear-Site-Data': '"cache", "storage"' } : {}), 'Set-Cookie': `${COOKIE}=${v}; Path=/; Secure; HttpOnly; SameSite=Lax${age}` });
    return res.end();
  }
  // en-têtes transmis à Kalyxo : ni le cookie de la porte, ni l'adresse publique, ni les marques réservées à son relais
  const forward = req => {
    const h = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !['host', 'cookie', 'origin', 'referer', 'x-real-ip'].includes(k) && !/^x-(csm-remote|forwarded|kalyxo-)/.test(k)) h[k] = v;
    return { ...h, host: kalyxoHost, 'x-kalyxo-porte': '1' }; // vient de dehors : mot de passe maître toujours demandé (lib/master.js)
  };
  const back = headers => Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.has(k) && !['set-cookie', 'service-worker-allowed', 'clear-site-data'].includes(k)));
  function proxy(req, res, dest) {
    const free = hold(dest, 'requests'); if (!free) return reply(res, 429, { error: 'trop de demandes à la fois' }, { 'Retry-After': '10' });
    res.on('close', free);
    // adresse et port fixés par la configuration ou par la table des espaces (root) : le visiteur ne choisit que le chemin, qui commence par « / » (vérifié plus haut)
    const r = http.request({ ...dest.up, method: req.method, path: req.url, timeout: dest.name ? o.idleMs || IDLE_MS : IDLE_MINE, headers: { ...forward(req), ...(req.headers['transfer-encoding'] ? { 'transfer-encoding': 'chunked' } : {}) } }, u => { // NOSONAR destination fixe, pas choisie par le visiteur
      u.on('error', () => res.destroy());
      try { res.writeHead(u.statusCode, back(u.headers)); } catch { u.destroy(); return reply(res, 502, { error: 'réponse illisible de Kalyxo' }); }
      return u.pipe(res);
    });
    r.on('timeout', () => r.destroy(new Error('sans réponse')));
    r.on('error', () => { if (res.headersSent) res.destroy(); else reply(res, 502, { error: 'Kalyxo ne répond pas sur le serveur' }); });
    res.on('close', () => r.destroy());
    req.pipe(r);
  }
  const foreign = (req, dest) => (req.headers.origin && req.headers.origin !== dest.origin) || req.headers['sec-fetch-site'] === 'cross-site';
  // plusieurs espaces : leurs adresses sont sœurs, et le cookie part aussi pour une lecture venue de l'autre. Seule une vraie navigation (barre
  // d'adresse, lien) vient d'ailleurs ; jamais dans un cadre, sauf « Mes fichiers », qui n'accepte que celui de Mon compte (lib/serverdrive.js)
  const sideways = (req, dest) => {
    const site = req.headers['sec-fetch-site'];
    if (!['same-site', 'cross-site'].includes(site) || !(dest.name || spaces().length)) return false;
    return !['GET', 'HEAD'].includes(req.method) || req.headers['sec-fetch-mode'] !== 'navigate' || (['iframe', 'frame', 'embed', 'object'].includes(req.headers['sec-fetch-dest']) && req.url !== '/fichiers');
  };

  // la même icône pour tous, lue ici : l'espace d'une autre personne n'est pas interrogé
  function icon(res) {
    let b; try { b = fs.readFileSync(o.iconFile); } catch { return reply(res, 404, { error: 'introuvable' }); }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.end(b);
  }

  const handle = (req, res) => {
    prune();
    let url; try { url = new URL(req.url, app.origin); } catch { return reply(res, 400, { error: 'adresse' }); }
    if (!req.url.startsWith('/')) return reply(res, 400, { error: 'adresse' });
    const host = String(req.headers.host || '').toLowerCase();
    if (logins.has(host)) return void loginRoute(req, res, url.pathname).catch(e => { console.error('porte', e.message); if (!res.headersSent) reply(res, 500, { error: 'interne' }); });
    if (host === oldApp && req.method === 'GET' && !req.url.startsWith('//')) { res.writeHead(301, { Location: app.origin + req.url, 'Cache-Control': 'no-store' }); return res.end(); }
    const dest = destOf(host);
    if (!dest) return reply(res, 421, { error: 'adresse' });
    // script de service worker : installé par une page piégée, il lirait les billets d'entrée suivants (Kalyxo n'en a aucun)
    if (req.headers['service-worker'] || req.headers['sec-fetch-dest'] === 'serviceworker') return reply(res, 403, { error: 'service worker' });
    // espace d'une autre personne : on n'y entre que depuis Mon compte (même site) ou l'application (pas d'en-tête), jamais envoyé par un autre site
    if (dest.name && url.pathname === '/__porte' && ![undefined, 'same-site'].includes(req.headers['sec-fetch-site'])) return reply(res, 403, { error: 'origine' });
    if (req.method === 'GET' && url.pathname === '/__porte') return enter(res, url, dest);
    // lien direct vers un fichier (lib/serverdrive.js) : adresse impossible à deviner, 24 h, créée par l'utilisateur ou à sa demande
    // espace d'une autre personne : rien sans accès ouvert. Ni page servie à un inconnu depuis cette adresse, ni espace endormi réveillé par lui
    if (!dest.name && req.method === 'GET' && /^\/partage\/[0-9a-f]{48}$/.test(req.url)) return proxy(req, res, dest);
    if (req.method === 'GET' && req.url === '/icon.png') return dest.name ? icon(res) : proxy(req, res, dest); // icône de l'écran d'accueil : demandée sans cookie par les téléphones
    if (!sessionOf(req, dest)) {
      if (req.method === 'GET' && (url.pathname === '/' || NEXT.test(url.pathname))) { res.writeHead(302, { Location: ask(url.pathname), 'Cache-Control': 'no-store' }); return res.end(); }
      return reply(res, 401, { error: 'porte' });
    }
    if (!['GET', 'HEAD'].includes(req.method) && foreign(req, dest)) return reply(res, 403, { error: 'origine' });
    if (sideways(req, dest)) return reply(res, 403, { error: 'origine' });
    if (forbidden(req.method, url.pathname)) return reply(res, 403, { error: 'Impossible sur le serveur : la synchro et l’arrêt se règlent sur ton ordinateur.' });
    return proxy(req, res, dest);
  };
  const server = http.createServer((req, res) => {
    // une erreur (disque plein, réponse invalide) ne ferme jamais la porte
    try { handle(req, res); } catch (e) { console.error('porte', e.message); if (res.headersSent) res.destroy(); else reply(res, 500, { error: 'interne' }); }
  });
  server.on('upgrade', (req, sock, head) => {
    prune();
    sock.on('error', () => sock.destroy());
    const dest = destOf(String(req.headers.host || '').toLowerCase()), id = dest && sessionOf(req, dest);
    if (!id || req.method !== 'GET' || String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || req.headers.origin !== dest.origin || !req.url.startsWith('/ws?')) { sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    const free = hold(dest, 'sockets'); if (!free) { sock.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); return; }
    sock.on('close', free);
    // relié seulement après un vrai accord WebSocket. Relier plus tôt laissait un espace hostile répondre 200 : le serveur web gardait alors la
    // connexion pour la demande suivante, celle de quelqu'un d'autre, cookie compris
    const no = (u, why) => { u?.destroy(); if (sock.writable) sock.end(`HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); sock.destroySoon?.(); if (why) console.error('porte : temps réel refusé,', why); };
    const wanted = crypto.createHash('sha1').update(String(req.headers['sec-websocket-key'] || '') + WS_GUID).digest('base64'); // NOSONAR SHA-1 imposé par la norme WebSocket (Sec-WebSocket-Accept, RFC 6455), ne protège aucun secret
    const r = http.request({ ...dest.up, method: 'GET', path: req.url, agent: false, timeout: WAKE_MS, headers: { ...forward(req), connection: 'Upgrade', upgrade: 'websocket' } }); // NOSONAR destination fixe, pas choisie par le visiteur
    r.on('response', u => no(u.socket, `réponse ${u.statusCode}`)); r.on('timeout', () => r.destroy(new Error('trop long'))); r.on('error', e => no(null, e.message));
    r.on('upgrade', (u, up2, first) => {
      up2.on('error', () => sock.destroy());
      // l'espace a pu être retiré, ou son adresse donnée à quelqu'un d'autre, pendant l'attente du réveil : relu ici
      const still = destOf(String(req.headers.host || '').toLowerCase()), same = still?.k === dest.k && still.up.host === dest.up.host && still.up.port === dest.up.port;
      if (!same || u.statusCode !== 101 || String(u.headers.upgrade || '').toLowerCase() !== 'websocket' || u.headers['sec-websocket-accept'] !== wanted || !sessionOf(req, dest)) { no(up2, 'accord invalide'); return; }
      const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${wanted}`, ...['sec-websocket-protocol', 'sec-websocket-extensions'].filter(k => u.headers[k]).map(k => `${k}: ${u.headers[k]}`)];
      up2.setTimeout(0); sock.write(lines.join('\r\n') + '\r\n\r\n'); if (first.length) sock.write(first); if (head.length) up2.write(head);
      up2.pipe(sock); sock.pipe(up2); up2.on('close', () => sock.destroy()); sock.on('close', () => up2.destroy());
    });
    if (!live.has(id)) live.set(id, new Set());
    live.get(id).add(sock);
    sock.on('close', () => { r.destroy(); live.get(id)?.delete(sock); });
    r.end();
  });
  // Certificats à la demande : le serveur web demande ici, avant d'en faire créer un, si l'adresse est celle d'un espace ouvert. Prise à part, sur la
  // boucle locale, jamais relayée : personne d'autre ne peut l'interroger, ni faire créer un certificat pour un nom au hasard
  server.ask = http.createServer((req, res) => {
    let d = ''; try { d = new URL(req.url, 'http://x').searchParams.get('domain') || ''; } catch { /* refusé */ }
    const yes = req.method === 'GET' && !req.headers['x-real-ip'] && !req.headers['x-forwarded-for'] && spaces().some(x => x.name === d);
    res.writeHead(yes ? 200 : 404, { 'Cache-Control': 'no-store' }); res.end();
  });
  server.requestTimeout = 30 * 60e3; // envoi d'un projet (5 min par défaut)
  const timer = setInterval(() => { prune(); sweep().catch(e => console.error('porte', e.message)); }, o.sweepMs || 60e3); timer.unref(); // connexions en direct coupées à la fin de leur accès
  server.on('close', () => clearInterval(timer));
  return server;
}

module.exports = { createPorte, forbidden, readSpaces, COOKIE };

if (require.main === module) {
  const e = process.env;
  for (const k of ['LOGIN_URL', 'APP_URL', 'CHECK_URL', 'KEYS_FILE', 'UPSTREAM_HOST', 'UPSTREAM_PORT']) if (!e[k]) { console.error(`variable manquante : ${k}`); process.exit(1); }
  const porte = createPorte({ loginUrl: e.LOGIN_URL, loginAlso: e.LOGIN_ALSO, appUrl: e.APP_URL, appOld: e.APP_OLD, checkUrl: e.CHECK_URL, keysFile: e.KEYS_FILE, spacesFile: e.SPACES_FILE, iconFile: e.ICON_FILE || '/opt/kalyxo/courant/public/icon.png', upstreamHost: e.UPSTREAM_HOST, upstreamPort: e.UPSTREAM_PORT, stateFile: path.join(e.STATE_DIRECTORY || '.', 'acces.json') });
  if (e.SPACES_FILE) porte.ask.listen(Number(e.ASK_PORT) || 7894, '127.0.0.1');
  porte.listen(Number(e.PORT) || 7891, '127.0.0.1', () => console.log('porte prête'));
}
