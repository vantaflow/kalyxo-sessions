'use strict';
// Kalyxo en ligne : ses conversations, données aux ordinateurs du compte pour qu'ils en gardent une copie (lib/talkkeep.js), et la preuve qu'ils l'ont.
// Ici, rien n'est jamais effacé. Hors du système : verrouillée, verrous pas encore relus, dossier protégé (« .garder »), suivie ou ouverte sur un
// ordinateur, encore en cours. memory/ appartient au projet, pas à une conversation : jamais donné.
const fs = require('node:fs'), path = require('node:path');
const { ID, filesOf, stampOf, manifest, readJson, writeJson } = require('./talkfiles'), { tailHash } = require('./serverfiles');

const REST = 10 * 60e3, MAX = 8 * 1024 * 1024, BY = /^[\w-]{8,60}$/;
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : null);

// followed(id) : conversation suivie ou ouverte sur un ordinateur (lib/serverwork.js) ; rend { proofs(id) }
module.exports = function talkserve(ctx, { followed }) {
  const { route, json, readBody } = ctx, FILE = path.join(ctx.DATA, 'conversations-recuperees.json'), proofs = readJson(FILE); // { conversation: { ordinateur: { name, sum, stamp, at } } }
  const refused = new Set(), sums = new Map(); // id → { stamp, files, sum } : pas relue à chaque demande
  // dossier d'une conversation qui peut partir, sinon ''
  function folderOf(id) {
    if (!ID.test(id) || ctx.locksUnread?.() || ctx.conversationLocked?.(id) || followed(id)) return '';
    const f = ctx.transcriptPath(id), dir = f ? path.dirname(f) : '';
    return dir && !fs.existsSync(path.join(dir, '.garder')) && Date.now() - fs.statSync(f).mtimeMs >= REST ? dir : '';
  }
  async function full(id, dir) {
    const files = filesOf(dir, id), stamp = stampOf(files), known = sums.get(id);
    if (known?.stamp === stamp) return known;
    const now = { stamp, ...await manifest(dir, files.map(f => f.path)) };
    sums.set(id, now); return now;
  }
  function listed(h, by) {
    try {
      const dir = folderOf(h.id); if (!dir) return [];
      const files = filesOf(dir, h.id);
      return [{ id: h.id, title: h.title, cwd: h.cwd, branch: h.branch, lastPrompt: h.lastPrompt, mtime: h.mtime, need: own(own(proofs, h.id) || {}, by)?.stamp !== stampOf(files) }];
    } catch (e) { // un fichier impossible à garder ailleurs : elle reste ici, dit une fois
      if (!refused.has(h.id)) { refused.add(h.id); console.error('[conversations] pas donnée :', h.id.slice(0, 8), e.message); }
      return [];
    }
  }
  // need : pas encore prouvée par cet ordinateur, ou changée depuis ; locked : la copie d'un ordinateur est cachée elle aussi
  route('GET', /^\/api\/server\/talks\/keep$/, async ({ res, url }) => {
    const by = url.searchParams.get('by') || '';
    if (!BY.test(by)) return json(res, 400, { error: 'demande incomplète' });
    if (ctx.locksUnread?.()) return json(res, 200, { later: true, talks: [], locked: [] });
    const all = [...new Map(ctx.history().filter(h => ID.test(h.id)).map(h => [h.id, h])).values()];
    return json(res, 200, { talks: all.flatMap(h => listed(h, by)), locked: all.filter(h => ctx.conversationLocked?.(h.id)).map(h => h.id) });
  });
  const open = (res, id) => {
    const dir = folderOf(id); if (!dir) json(res, 404, { error: 'conversation absente du serveur' });
    return dir;
  };
  route('GET', /^\/api\/server\/talks\/([0-9a-f-]{36})\/files$/, async ({ res, m }) => {
    const dir = open(res, m[1]); if (!dir) return;
    const { files, sum } = await full(m[1], dir); json(res, 200, { files, sum });
  });
  // octets d'un de ses fichiers après `from`, si l'ordinateur a bien le même début (empreinte de sa fin)
  route('GET', /^\/api\/server\/talks\/([0-9a-f-]{36})\/file$/, async ({ res, m, url }) => {
    const dir = open(res, m[1]); if (!dir) return;
    const q = url.searchParams, from = Number(q.get('from') || 0), f = filesOf(dir, m[1]).find(x => x.path === q.get('path')), file = f && path.join(dir, f.path);
    if (!f) { json(res, 404, { error: 'fichier absent' }); return; }
    if (!Number.isSafeInteger(from) || from < 0 || from > f.size || (from && tailHash(file, from) !== q.get('tail'))) { json(res, 409, { error: 'les deux copies ont divergé' }); return; }
    const b = Buffer.alloc(Math.min(Math.max(1, Number(q.get('max')) || MAX), MAX, f.size - from)), fh = await fs.promises.open(file, 'r');
    try { const { bytesRead } = await fh.read(b, 0, b.length, from); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(b.subarray(0, bytesRead)); } finally { await fh.close(); }
  });
  // preuve : empreinte que l'ordinateur a calculée en relisant son disque ; refaite ici, et gardée seulement si c'est la même
  route('POST', /^\/api\/server\/talks\/proof$/, async ({ req, res }) => {
    const b = await readBody(req), id = String(b?.talk || '');
    if (b?.v !== 1 || !BY.test(b.by || '') || !/^[0-9a-f]{64}$/.test(b.sum || '')) { json(res, 400, { error: 'preuve illisible' }); return; }
    const dir = open(res, id); if (!dir) return;
    sums.delete(id); // relue maintenant, jamais de mémoire
    const { stamp, sum } = await full(id, dir);
    if (sum !== b.sum) { json(res, 409, { error: 'la copie n’est pas la même' }); return; }
    proofs[id] = { ...own(proofs, id), [b.by]: { name: String(b.name || '').replace(/\p{C}/gu, ' ').trim().slice(0, 60), sum, stamp, at: Date.now() } };
    writeJson(FILE, proofs); json(res, 200, { ok: true });
  });
  return { proofs: id => own(proofs, id) };
};
