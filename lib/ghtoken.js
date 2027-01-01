'use strict';
// Jeton de la CLI GitHub de l'utilisateur (« gh auth token »). Trouvé : gardé. Absent, ou commande trop lente : redemandé au bout de 30 s, pour
// qu'un « gh auth login » compte sans relancer Kalyxo. Refusé par GitHub : oublié.
const { execFile } = require('node:child_process');

const AGAIN_MS = 30e3;
const ask = () => new Promise((ok, no) => { execFile('gh', ['auth', 'token'], { timeout: 8000, windowsHide: true, encoding: 'utf8' }, (e, out) => (e ? no(e) : ok(out))); }); // NOSONAR gh de l'utilisateur, trouvé dans son PATH
function reader({ run = ask, now = Date.now } = {}) {
  let token = '', at = -Infinity, pending = null;
  const get = () => {
    if (token || now() - at < AGAIN_MS) return Promise.resolve(token);
    pending ||= run().catch(() => '').then(out => { token = String(out || '').trim(); at = now(); return token; }).finally(() => { pending = null; });
    return pending;
  };
  get.reset = () => { token = ''; at = -Infinity; };
  get.refused = t => { if (t && t === token) get.reset(); };
  return get;
}
module.exports = { reader, ghToken: reader() };
