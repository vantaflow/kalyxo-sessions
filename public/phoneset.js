'use strict';
// Réglages sur téléphone (public/phone.js) : la liste des rubriques, puis une page qui glisse par-dessus ; un choix s'ouvre en panneau du bas ; une longue
// explication montre ses deux premières lignes, le reste au toucher. Mêmes réglages et mêmes champs que sur ordinateur (public/settings.js).
(() => {
  const F = window.csmFeatures, B = document.body, dlg = $('#dlgSettings'), nav = dlg.querySelector('.setNav'), phone = () => B.classList.contains('phone');
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const LOOK = { // pastille de chaque rubrique : couleur, dessin
    general: ['#7d8088', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM12 3.5v2.3M12 18.2v2.3M3.5 12h2.3M18.2 12h2.3M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18'], sessions: ['#b8552f', 'M6 5h12a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM6 14h12a2 2 0 0 1 2 2v1a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1a2 2 0 0 1 2-2z'],
    terminal: ['#3b3d44', 'm5 8 4 4-4 4M12 17h7'], alerts: ['#c4492b', 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4'], quota: ['#a86a0c', 'M4.5 17a8.5 8.5 0 1 1 15 0M12 14l4-4.5'], sync: ['#1f8a7a', 'M5 10a7.5 7.5 0 0 1 13.5-2.5M19 4v4h-4M19 14a7.5 7.5 0 0 1-13.5 2.5M5 20v-4h4'],
    friends: ['#5b7a9a', 'M12 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM3.5 19a5.5 5.5 0 0 1 11 0M16 6.5a3 3 0 0 1 0 5.5M17.5 14.5a5.5 5.5 0 0 1 3 4.5'], security: ['#6b5a8e', 'M7.5 11h9a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM8.5 11V8a3.5 3.5 0 0 1 7 0v3'], memory: ['#4d7d5c', 'M12 4 20 8.500 12 13 4 8.500zM4 13l8 4.500 8-4.500'],
    quality: ['#4d7d5c', 'm5 12.5 5 5L20 7'], templates: ['#9a6b4a', 'M5 5.500A2 2 0 0 1 7 4h12v14H7a2 2 0 0 0-2 2zM19 18v2H7'], party: ['#5b7a9a', 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5z'], transfer: ['#7d8088', 'M4 7h9M17 7h3M4 17h3M11 17h9M17 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z'], about: ['#7d8088', 'M20.500 12a8.500 8.500 0 1 1-17 0 8.500 8.500 0 0 1 17 0zM12 11v5M12 8v.1'],
  };
  const rows = [...nav.querySelectorAll('[data-st]')], values = new Map();
  for (const b of rows) {
    const [color, path] = LOOK[b.dataset.st] || LOOK.general, tile = el('span', { className: 'tile' }, svgIcon(path, 19)), v = el('span', { className: 'val' }); tile.style.background = color;
    values.set(b.dataset.st, v); b.prepend(tile); b.append(v);
  }
  const chosen = k => dlg.querySelector(`select[data-set="${k}"]`)?.selectedOptions[0]?.textContent.replace(/\s*\(.*\)$/, '') || '';
  // valeur actuelle à droite de chaque rubrique ; coins arrondis de la première et de la dernière visibles de chaque groupe (les avancées sont cachées)
  function draw() {
    if (!phone()) return;
    const say = { general: chosen('lang'), sessions: chosen('defaultModel'), alerts: t(SETTINGS.notifications ? 'Activées' : 'Coupées'), sync: SETTINGS.syncCode ? t('Activée') : '' };
    for (const [k, v] of values) v.textContent = say[k] || '';
    let last = null;
    for (const e of nav.children) {
      e.classList.remove('first', 'end');
      if (e.matches('h6')) { last?.classList.add('end'); last = null; } else if (getComputedStyle(e).display !== 'none') { if (!last || e.id === 'setAdvBtn') { last?.classList.add('end'); e.classList.add('first'); } last = e; }
    }
    last?.classList.add('end');
    for (const h of nav.querySelectorAll('h6')) { let n = h.nextElementSibling; while (n && !n.matches('h6') && !n.classList.contains('first')) n = n.nextElementSibling; h.classList.toggle('alone', !n || n.matches('h6') || n.id === 'setAdvBtn'); } // groupe entièrement caché
  }

  // ---- une page par-dessus la liste ; « retour » du téléphone : la liste, sans quitter les Réglages
  const back = el('button', { id: 'setBack', type: 'button' }, svgIcon('m14.5 5-7 7 7 7', 25), el('span', { textContent: t('Réglages') })); dlg.querySelector('.histHead').prepend(back);
  function enter() {
    if (!phone()) return;
    dlg.classList.add('inPage'); dlg.querySelector('.setPages').scrollTop = 0; fold();
    if (dlg.classList.contains('page') && !history.state?.set) history.pushState({ set: 1 }, '');
  }
  function leave() {
    dlg.classList.remove('inPage'); draw();
    if (history.state?.set) history.back();
  }
  back.onclick = leave; dlg.addEventListener('close', leave);
  window.addEventListener('popstate', e => { if (!e.state?.set) { dlg.classList.remove('inPage'); draw(); } });
  nav.addEventListener('click', e => { if (e.target.closest('[data-st]')) enter(); });
  // ouverts sur une page précise (un lien, la palette) : la page ; par l'onglet ou sans rien demander : la liste
  const open = F.openSettings;
  F.openSettings = async (...a) => { const r = await open(...a); if (phone()) { if (a[0]) enter(); else dlg.classList.remove('inPage'); draw(); } return r; };
  $('#btnSettings').onclick = () => F.openSettings();
  for (const e of ['csm:settings', 'csm:settings-page']) window.addEventListener(e, () => { if (dlg.open) { draw(); fold(); } });

  // ---- choix : panneau du bas, à la place de la liste du navigateur
  dlg.addEventListener('click', e => {
    const label = e.target.closest('.setCard > label'), s = label?.querySelector(':scope > select'); if (!phone() || !s || s.disabled || e.target.closest('button')) return;
    e.preventDefault();
    const title = [...label.childNodes].filter(n => n !== s).map(n => n.textContent).join('').trim();
    F.phoneSheet(title, [...s.options].filter(o => !o.hidden).map(o => [o.textContent, () => { if (s.value === o.value) return; s.value = o.value; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); }, { kbd: o.selected ? '✓' : '', disabled: o.disabled }]));
  });
  // longues explications : deux lignes, tout au toucher
  function fold() { if (phone()) for (const p of dlg.querySelectorAll('.setPages > section:not([hidden]) p.hint:not(.long)')) if (p.textContent.length > 120 && !p.querySelector('button, a, input')) p.classList.add('long'); }
  dlg.addEventListener('click', e => { const p = phone() && e.target.closest('p.hint.long'); if (p) p.classList.toggle('all'); });
  // Mon compte, sur le Kalyxo en ligne : une ligne en bas de la liste
  const account = document.documentElement.dataset.compte;
  if (account) nav.append(el('a', { id: 'setAccount', href: account, target: '_blank', rel: 'noopener', textContent: t('Mon compte') }));
  draw();
})();
