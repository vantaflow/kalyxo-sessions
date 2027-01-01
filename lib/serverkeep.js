'use strict';
// Une session, deux endroits. Reprise sur l'ordinateur (lib/serverlink.js), elle reste aussi sur le Kalyxo en ligne (lib/serverwork.js), en veille, et sa
// discussion y suit. Relancée là-bas, elle s'endort sur l'ordinateur : il termine sa réponse, envoie la fin et ce qui a changé, et le serveur la démarre.
// Jamais deux Claude à la fois : un seul côté a la main. L'ordinateur appelle toujours ; le serveur ne peut pas le joindre.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { git } = require('./git');
const { tailHash } = require('./serverfiles');
const { NAME: BORN } = require('./serverborn');
const T = require('./servertext');
const CID = /^[0-9a-f-]{36}$/, CHUNK = 4 * 1048576, BODY = 160 * 1048576, FRESH = Number(process.env.CSM_FRESH_MS) || 25e3; // FRESH : ordinateur vu il y a moins que ça, il est là
const COPIES = 2; // versions du code gardées à côté, par session
const line = (v, n) => String(v || '').replace(/\p{C}/gu, ' ').trim().slice(0, n);
const treeOf = async dir => (await git(dir, ['rev-parse', '-q', '--verify', 'HEAD^{tree}'], { allowFail: true })).out.trim();

const count = v => Number.isSafeInteger(v) && v >= 0;
// corps d'une demande ; null : trop gros
async function bodyOf(req) {
  const chunks = []; let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > BODY) return null;
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
// ajouté en entier, ou pas du tout (disque plein) ; size : taille d'avant
function append(file, data, size) {
  try { fs.appendFileSync(file, data, { mode: 0o600 }); } catch (e) {
    if (fs.existsSync(file)) fs.truncateSync(file, size);
    throw e;
  }
}
// copie complète arrivée : elle prend la place, l'ancienne est gardée à côté
function swap(from, file, known) {
  if (known) fs.renameSync(file, `${file}.${Date.now()}.ancien`);
  fs.renameSync(from, file);
}
// ne garde que les versions les plus récentes de cette marque
function trim(dir, mark) {
  const all = fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => x.startsWith(mark)).sort((a, b) => b.localeCompare(a)) : [];
  for (const x of all.slice(COPIES)) fs.rmSync(path.join(dir, x), { recursive: true, force: true });
}

// ------------------------------------------------------------------ serveur
// works[id].home = { name, at, seen, busy, want, why } : l'ordinateur a la main ; la session d'ici dort (s.homeOn, en pause)
function keepOnServer(ctx, { works, save, live, talkOf, receive, root, error }) {
  // redémarrage : ordinateurs crus présents le temps de repasser ; envois coupés jetés ; session marquée ailleurs sans l'être : libre
  for (const w of Object.values(works)) if (w.home) { w.home.seen = Date.now(); delete w.home.leaving; delete w.home.landing; }
  try { for (const n of fs.readdirSync(root)) if (n.startsWith('.recu-')) fs.rmSync(path.join(root, n), { recursive: true, force: true }); } catch { /* pas encore de projets */ }
  try { for (const n of fs.readdirSync(ctx.DATA)) if (n.startsWith('retour-')) fs.rmSync(path.join(ctx.DATA, n), { recursive: true, force: true }); } catch { /* rien */ } // retours coupés par une mise à jour
  setTimeout(() => { for (const s of ctx.sessions.values()) if (s.homeOn && !homeFor(s)) { delete s.homeOn; ctx.persist(); } }, 3000).unref();
  const { route, json, readBody, sessions, persist, broadcast, publicView } = ctx;
  const show = s => { persist(); broadcast({ t: 'session', s: publicView(s) }); };
  const moving = h => !!h.landing || Date.now() - (h.leaving || 0) < FRESH; // l'ordinateur est en train de la rendre ; landing : reçue, en cours de rangement
  const homeOf = id => (Object.hasOwn(works, id) ? works[id].home : null);
  // session d'ici → son travail : même identifiant, ou née ici (works[id].session)
  const workOf = s => (Object.hasOwn(works, s.id) ? s.id : Object.keys(works).find(id => works[id].home && works[id].session === s.id) || '');
  const homeFor = s => homeOf(workOf(s));
  // rendu après « Reprendre ici » : gardée, endormie. trees : code tel qu'il est ici, pour ne renvoyer que ce qui aura changé
  async function park(id, name) {
    const s = live(id), w = works[id];
    if (!w.home) {
      if (s.pty) await ctx.pauseAndSave(s, { wait: false });
      if (s.pty) throw error(409, 'Claude ne s’est pas encore arrêté sur le serveur : relance « Reprendre ici »');
      s.wantRun = false; s.paused = true; s.homeOn = line(name, 60) || 'ordinateur'; delete s.sleeping;
      w.home = { name: s.homeOn, at: Date.now(), seen: Date.now() };
      delete w.ending;
      if (w.born) w.session = s.id;
      save(); show(s);
    }
    const trees = {};
    for (const r of w.repos) trees[r.name] = await treeOf(path.join(w.dir, 'depots', r.name)).catch(() => '');
    return { kept: true, trees };
  }
  // la main revient ici ; code : pour une session née ici, le code de l'ordinateur, rangé à côté
  function here(id, code = '', left = '') {
    const s = live(id), w = works[id];
    delete w.home; if (!w.born) w.at = Date.now(); save(); // date de ce départ-ci (lib/serverfollow.js)
    delete s.homeOn; delete s.paused; s.tellNext = w.born ? T.HOME(s.cwd, code, left) : T.MOVED(w.dir); show(s);
    return ctx.restartSession(s);
  }
  // l'ordinateur passe toutes les quelques secondes : où en sont ses sessions gardées ici ? busy : ce qui l'empêche de la rendre (works : il répond,
  // asks : elle attend l'utilisateur, types : texte commencé, bg : commande en fond) ; leaving : il est en train de l'envoyer
  route('POST', /^\/api\/server\/homes$/, async ({ req, res }) => {
    const b = await readBody(req), out = {};
    for (const id of (Array.isArray(b.ids) ? b.ids : []).slice(0, 200).map(String)) {
      const h = homeOf(id), s = h && live(id);
      if (!s) { out[id] = { state: Object.hasOwn(works, id) && live(id) ? 'here' : 'gone' }; continue; }
      const busy = ['works', 'asks', 'types', 'bg'].find(k => k === b.busy?.[id]) || '', was = h.busy || '', back = Date.now() - h.seen > FRESH;
      const comes = Array.isArray(b.leaving) && b.leaving.includes(id), news = comes && !moving(h); // news : elle se met en route, l'écran le dit
      h.seen = Date.now(); h.busy = busy; if (comes) h.leaving = Date.now();
      out[id] = { state: h.landing ? 'landing' : 'home', want: !!h.want, sure: !!h.sure, watch: !s.lock && !!ctx.shown?.(s.id) };
      if (busy !== was || back || news) broadcast({ t: 'session', s: publicView(s) });
    }
    return json(res, 200, { sessions: out });
  });
  // écran de l'ordinateur, poussé tant que quelqu'un le regarde ici
  route('POST', /^\/api\/server\/work\/(\w+)\/screen$/, async ({ req, res, m }) => {
    const d = await readBody(req), h = homeOf(m[1]), s = h && live(m[1]), watch = !!s && !s.lock && !!ctx.shown?.(s.id);
    if (!watch) return json(res, 200, { watch });
    h.seen = Date.now(); const ok = ctx.farPush(s, d, h.name) !== false; // début inconnu ici : tout est redemandé
    return json(res, 200, { watch, ...(ok ? {} : { reset: true }) });
  });
  // écrire ici prend la main, comme entre ordinateurs ; false : ordinateur éteint, l'utilisateur choisit (« Reprendre ici »)
  ctx.homeTake = s => {
    const h = homeFor(s); if (!h || s.lock || (Date.now() - h.seen > FRESH && !moving(h))) return false;
    if (!moving(h)) { h.want = Date.now(); delete h.why; save(); show(s); }
    return true;
  };
  // suite de la discussion, écrite sur l'ordinateur : ajoutée à l'octet près, si la copie d'ici a bien le même début. total : tout est renvoyé depuis le
  // début, dans un fichier à part qui ne remplace celui d'ici qu'une fois complet. Une suite à la fois : elles tiennent en mémoire
  let turn = Promise.resolve();
  route('POST', /^\/api\/server\/work\/(\w+)\/mirror$/, async a => { const mine = turn.then(() => mirror(a)); turn = mine.catch(() => { }); await mine; });
  async function mirror({ req, res, m, url }) {
    const q = url.searchParams, conv = q.get('conv') || '', from = Number(q.get('from')), total = Number(q.get('total') || 0), data = await bodyOf(req);
    if (!data) return json(res, 413, { error: 'suite trop grosse' });
    const n = data.length, h = homeOf(m[1]), s = h && live(m[1]);
    if (!s) return json(res, 409, { error: 'la session n’est plus sur l’ordinateur' });
    if (!CID.test(conv) || !count(from) || !count(total) || (n && data.at(-1) !== 10)) return json(res, 400, { error: 'demande incomplète' });
    if ([...sessions.values()].some(x => x !== s && x.claudeSessionId === conv && x.pty)) return json(res, 409, { error: 'cette conversation est ouverte sur le serveur' });
    const w = works[m[1]], known = ctx.transcriptPath(conv), file = known || path.join(os.homedir(), '.claude', 'projects', (w.dir || s.cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${conv}.jsonl`), to = total ? `${file}.arrive` : file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (total && !from) fs.rmSync(to, { force: true });
    const size = fs.statSync(to, { throwIfNoEntry: false })?.size || 0;
    if (size !== from || (from && tailHash(to, from) !== q.get('tail'))) return json(res, 409, { error: 'divergé', size });
    append(to, data, size);
    if (total && from + n < total) { h.seen = Date.now(); return json(res, 200, { size: from + n }); }
    if (total) swap(to, file, !!known);
    h.seen = h.synced = Date.now(); w.last = conv;
    if (s.claudeSessionId !== conv) { s.claudeSessionId = conv; show(s); }
    save();
    return json(res, 200, { size: from + n });
  }
  // session née ici : son dossier sert peut-être à d'autres. Le code de l'ordinateur est rangé à côté, jamais mis dedans ; Claude compare. '' : rien reçu
  function setAside(s, id, inside) {
    const from = path.join(inside, 'depots', BORN); if (!fs.existsSync(from)) return '';
    const dir = path.join(root, '.ordinateur'), mark = `${id}-`, to = path.join(dir, `${mark}${Date.now()}`);
    fs.mkdirSync(dir, { recursive: true }); fs.renameSync(from, to); trim(dir, mark);
    return to;
  }
  // l'ordinateur s'est arrêté et rend la main : code changé (paquet) et preuve que la discussion d'ici est complète
  route('POST', /^\/api\/server\/work\/(\w+)\/leave$/, async ({ req, res, m }) => {
    const id = m[1], h = homeOf(id), s = h && live(id), w = works[id];
    if (!s) { req.resume(); return json(res, w && live(id) ? 200 : 404, w && live(id) ? { here: true, ignored: true } : { error: 'cette session n’est plus sur le serveur' }); }
    if (h.landing) { req.resume(); return json(res, 409, { error: 'elle est déjà en train d’arriver' }); }
    if (ctx.folderBring?.(w.dir || s.cwd)) { req.resume(); return json(res, 409, { error: 'son projet revient de Google Drive : réessaie dans quelques minutes' }); } // rangé : un dossier recréé ici serait incomplet
    const other = !w.born && ctx.workNeighbour?.(w.dir, id, true); // le code reçu prendrait la place de celui où elle écrit
    if (other) { req.resume(); return json(res, 409, { error: `la session « ${line(other.name, 60)} » travaille en ligne dans ce projet : mets-la en pause d’abord` }); }
    h.landing = true; const tmp = fs.mkdtempSync(path.join(root, '.recu-'));
    try {
      const { sent, inside } = await receive(req, tmp), file = ctx.transcriptPath(talkOf(s, w)), p = sent.proof || {};
      if (!file || p.id !== s.claudeSessionId || p.size !== fs.statSync(file).size || (p.size && tailHash(file, p.size) !== p.tail)) throw new Error('la discussion n’est pas arrivée en entier');
      if (w.born) { void here(id, setAside(s, id, inside), line(sent.left, 200)).catch(e => console.error('[serveur] reprise', e.message)); return json(res, 200, { here: true }); }
      const past = path.join(root, '.anciens'), mark = `${path.basename(w.dir)}-avant-`, old = path.join(past, `${mark}${Date.now()}`);
      for (const r of (Array.isArray(sent.repos) ? sent.repos : []).filter(x => w.repos.some(y => y.name === x.name) && /^[0-9a-f]{40,64}$/.test(x.head || ''))) {
        const from = path.join(inside, 'depots', r.name), to = path.join(w.dir, 'depots', r.name); if (!fs.existsSync(from)) continue;
        if (fs.existsSync(to)) { fs.mkdirSync(old, { recursive: true }); fs.renameSync(to, path.join(old, r.name)); } // version d'ici : gardée à côté
        fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to);
        w.repos.find(y => y.name === r.name).head = r.head;
      }
      // versions remplacées par ces allers-retours : les deux dernières de cette session, le reste s'en va
      trim(past, mark);
      void here(id).catch(e => console.error('[serveur] reprise', e.message));
      return json(res, 200, { here: true });
    } catch (e) { return json(res, 400, { error: e.message }); } finally { delete h.landing; fs.rmSync(tmp, { recursive: true, force: true }); }
  });
  // l'ordinateur ne peut pas la rendre (fichier à confirmer…) : dit ici, la main reste là-bas
  route('POST', /^\/api\/server\/work\/(\w+)\/refuse$/, async ({ req, res, m }) => {
    const why = line((await readBody(req)).why, 200), h = homeOf(m[1]), s = h && live(m[1]); if (!s) return json(res, 200, {});
    delete h.want; delete h.sure; delete h.leaving; h.why = why; save(); show(s);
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
    const b = await readBody(req), s = sessions.get(m[1]), id = s ? workOf(s) : '', h = homeOf(id);
    if (s?.lock) throw error(423, 'session verrouillée');
    if (!h) return json(res, 409, { error: 'cette session n’est pas ouverte sur un ordinateur' });
    if (moving(h)) return json(res, 200, { waiting: true, moving: true }); // elle arrive : ni annulée, ni forcée
    if (b.cancel) { delete h.want; delete h.sure; save(); show(s); return json(res, 200, {}); }
    if (Date.now() - h.seen <= FRESH) {
      h.want = Date.now();
      if (b.sure) h.sure = true;
      delete h.why;
      save(); show(s);
      return json(res, 200, { waiting: true, busy: h.busy || '' });
    }
    if (!b.force) return json(res, 200, { off: true, name: h.name, seen: h.seen, synced: h.synced || h.at });
    await here(id);
    return json(res, 200, { started: true });
  });
  ctx.homeView = s => { const h = s.homeOn && homeFor(s); return h ? { name: h.name, on: Date.now() - h.seen <= FRESH || moving(h), busy: h.busy || '', want: !!h.want, sure: !!h.sure, moving: moving(h), why: h.why || '', synced: h.synced || h.at } : undefined; };
  // ordinateur éteint ou revenu : l'affichage suit
  const shown = new Map();
  setInterval(() => { for (const s of sessions.values()) if (s.homeOn) { const on = !!ctx.homeView(s)?.on; if (shown.get(s.id) !== on) { shown.set(s.id, on); broadcast({ t: 'session', s: publicView(s) }); } } }, 5000).unref();
  // session verrouillée sur l'ordinateur : ses copies de conversation d'ici s'en vont ; il a l'original
  function purge(id) {
    const s = live(id), w = works[id], all = new Set([s?.claudeSessionId, w?.last].filter(x => CID.test(x || '')));
    ctx.talkSealed?.([...all]); // les copies gardées par d'autres ordinateurs sont cachées aussi (lib/talkserve.js)
    for (const c of all) {
      const f = ctx.transcriptPath(c); if (!f) continue;
      for (const n of fs.readdirSync(path.dirname(f))) if (n.startsWith(`${c}.jsonl`)) fs.rmSync(path.join(path.dirname(f), n), { force: true });
    }
  }
  ctx.on?.('removed', s => { const id = workOf(s); if (homeOf(id)) { delete works[id]; save(); } });
  const isHome = (id, name) => works[id].home?.name === (line(name, 60) || 'ordinateur');
  const arriving = () => Object.values(works).filter(w => w.home && moving(w.home)).length; // sessions qu'un ordinateur est en train de rendre
  return { park, purge, isHome, arriving };
}
module.exports = { keepOnServer, treeOf, CHUNK, CID };
