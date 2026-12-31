'use strict';
// Lecture d'une réponse entière, corps compris. Une connexion peut se figer après les en-têtes (route réseau qui perd des paquets) :
// sans octet reçu pendant `idle`, elle est abandonnée et l'appelant réessaie sur une neuve ; tant que ça avance, même lentement, elle continue
// (jusqu'à `max`).
async function getWhole(url, options, { idle, max }) {
  const ctl = new AbortController(), stop = () => ctl.abort(new DOMException('délai dépassé', 'TimeoutError'));
  const cap = setTimeout(stop, max);
  let quiet = setTimeout(stop, idle);
  const alive = () => { clearTimeout(quiet); quiet = setTimeout(stop, idle); };
  try {
    const r = await fetch(url, { ...options, signal: ctl.signal }), parts = [], at = Date.now(); // at : heure d'arrivée des en-têtes, pour comparer les horloges
    alive();
    if (r.body) for await (const c of r.body) { parts.push(c); alive(); }
    // même interface qu'une réponse de fetch, pour ce qui est lu ensuite
    return Object.assign(new Response([204, 205, 304].includes(r.status) ? null : Buffer.concat(parts), { status: r.status, headers: r.headers }), { at });
  } finally { clearTimeout(cap); clearTimeout(quiet); }
}
module.exports = { getWhole };
