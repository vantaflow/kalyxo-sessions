'use strict';
// « Kalyxo Drive/Serveur » ↔ « Mes fichiers » du Kalyxo hébergé (~/fichiers) : le même dossier des deux côtés, dans les deux sens. Seul ce
// sous-dossier va sur le serveur, en clair pour ses sessions ; le reste du Drive n'y va jamais.
// L'ordinateur mène l'échange (chaque minute) et retient ce qui était pareil des deux côtés la dernière fois : il sait ainsi qui a changé.
// Changé des deux côtés : les deux versions sont gardées. Retiré d'un côté : va dans la corbeille de l'autre, jamais effacé.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const drive = require('./serverdrive');

const NAME = 'Serveur', MAX = 100 * 1024 * 1024, FILES = 2000, EVERY = 60e3, OLD_SERVER_MS = 3600e3, BIN_DAYS = 30, EMPTY_GUARD = 3;
const SKIP = /^(?:\.|~\$|Thumbs\.db$|desktop\.ini$)|\.partage-tmp$/i;
// ce qui se lance d'un double-clic : jamais remplacé en silence par la version du serveur, et marqué comme venu d'Internet
const RUNS = new Set('exe msi bat cmd com scr pif ps1 vbs vbe wsf wsh hta lnk url reg jar command tool sh scpt applescript workflow pkg dmg desktop webloc'.split(' '));
const runs = f => RUNS.has(path.extname(f).slice(1).toLowerCase());
function mark(file) {
  if (!runs(file)) return;
  try {
    if (process.platform === 'win32') fs.writeFileSync(file + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
    else if (process.platform === 'darwin') require('node:child_process').execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};Kalyxo;`, file], { stdio: 'ignore', timeout: 5000 });
  } catch { /* disque sans ces marques */ }
}
const key = rel => rel.normalize('NFC');
// nom accepté par Mac, Windows et Linux ; ni caché, ni hors du dossier
function safe(rel) {
  const parts = String(rel || '').split('/');
  return !!rel && rel.length <= 400 && parts.every(p => p && !SKIP.test(p) && !/[\\<>:"|?*\p{Cc}]/u.test(p) && !/[. ]$/.test(p));
}
async function hashOf(file) {
  const h = crypto.createHash('sha256');
  for await (const b of fs.createReadStream(file)) h.update(b);
  return h.digest('hex');
}
// pas encore créé : vide ; illisible : erreur, jamais pris pour un dossier vide
function entries(root, at) {
  try { return fs.readdirSync(path.join(root, at), { withFileTypes: true }); } catch (e) {
    if (at || e.code !== 'ENOENT') throw e;
    return [];
  }
}
// contenu d'un dossier et de ses sous-dossiers : [{ rel, full }], noms acceptés seulement
function walk(root, bad = []) {
  const out = [], dirs = [''];
  while (dirs.length) {
    const at = dirs.pop();
    const all = entries(root, at).map(e => ({ e, rel: at ? `${at}/${e.name}` : e.name })), list = all.filter(x => safe(x.rel));
    bad.push(...all.filter(x => !SKIP.test(x.e.name) && (x.e.isFile() || x.e.isDirectory()) && !safe(x.rel)).map(x => x.rel));
    dirs.push(...list.filter(x => x.e.isDirectory()).map(x => x.rel));
    out.push(...list.filter(x => x.e.isFile()).map(x => ({ rel: x.rel, full: path.join(root, x.rel) })));
  }
  return out;
}
// dossier → { files: Map(clé → { rel, h, size }), more } ; empreinte recalculée seulement si le fichier a changé ; '' : trop gros
function reader() {
  let seen = new Map();
  const print = async ({ rel, full }, st, id) => {
    const old = seen.get(rel);
    if (old?.id === id) return old.h;
    return st.size <= MAX ? hashOf(full) : '';
  };
  return async function read(root) {
    const files = new Map(), next = new Map(), bad = [], all = walk(root, bad);
    for (const f of all.slice(0, FILES)) {
      try {
        const st = fs.statSync(f.full), id = `${st.size}:${st.mtimeMs}:${st.ino}`, h = await print(f, st, id); // un à la fois : le disque reste libre
        next.set(f.rel, { id, h }); files.set(key(f.rel), { rel: f.rel, h, size: st.size });
      } catch (e) { // tenu par un autre programme, droits refusés : laissé de côté et dit, sans arrêter les autres ; jamais pris pour une suppression
        if (e.code !== 'ENOENT') files.set(key(f.rel), { rel: f.rel, h: '', size: 0, unread: true });
      }
    }
    seen = next;
    return { files, more: all.length > FILES, bad };
  };
}
// que faire d'un fichier ; l, r : empreinte ici et sur le serveur ('' : absent) ; b : la dernière fois où ils étaient pareils
function decide(l, r, b) {
  if (l === r) return 'same';
  if (l === b) return r ? 'get' : 'dropHere';
  if (r === b) return l ? 'put' : 'dropThere';
  if (!l) return 'get';
  return r ? 'both' : 'put';
}
const inside = (root, file) => { // dossiers du chemin créés un par un, jamais à travers un lien
  let at = root;
  for (const p of path.relative(root, path.dirname(file)).split(path.sep).filter(Boolean)) {
    at = path.join(at, p);
    try { fs.mkdirSync(at); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!fs.lstatSync(at).isDirectory()) throw new Error('dossier refusé');
  }
};
function write(root, rel, data) {
  const file = path.join(root, rel), tmp = path.join(path.dirname(file), `.${crypto.randomBytes(6).toString('hex')}.partage-tmp`);
  inside(root, file);
  try { fs.writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

// ---------------------------------------------------------------- côté serveur
function hosted(ctx) {
  const { route, json } = ctx, ROOT = ctx.driveRoot || drive.ROOT, read = reader();
  const body = async req => {
    const parts = []; let n = 0;
    for await (const b of req) {
      n += b.length;
      if (n > MAX) throw Object.assign(new Error('fichier trop gros'), { code: 413 });
      parts.push(b);
    }
    return Buffer.concat(parts);
  };
  const now = async rel => { const f = drive.resolve(ROOT, rel); return f ? hashOf(f) : ''; };
  const guard = fn => async a => {
    try { await fn(a); } catch (e) { json(a.res, Number.isInteger(e.code) ? e.code : 500, { error: e.message }); }
  };
  const asked = url => { const rel = url.searchParams.get('path') || ''; if (!safe(rel)) throw Object.assign(new Error('nom de fichier refusé'), { code: 400 }); return rel; };
  const same = async (url, rel) => { if (await now(rel) !== (url.searchParams.get('old') || '')) throw Object.assign(new Error('fichier changé entre-temps'), { code: 409 }); };
  route('GET', /^\/api\/server\/drive$/, guard(async ({ res }) => { drive.emptyBin(ROOT); const { files, more, bad } = await read(ROOT); json(res, 200, { more, files: [...files.values()], bad: bad.slice(0, 20) }); }));
  route('GET', /^\/api\/server\/drive\/file$/, guard(async ({ res, url }) => {
    const f = drive.resolve(ROOT, asked(url));
    if (!f) { json(res, 404, { error: 'fichier introuvable' }); return; }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(f).size, 'Cache-Control': 'no-store' });
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  }));
  route('POST', /^\/api\/server\/drive\/put$/, guard(async ({ req, res, url }) => {
    const rel = asked(url), data = await body(req);
    await same(url, rel); fs.mkdirSync(ROOT, { recursive: true });
    write(ROOT, rel, data); json(res, 200, { h: crypto.createHash('sha256').update(data).digest('hex') });
  }));
  route('POST', /^\/api\/server\/drive\/drop$/, guard(async ({ res, url }) => { const rel = asked(url); await same(url, rel); drive.remove(ROOT, rel); json(res, 200, {}); }));
}

// ---------------------------------------------------------------- côté ordinateur
// fichiers du serveur, noms revérifiés ici ; double : deux noms qui n'en font qu'un sur Mac ou Windows (« A.txt » et « a.txt »), laissés tranquilles
function remoteFiles(list) {
  const files = new Map(), double = new Set();
  for (const f of (Array.isArray(list) ? list : []).filter(x => safe(x?.rel) && typeof x.h === 'string')) {
    if (files.has(key(f.rel))) double.add(key(f.rel));
    files.set(key(f.rel), f);
  }
  return { files, double };
}
function sameName(keys, double) {
  const lower = new Map();
  for (const k of keys) {
    const x = k.toLowerCase();
    if (lower.has(x)) { double.add(k); double.add(lower.get(x)); }
    lower.set(x, k);
  }
}
function computer(ctx) {
  const { route, json, DATA } = ctx, STATE = path.join(DATA, 'serveur', 'drive.json'), BIN = path.join(DATA, 'serveur', 'corbeille'), read = reader();
  const status = { at: 0, error: '', files: 0, big: 0, left: [], leftMore: 0 }; // left : pas copiés, avec la raison
  let state = { app: '', base: {} }, running = null, pause = 0;
  try { state = { app: '', base: {}, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch { /* première fois */ }
  const save = () => { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE + '.tmp', JSON.stringify(state), { mode: 0o600 }); fs.renameSync(STATE + '.tmp', STATE); };
  const dir = () => { const share = ctx.shareDir?.(); return share && ctx.getSettings?.().shareServer !== false ? path.join(share, NAME) : ''; };
  const q = (rel, old) => '?' + new URLSearchParams({ path: rel, ...(old === undefined ? {} : { old }) });
  function toBin(root, rel) {
    fs.mkdirSync(BIN, { recursive: true, mode: 0o700 });
    const to = path.join(BIN, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${path.basename(rel)}`), from = path.join(root, rel);
    try { fs.renameSync(from, to); } catch { fs.copyFileSync(from, to); fs.unlinkSync(from); } // autre disque
  }
  function cleanBin() { try { for (const n of fs.readdirSync(BIN)) if (Date.now() - Number(n.split('-')[0]) > BIN_DAYS * 86400e3) fs.rmSync(path.join(BIN, n), { force: true }); } catch { /* pas de corbeille */ } }
  async function fetchFile(rel, h) {
    const data = Buffer.from(await (await ctx.serverCall('GET', '/api/server/drive/file' + q(rel), { raw: true, timeout: 300e3 })).arrayBuffer());
    if (crypto.createHash('sha256').update(data).digest('hex') !== h) throw new Error('fichier changé pendant l’envoi');
    return data;
  }
  const put = (root, rel, name, old) => ctx.serverCall('POST', '/api/server/drive/put' + q(name, old), { body: fs.readFileSync(path.join(root, rel)), type: 'application/octet-stream', timeout: 300e3 });
  const freeName = (root, rel) => { // « rapport (serveur).pdf », puis « rapport (serveur 2).pdf »
    const ext = path.posix.extname(rel), stem = rel.slice(0, rel.length - ext.length);
    for (let n = 1; ; n++) { const f = `${stem} (serveur${n > 1 ? ' ' + n : ''})${ext}`; if (!fs.existsSync(path.join(root, f))) return f; }
  };
  // rend l'empreinte commune une fois fini ('' : absent des deux côtés)
  async function one(root, l, r, b) {
    const rel = l?.rel || r.rel, here = l?.h || '', there = r?.h || '', said = decide(here, there, b), what = said === 'get' && l && runs(rel) ? 'both' : said;
    const still = async () => { if (l && await hashOf(path.join(root, l.rel)) !== here) throw new Error('fichier en cours de modification'); }; // au prochain passage
    if (what === 'get') {
      const data = await fetchFile(r.rel, there);
      await still();
      if (l) toBin(root, l.rel);
      write(root, rel, data); mark(path.join(root, rel));
      return there;
    }
    if (what === 'put') { await still(); return (await put(root, l.rel, r?.rel || key(l.rel), there)).h; }
    if (what === 'dropHere') { await still(); toBin(root, l.rel); return ''; }
    if (what === 'dropThere') { await ctx.serverCall('POST', '/api/server/drive/drop' + q(r.rel, there), {}); return ''; }
    if (what === 'both') { const data = await fetchFile(r.rel, there); await still(); const name = freeName(root, rel); write(root, name, data); mark(path.join(root, name)); return (await put(root, l.rel, r.rel, there)).h; }
    return here;
  }
  // un fichier : échangé, puis retenu ; rend l'erreur, ou rien
  async function settle(root, k, l, r) {
    try {
      const h = l || r ? await one(root, l, r, state.base[k] || '') : '';
      if (h) state.base[k] = h; else delete state.base[k];
      return null;
    } catch (e) { return e; }
  }
  async function pass(root) {
    const remote = await ctx.serverCall('GET', '/api/server/drive'), app = ctx.serverApp?.() || '';
    fs.mkdirSync(root, { recursive: true });
    const local = await read(root), { files: R, double } = remoteFiles(remote.files);
    if (remote.more || local.more) throw new Error(`plus de ${FILES} fichiers dans « ${NAME} » : range-en une partie ailleurs`); // liste incomplète : rien n'est pris pour une suppression
    // serveur changé, ou un côté vidé d'un coup : pas une suppression, on repart de ce qui existe
    const emptied = Object.keys(state.base).length > EMPTY_GUARD && (!local.files.size || !R.size);
    const moved = !!state.at && state.at !== root; // autre dossier choisi dans les Réglages : vide au départ, ce n'est pas une suppression
    if (state.app !== app || emptied || moved) state = { app, base: {} };
    state.at = root;
    sameName(new Set([...local.files.keys(), ...R.keys()]), double);
    const tooBig = f => !!f && !f.h, keys = [...new Set([...local.files.keys(), ...R.keys(), ...Object.keys(state.base)])].filter(k => !double.has(k)), big = keys.filter(k => tooBig(local.files.get(k)) || tooBig(R.get(k))), failed = [];
    status.big = big.length;
    const nameOf = k => local.files.get(k)?.rel || R.get(k)?.rel || k;
    const there = (Array.isArray(remote.bad) ? remote.bad : []).filter(x => typeof x === 'string').slice(0, 20).map(x => x.slice(0, 200)), bad = [...new Set([...local.bad, ...there])];
    status.left = [...big.map(k => ({ name: nameOf(k), why: local.files.get(k)?.unread || R.get(k)?.unread ? 'read' : 'big' })), ...bad.map(name => ({ name, why: 'name' })), ...[...double].map(k => ({ name: nameOf(k), why: 'case' }))].slice(0, 20);
    status.leftMore = Math.max(0, big.length + bad.length + double.size - status.left.length);
    for (const k of keys.filter(x => !big.includes(x))) {
      const e = await settle(root, k, local.files.get(k), R.get(k)); // l'un après l'autre : l'ordre compte
      if (e) failed.push(e);
      if (failed.filter(x => x.code !== 409).length > 5) break;
    }
    save();
    status.files = Object.keys(state.base).length;
    if (failed.length) throw failed[0];
  }
  async function run() {
    const root = dir();
    if (!root || Date.now() < pause || ctx.isWiping?.() || ctx.shuttingDown || !ctx.serverReady || !(await ctx.serverReady())) return;
    try { await pass(root); status.at = Date.now(); status.error = ''; } catch (e) {
      status.error = e.message;
      if (e.code === 404) { status.error = ''; pause = Date.now() + OLD_SERVER_MS; } // serveur pas encore à jour
      if (e.refused) { status.error = ''; pause = Date.now() + 10 * 60e3; } // compte sans espace en ligne : rien à copier
    }
  }
  ctx.driveSync = () => { running ||= run().finally(() => { running = null; }); return running; };
  if (!process.env.CSM_NO_DRIVE_SYNC) { setTimeout(() => { cleanBin(); ctx.driveSync().catch(() => { }); }, 20e3).unref?.(); setInterval(() => { ctx.driveSync().catch(() => { }); }, EVERY).unref?.(); }
  route('GET', /^\/api\/serverlink\/drive$/, async ({ res }) => json(res, 200, { ...status, dir: dir(), on: !!(dir() && ctx.serverReady && await ctx.serverReady()) }));
}

module.exports = function serversync(ctx) { return process.env.CSM_SERVER === '1' ? hosted(ctx) : computer(ctx); };
Object.assign(module.exports, { decide, safe, hosted, computer, reader, NAME });
