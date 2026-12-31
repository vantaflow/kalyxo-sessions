'use strict';
// Kalyxo d'un espace répond-il, et une session y travaille-t-elle ? Lancée dans le réseau de cet espace, sans aucun droit : ce qu'il répond vient
// d'une autre personne, donc rien n'en est gardé que « oui », « non » ou rien. « attendre » : rend la main dès qu'il répond (60 s au plus).
const BASE = 'http://127.0.0.1:7890', MAX = 8 * 1024 * 1024;
async function get(p, headers = {}) {
  const r = await fetch(BASE + p, { headers, redirect: 'error', signal: AbortSignal.timeout(6000) }), parts = []; let n = 0;
  if (!r.ok) throw new Error(`réponse ${r.status}`);
  for await (const c of r.body) { n += c.length; if (n > MAX) throw new Error('réponse trop longue'); parts.push(c); }
  return Buffer.concat(parts).toString('utf8');
}
async function busy() {
  const html = await get('/'), token = (/name="csm-token" content="([^"\s]+)"/.exec(html) || /CSM_TOKEN\s*=\s*["']([^"'\s]+)/.exec(html) || [])[1] || '';
  return JSON.parse(await get('/api/sessions', { 'x-csm-token': token })).some(s => ['working', 'starting'].includes(s?.status));
}
async function wait() {
  for (let i = 0; i < 60; i++) { try { await get('/'); return; } catch { await new Promise(r => { setTimeout(r, 1000); }); } }
  throw new Error('ne répond pas');
}
(process.argv[2] === 'attendre' ? wait().then(() => 'pret') : busy().then(b => (b ? 'oui' : 'non'))).then(t => { process.stdout.write(t); }, e => { console.error(String(e.message).slice(0, 200)); process.exitCode = 1; });
