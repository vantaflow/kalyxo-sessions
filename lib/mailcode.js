'use strict';
// Code par mail pour confirmer un geste demandé par une session (lib/peers.js). Le serveur de synchro l'envoie à l'adresse du propriétaire et
// le vérifie (sync-worker/src/owner-entry.js) : Kalyxo ne le voit jamais passer avant que l'utilisateur le donne, une session non plus.
// Kalyxo hébergé seulement : KALYXO_ACTION_URL et KALYXO_ACTION_KEY (réglages du serveur), une clé qui ne sert qu'à envoyer ces mails ; retirée
// de l'environnement ici, donc pas donnée aux sessions. Sur un ordinateur, la question est posée à l'écran (lib/peers.js).
const crypto = require('node:crypto');

module.exports = function mailcode(ctx) {
  const HOSTED = { url: String(process.env.KALYXO_ACTION_URL || '').replace(/\/$/, ''), key: String(process.env.KALYXO_ACTION_KEY || '') };
  delete process.env.KALYXO_ACTION_KEY;
  async function call(path, body) {
    if (!HOSTED.url || !HOSTED.key) throw new Error('sur ce serveur, une session ne peut pas en ouvrir une autre : ouvre-la toi-même dans Kalyxo, ici ou sur ton ordinateur');
    let r; try {
      r = await fetch(HOSTED.url + '/account/action/' + path, { method: 'POST', headers: { authorization: `Bearer ${HOSTED.key}`, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(20000) });
    } catch { throw new Error('serveur des mails injoignable : réessaie dans un instant'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error([401, 404].includes(r.status) ? 'l’envoi de mail n’est pas encore réglé sur ce serveur' : String(d.error || `serveur des mails : ${r.status}`)), { code: r.status });
    return d;
  }
  ctx.mailCode = {
    // o : { session, name, folder, start, mode }, mis en forme par le serveur ; rend { id, mail } (adresse masquée)
    async ask(o) { const id = crypto.randomBytes(16).toString('hex'), d = await call('mail', { ...o, id }); return { id, mail: String(d.mail || '') }; },
    // vers un ordinateur : « ABCD 123456 », mot du mail et code du téléphone, dans n'importe quel ordre
    check: (id, code) => call('check', { id, code: String(code).replace(/\D/g, '').slice(0, 6), word: String(code).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) }),
  };
};
