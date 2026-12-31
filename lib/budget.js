'use strict';
// Budget par projet (tableau d'usage) : part de chaque dossier de projet dans la consommation de Claude de cette machine, et part
// estimée de la limite de 7 jours. Suivi et alertes seulement : rien n'est arrêté, rien n'est facturé. Estimation : la limite est commune
// à toutes les machines du compte Claude, et seules les conversations d'ici sont lues.
// DATA/budgets.json : { limits: { dossier: pour cent de la limite de 7 jours }, said: { dossier: "fin de période|palier" } }.
const fs = require('node:fs');
const path = require('node:path');

const WEEK = 7 * 86400e3, STEPS = [100, 80], MAX = 200;

// un dossier de travail → le dépôt git qui le contient, sinon lui-même ; worktrees et sous-dossiers comptent pour leur projet
function projectOf(cwd, known = new Map(), exists = fs.existsSync) {
  if (!cwd) return '';
  if (known.has(cwd)) return known.get(cwd);
  let found = cwd;
  for (let d = cwd; ; d = path.dirname(d)) { if (exists(path.join(d, '.git'))) { found = d; break; } if (path.dirname(d) === d) break; }
  known.set(cwd, found);
  return found;
}
// rows : [{ cwd, cost, week }] (coût sur la période affichée, coût depuis le début des 7 jours) ; seven : { pct } ou null
function shares(rows, seven, limits = {}, project = projectOf) {
  const by = new Map(); let total = 0, weekTotal = 0;
  for (const r of rows) {
    const dir = project(r.cwd); if (!dir) continue;
    const p = by.get(dir) || { dir, cost: 0, week: 0 };
    p.cost += r.cost; p.week += r.week; total += r.cost; weekTotal += r.week; by.set(dir, p);
  }
  for (const dir of Object.keys(limits)) if (!by.has(dir)) by.set(dir, { dir, cost: 0, week: 0 });
  return [...by.values()].map(p => {
    const ofWeek = seven && weekTotal > 0 ? (p.week / weekTotal) * seven.pct : null, limit = limits[p.dir] || 0;
    return { dir: p.dir, name: path.basename(p.dir) || p.dir, cost: p.cost, share: total > 0 ? (p.cost / total) * 100 : 0, week: ofWeek, limit, used: limit && ofWeek !== null ? (ofWeek / limit) * 100 : null };
  }).sort((a, b) => b.cost - a.cost || b.limit - a.limit);
}

module.exports = function budget(ctx, rowsOf) {
  const FILE = path.join(ctx.DATA, 'budgets.json'), known = new Map();
  let st = { limits: {}, said: {} };
  try { const r = JSON.parse(fs.readFileSync(FILE, 'utf8')); st = { limits: r.limits || {}, said: r.said || {} }; } catch { /* aucun budget */ }
  const save = () => { if (!ctx.isWiping?.()) { fs.writeFileSync(FILE + '.tmp', JSON.stringify(st), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); } };
  const seven = () => { const q = ctx.quota?.seven; return q && Number.isFinite(q.pct) ? q : null; };
  const weekStart = () => { const q = seven(); return q?.resetAt ? q.resetAt - WEEK : Date.now() - WEEK; };
  // rowsOf : false tant que les conversations ne sont pas lues (lib/usage.js) ; vérifié de nouveau au relevé de quota suivant
  const list = since => shares(rowsOf(since, weekStart()) || [], seven(), st.limits, cwd => projectOf(cwd, known));

  // palier franchi (80 %, 100 %) : une alerte par période de 7 jours et par palier
  function check() {
    const q = seven(); if (!q || !Object.keys(st.limits).length) return;
    let changed = false;
    for (const p of list(weekStart())) {
      const step = p.used === null ? 0 : STEPS.find(s => p.used >= s) || 0, key = `${q.resetAt || 0}|${step}`, old = String(st.said[p.dir] || '').split('|');
      if (!step || (old[0] === String(q.resetAt || 0) && Number(old[1]) >= step)) continue;
      st.said[p.dir] = key; changed = true;
      ctx.broadcast({ t: 'budget', name: p.name, step, limit: p.limit, week: Math.round(p.week) });
    }
    if (changed) save();
  }
  let last = 0;
  ctx.on('quota', () => { if (Date.now() - last > 10 * 60e3) { last = Date.now(); try { check(); } catch (e) { console.error('[Kalyxo] budget :', e.message); } } });
  ctx.route('POST', /^\/api\/usage\/budget$/, async ({ req, res }) => {
    const b = await ctx.readBody(req) || {}, dir = String(b.dir || ''), pct = Number(b.pct);
    if (!path.isAbsolute(dir) || !Number.isInteger(pct) || pct < 0 || pct > 100) return ctx.json(res, 400, { error: 'budget invalide' });
    if (pct && !Object.hasOwn(st.limits, dir) && Object.keys(st.limits).length >= MAX) return ctx.json(res, 400, { error: 'trop de budgets' });
    delete st.said[dir];
    if (pct) st.limits[dir] = pct; else delete st.limits[dir];
    save(); ctx.json(res, 200, { ok: true });
  });
  return { list, check };
};
Object.assign(module.exports, { shares, projectOf });
