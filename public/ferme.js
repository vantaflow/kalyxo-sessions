'use strict';
// Page sans clé (lib/pagekey.js) : cet onglet avait la vraie page et se recharge, sa clé de page la rouvre. Retirée avant : si elle ne vaut
// plus rien (Kalyxo redémarré), on reste ici au lieu de tourner sans fin ; la vraie page la remet (public/app.js)
try {
  const k = sessionStorage.getItem('kalyxo.page'); sessionStorage.removeItem('kalyxo.page');
  if (k) location.replace('/?cle=' + encodeURIComponent(k));
  else if (location.search) history.replaceState(null, '', location.pathname); // clé périmée : ne reste pas dans l'adresse
} catch { /* stockage bloqué : la page dit quoi faire */ }
