'use strict';
// Avant le tout premier affichage : la bonne mise en page (téléphone, tablette, ordinateur) et le bon thème. Sans lui, la page se dessinait d'abord avec
// l'habillage de base, en sombre, le temps que les autres fichiers arrivent ; un iPhone en gardait même la couleur noire derrière l'heure. Chargé dans
// l'en-tête : rien n'est dessiné avant. Classes reprises ensuite par public/mobile.js, thème par public/app.js.
// « early » : fond seul, le temps que l'écran soit construit ; retirée par le dernier fichier (public/deskpages.js), ou sans lui après 4 s (public/desk.css)
(() => {
  const R = document.documentElement, is = q => matchMedia(q).matches, tint = document.querySelector('meta[name=theme-color]');
  const kept = (where, key) => { try { return JSON.parse(window[where].getItem(key)); } catch { return null; } };
  const small = is('(max-width: 760px)'), phone = small && is('(pointer: coarse)'), theme = kept('localStorage', 'csm.themeNow');
  // couleur du bord de l'écran, dite au téléphone (barre de l'heure) : celle du fond de la page (--pg, public/phone.css ; --ground, public/desk.css)
  const EDGE = { light: { phone: '#f4f2ee', desk: '#e8e4dc' }, dark: { phone: '#111214', desk: '#0d0e10' } };
  window.csmTint = name => { const c = EDGE[name] || EDGE.light; tint.content = is('(max-width: 760px)') ? c.phone : c.desk; };
  const system = is('(prefers-color-scheme: light)') ? 'light' : 'dark', now = ['light', 'dark'].includes(theme) ? theme : system;
  R.dataset.theme = now; window.csmTint(now);
  function dress() {
    const on = { mobile: small, phone, desk: !small, slim: !small && is('(max-width: 1000px)'), early: true };
    // téléphone : la liste, ou la session où l'on était (public/phone.js)
    on.sideOpen = phone && !(kept('sessionStorage', 'csm.phoneIn') && kept('localStorage', 'csm.active'));
    on.winTitle = window.csmNative?.platform === 'win32' && !!window.csmNative.setTitleBar;
    for (const [name, yes] of Object.entries(on)) document.body.classList.toggle(name, yes);
  }
  // <body> habillé dès qu'il existe, avant d'être dessiné
  new MutationObserver((_, seen) => {
    if (!document.body) return;
    seen.disconnect(); dress();
  }).observe(R, { childList: true });
})();
