'use strict';
// Lecture en direct d'une session qui tourne sur un autre ordinateur du compte (lib/turn.js : une seule machine a la main, les autres lisent).
// Celui qui l'affiche demande la suite à l'autre par le tunnel chiffré des sessions entre machines (lib/remote) : la réponse attend qu'il y ait
// du nouveau. Lecture seule : écrire passe par la prise de main. Session verrouillée : jamais montrée. Personne ne la regarde : aucun échange.
const HOLD_MS = 20e3, CALM_MS = 80, MAX = 256 * 1024, UID = /^[\w-]{6,80}$/;
const wait = ms => new Promise(r => { setTimeout(r, ms).unref?.(); });
const num = v => (/^\d{1,15}$/.test(v || '') ? Number(v) : undefined);

module.exports = function watch(ctx) {
  const { route, json, sessions } = ctx;
  // ---------------------------------------------------------------- machine qui a la main
  const wakers = new Map(); // id → fonctions à appeler dès qu'il y a du nouveau
  const poke = s => { for (const f of wakers.get(s.id) || []) f(); };
  ctx.on?.('data', poke); ctx.watchPoke = poke;
  const find = (res, q) => {
    const s = UID.test(q.get('uid') || '') && [...sessions.values()].find(x => x.syncId === q.get('uid'));
    if (!s || s.lock) { json(res, 404, { error: 'session inconnue' }); return null; }
    if (ctx.getSettings?.().syncTranscripts === false) { json(res, 403, { error: 'conversations non synchronisées' }); return null; } // choix de l'utilisateur respecté
    if (!s.pty) { json(res, 409, { error: 'session arrêtée' }); return null; }
    return s;
  };
  const key = s => [s.status, s.message, s.statusSince, s.cols, s.rows].join('|');
  // attend du nouveau dans cette session, au plus HOLD_MS, ou le départ de celui qui lit
  const news = (s, res) => new Promise(done => {
    const set = wakers.get(s.id) || new Set();
    wakers.set(s.id, set);
    let timer = null;
    const end = () => {
      clearTimeout(timer); set.delete(end);
      if (!set.size) wakers.delete(s.id);
      done();
    };
    set.add(end); timer = setTimeout(end, HOLD_MS); res?.on('close', end);
  });
  const seen = s => s.pty && !s.lock && sessions.get(s.id) === s;
  // suite de l'écran depuis at { from, born, key } ; attend du nouveau, puis un instant (par paquets, pas caractère par caractère) ; null : arrêtée,
  // verrouillée ou retirée pendant l'attente
  async function screen(s, at, gone) {
    const from = num(at.from), born = String(s.spawnAt || 0), same = at.born === born;
    if (same && from !== undefined && ctx.bufEnd(s) <= from && at.key === key(s)) await news(s, gone);
    await wait(CALM_MS);
    if (!seen(s)) return null;
    const p = ctx.bufEnd(s), start = p - s.buf.length, next = same && from !== undefined && from >= start && from <= p && p - from <= MAX;
    return { d: next ? s.buf.slice(from - start) : s.buf.slice(-MAX), reset: !next, p, born, key: key(s), status: s.status, message: s.message || '', since: s.statusSince || 0, cols: s.cols || 0, rows: s.rows || 0 };
  }
  ctx.screenOf = screen;
  // réponse à celui qui lit, ordinateur (ci-dessous) ou application reliée au Kalyxo en ligne (lib/serverwork.js)
  ctx.watchServe = async (s, res, q) => {
    if (!seen(s)) { json(res, 409, { error: 'session arrêtée' }); return; }
    if ((wakers.get(s.id)?.size || 0) >= 8) { json(res, 429, { error: 'trop de lecteurs' }); return; }
    const r = await screen(s, { from: q.get('from'), born: q.get('born'), key: q.get('key') }, res);
    json(res, r ? 200 : 409, r || { error: 'session arrêtée' });
  };
  route('GET', /^\/api\/peers\/watch$/, async ({ res, url }) => {
    const s = find(res, url.searchParams);
    if (s) await ctx.watchServe(s, res, url.searchParams);
  });
  route('GET', /^\/api\/peers\/watch\/chat$/, async ({ res, url }) => {
    const s = find(res, url.searchParams);
    if (s) json(res, 200, await ctx.chatView(s, url.searchParams));
  });

  // ---------------------------------------------------------------- machine qui lit
  const on = new Map(); // id → { dev, view, get }
  // d'où la lire : un autre ordinateur, ou le Kalyxo en ligne où elle a été envoyée (conversation complète seulement)
  const peer = m => ({ dev: m.dev, name: m.name, get: (p, ms) => ctx.peerCall(m.dev, 'GET', '/api/peers/watch' + p, undefined, ms) });
  const online = s => ({ dev: 'enligne', name: 'Kalyxo en ligne', get: (p, ms) => ctx.serverCall('GET', `/api/server/work/${s.onServer.id}/watch${p}`, { timeout: ms, max: 4 * 1048576 }).then(data => ({ status: 200, data }), e => ({ status: e.code })) });
  const sourceOf = s => {
    if (s.onServer) return !s.pty && !s.lock && s.onServer.same && !s.onServer.split && ctx.serverCall ? online(s) : null;
    const m = machineOf(s); return m && peer(m);
  };
  const machineOf = s => (!s.pty && !s.lock && s.syncId && s.liveOn && (ctx.peerMachines?.() || []).find(m => m.name === s.liveOn)) || null;
  const text = (v, n) => String(v || '').replace(/\p{Cc}/gu, ' ').slice(0, n), size = (v, max) => (Number.isInteger(v) && v > 3 && v <= max ? v : 0);
  const STATES = new Set(['idle', 'working', 'attention', 'starting']);
  ctx.farView = s => (!s.pty && !s.lock && on.get(s.id)?.view) || undefined;
  const show = s => ctx.broadcast({ t: 'session', s: ctx.publicView(s) });
  const viewOf = (d, name) => ({ on: name, status: STATES.has(d.status) ? d.status : 'idle', message: text(d.message, 300), since: Number(d.since) || 0, cols: size(d.cols, 1000), rows: size(d.rows, 500) });
  function setView(s, w, view) {
    const changed = JSON.stringify(w.view) !== JSON.stringify(view);
    w.view = view;
    if (changed && sessions.has(s.id)) show(s);
  }
  // suite reçue : état d'abord (le terminal prend la taille de l'autre écran), texte ensuite ; rend où reprendre
  function receive(s, w, d, name) {
    s.farBuf = true; // écran d'une autre machine : jamais écrit sur ce disque (server.js saveScrollback)
    if (d.reset) { s.buf = ''; s.bufCut = 0; ctx.broadcast({ t: 'clear', id: s.id }); }
    setView(s, w, viewOf(d, name));
    if (d.d) ctx.sessionOut(s, d.d.slice(0, MAX));
    return { from: String(Number(d.p) || 0), born: text(d.born, 40), key: String(d.key || '').slice(0, 2000) };
  }
  const pauseFor = (r, fails) => (fails > 20 || r?.status === 404 || r?.status === 403 ? 15e3 : Math.min(1000 * fails, 5000));
  async function follow(s, m) {
    const w = { ...m, view: null }; on.set(s.id, w);
    let at = {}, fails = 0;
    const stay = () => sessions.get(s.id) === s && sourceOf(s)?.dev === m.dev && ctx.shown(s.id);
    const ask = () => m.get('?' + new URLSearchParams({ uid: s.syncId || '', ...at }), HOLD_MS + 10e3).catch(() => null); // coupure : nouvel essai
    while (stay()) {
      const r = await ask();
      if (!stay()) break;
      if (r?.status === 200 && typeof r.data?.d === 'string') { at = receive(s, w, r.data, m.name); fails = 0; await wait(CALM_MS); continue; }
      setView(s, w, null); at = {};
      await wait(pauseFor(r, ++fails));
    }
    if (on.get(s.id) === w) on.delete(s.id);
    if (w.view && sessions.has(s.id)) show(s);
  }
  // réponse d'une autre machine : champs attendus seulement ; la question en cours se répond là-bas
  const pos = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  const KINDS = new Set(['me', 'other', 'claude', 'think', 'tool', 'result', 'answers', 'note', 'out']), LONG = 400e3, str = v => String(v).slice(0, LONG);
  const count = (v, max) => (Number.isSafeInteger(v) && v >= 0 ? Math.min(v, max) : undefined);
  // un message : valeurs simples et bornées, les deux listes connues, rien d'autre (ni fichier, ni objet)
  function cleanItem(x) {
    const out = {};
    for (const [k, v] of Object.entries(x).slice(0, 40)) {
      if (typeof v === 'string') out[k] = str(v);
      else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    }
    if (Array.isArray(x.lines)) out.lines = x.lines.slice(0, 5000).filter(l => typeof l === 'string').map(str);
    if (Array.isArray(x.list)) out.list = x.list.slice(0, 50).filter(Array.isArray).map(([q, a]) => [str(q ?? ''), str(a ?? '')]);
    out.images = count(x.images, 20); out.line = count(x.line, Number.MAX_SAFE_INTEGER); delete out.files;
    return out;
  }
  const cleanChat = d => ({ conv: /^[\w-]{1,64}$/.test(d.conv || '') ? d.conv : '', ask: null, items: d.items.slice(-2000).filter(x => x && typeof x === 'object' && KINDS.has(x.k)).map(cleanItem), from: pos(d.from), to: pos(d.to), more: d.more === true });
  // discussion du mode chat : lue là-bas pendant le direct
  ctx.farChat = async (s, q) => {
    const w = on.get(s.id); if (s.pty || !w?.view || !w.get) return null;
    const p = new URLSearchParams({ uid: s.syncId || '' }); for (const k of ['conv', 'after', 'before']) if (q.get(k)) p.set(k, q.get(k));
    try { const r = await w.get('/chat?' + p, 10e3); return r.status === 200 && Array.isArray(r.data?.items) ? cleanChat(r.data) : null; } catch { return null; }
  };
  const look = () => {
    for (const s of sessions.values()) {
      const m = !on.has(s.id) && ctx.shown(s.id) ? sourceOf(s) : null;
      if (m) follow(s, m).catch(e => { on.delete(s.id); console.error('[direct]', s.name, e.message); });
    }
  };
  ctx.watchLook = look;
  // Kalyxo en ligne : il ne peut pas joindre l'ordinateur, qui lui pousse son écran tant que quelqu'un le regarde (lib/serverpc.js, lib/serverkeep.js)
  ctx.farPush = (s, d, name) => {
    if (s.pty || s.lock || typeof d?.d !== 'string') return true;
    if (!on.has(s.id) && !d.reset) return false;
    const w = on.get(s.id) || { dev: 'pousse', view: null }; on.set(s.id, w);
    receive(s, w, d, name);
    clearTimeout(w.quiet);
    w.quiet = setTimeout(() => {
      if (on.get(s.id) !== w) return;
      on.delete(s.id);
      if (sessions.has(s.id)) show(s);
    }, HOLD_MS + 15e3);
    w.quiet.unref?.();
    return true;
  };
  setInterval(look, 1000).unref?.();
};
