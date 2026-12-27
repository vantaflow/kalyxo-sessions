'use strict';
// Code par mail pour confirmer un geste demandé par une session (lib/peers.js). Le serveur de synchro l'envoie à l'adresse du propriétaire et
// le vérifie (sync-worker/src/owner-entry.js) : Kalyxo ne le voit jamais passer avant que l'utilisateur le donne, une session non plus.
// Ordinateur : avec le compte de synchro. Kalyxo hébergé, sans compte : KALYXO_ACTION_URL et KALYXO_ACTION_KEY (réglages du serveur), une
// clé qui ne sert qu'à envoyer ces mails ; retirée de l'environnement ici, donc pas donnée aux sessions.
const crypto = require('node:crypto');

module.exports = function mailcode(ctx) {
  const HOSTED = { url: String(process.env.KALYXO_ACTION_URL || '').replace(/\/$/, ''), key: String(process.env.KALYXO_ACTION_KEY || '') };
  delete process.env.KALYXO_ACTION_KEY;
  async function where() {
    if (HOSTED.url && HOSTED.key) return { url: HOSTED.url, headers: { authorization: `Bearer ${HOSTED.key}` } };
    const info = ctx.syncInfo?.();
    return info ? { url: info.url.replace(/\/$/, ''), headers: await ctx.syncHeaders() } : null;
  }
  async function call(path, body) {
    const w = await where();
    if (!w) throw new Error('aucun envoi de mail réglé sur cette machine (synchronisation, ou réglage du serveur)');
    let r; try {
      r = await fetch(w.url + '/account/action/' + path, { method: 'POST', headers: { ...w.headers, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(20000) });
    } catch { throw new Error('serveur des mails injoignable : réessaie dans un instant'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error([401, 404].includes(r.status) ? 'l’envoi de mail n’est pas encore réglé pour ce compte' : String(d.error || `serveur des mails : ${r.status}`)), { code: r.status });
    return d;
  }
  ctx.mailCode = {
    // o : { session, name, folder, start, mode }, mis en forme par le serveur ; rend { id, mail } (adresse masquée)
    async ask(o) { const id = crypto.randomBytes(16).toString('hex'), d = await call('mail', { ...o, id }); return { id, mail: String(d.mail || '') }; },
    check: (id, code) => call('check', { id, code: String(code).replace(/\D/g, '').slice(0, 6) }),
  };
};
