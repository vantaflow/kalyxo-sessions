'use strict';
// Résumé du matin (public/morning.js) : ce qui s'est passé pendant l'absence de l'utilisateur. Rien n'est demandé à Claude : tout vient
// de ce que Kalyxo sait déjà — sessions qui attendent, sujets GitHub (lib/topics.js), fiches de la mémoire IA. Sessions verrouillées ou
// partagées avec un contact : absentes. DATA/morning.json ne garde que l'heure du dernier passage.
const fs = require('node:fs');
const path = require('node:path');

const AWAY_MS = 5 * 3600e3, MAX = 8, WEEK = 7 * 86400e3;
const cut = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// o : { since, sessions, topics, notes } → { needs, blocked, done, doing } ; chaque ligne : { title, text, session?, url?, branch?, n?, here? }
function summary({ since, sessions, topics, notes }) {
  const subjects = topics.flatMap(r => r.topics.map(x => ({ ...x, here: r.here }))), of = (...states) => subjects.filter(x => states.includes(x.state));
  const topic = (x, text = '') => ({ title: cut(x.title, 140), text: cut(text, 300), n: x.n, url: x.url, branch: x.branch, here: x.here, state: x.state });
  const last = new Map(); // une conversation peut avoir plusieurs fiches (sujets) : la plus récente
  for (const e of notes) { const id = e.of || e.id, old = last.get(id); if (e.updated >= since && !e.forgotten && e.summary && (!old || old.updated < e.updated)) last.set(id, e); }
  const cards = [...last.values()].sort((a, b) => b.updated - a.updated).map(e => ({ title: cut(e.summary.title, 140), text: cut(e.summary.state, 300), next: cut(e.summary.next, 200) }));
  return {
    needs: [...sessions.filter(s => s.status === 'attention').map(s => ({ title: cut(s.name, 80), text: cut(s.message, 200), session: s.id })), ...of('approve').map(x => topic(x))].slice(0, MAX),
    blocked: of('fix').map(x => topic(x, x.reasons.map(r => r.title + ' : ' + r.text).join(' · '))).slice(0, MAX),
    done: [...of('live', 'merged').filter(x => x.at >= since).map(x => topic(x)), ...cards].slice(0, MAX),
    doing: [...sessions.filter(s => s.status === 'working').map(s => ({ title: cut(s.name, 80), text: '', session: s.id })), ...of('testing').map(x => topic(x))].slice(0, MAX),
  };
}

module.exports = function morning(ctx) {
  const { route, json } = ctx, FILE = path.join(ctx.DATA, 'morning.json');
  let seen = 0;
  try { seen = Number(JSON.parse(fs.readFileSync(FILE, 'utf8')).seen) || 0; } catch { /* premier passage */ }
  // ?hours=N : à la demande, sur les N dernières heures ; sinon depuis le dernier passage, montré après une vraie absence
  route('GET', /^\/api\/morning$/, async ({ res, url }) => {
    const now = Date.now(), hours = Math.min(168, Math.max(0, Number(url.searchParams.get('hours')) || 0)), away = !!seen && now - seen >= AWAY_MS;
    if (!hours && (!away || ctx.getSettings?.().morningSummary === false)) return json(res, 200, { show: false });
    const since = hours ? now - hours * 3600e3 : Math.max(seen, now - WEEK);
    const sessions = [...ctx.sessions.values()].filter(s => !s.lock && !ctx.salonsOf?.(s.id)?.length);
    const topics = await Promise.race([Promise.resolve(ctx.topics?.()).catch(() => []), new Promise(r => { setTimeout(() => r([]), 6000).unref?.(); })]);
    const out = summary({ since, sessions, topics: topics || [], notes: ctx.memai?.on?.() ? ctx.memai.list() : [] });
    json(res, 200, { ...out, since, show: hours > 0 || Object.values(out).some(l => l.length) });
  });
  // l'utilisateur est là (il a touché l'écran) : au plus une écriture par minute
  route('POST', /^\/api\/morning\/seen$/, async ({ res }) => {
    if (Date.now() - seen > 60e3 && !ctx.isWiping?.()) { seen = Date.now(); try { fs.writeFileSync(FILE, JSON.stringify({ seen }), { mode: 0o600 }); } catch (e) { console.error('[Kalyxo] résumé du matin :', e.message); } }
    json(res, 200, {});
  });
};
module.exports.summary = summary;
