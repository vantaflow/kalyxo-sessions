'use strict';
// Fenêtre qui ne lit plus (onglet gelé, ordinateur en veille, réseau trop lent) : au-delà de `max` octets en attente, plus rien ne lui est
// envoyé, sinon la mémoire du serveur grossit sans fin. Sa connexion est alors coupée : la page se reconnecte seule et reçoit l'état du
// moment, au lieu de rester figée sur des messages qui lui manquent.
const readyUnder = max => function ready(c) {
  if (c.readyState !== 1) return false;
  if (c.bufferedAmount < max) return true;
  c.terminate(); // readyState n'est plus 1 ensuite
  return false;
};
module.exports = readyUnder;
