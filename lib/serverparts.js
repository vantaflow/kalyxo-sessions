'use strict';
// « Continuer sur le serveur » (lib/serverlink.js → lib/serverwork.js) : le paquet part en morceaux, plusieurs à la fois. Une seule connexion attend sans
// cesse la confirmation du serveur : avec la distance, elle plafonnait à 1 ou 2 Mo/s, même en fibre. Des connexions s'ajoutent tant que ça accélère :
// la ligne est remplie, quelle qu'elle soit. Un morceau perdu est renvoyé seul.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const PART = 2 * 1048576, PARTS = [262144, 16 * 1048576], LANES = 16, LANES_MAX = 64, RAMP_MS = 2000, TRIES = 4, OPEN = 3, KEEP_MS = 3600e3, SPARE = 2 * 1024 ** 3;
const wait = ms => new Promise(r => { setTimeout(r, ms); });
const lengthOf = (n, size, part) => Math.min(part, size - n * part);

// ---- ordinateur. call(méthode, chemin, options) de serverlink.js ; onSent(octets) après chaque morceau
// → corps à donner à /api/server/work, ou null : serveur pas encore à jour, à envoyer d'un seul tenant
async function sendParts(file, size, call, onSent = () => { }, part = PART) {
  const opened = await call('POST', '/api/server/parts', { body: JSON.stringify({ size, part }) }).catch(e => {
    if (e.code === 404) return null;
    throw e;
  });
  if (!opened) return null;
  const count = Math.ceil(size / part), hash = crypto.createHash('sha256'), fh = await fs.promises.open(file);
  let next = 0, stop = null, sent = 0, lanes = 0;
  async function put(n, body, left = TRIES) {
    try { await call('PUT', `/api/server/parts/${opened.id}/${n}`, { body, type: 'application/octet-stream', timeout: 5 * 60e3 }); } catch (e) {
      if (left <= 1 || e.code === 404) throw e; // 404 : le serveur a redémarré, les morceaux déjà reçus n'y sont plus
      await wait(500 * 2 ** (TRIES - left));
      await put(n, body, left - 1);
    }
  }
  async function lane() {
    const n = next++;
    if (n >= count || stop) return;
    const body = Buffer.alloc(lengthOf(n, size, part)), { bytesRead } = await fh.read(body, 0, body.length, n * part);
    if (bytesRead !== body.length) throw new Error('paquet illisible');
    await put(n, body); sent += body.length; onSent(body.length);
    await lane();
  }
  try {
    const whole = pipeline(fs.createReadStream(file, { highWaterMark: 1048576 }), hash);
    await Promise.all([whole, new Promise((ok, ko) => {
      let busy = 0;
      const add = k => {
        lanes += k; busy += k;
        for (let i = 0; i < k; i++) lane().then(() => { busy--; if (!busy) ok(); }, e => { stop ||= e; ko(e); });
      };
      // plus de connexions tant que chaque palier gagne au moins un dixième
      const grow = async (best, from) => {
        await wait(RAMP_MS);
        if (stop || next >= count || lanes >= LANES_MAX) return;
        const speed = sent - from;
        if (speed > best * 1.1) add(LANES); else if (sent) return;
        await grow(Math.max(best, speed), sent);
      };
      add(LANES); void grow(0, 0);
    })]);
  } finally { await fh.close(); }
  return JSON.stringify({ parts: opened.id, sha256: hash.digest('hex') });
}

// ---- serveur. root : dossier des projets ; max : taille d'un envoi
function partsReceiver({ route, json, readBody, root, max }) {
  const open = new Map(); // identifiant → { dir, size, at }
  const drop = id => { const x = open.get(id); open.delete(id); if (x) fs.rmSync(x.dir, { recursive: true, force: true }); };
  const sweep = () => { for (const [id, x] of open) if (Date.now() - x.at > KEEP_MS) drop(id); };
  setInterval(sweep, 10 * 60e3).unref();
  route('POST', /^\/api\/server\/parts$/, async ({ req, res }) => {
    const asked = await readBody(req), size = Number(asked?.size), part = Number(asked?.part);
    if (!Number.isSafeInteger(size) || size < 1 || size > max) return json(res, 413, { error: 'envoi trop gros' });
    if (!Number.isSafeInteger(part) || part < PARTS[0] || part > PARTS[1]) return json(res, 400, { error: 'demande incomplète' });
    fs.mkdirSync(root, { recursive: true });
    const disk = fs.statfsSync(root), free = disk.bavail * disk.bsize; // le paquet, son contenu déplié, et de quoi travailler
    if (free < size * 3 + SPARE) return json(res, 507, { error: `plus assez de place sur le serveur : ${Math.max(0, free / 1024 ** 3).toFixed(1).replace('.', ',')} Go libres` });
    sweep();
    for (const [id, x] of open) if (open.size >= OPEN && Date.now() - x.at > 120e3) drop(id); // abandonnés sans le dire
    if (open.size >= OPEN) return json(res, 429, { error: 'trop d’envois à la fois : réessaie dans une minute' });
    const id = crypto.randomBytes(16).toString('hex'); open.set(id, { dir: fs.mkdtempSync(path.join(root, '.recu-')), size, part, at: Date.now() });
    return json(res, 200, { id });
  });
  route('PUT', /^\/api\/server\/parts\/([0-9a-f]{32})\/(\d{1,4})$/, async ({ req, res, m }) => {
    const x = open.get(m[1]), n = Number(m[2]), wanted = x ? lengthOf(n, x.size, x.part) : 0;
    if (!x || wanted <= 0) { req.resume(); return json(res, 404, { error: 'envoi interrompu sur le serveur : relance-le' }); }
    x.at = Date.now();
    const file = path.join(x.dir, String(n)), tmp = `${file}.${crypto.randomBytes(4).toString('hex')}`; let got = 0;
    try {
      await pipeline(req, new Transform({ transform(c, _, ok) { got += c.length; ok(got > wanted ? new Error('morceau trop long') : null, c); } }), fs.createWriteStream(tmp));
      if (got !== wanted) throw new Error('morceau incomplet');
      fs.renameSync(tmp, file);
    } catch (e) { fs.rmSync(tmp, { force: true }); return json(res, 400, { error: e.message }); }
    return json(res, 200, {});
  });
  // morceaux réunis dans `to`, contrôlés à l'octet près
  async function join({ parts, sha256 }, to) {
    const x = open.get(String(parts)); if (!x) throw new Error('envoi interrompu sur le serveur : relance-le');
    try {
      const hash = crypto.createHash('sha256'), count = Math.ceil(x.size / x.part), files = Array.from({ length: count }, (_, n) => path.join(x.dir, String(n)));
      if (files.some((f, n) => fs.statSync(f, { throwIfNoEntry: false })?.size !== lengthOf(n, x.size, x.part))) throw new Error('envoi incomplet : relance-le');
      const all = async function* () { for (const f of files) yield* fs.createReadStream(f, { highWaterMark: 1048576 }); };
      await pipeline(all, new Transform({ transform(c, _, ok) { hash.update(c); ok(null, c); } }), fs.createWriteStream(to));
      if (hash.digest('hex') !== sha256) throw new Error('envoi abîmé en route : relance-le');
    } finally { drop(String(parts)); }
  }
  const active = () => [...open.values()].filter(x => Date.now() - x.at < 60e3).length; // un envoi abandonné ne compte plus au bout d'une minute
  return { join, active };
}
module.exports = { sendParts, partsReceiver, PART };
