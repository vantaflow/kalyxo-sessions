'use strict';
// Kalyxo en ligne : ses conversations, données aux ordinateurs du compte pour qu'ils en gardent une copie (lib/talkkeep.js), et la preuve qu'ils l'ont.
// Ici, rien n'est jamais effacé. Hors du système : verrouillée, verrous pas encore relus, dossier protégé (« .garder »), suivie ou ouverte sur un
// ordinateur, encore en cours. memory/ appartient au projet, pas à une conversation : jamais donné.
const fs = require('node:fs'), path = require('node:path'), store = require('./store');
const { ID, filesOf, stampOf, manifest } = require('./talkfiles'), { tailHash } = require('./serverfiles');

const REST = 10 * 60e3, MAX = 8 * 1024 * 1024, BY = /^[\w-]{8,60}$/;
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : null), isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

// followed(id) : suivie ou ouverte sur un ordinateur ; left(id) : repartie sur un ordinateur, elle continue là-bas (lib/serverwork.js)
module.exports = function talkserve(ctx, { followed, left }) {
  const { route, json, readBody } = ctx, FILE = path.join(ctx.DATA, 'conversations-recuperees.json');
  // proofs : { conversation: { ordinateur: { name, sum, stamp, at } } } ; sealed : retirées d'ici parce qu'un ordinateur les a verrouillées
  const kept = { proofs: {}, sealed: [] };
  const take = v => {
    if (!isObject(v)) return;
    kept.proofs = { ...(isObject(v.proofs) ? v.proofs : {}), ...kept.proofs };
    kept.sealed = [...new Set([...(Array.isArray(v.sealed) ? v.sealed : []), ...kept.sealed])];
  };
  take(store.load(FILE, null, () => { }, take));
  const save = () => store.write(FILE, JSON.stringify(kept), { flush: true });
  const refused = new Set(), sums = new Map(); // sums : id → { stamp, files, sum }, pas relue à chaque demande
  ctx.talkSealed = ids => { kept.sealed = [...new Set([...kept.sealed, ...ids.filter(x => ID.test(x))])].slice(-5000); try { save(); } catch (e) { console.error('[conversations] verrou :', e.message); } };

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
      const p = own(own(kept.proofs, h.id) || {}, by), need = p?.stamp !== stampOf(filesOf(dir, h.id));
      return [{ id: h.id, title: h.title, cwd: h.cwd, branch: h.branch, lastPrompt: h.lastPrompt, mtime: h.mtime, need, sum: p?.sum, ...(left(h.id) ? { gone: true } : {}) }];
    } catch (e) { // un fichier impossible à garder ailleurs : elle reste ici, dit une fois
      if (!refused.has(h.id)) { refused.add(h.id); console.error('[conversations] pas donnée :', h.id.slice(0, 8), e.message); }
      return [];
    }
  }
  // need : pas encore prouvée par cet ordinateur, ou changée depuis ; sum : ce qu'il a prouvé (restauré d'une sauvegarde, il peut avoir une version d'avant). locked : toutes celles dont la copie doit être cachée, fichier présent ou non.
  // later : verrous, ou notre propre liste, pas encore relus : on ne sait rien
  route('GET', /^\/api\/server\/talks\/keep$/, async ({ res, url }) => {
    const by = url.searchParams.get('by') || '';
    if (!BY.test(by)) return json(res, 400, { error: 'demande incomplète' });
    await ctx.warmHistory?.(); // en rendant la main : des centaines de conversations figeraient les terminaux
    if (ctx.locksUnread?.() || store.isHeld(FILE)) return json(res, 200, { later: true });
    const talks = [...new Map(ctx.history().filter(h => ID.test(h.id)).map(h => [h.id, h])).values()].flatMap(h => listed(h, by)), given = new Set(talks.map(h => h.id));
    if (kept.sealed.some(id => given.has(id))) { kept.sealed = kept.sealed.filter(id => !given.has(id)); save(); } // revenue, et plus verrouillée
    return json(res, 200, { talks, locked: [...(ctx.lockedConversations?.() || []), ...kept.sealed], gone: Object.keys(kept.proofs).filter(id => left(id)) });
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
    kept.proofs[id] = { ...own(kept.proofs, id), [b.by]: { name: String(b.name || '').replace(/\p{C}/gu, ' ').trim().slice(0, 60), sum, stamp, at: Date.now() } };
    save(); json(res, 200, { ok: true });
  });
  return { proofs: id => own(kept.proofs, id), seal: ctx.talkSealed };
};
