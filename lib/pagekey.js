'use strict';
// La page de Kalyxo contient la clé de l'application (public/index.html, csm-token) : qui l'obtient commande toutes les sessions. Or une
// adresse comme http://127.0.0.1:7890 s'ouvre aussi depuis un autre compte du même ordinateur. La page n'est donc donnée qu'à :
//   - l'application, qui montre la clé (en-tête X-CSM-Token), lue dans le dossier de données de ce compte (lib/apptoken.js) ;
//   - une adresse à usage unique, valable une minute (commande « kalyxo ») ;
//   - une page déjà ouverte qui se recharge : clé de page, gardée par l'onglet (sessionStorage, propre à cette adresse et à ce port),
//     neuve à chaque démarrage. Pas de cookie : le navigateur l'enverrait à tous les ports de 127.0.0.1, ceux d'un autre compte compris.
// Les autres reçoivent une page sans clé, qui explique quoi faire. Kalyxo en ligne : la porte a déjà vérifié (server.js).
const crypto = require('node:crypto');

const LINK_MS = 60e3, NONCE = /^[0-9a-f]{32}$/, random = () => crypto.randomBytes(24).toString('hex');
const same = (a, b) => { const h = v => crypto.createHash('sha256').update(String(v ?? '')).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
// preuve que le serveur qui répond a la même clé que nous, sans la lui envoyer (« ici », electron/main.js et bin/csm.js). port : celui de notre bout
// de la connexion ; un programme placé entre les deux en a un autre, la preuve qu'il relaierait est fausse
const sign = (token, what) => (token ? crypto.createHmac('sha256', token).update(what).digest('hex') : '');
const proof = (token, nonce, port) => (NONCE.test(nonce || '') && port > 0 ? sign(token, `ici|${nonce}|${port}`) : '');
// réponse gardée ouverte : seulement pour qui a la clé, un autre compte ne prend pas les places
const keep = (token, nonce) => sign(token, `garde|${nonce}`), keeps = (token, nonce, v) => !!token && same(v, keep(token, nonce));

function pageKey(token, now = Date.now) {
  const page = random(), links = new Map();
  return {
    page,
    link() {
      for (const [k, end] of links) if (end < now()) links.delete(k);
      const k = random(); links.set(k, now() + LINK_MS); return '/?cle=' + k;
    },
    allowed(req, url) {
      if (token && same(req.headers['x-csm-token'], token)) return true;
      const k = url.searchParams.get('cle') || '', end = links.get(k); links.delete(k);
      return end >= now() || same(k, page);
    },
  };
}
// ferme.js : un onglet autorisé rouvre la vraie page. boot et ready : page complète pour la surveillance de la fenêtre (electron/main.js)
const CLOSED = `<!doctype html><html lang="fr" data-boot="1" data-ready="1"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Kalyxo Sessions</title></head>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;background:#14161a;color:#e8eaed">
<h1 style="font-size:22px">Kalyxo est ouvert ici, mais pas dans cette fenêtre</h1>
<p>Un autre compte de cet ordinateur utilise Kalyxo, ou Kalyxo a redémarré depuis l’ouverture de cette page.</p>
<ul><li>C’est ton Kalyxo : ouvre-le avec l’application, ou tape <b>kalyxo</b> dans un terminal.</li><li>C’est celui d’un autre compte : il doit le quitter d’abord.</li></ul>
<p lang="en" style="opacity:.75">Kalyxo is running on this computer, but not in this window: another account is using it, or it has restarted since this page was opened. If it is yours, open it with the app or type <b>kalyxo</b> in a terminal. Otherwise the other account has to quit it first.</p>
<script src="/ferme.js"></script></body></html>`;
module.exports = { pageKey, proof, keep, keeps, CLOSED };
