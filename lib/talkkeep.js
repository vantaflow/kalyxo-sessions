'use strict';
// Ordinateur : garde une copie des conversations du Kalyxo en ligne (lib/talkserve.js), pour que rien ne se perde quand le serveur n'a plus la place de les
// garder. Une à la fois, reprise à l'octet près après une coupure, relue sur le disque avant d'être prouvée. Rangées à part, dans les données de Kalyxo, et
// pas dans le dossier de Claude : elles y compteraient une seconde fois dans la consommation, et passeraient pour des conversations d'ici.
// Ici, rien n'est jamais effacé : une copie remplacée par une autre qui n'en est pas la suite reste à côté (« .ancien »).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), store = require('./store');
const { ID, okPath, hashFile, sumOf, manifest } = require('./talkfiles'), { tailHash } = require('./serverfiles');

const ROOM = 2 * 1024 ** 3, PASS = 500 * 1024 ** 2, MAX = 2 * 1024 * 1024, LIST = 32 * 1024 * 1024; // place laissée libre ; reçu au plus par passage ; un morceau
const exists = f => fs.existsSync(f), text = (v, n) => String(v || '').replace(/\p{Cc}/gu, ' ').slice(0, n), array = v => (Array.isArray(v) ? v : []);
const names = d => { try { return fs.readdirSync(d); } catch { return []; } };
const freeAt = dir => { try { const d = fs.statfsSync(dir); return d.bavail * d.bsize; } catch { return Infinity; } };
// liste donnée par le serveur : tout est vérifié avant d'écrire quoi que ce soit ici
function checked(r, id) {
  const files = array(r?.files).slice(0, 20000), seen = new Set(files.map(f => String(f?.path).toLowerCase()));
  const ok = files.every(f => okPath(f?.path, id) && Number.isSafeInteger(f.size) && f.size >= 0 && /^[0-9a-f]{64}$/.test(f.sha256 || ''));
  if (!ok || seen.size !== files.length || !seen.has(`${id}.jsonl`) || sumOf(files) !== r.sum) throw new Error('réponse inattendue du serveur');
  return files;
}
// octets d'une réponse, coupée dès qu'elle dépasse ce qui était demandé
async function bytesOf(r, max) {
  const out = []; let n = 0;
  for await (const b of r.body) {
    n += b.length; if (n > max) throw new Error('réponse inattendue du serveur');
    out.push(b);
  }
  return Buffer.concat(out);
}

// deps : { call, computer() → identifiant stable, name() → nom de la machine, ready() → ce compte a un Kalyxo en ligne }
module.exports = function talkkeep(ctx, { call, computer, name, ready, chunk = MAX }) {
  const DIR = path.join(ctx.DATA, 'conversations-en-ligne'), CARDS = path.join(DIR, 'fiches');
  // une fiche par conversation : { title, cwd, branch, lastPrompt, mtime, sum, files: { chemin: taille }, hidden, gone }. Illisible : elle seule est refaite
  const cards = new Map();
  for (const n of names(CARDS)) {
    const id = n.slice(0, -5), c = n.endsWith('.json') && ID.test(id) ? store.load(path.join(CARDS, n), null) : null;
    if (c?.files && typeof c.files === 'object') cards.set(id, c);
  }
  function save(id, card) {
    cards.set(id, card); fs.mkdirSync(CARDS, { recursive: true, mode: 0o700 });
    store.write(path.join(CARDS, `${id}.json`), JSON.stringify(card), { flush: true });
  }
  const at = p => path.join(DIR, ...p.split('/')), url = (id, what) => `/api/server/talks/${id}/${what}`, say = (id, e) => console.error('[conversations en ligne]', id.slice(0, 8), e.message);
  const on = () => ctx.getSettings?.().keepOnline !== false && !ctx.isWiping?.();
  let busy = false, spent = 0, full = false;

  const sizeAt = f => { try { return fs.statSync(f, { throwIfNoEntry: false })?.size ?? -1; } catch { return -1; } };
  const same = async (file, f) => sizeAt(file) === f.size && await hashFile(file) === f.sha256;
  // tous ses fichiers sont encore là, à leur taille, et c'est bien la version prouvée (sum) : sinon elle est refaite, même si le serveur la croit gardée
  const whole = (id, sum) => { const c = cards.get(id); return !!c && c.sum === sum && Object.entries(c.files).every(([p, size]) => okPath(p, id) && sizeAt(at(p)) === size); };
  // pour commencer : une réception coupée, sinon la copie d'avant, sinon le fichier de Claude s'il est ici ; fresh : rien
  async function begin(id, f, part, fresh) {
    fs.mkdirSync(path.dirname(part), { recursive: true, mode: 0o700 });
    if (fresh || !exists(part)) {
      const mine = ctx.conversationHidden?.(id) ? '' : ctx.transcriptPath(id), from = fresh ? '' : [at(f.path), mine && path.join(path.dirname(mine), ...f.path.split('/'))].find(x => x && exists(x));
      if (from) { await fs.promises.copyFile(from, part); fs.chmodSync(part, 0o600); } else fs.writeFileSync(part, '', { mode: 0o600 });
    }
    if (fs.statSync(part).size > f.size) fs.truncateSync(part, f.size); // d'ici, elle a pu continuer : son début suffit
    return fs.statSync(part).size;
  }
  // un morceau ; null : ce qui est ici n'est pas le début de la sienne
  async function piece(id, f, part, from) {
    const q = new URLSearchParams({ path: f.path, from, max: chunk, tail: from ? tailHash(part, from) : '' });
    try { return await bytesOf(await call('GET', `${url(id, 'file')}?${q}`, { raw: true, timeout: 120000 }), Math.min(chunk, f.size - from)); } catch (e) {
      if (e.http !== 409 || !from) throw e;
      return null;
    }
  }
  // reçoit un fichier à côté, à la suite de ce qui est déjà là
  async function receive(id, f, part, fresh) {
    let from = await begin(id, f, part, fresh), again = false;
    while (from < f.size) {
      if (!on()) throw Object.assign(new Error('arrêt demandé'), { stop: true });
      const b = await piece(id, f, part, from); // eslint-disable-line no-await-in-loop -- un morceau après l'autre
      if (!b) {
        if (again) throw new Error('copie abîmée en route'); // au prochain passage, jamais en boucle
        fs.truncateSync(part, 0); from = 0; again = true; continue;
      }
      if (!b.length) throw new Error('réponse inattendue du serveur');
      fs.appendFileSync(part, b); from += b.length; spent += b.length;
    }
  }
  async function keepFile(id, f) {
    const to = at(f.path), part = path.join(DIR, '.reception', id, crypto.createHash('sha256').update(f.path).digest('hex').slice(0, 32));
    if (await same(to, f)) return;
    await receive(id, f, part, false);
    if (!await same(part, f)) await receive(id, f, part, true); // ce qui était ici avait la bonne taille, pas le bon contenu : tout depuis le début, une fois
    if (!await same(part, f)) { fs.rmSync(part, { force: true }); throw new Error('copie différente de celle du serveur'); }
    const fh = await fs.promises.open(part, 'r+'); try { await fh.sync(); } finally { await fh.close(); } // vraiment sur le disque avant d'être prouvée
    const old = fs.statSync(to, { throwIfNoEntry: false });
    if (old && await hashFile(part, old.size) !== await hashFile(to)) fs.renameSync(to, `${to}.${Date.now()}.ancien`);
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 }); fs.renameSync(part, to);
  }
  async function one(h) {
    const id = h.id, r = await call('GET', url(id, 'files'), { timeout: 120000, max: LIST }), files = checked(r, id);
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    if (freeAt(DIR) < files.reduce((n, f) => n + f.size, 0) + ROOM) { full = true; throw new Error('pas assez de place sur cet ordinateur'); }
    for (const f of files) await keepFile(id, f); // eslint-disable-line no-await-in-loop -- un fichier à la fois
    fs.rmSync(path.join(DIR, '.reception', id), { recursive: true, force: true }); // vide : tout est à sa place
    const { sum } = await manifest(DIR, files.map(f => f.path)); // relue sur le disque
    if (sum !== r.sum) throw new Error('copie différente de celle du serveur');
    save(id, { title: text(h.title, 120), cwd: text(h.cwd, 400), branch: text(h.branch, 200), lastPrompt: text(h.lastPrompt, 200), mtime: Number(h.mtime) || 0, sum, files: Object.fromEntries(files.map(f => [f.path, f.size])),
      hidden: cards.get(id)?.hidden, gone: h.gone === true || undefined });
    await call('POST', '/api/server/talks/proof', { body: JSON.stringify({ v: 1, by: computer(), name: name(), talk: id, sum }) });
  }
  // ce que le serveur propose, et les copies à cacher (jamais effacées) : verrouillée là-bas, ou repartie sur un autre ordinateur, où elle continue.
  // Une copie cachée n'est remontrée que si le serveur la redonne lui-même : « pas dans la liste » ne veut pas dire déverrouillée.
  // null : il n'a pas encore relu ses verrous, on ne sait rien
  async function look(timeout = 120000) {
    const r = await call('GET', `/api/server/talks/keep?by=${computer()}`, { timeout, max: LIST });
    if (r.later) return null;
    const talks = array(r.talks).filter(h => ID.test(h?.id || '')), given = new Map(talks.map(h => [h.id, h])), locked = new Set(array(r.locked)), gone = new Set(array(r.gone));
    for (const [id, c] of cards) {
      const h = given.get(id), hidden = locked.has(id) || (!h && c.hidden === true), left = h ? h.gone === true : gone.has(id) || c.gone === true;
      if (hidden === (c.hidden === true) && left === (c.gone === true)) continue;
      try { save(id, { ...c, hidden: hidden || undefined, gone: left || undefined }); } catch (e) { say(id, e); } // cachée en mémoire de toute façon
    }
    return talks;
  }
  // faux : plus de réseau, ou arrêt demandé ; la suite au prochain passage
  async function tryOne(h) {
    try { await one(h); return true; } catch (e) {
      if (!e.http && !e.stop) say(h.id, e);
      return e.name !== 'TimeoutError' && !e.cause && !e.stop;
    }
  }
  async function pass() {
    if (busy || !on()) return;
    busy = true; spent = 0; full = false;
    try {
      const todo = (await ready() && await look() || []).filter(h => h.need === true || !whole(h.id, h.sum)).sort((a, b) => a.mtime - b.mtime); // les plus anciennes d'abord
      for (const h of todo) if (!on() || spent > PASS || !await tryOne(h)) return; // eslint-disable-line no-await-in-loop -- une conversation à la fois
    } catch (e) { if (e.code !== 404) console.error('[conversations en ligne]', e.message); } finally { busy = false; } // 404 : serveur pas encore à jour
  }
  // copie qui peut être montrée, sinon '' ; verrouillée ici compte aussi
  const fileOf = id => { const c = cards.get(id), f = at(`${id}.jsonl`); return c && !c.hidden && !c.gone && !ctx.conversationHidden?.(id) && exists(f) ? f : ''; };
  // reprise d'une conversation que le serveur n'a plus : sa copie, avec son dossier, là où Claude la cherche ; la copie gardée reste
  function place(id, dir) {
    const from = fileOf(id), sub = path.join(DIR, id), to = path.join(dir, `${id}.jsonl`); if (!from) return false;
    fs.mkdirSync(dir, { recursive: true });
    if (exists(sub)) fs.cpSync(sub, path.join(dir, id), { recursive: true, force: false, filter: f => !f.endsWith('.ancien') });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); return true;
  }
  const view = ([id, { title, cwd, branch, lastPrompt, mtime }]) => ({ id, title, cwd, branch, lastPrompt, mtime });
  return { pass, look, place, fileOf, full: () => full, copies: () => [...cards].filter(([id]) => fileOf(id)).map(view) };
};
