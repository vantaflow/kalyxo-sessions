'use strict';
// Kalyxo d'un espace répond-il, et une session y travaille-t-elle ? Lancée dans le réseau de cet espace, sans aucun droit : ce qu'il répond vient
// d'une autre personne, donc rien n'en est gardé que « oui », « non » ou rien. « attendre » : rend la main dès qu'il répond (60 s au plus).
const http = require('node:http');
const BASE = 'http://127.0.0.1:7890', MAX = 8 * 1024 * 1024;
// http et non fetch : son en-tête Sec-Fetch-Mode ferait refuser la demande par un Kalyxo à mot de passe maître (lib/master.js)
function get(p, headers = {}) {
  return new Promise((done, no) => {
    const q = http.get(BASE + p, { headers, agent: false, signal: AbortSignal.timeout(6000) }, r => {
      if (r.statusCode < 200 || r.statusCode > 299) { r.resume(); no(new Error(`réponse ${r.statusCode}`)); return; }
      const parts = []; let n = 0;
      r.on('data', c => { n += c.length; if (n > MAX) q.destroy(new Error('réponse trop longue')); else parts.push(c); });
      r.on('error', no); r.on('end', () => done(Buffer.concat(parts).toString('utf8')));
    });
    q.on('error', no);
  });
}
// dormir : ce qui empêche aussi de l'arrêter au repos, une commande en fond ou une demande programmée (endormi, il ne la lancerait pas)
async function busy(sleeping) {
  const html = await get('/'), token = (/name="csm-token" content="([^"\s]+)"/.exec(html) || /CSM_TOKEN\s*=\s*["']([^"'\s]+)/.exec(html) || [])[1] || '';
  const auth = { 'x-csm-token': token }, list = JSON.parse(await get('/api/sessions', auth));
  if (list.some(s => ['working', 'starting'].includes(s?.status))) return true;
  return sleeping && (list.some(s => s?.bgShells > 0) || JSON.parse(await get('/api/schedules', auth)).some(x => x?.enabled === true && x.next > 0));
}
async function wait() {
  for (let i = 0; i < 60; i++) { try { await get('/'); return; } catch { await new Promise(r => { setTimeout(r, 1000); }); } }
  throw new Error('ne répond pas');
}
(process.argv[2] === 'attendre' ? wait().then(() => 'pret') : busy(process.argv[2] === 'dormir').then(b => (b ? 'oui' : 'non'))).then(t => { process.stdout.write(t); }, e => { console.error(String(e.message).slice(0, 200)); process.exitCode = 1; });
