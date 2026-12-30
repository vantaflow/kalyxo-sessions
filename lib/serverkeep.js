'use strict';
// Une session, deux endroits. Reprise sur l'ordinateur (lib/serverlink.js), elle reste aussi sur le Kalyxo en ligne (lib/serverwork.js), en veille, et sa
// discussion y suit. Relancée là-bas, elle s'endort sur l'ordinateur : il termine sa réponse, envoie la fin et ce qui a changé, et le serveur la démarre.
// Jamais deux Claude à la fois : un seul côté a la main. L'ordinateur appelle toujours ; le serveur ne peut pas le joindre.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { git } = require('./git');
const { tailHash } = require('./serverfiles');
const T = require('./servertext');
const CID = /^[0-9a-f-]{36}$/, CHUNK = 4 * 1048576, BODY = 160 * 1048576, FRESH = Number(process.env.CSM_FRESH_MS) || 25e3; // FRESH : ordinateur vu il y a moins que ça, il est là
const line = (v, n) => String(v || '').replace(/\p{C}/gu, ' ').trim().slice(0, n);
const treeOf = async dir => (await git(dir, ['rev-parse', '-q', '--verify', 'HEAD^{tree}'], { allowFail: true })).out.trim();

// ------------------------------------------------------------------ serveur
// works[id].home = { name, at, seen, busy, want, why } : l'ordinateur a la main ; la session d'ici dort (s.homeOn, en pause)
function keepOnServer(ctx, { works, save, live, talkOf, receive, root, error }) {
  const { route, json, readBody, sessions, persist, broadcast, publicView } = ctx;
  const show = s => { persist(); broadcast({ t: 'session', s: publicView(s) }); };
  const homeOf = id => (Object.hasOwn(works, id) ? works[id].home : null);
  // rendu après « Reprendre ici » : gardée, endormie. trees : code tel qu'il est ici, pour ne renvoyer que ce qui aura changé
  async function park(id, name) {
    const s = live(id), w = works[id];
    if (!w.home) {
      if (s.pty) await ctx.pauseAndSave(s);
      s.wantRun = false; s.paused = true; s.homeOn = line(name, 60) || 'ordinateur'; delete s.sleeping;
      w.home = { name: s.homeOn, at: Date.now(), seen: Date.now() }; delete w.ending; save(); show(s);
    }
    const trees = {};
    for (const r of w.repos) trees[r.name] = await treeOf(path.join(w.dir, 'depots', r.name)).catch(() => '');
    return { kept: true, trees };
  }
  // la main revient ici ; asked : ce que Claude doit savoir de son déménagement
  function here(id) {
    const s = live(id), w = works[id];
    delete w.home; save();
    delete s.homeOn; delete s.paused; s.initialPrompt = T.MOVED(w.dir); show(s);
    return ctx.restartSession(s);
  }
  // l'ordinateur passe toutes les quelques secondes : où en sont ses sessions gardées ici ? busy : il finit une réponse avant de la rendre
  route('POST', /^\/api\/server\/homes$/, async ({ req, res }) => {
    const b = await readBody(req), out = {};
    for (const id of (Array.isArray(b.ids) ? b.ids : []).slice(0, 200).map(String)) {
      const h = homeOf(id), s = h && live(id);
      if (!s) { out[id] = { state: Object.hasOwn(works, id) && live(id) ? 'here' : 'gone' }; continue; }
      const busy = Array.isArray(b.busy) && b.busy.includes(id), was = !!h.busy, back = Date.now() - h.seen > FRESH;
      h.seen = Date.now(); h.busy = busy; out[id] = { state: 'home', want: !!h.want };
      if (busy !== was || back) broadcast({ t: 'session', s: publicView(s) });
    }
    return json(res, 200, { sessions: out });
  });
  // suite de la discussion, écrite sur l'ordinateur : ajoutée à l'octet près, si la copie d'ici a bien le même début. fresh : tout, depuis le début
  route('POST', /^\/api\/server\/work\/(\w+)\/mirror$/, async ({ req, res, m, url }) => {
    const q = url.searchParams, conv = q.get('conv') || '', from = Number(q.get('from')), chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > BODY) return json(res, 413, { error: 'suite trop grosse' }); chunks.push(c); }
    const data = Buffer.concat(chunks), h = homeOf(m[1]), s = h && live(m[1]);
    if (!s) return json(res, 409, { error: 'la session n’est plus sur l’ordinateur' });
    if (!CID.test(conv) || !Number.isSafeInteger(from) || from < 0 || (n && data.at(-1) !== 10)) return json(res, 400, { error: 'demande incomplète' });
    const w = works[m[1]]; let file = ctx.transcriptPath(conv);
    if (!file) { file = path.join(os.homedir(), '.claude', 'projects', w.dir.replace(/[^a-zA-Z0-9]/g, '-'), `${conv}.jsonl`); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '', { mode: 0o600 }); }
    const size = fs.statSync(file).size;
    if (q.get('fresh') === '1' && from === 0 && size) { fs.renameSync(file, `${file}.${Date.now()}.ancien`); fs.writeFileSync(file, '', { mode: 0o600 }); } else if (size !== from || (from && tailHash(file, from) !== q.get('tail'))) return json(res, 409, { error: 'divergé', size });
    fs.appendFileSync(file, data);
    h.seen = h.synced = Date.now(); w.last = conv;
    if (s.claudeSessionId !== conv) { s.claudeSessionId = conv; show(s); }
    save();
    return json(res, 200, { size: from + n });
  });
  // l'ordinateur s'est arrêté et rend la main : code changé (paquet) et preuve que la discussion d'ici est complète
  route('POST', /^\/api\/server\/work\/(\w+)\/leave$/, async ({ req, res, m }) => {
    const id = m[1], h = homeOf(id), s = h && live(id), w = works[id];
    if (!s) { req.resume(); return json(res, w && live(id) ? 200 : 404, w && live(id) ? { here: true } : { error: 'cette session n’est plus sur le serveur' }); }
    const tmp = fs.mkdtempSync(path.join(root, '.recu-'));
    try {
      const { sent, inside } = await receive(req, tmp), file = ctx.transcriptPath(talkOf(s, w)), p = sent.proof || {};
      if (!file || p.id !== s.claudeSessionId || p.size !== fs.statSync(file).size || (p.size && tailHash(file, p.size) !== p.tail)) throw new Error('la discussion n’est pas arrivée en entier');
      const old = path.join(root, '.anciens', `${path.basename(w.dir)}-${Date.now()}`);
      for (const r of (Array.isArray(sent.repos) ? sent.repos : []).filter(x => w.repos.some(y => y.name === x.name) && /^[0-9a-f]{40,64}$/.test(x.head || ''))) {
        const from = path.join(inside, 'depots', r.name), to = path.join(w.dir, 'depots', r.name); if (!fs.existsSync(from)) continue;
        if (fs.existsSync(to)) { fs.mkdirSync(old, { recursive: true }); fs.renameSync(to, path.join(old, r.name)); } // version d'ici : gardée à côté
        fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to);
        w.repos.find(y => y.name === r.name).head = r.head;
      }
      void here(id).catch(e => console.error('[serveur] reprise', e.message));
      return json(res, 200, { here: true });
    } catch (e) { return json(res, 400, { error: e.message }); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
  // l'ordinateur ne peut pas la rendre (fichier à confirmer…) : dit ici, la main reste là-bas
  route('POST', /^\/api\/server\/work\/(\w+)\/refuse$/, async ({ req, res, m }) => {
    const why = line((await readBody(req)).why, 200), h = homeOf(m[1]), s = h && live(m[1]); if (!s) return json(res, 200, {});
    delete h.want; h.why = why; save(); show(s);
    return json(res, 200, {});
  });
  // session fermée sur l'ordinateur : celle d'ici redevient libre, en pause
  route('POST', /^\/api\/server\/work\/(\w+)\/free$/, async ({ req, res, m }) => {
    await readBody(req); const h = homeOf(m[1]), s = h && live(m[1]);
    if (s) { delete works[m[1]].home; save(); delete s.homeOn; show(s); }
    return json(res, 200, {});
  });
  // l'utilisateur, ici : « Reprendre ici ». L'ordinateur est là : il est prévenu à son prochain passage. Sinon, seulement si l'utilisateur insiste
  route('POST', /^\/api\/server\/home\/(\w+)$/, async ({ req, res, m }) => {
    const b = await readBody(req), s = sessions.get(m[1]), h = s && homeOf(m[1]);
    if (s?.lock) throw error(423, 'session verrouillée');
    if (!h) return json(res, 409, { error: 'cette session n’est pas ouverte sur un ordinateur' });
    if (b.cancel) { delete h.want; save(); show(s); return json(res, 200, {}); }
    if (Date.now() - h.seen <= FRESH) { h.want = Date.now(); delete h.why; save(); show(s); return json(res, 200, { waiting: true }); }
    if (!b.force) return json(res, 200, { off: true, name: h.name, seen: h.seen, synced: h.synced || h.at });
    await here(m[1]);
    return json(res, 200, { started: true });
  });
  ctx.homeView = s => { const h = s.homeOn && homeOf(s.id); return h ? { name: h.name, on: Date.now() - h.seen <= FRESH, busy: !!h.busy, want: !!h.want, why: h.why || '', synced: h.synced || h.at } : undefined; };
  // ordinateur éteint ou revenu : l'affichage suit
  const shown = new Map();
  setInterval(() => { for (const s of sessions.values()) if (s.homeOn) { const on = !!ctx.homeView(s)?.on; if (shown.get(s.id) !== on) { shown.set(s.id, on); broadcast({ t: 'session', s: publicView(s) }); } } }, 5000).unref();
  ctx.on?.('removed', s => { if (homeOf(s.id)) { delete works[s.id]; save(); } });
  return { park };
}
module.exports = { keepOnServer, treeOf, CHUNK, CID };
