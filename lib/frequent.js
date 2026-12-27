'use strict';
// « À rouvrir » (public/frequent.js) : les sessions dont l'utilisateur se sert le plus. Compté dans leurs conversations : les demandes qu'il
// a tapées, par jour, sur 14 jours. Une session reprise plusieurs jours passe devant une grosse journée isolée, et le récent compte plus.
// Lu en petits morceaux, puis seulement ce qui est nouveau ; DATA/frequent.json ne garde que des nombres (aucun texte). Sans appel à Claude.
const fs = require('node:fs');
const path = require('node:path');

const DAYS = 14, DAY = 86400e3, HALF = 7, MAX = 12, CHUNK = 1024 * 1024, FRESH_MS = 60e3;
// messages qui n'ont pas été tapés par l'utilisateur : outils, rappels, autres sessions, Kalyxo lui-même
const NOT_TYPED = /^\s*(?:<(?:command-|local-command|system-reminder|bash-|user-memory|task-notification|cross-session-message|agent-message)|\[Request interrupted|\[SYSTEM NOTIFICATION|Message de Kalyxo|Message de la session|This session is being continued)/;

const textOf = m => {
  if (typeof m === 'string') return m;
  return Array.isArray(m) ? m.filter(p => p?.type === 'text').map(p => p.text).join('\n') : '';
};
function typedAt(line) {
  if (!line.includes('"type":"user"') || line.includes('"toolUseResult"')) return 0;
  let o; try { o = JSON.parse(line); } catch { return 0; }
  if (o.type !== 'user' || o.isMeta || o.isSidechain || o.isCompactSummary) return 0;
  const text = textOf(o.message?.content);
  return text.trim() && !NOT_TYPED.test(text) ? Date.parse(o.timestamp) || 0 : 0;
}
const dayOf = ts => Math.floor((ts - new Date(ts).getTimezoneOffset() * 60e3) / DAY); // jour d'ici

// c : { pos, days: { jour: nombre } } ; lit la suite du fichier, lignes entières seulement
async function follow(file, size, c) {
  const h = await fs.promises.open(file, 'r');
  try {
    let rest = Buffer.alloc(0), pos = c.pos;
    while (pos < size) {
      const { bytesRead, buffer } = await h.read(Buffer.alloc(Math.min(CHUNK, size - pos)), 0, null, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const all = Buffer.concat([rest, buffer.subarray(0, bytesRead)]), end = all.lastIndexOf(10) + 1;
      for (const line of all.toString('utf8', 0, end).split('\n')) {
        const at = typedAt(line);
        if (at) c.days[dayOf(at)] = (c.days[dayOf(at)] || 0) + 1;
      }
      c.pos += end; rest = all.subarray(end);
    }
  } finally { await h.close(); }
}
function score(days, now) {
  const today = dayOf(now), list = Object.entries(days).map(([d, n]) => ({ age: Math.max(0, today - Number(d)), n })).filter(x => x.age < DAYS);
  return { n: list.reduce((a, x) => a + x.n, 0), days: list.length, points: list.reduce((a, x) => a + Math.sqrt(x.n) * 0.5 ** (x.age / HALF), 0) };
}

module.exports = function frequent(ctx) {
  const { sessions, route, json } = ctx, FILE = path.join(ctx.DATA, 'frequent.json');
  let kept = {}, running = null, at = 0;
  try { kept = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { /* première fois */ }
  const warn = e => console.error('[Kalyxo] sessions les plus utilisées :', e.code || e.message);
  // compte d'une conversation, repris là où il en était ; null : absente, ou sans rien depuis 14 jours
  async function countOf(id) {
    const file = id && ctx.transcriptPath(id);
    let st; try { st = file && await fs.promises.stat(file); } catch { /* retirée entre-temps */ }
    if (!st || Date.now() - st.mtimeMs > DAYS * DAY) return null;
    const old = kept[id], same = !!old && old.pos <= st.size, c = { pos: same ? old.pos : 0, days: same ? { ...old.days } : {} }; // plus courte : réécrite, tout relire
    try { if (c.pos < st.size) await follow(file, st.size, c); } catch (e) { warn(e); }
    const oldest = dayOf(Date.now()) - DAYS;
    return { pos: c.pos, days: Object.fromEntries(Object.entries(c.days).filter(([d]) => Number(d) >= oldest)) };
  }
  async function refresh() {
    const next = {}, before = JSON.stringify(kept);
    for (const s of sessions.values()) {
      const c = await countOf(s.claudeSessionId); // une à la fois : le disque reste libre pour le reste
      if (c) next[s.claudeSessionId] = c;
    }
    kept = next; at = Date.now();
    if (JSON.stringify(kept) !== before && !ctx.isWiping?.()) await fs.promises.writeFile(FILE, JSON.stringify(kept), { mode: 0o600 }).catch(warn);
  }
  // sessions verrouillées : absentes, comme dans le résumé du matin
  route('GET', /^\/api\/frequent$/, async ({ res }) => {
    if (Date.now() - at > FRESH_MS) { running ||= refresh().finally(() => { running = null; }); await running; }
    const now = Date.now();
    json(res, 200, [...sessions.values()].filter(s => !s.lock && kept[s.claudeSessionId]).map(s => ({ id: s.id, ...score(kept[s.claudeSessionId].days, now) }))
      .filter(x => x.n > 0).sort((a, b) => b.points - a.points).slice(0, MAX).map(({ id, n, days }) => ({ id, n, days })));
  });
};
Object.assign(module.exports, { typedAt, score, dayOf });
