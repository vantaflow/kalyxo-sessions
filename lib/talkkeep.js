'use strict';
// Ordinateur : garde une copie des conversations du Kalyxo en ligne (lib/talkserve.js), pour que rien ne se perde quand le serveur n'a plus la place de les
// garder. Une à la fois, reprise à l'octet près après une coupure, relue sur le disque avant d'être prouvée. Rangées à part, dans les données de Kalyxo, et
// pas dans le dossier de Claude : elles y compteraient une seconde fois dans la consommation, et passeraient pour des conversations d'ici.
// Ici, rien n'est jamais effacé : une copie remplacée par une autre qui n'en est pas la suite reste à côté (« .ancien »).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { ID, okPath, hashFile, sumOf, manifest, readJson, writeJson } = require('./talkfiles'), { tailHash } = require('./serverfiles');

const ROOM = 2 * 1024 ** 3, PASS = 500 * 1024 ** 2, MAX = 8 * 1024 * 1024; // place laissée libre ; reçu au plus par passage
const exists = f => fs.existsSync(f), text = (v, n) => String(v || '').replace(/\p{Cc}/gu, ' ').slice(0, n);
const freeAt = dir => { try { const d = fs.statfsSync(dir); return d.bavail * d.bsize; } catch { return Infinity; } };
// liste donnée par le serveur : tout est vérifié avant d'écrire quoi que ce soit ici
function checked(r, id) {
  const files = Array.isArray(r?.files) ? r.files.slice(0, 20000) : [], names = new Set(files.map(f => String(f?.path).toLowerCase()));
  const ok = files.every(f => okPath(f?.path, id) && Number.isSafeInteger(f.size) && f.size >= 0 && /^[0-9a-f]{64}$/.test(f.sha256 || ''));
  if (!ok || names.size !== files.length || !names.has(`${id}.jsonl`) || sumOf(files) !== r.sum) throw new Error('réponse inattendue du serveur');
  return files;
}

// deps : { call, computer() → identifiant stable, name() → nom de la machine, ready() → ce compte a un Kalyxo en ligne }
module.exports = function talkkeep(ctx, { call, computer, name, ready, chunk = MAX }) {
  const DIR = path.join(ctx.DATA, 'conversations-en-ligne'), LIST = path.join(DIR, 'liste.json'), list = readJson(LIST); // { conversation: { title, cwd, …, hidden } }
  const at = p => path.join(DIR, ...p.split('/')), url = (id, what) => `/api/server/talks/${id}/${what}`;
  const on = () => ctx.getSettings?.().keepOnline !== false && !ctx.isWiping?.();
  let busy = false, spent = 0;

  const same = async (file, f) => { const st = fs.statSync(file, { throwIfNoEntry: false }); return !!st && st.size === f.size && await hashFile(file) === f.sha256; };
  // ce qui est déjà là pour commencer : une réception coupée, sinon la copie d'avant, sinon rien
  function begin(f, part) {
    fs.mkdirSync(path.dirname(part), { recursive: true, mode: 0o700 });
    if (!exists(part) && exists(at(f.path))) fs.copyFileSync(at(f.path), part);
    if (!exists(part)) fs.writeFileSync(part, '', { mode: 0o600 });
    if (fs.statSync(part).size > f.size) fs.truncateSync(part, 0);
    return fs.statSync(part).size;
  }
  // un morceau ; null : ce qui est ici n'est pas le début de la sienne
  async function piece(id, f, part, from) {
    const q = new URLSearchParams({ path: f.path, from, max: chunk, tail: from ? tailHash(part, from) : '' });
    try { return Buffer.from(await (await call('GET', `${url(id, 'file')}?${q}`, { raw: true, timeout: 120000 })).arrayBuffer()); } catch (e) {
      if (e.http !== 409 || !from) throw e;
      return null;
    }
  }
  // reçoit un fichier à côté, à la suite de ce qui est déjà là
  async function receive(id, f, part) {
    let from = begin(f, part), again = false;
    while (from < f.size) {
      const b = await piece(id, f, part, from); // eslint-disable-line no-await-in-loop -- un morceau après l'autre
      if (!b) {
        if (again) throw new Error('copie abîmée en route'); // au prochain passage, jamais en boucle
        fs.truncateSync(part, 0); from = 0; again = true; continue;
      }
      if (!b.length || from + b.length > f.size) throw new Error('réponse inattendue du serveur');
      fs.appendFileSync(part, b); from += b.length; spent += b.length;
    }
  }
  async function keepFile(id, f) {
    const to = at(f.path), part = path.join(DIR, '.reception', id, crypto.createHash('sha256').update(f.path).digest('hex').slice(0, 32));
    if (await same(to, f)) return;
    await receive(id, f, part);
    if (!await same(part, f)) { fs.rmSync(part, { force: true }); throw new Error('copie différente de celle du serveur'); }
    const fh = await fs.promises.open(part, 'r+'); try { await fh.sync(); } finally { await fh.close(); } // vraiment sur le disque avant d'être prouvée
    const old = fs.statSync(to, { throwIfNoEntry: false });
    if (old && await hashFile(part, old.size) !== await hashFile(to)) fs.renameSync(to, `${to}.${Date.now()}.ancien`);
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 }); fs.renameSync(part, to);
  }
  const prove = (id, sum) => call('POST', '/api/server/talks/proof', { body: JSON.stringify({ v: 1, by: computer(), name: name(), talk: id, sum }) });
  // la conversation d'ici est-elle déjà la même ? Alors rien à copier
  async function already(id, files, sum) {
    const f = list[id] ? '' : ctx.transcriptPath(id); if (!f) return false;
    const dir = path.dirname(f);
    return files.every(x => fs.statSync(path.join(dir, x.path), { throwIfNoEntry: false })?.size === x.size) && (await manifest(dir, files.map(x => x.path))).sum === sum;
  }
  async function one(h) {
    const r = await call('GET', url(h.id, 'files'), { timeout: 120000, max: 32 * 1024 * 1024 }), files = checked(r, h.id), paths = files.map(f => f.path);
    if (await already(h.id, files, r.sum)) { await prove(h.id, r.sum); return; }
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    if (freeAt(DIR) < files.reduce((n, f) => n + f.size, 0) + ROOM) throw new Error('pas assez de place sur cet ordinateur');
    for (const f of files) await keepFile(h.id, f); // eslint-disable-line no-await-in-loop -- un fichier à la fois
    fs.rmSync(path.join(DIR, '.reception', h.id), { recursive: true, force: true }); // vide : tout est à sa place
    const { sum } = await manifest(DIR, paths); // relue sur le disque
    if (sum !== r.sum) throw new Error('copie différente de celle du serveur');
    list[h.id] = { title: text(h.title, 120), cwd: text(h.cwd, 400), branch: text(h.branch, 200), lastPrompt: text(h.lastPrompt, 200), mtime: Number(h.mtime) || 0 };
    writeJson(LIST, list);
    await prove(h.id, sum);
  }
  // verrouillée en ligne après coup : sa copie d'ici n'est plus montrée, sans être effacée
  function hide(locked) {
    const ids = new Set(Array.isArray(locked) ? locked : []), moved = Object.keys(list).filter(id => !!list[id].hidden !== ids.has(id));
    for (const id of moved) if (ids.has(id)) list[id].hidden = true; else delete list[id].hidden;
    if (moved.length) writeJson(LIST, list);
  }
  // ce que le serveur propose ; cache aussitôt les copies de celles qui y sont verrouillées
  async function look() {
    const r = await call('GET', `/api/server/talks/keep?by=${computer()}`, { timeout: 120000, max: 32 * 1024 * 1024 });
    if (r.later) return [];
    hide(r.locked);
    return Array.isArray(r.talks) ? r.talks : [];
  }
  // faux : plus de réseau, la suite au prochain passage
  async function tryOne(h) {
    try { await one(h); return true; } catch (e) {
      if (!e.http) console.error('[conversations en ligne]', h.id.slice(0, 8), e.message);
      return e.name !== 'TimeoutError' && !e.cause;
    }
  }
  async function pass() {
    if (busy || !on()) return;
    busy = true; spent = 0;
    try {
      const todo = await ready() ? (await look()).filter(h => ID.test(h?.id || '') && h.need === true).sort((a, b) => a.mtime - b.mtime) : []; // les plus anciennes d'abord
      for (const h of todo) if (!on() || spent > PASS || !await tryOne(h)) return; // eslint-disable-line no-await-in-loop -- une conversation à la fois
    } catch (e) { if (e.code !== 404) console.error('[conversations en ligne]', e.message); } finally { busy = false; } // 404 : serveur pas encore à jour
  }
  // reprise d'une conversation que le serveur n'a plus : sa copie, avec son dossier, là où Claude la cherche ; la copie gardée reste
  function place(id, dir) {
    const from = fileOf(id), sub = path.join(DIR, id), to = path.join(dir, `${id}.jsonl`); if (!from) return false;
    fs.mkdirSync(dir, { recursive: true });
    if (exists(sub)) fs.cpSync(sub, path.join(dir, id), { recursive: true, force: false, filter: f => !f.endsWith('.ancien') });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); return true;
  }
  const fileOf = id => (Object.hasOwn(list, id) && !list[id].hidden && exists(at(`${id}.jsonl`)) ? at(`${id}.jsonl`) : '');
  return { pass, look, place, fileOf, copies: () => Object.keys(list).filter(fileOf).map(id => ({ id, ...list[id] })) };
};
