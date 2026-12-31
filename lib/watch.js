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
    if (!s.pty) { json(res, 409, { error: 'session arrêtée' }); return null; }
    return s;
  };
  const key = s => [s.status, s.message, s.statusSince, s.cols, s.rows].join('|');
  route('GET', /^\/api\/peers\/watch$/, async ({ res, url }) => {
    const q = url.searchParams, s = find(res, q); if (!s) return;
    const from = num(q.get('from')), born = String(s.spawnAt || 0), same = q.get('born') === born, fresh = () => !same || from === undefined || ctx.bufEnd(s) > from || q.get('key') !== key(s);
    if (!fresh()) await new Promise(done => {
      const set = wakers.get(s.id) || new Set(); wakers.set(s.id, set);
      let t = null; const end = () => { clearTimeout(t); set.delete(end); if (!set.size) wakers.delete(s.id); done(); };
      set.add(end); t = setTimeout(end, HOLD_MS); res.on('close', end);
    });
    await wait(CALM_MS); // sortie par paquets, pas caractère par caractère
    if (!s.pty) { json(res, 409, { error: 'session arrêtée' }); return; }
    const p = ctx.bufEnd(s), start = p - s.buf.length, next = same && from !== undefined && from >= start && from <= p && p - from <= MAX;
    json(res, 200, { d: next ? s.buf.slice(from - start) : s.buf.slice(-MAX), reset: !next, p, born, key: key(s), status: s.status, message: s.message || '', since: s.statusSince || 0, cols: s.cols || 0, rows: s.rows || 0 });
  });
  route('GET', /^\/api\/peers\/watch\/chat$/, async ({ res, url }) => {
    const s = find(res, url.searchParams); if (s) json(res, 200, await ctx.chatView(s, url.searchParams));
  });

  // ---------------------------------------------------------------- machine qui lit
  const on = new Map(); // id → { dev, view }
  const machineOf = s => (!s.pty && !s.lock && s.syncId && s.liveOn && (ctx.peerMachines?.() || []).find(m => m.name === s.liveOn)) || null;
  const text = (v, n) => String(v || '').replace(/\p{Cc}/gu, ' ').slice(0, n), size = (v, max) => (Number.isInteger(v) && v > 3 && v <= max ? v : 0);
  const STATES = new Set(['idle', 'working', 'attention', 'starting']);
  ctx.farView = s => (!s.pty && on.get(s.id)?.view) || undefined;
  const show = s => ctx.broadcast({ t: 'session', s: ctx.publicView(s) });
  async function follow(s, m) {
    const w = { dev: m.dev, view: null }; on.set(s.id, w);
    let from, born = '', seen = '', fails = 0;
    const stay = () => sessions.get(s.id) === s && machineOf(s)?.dev === m.dev && ctx.shown(s.id);
    while (stay()) {
      const q = new URLSearchParams({ uid: s.syncId, ...(from === undefined ? {} : { from: String(from), born, key: seen }) });
      let r = null; try { r = await ctx.peerCall(m.dev, 'GET', '/api/peers/watch?' + q, undefined, HOLD_MS + 10e3); } catch { /* coupure : nouvel essai */ }
      if (!stay()) break;
      if (r?.status !== 200 || typeof r.data?.d !== 'string') {
        if (w.view) { w.view = null; show(s); }
        if (++fails > 20 || r?.status === 404 || r?.status === 403) { await wait(15e3); } else await wait(Math.min(1000 * fails, 5000));
        from = undefined; continue;
      }
      const d = r.data; fails = 0;
      if (d.reset) { s.buf = ''; s.bufCut = 0; ctx.broadcast({ t: 'clear', id: s.id }); }
      from = Number(d.p) || 0; born = text(d.born, 40); seen = String(d.key || '').slice(0, 2000);
      const before = JSON.stringify(w.view);
      w.view = { on: m.name, status: STATES.has(d.status) ? d.status : 'idle', message: text(d.message, 300), since: Number(d.since) || 0, cols: size(d.cols, 1000), rows: size(d.rows, 500) };
      if (JSON.stringify(w.view) !== before) show(s); // avant le texte : le terminal prend la taille de l'autre écran
      if (d.d) ctx.sessionOut(s, d.d.slice(0, MAX));
    }
    if (on.get(s.id) === w) on.delete(s.id);
    if (w.view && sessions.has(s.id)) show(s);
  }
  // discussion du mode chat : lue là-bas pendant le direct
  ctx.farChat = async (s, q) => {
    const w = on.get(s.id); if (s.pty || !w?.view) return null;
    const p = new URLSearchParams({ uid: s.syncId }); for (const k of ['conv', 'after', 'before']) if (q.get(k)) p.set(k, q.get(k));
    try { const r = await ctx.peerCall(w.dev, 'GET', '/api/peers/watch/chat?' + p, undefined, 10e3); return r.status === 200 && Array.isArray(r.data?.items) ? r.data : null; } catch { return null; }
  };
  const look = () => { for (const s of sessions.values()) { if (on.has(s.id) || !ctx.shown(s.id)) continue; const m = machineOf(s); if (m) follow(s, m).catch(e => { on.delete(s.id); console.error('[direct]', s.name, e.message); }); } };
  ctx.watchLook = look;
  setInterval(look, 1000).unref?.();
};
