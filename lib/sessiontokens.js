'use strict';
// Jetons donnés aux sessions : HMAC de l'id avec un secret gardé en mémoire seulement (neuf à chaque démarrage). Deux par session :
// - jeton de session (S-06), dans l'environnement : hooks, MCP csm-memoire ; tout ce que Claude exécute en hérite ;
// - jeton de hook (chantier bac-a-sable, D-13), écrit seulement dans le fichier de réglages d'une session partagée : une commande de
//   la session ne peut pas se faire passer pour un hook avec le jeton de son environnement.
// Index jeton → id (C-9) : une recherche par requête au lieu d'une comparaison par session ; entrée purgée quand la session
// n'existe plus (à la suppression, ou à la première lecture qui la trouve absente).
const crypto = require('node:crypto');

const TOKEN = /^[0-9a-f]{64}$/;

function tokens(secret, sessions, label) {
  const byId = new Map(), byToken = new Map(), turn = new Map(), make = id => crypto.createHmac('sha256', secret).update(`${label}${id}\0${turn.get(id) || 0}`).digest('hex');
  function tokenFor(id) {
    let t = byId.get(id);
    if (!t) { t = make(id); byId.set(id, t); byToken.set(t, id); }
    return t;
  }
  function drop(id) {
    const t = byId.get(id);
    if (t !== undefined) { byId.delete(id); byToken.delete(t); }
  }
  // session à qui ce jeton a été donné, ou null ; jeton de 64 caractères hexadécimaux, comparé en temps constant
  // au jeton recalculé (l'index ne fait que trouver le candidat)
  function sessionOf(tk) {
    if (typeof tk !== 'string' || !TOKEN.test(tk)) return null;
    const id = byToken.get(tk);
    if (id === undefined) return null;
    const s = sessions.get(id);
    if (!s) { drop(id); return null; }
    return crypto.timingSafeEqual(Buffer.from(tk), Buffer.from(make(id))) ? s : null;
  }
  // changement de régime (partagée ou non) : l'ancien jeton ne vaut plus rien, même gardé par un processus détaché
  const renew = id => { drop(id); turn.set(id, (turn.get(id) || 0) + 1); };
  return { tokenFor, sessionOf, drop, renew, forget: id => { drop(id); turn.delete(id); }, size: () => byId.size };
}

function createSessionTokens(secret, sessions) {
  const env = tokens(secret, sessions, 'csm-session\0'), hook = tokens(secret, sessions, 'csm-hook\0');
  return { tokenFor: env.tokenFor, sessionOf: env.sessionOf, size: env.size, hookTokenFor: hook.tokenFor, sessionOfHook: hook.sessionOf, renew: id => { env.renew(id); hook.renew(id); }, drop: id => { env.forget(id); hook.forget(id); } };
}

module.exports = { createSessionTokens };
