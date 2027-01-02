'use strict';
// Kalyxo sur téléphone, comme une application (maquette acceptée le 02/01/2027). body.phone (public/mobile.js) : écran étroit et tactile ; une fenêtre
// étroite sur ordinateur ne change pas. L'accueil est la liste des sessions (body.sideOpen), une session glisse par-dessus, les onglets du bas ouvrent
// les autres écrans, les menus montent du bas. Rien n'est refait : mêmes écrans, mêmes boutons, rangés autrement (public/phone.css).
(() => {
  const F = window.csmFeatures, B = document.body, side = $('#side'), list = $('#list'), menu = $('#ctx');
  const phone = () => B.classList.contains('phone'), home = () => B.classList.contains('sideOpen');
  const wide = () => B.classList.contains('desk'); // ordinateur et tablette : mêmes rubriques, debout à gauche (public/desk.js)
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const ICONS = {
    sessions: 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-8l-4.5 3.500V17H5a1.5 1.5 0 0 1-1.500-1.500v-9A1.500 1.500 0 0 1 5 5z',
    todo: 'M4 13.500h4.500l1.500 2.500h4l1.500-2.500H20M4 13.500 6.500 5h11L20 13.500V18a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 18z',
    history: 'M20.500 12a8.500 8.500 0 1 1-17 0 8.500 8.500 0 0 1 17 0zM12 7v5l3.500 2',
    files: 'M3.500 7.500A1.500 1.500 0 0 1 5 6h4l2 2.500h8a1.500 1.500 0 0 1 1.500 1.500v7.500A1.500 1.500 0 0 1 19 19H5a1.500 1.500 0 0 1-1.500-1.500z',
    tools: 'M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v5H4zM14 15h6v5h-6z',
    settings: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM12 3.500v2.300M12 18.200v2.300M3.500 12h2.300M18.200 12h2.300M6 6l1.600 1.600M16.400 16.400 18 18M18 6l-1.600 1.600M7.600 16.400 6 18',
    back: 'm14.500 5-7 7 7 7', dots: 'M5.500 12h.01M12 12h.01M18.500 12h.01',
  };
  const icon = (name, width = 1.9) => { const s = svgIcon(ICONS[name], 25); s.setAttribute('stroke-width', width); return s; };

  // ---- écrans des onglets : les fenêtres qui existent, posées au-dessus de la liste sans couvrir les onglets. Ouvertes depuis une session : en entier, comme avant
  const files = $('#btnHostFiles');
  const TABS = [
    { k: 'sessions', n: 'Sessions' },
    { k: 'todo', n: 'À traiter', dlg: $('#dlgAttention'), open: () => F.openAttention() },
    { k: 'history', n: 'Historique', dlg: $('#dlgHistory'), open: () => openHistory() },
    { k: 'files', n: 'Fichiers', dlg: $('#dlgFiles'), open: () => F.openFiles() },
    { k: 'settings', n: 'Réglages', dlg: $('#dlgSettings'), open: () => F.openSettings() },
    { k: 'tools', n: 'Outils', run: () => F.openTools() }, // ordinateur et tablette ; sur téléphone, le bouton « … » de la liste
  ];
  const pages = TABS.filter(x => x.dlg).map(x => x.dlg), isPage = d => d.open && d.classList.contains('page');
  const closePages = but => { for (const d of pages) if (d !== but && isPage(d)) d.close(); };
  const bar = el('nav', { id: 'tabBar' }); bar.setAttribute('aria-label', t('Écrans'));
  const count = el('b', { className: 'tabN', hidden: true });
  for (const x of TABS) {
    x.b = el('button', { type: 'button', onclick: () => go(x) }, icon(x.k), el('span', { textContent: t(x.n) }));
    x.b.dataset.k = x.k; if (x.k === 'todo') x.b.append(count);
    bar.append(x.b);
  }
  B.append(bar);
  function mark() {
    const on = TABS.find(x => x.dlg && isPage(x.dlg)) || (wide() && B.classList.contains('toolsOn') ? TABS.at(-1) : TABS[0]);
    for (const x of TABS) { x.b.classList.toggle('on', x === on); if (x === on) x.b.setAttribute('aria-current', 'page'); else x.b.removeAttribute('aria-current'); }
    TABS[3].b.hidden = files.hidden; // Mes fichiers : seulement sur le Kalyxo en ligne
  }
  // application ouverte depuis l'écran d'accueil : selon le jour où l'icône a été ajoutée, iOS annonce une marge basse nulle, et le champ colle au bord de l'écran
  // (bugs.webkit.org 313800). Écran allongé, donc sans bouton d'accueil, et marge nulle : on la met
  const margin = () => {
    const probe = el('div'); probe.style.cssText = 'position:fixed;visibility:hidden;padding-bottom:env(safe-area-inset-bottom,0px)'; B.append(probe);
    const told = Number.parseFloat(getComputedStyle(probe).paddingBottom) || 0, [a, b] = [screen.width, screen.height].sort((x, y) => x - y); probe.remove();
    document.documentElement.style.setProperty('--foot', navigator.standalone && !told && b / a > 1.9 ? '26px' : 'env(safe-area-inset-bottom, 0px)');
  };
  margin(); window.addEventListener('resize', margin);
  const calm = () => document.activeElement?.blur?.(); // un champ prend la main à l'ouverture : le clavier couvrirait la moitié de l'écran
  // onglet déjà ouvert : retour en haut
  function go(x) {
    shut();
    if (x.run) { closePages(); x.run(); mark(); return; }
    if (wide() && !x.dlg) { closePages(); F.leaveTools(); mark(); return; }
    const open = x.dlg ? isPage(x.dlg) : !pages.some(isPage);
    if (open) {
      for (const e of x.dlg ? [x.dlg, ...x.dlg.querySelectorAll('ul, .setPages, .setNav, .atList, #filesList')] : [list]) e.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    closePages(x.dlg); if (x.dlg) void x.open();
    if (phone()) calm();
    mark();
  }
  for (const d of pages) {
    d.showModal = () => {
      if (!wide() && !(phone() && home())) { d.classList.remove('page'); HTMLDialogElement.prototype.showModal.call(d); return; }
      if (d.open) return;
      closePages(d); d.classList.add('page'); d.show(); if (phone()) calm();
      mark();
      sync();
    };
    // l'annonce d'une fermeture peut arriver après une réouverture : elle ne range plus rien, l'écran rouvert reste
    d.addEventListener('close', () => {
      if (d.open) return;
      d.classList.remove('page'); mark(); d.dispatchEvent(new Event('up')); sync();
    });
  }
  // ---- « retour » du téléphone : page des Réglages ou dossier (« set ») → onglet (« tab ») → liste (rien) ; session (« phone ») → liste. Le repère suit ce qui est
  // à l'écran, et un seul retour part à la fois : deux de suite, avant que le premier n'arrive, quitteraient Kalyxo
  let going = 0;
  const shown = () => { // ce que l'écran montre
    if (phone() && !home()) return 'phone';
    const d = pages.find(isPage); if (!d) return '';
    return phone() && d.matches('.inPage, .inFolder') ? 'set' : 'tab';
  };
  const noted = () => ['phone', 'set', 'tab'].find(k => history.state?.[k]) || ''; // ce que dit l'historique du navigateur
  function sync() {
    if (!(phone() || wide()) || going) return;
    const want = shown(), now = noted(); if (want === now) return;
    if (want === 'phone' && now) { history.replaceState({ phone: 1 }, ''); return; } // session ouverte depuis un onglet : elle prend sa place
    if (!now || (now === 'tab' && want === 'set')) {
      if (want === 'set' && !now) history.pushState({ tab: 1 }, '');
      history.pushState({ [want]: 1 }, '');
      return;
    }
    going = setTimeout(() => { going = 0; }, 1500);
    history.back();
  }
  F.phoneSync = sync;
  F.pagesHide = () => { // une session choisie : elle prend la feuille, et sa liste revient (select, public/app.js)
    if (!wide()) return;
    closePages(); B.classList.remove('toolsOn'); mark();
  };
  const todo = $('#btnAttention'), waiting = () => { const n = todo.hidden ? '' : $('#atCount').textContent.trim(); count.textContent = n; count.hidden = !n || n === '0'; back.querySelector('b').textContent = count.hidden ? '' : n; };

  // ---- accueil et session : retour par le bouton, le geste ou la touche « retour » du téléphone (une entrée d'historique par session ouverte)
  const back = $('#btnSide'), burger = el('span', { className: 'bgr', textContent: '☰' });
  back.replaceChildren(burger, el('span', { className: 'bk' }, icon('back', 2.4), el('span', { textContent: t('Sessions') }), el('b')));
  const IN = 'csm.phoneIn', note = v => { try { if (v) sessionStorage.setItem(IN, '1'); else sessionStorage.removeItem(IN); } catch { /* stockage refusé : on rouvre sur la liste */ } };
  const inside = () => { try { return !!sessionStorage.getItem(IN); } catch { return false; } };
  const banners = ['#authBanner', '#stale', '#updateBar'].map(x => $(x)), before = $('#paneHint');
  const place = now => { for (const b of banners) if (now) side.insertBefore(b, side.children[1]); else before.before(b); }; // mise à jour, connexion à renouveler : toujours sur l'écran affiché
  function moved(now) {
    note(!now); // page rechargée au milieu d'une session : on y revient
    place(now);
    if (now) {
      calm(); for (const hide of ['boardHide', 'chantierHide', 'hubHide', 'partyHide']) F[hide]?.(); // tableau, Chantiers, Savoir, débat : fermés, sinon ils resteraient ouverts derrière la liste
      sync();
      return;
    }
    closePages(); sync();
  }
  let was = null, large = wide(), menuOf = ''; // menuOf : session dont le panneau « … » est ouvert
  function watch() {
    if (large && !wide() && !phone()) closePages(); // fenêtre d'ordinateur devenue étroite : ces pages n'y existent pas
    large = wide();
    if (!phone()) { if (was !== null) { was = null; closePages(); for (const b of banners) before.before(b); } return; }
    if (was === null && !home() && !(active && inside())) { // on arrive sur la liste ; un repère de session resté d'avant mènerait « retour » dans une session
      was = true; B.classList.add('sideOpen'); place(true); mark();
      if (history.state) history.replaceState(null, '');
      return;
    }
    if (home() === was) return;
    was = home(); moved(was); mark();
  }
  new MutationObserver(watch).observe(B, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('popstate', e => {
    const mine = going; clearTimeout(going); going = 0; // demandé par sync : l'écran est déjà le bon
    if (!phone() && !wide()) return;
    if (!mine) {
      if (phone()) B.classList.toggle('sideOpen', !(e.state?.phone && active));
      if (!e.state) closePages();
      else if (e.state.tab) for (const d of pages) d.dispatchEvent(new Event('up')); // page ou dossier refermé (public/phoneset.js, phonefiles.js)
    }
    sync();
  });
  F.phoneHome = () => { // session affichée retirée (public/app.js)
    if (!phone()) return;
    if (menuOf) hideMenu();
    B.classList.add('sideOpen');
  };

  // ---- barre de la session : son état en toutes lettres sous son nom
  const say = el('span', { id: 'curSay' }); say.setAttribute('role', 'status'); $('#bar .subRow').append(say);
  window.addEventListener('csm:active', e => {
    const s = e.detail;
    if (!s) return;
    say.textContent = stateText(s, ' · ');
    say.className = statusOf(s);
  });
  // panneau d'une session, et une autre prend sa place (fermée ailleurs) : il se ferme, ses choix viseraient la mauvaise
  window.addEventListener('csm:active', e => { if (menuOf && e.detail?.id !== menuOf) hideMenu(); });

  // ---- menus qui montent du bas (showMenu, public/app.js) : voile derrière, titre, glisser vers le bas pour fermer
  const shade = el('div', { id: 'ctxShade', popover: 'manual', onclick: () => hideMenu() }); // un iPhone n'envoie d'appui qu'à un élément qui l'écoute
  F.menuShade = host => {
    if (!phone()) return;
    if (shade.parentElement !== host) host.append(shade);
    if (!shade.matches(':popover-open')) shade.showPopover();
  };
  menu.addEventListener('beforetoggle', e => {
    if (e.newState !== 'closed') return;
    menuOf = '';
    if (shade.matches(':popover-open')) shade.hidePopover();
  });
  let drag = null;
  menu.addEventListener('touchstart', e => { drag = phone() && menu.scrollTop <= 0 ? { y: e.touches[0].clientY, d: 0 } : null; }, { passive: true });
  menu.addEventListener('touchmove', e => {
    if (!drag) return;
    drag.d = e.touches[0].clientY - drag.y;
    if (drag.d > 0) menu.style.translate = `0 ${drag.d}px`;
    else if (drag.d < -4) drag = null;
  }, { passive: true });
  menu.addEventListener('touchend', () => { const far = drag?.d > 90; drag = null; menu.style.translate = ''; if (far) hideMenu(); });
  let at = [0, 0]; addEventListener('pointerdown', e => { at = [e.clientX, e.clientY]; }, true); // ordinateur : le menu s'ouvre sous le pointeur
  const sheet = (title, items) => { showMenu(items, ...(phone() ? [0, 0] : at)); if (phone()) menu.prepend(el('h3', { textContent: title })); };
  F.phoneSheet = sheet;
  // choix : panneau du bas, à la place de la liste du navigateur ; rows : les libellés qui contiennent une liste
  F.phoneChoices = (root, rows) => root.addEventListener('click', e => {
    const label = e.target.closest(rows), s = label?.querySelector(':scope > select'); if (!phone() || !s || s.disabled || e.target.closest('button')) return;
    e.preventDefault();
    const title = [...label.childNodes].filter(n => n !== s).map(n => n.textContent).join('').trim();
    const choose = o => {
      if (s.value === o.value) return;
      s.value = o.value;
      for (const ev of ['input', 'change']) s.dispatchEvent(new Event(ev, { bubbles: true }));
    };
    sheet(title, [...s.options].filter(o => !o.hidden).map(o => [o.textContent, () => choose(o), { kbd: o.selected ? '✓' : '', disabled: o.disabled }]));
  });
  const click = id => () => $(id).click();
  // outils de la liste, sortis de l'écran : tableau, chantiers, skills, débat, coffre… ; on : pas retirés sur le Kalyxo en ligne
  const shownElse = id => { const b = $(id); return !!b && !b.hidden; };
  const tools = el('button', { id: 'btnTools', type: 'button', className: 'icon' }, icon('dots', 3)); tools.setAttribute('aria-label', t('Outils')); tools.title = t('Outils');
  tools.onclick = () => sheet(t('Outils'), [
    ['Tableau des sessions', click('#btnBoard')], ['Chantiers', click('#btnChantiers')], ['Skills', click('#btnSkills')], ...(shownElse('#btnParty') ? [['Party mode', click('#btnParty')]] : []),
    '-', ['Nouveau groupe', () => newGroup()], ['Coffre', click('#btnVault')],
    ...(shownElse('#btnMachines') ? [['Piloter une autre machine', click('#btnMachines')]] : []), ...(shownElse('#btnHostRestart') ? ['-', ['Redémarrer Kalyxo', click('#btnHostRestart')]] : []),
  ]);
  $('#btnNew').before(tools);
  // « … » d'une session : ce que la barre montre sur ordinateur, puis son menu habituel
  const more = $('#btnMore'), usual = more.onclick;
  more.onclick = e => {
    const s = sessions.get(active); if (!phone() || !s) { usual(e); return; }
    const chat = $('#btnChat'), changes = $('#btnChanges'), n = changes.dataset.n ? ` (${changes.dataset.n})` : '';
    sheet(s.name, [
      ...(chat.hidden ? [] : [[F.chatOn?.(active) ? 'Voir le terminal' : 'Voir la discussion', () => chat.click()]]), ...(shownElse('#btnView') ? [[$('#btnView .lbl').textContent, click('#btnView')]] : []),
      [t('Fichiers modifiés') + n, () => changes.click()], ...(shownElse('#btnMockups') ? [['Maquettes', click('#btnMockups')]] : []), ['Joindre un fichier…', () => pickFiles(active)], ...(s.alive ? [['Mettre en pause', () => pauseSession(active)]] : []),
      '-', ...sessionItems(active),
    ]);
    menuOf = s.id;
  };
  // une limite (limitBox, public/chat.js) : « 5 h : reste 80 % », et dessous quand elle repart ; le reste, son texte
  const lineOf = x => {
    if (!x.matches('.cLeft')) { const text = x.textContent.replace(/ ▾$/, ''); return text[0].toUpperCase() + text.slice(1); }
    const back = x.querySelector('small').textContent, left = [...x.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.data).join('').trim();
    return `${x.querySelector('b').textContent}${LANG === 'en' ? ': ' : ' : '}${left}${back ? '\n' + back : ''}`;
  };
  // « + » de la discussion (public/chat.js) : joindre, puis modèle, autorisations et quotas, que l'ordinateur montre sous le champ
  F.chatPlus = (id, infos) => sheet(t('Ajouter'), [
    ['Photo ou fichier…', () => pickFiles(id)], ['Mes prompts…', () => F.openPrompts(id)], '-',
    ...[...infos.children].map(x => [lineOf(x), () => x.click(), { disabled: !x.matches('button') }]),
  ]);

  // ---- glisser une ligne vers la gauche : mettre en pause (ou reprendre), fermer
  let sw = null, opened = '', skip = false; // opened : ligne dont les boutons sont sortis ; la liste est redessinée souvent, ils sont remis
  const rowOf = id => [...list.children].find(x => x.dataset.id === id);
  const acts = s => {
    const b = (cls, text, run) => el('button', { type: 'button', className: cls, textContent: t(text), onclick: e => { e.stopPropagation(); shut(); void tell(run()); } });
    return el('div', { className: 'swActs' }, s.alive ? b('swPause', 'Pause', () => pauseSession(s.id)) : b('swPause', 'Reprendre', () => resume(s.id)), b('swClose', 'Fermer', () => closeSession(s.id)));
  };
  function shut() { opened = ''; for (const x of list.querySelectorAll('.swActs')) x.remove(); }
  function pull(id, still) {
    const li = rowOf(id), s = sessions.get(id); shut(); if (!li || !s) return;
    opened = id; const a = acts(s); if (still) a.classList.add('still');
    li.append(a);
  }
  list.addEventListener('touchstart', e => {
    const li = e.target.closest('li[data-id]'), p = e.touches[0]; skip = false;
    if (e.target.closest('.swActs')) return;
    if (opened) { shut(); skip = true; } // un appui ailleurs range les boutons, sans ouvrir la session
    sw = phone() && li && e.touches.length === 1 ? { id: li.dataset.id, x: p.clientX, y: p.clientY } : null;
  }, { passive: true });
  list.addEventListener('touchmove', e => {
    if (!sw) return;
    const dx = e.touches[0].clientX - sw.x, dy = e.touches[0].clientY - sw.y;
    if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { sw = null; return; }
    if (dx < -36) { skip = true; pull(sw.id); sw = null; }
  }, { passive: true });
  list.addEventListener('click', e => { if (skip && !e.target.closest('.swActs')) { e.stopPropagation(); e.preventDefault(); } skip = false; }, true);
  // double appui : « Renommer » s'ouvrait, comme au double clic ; il reste dans le menu
  for (const x of [list, $('#bar')]) x.addEventListener('dblclick', e => { if (phone()) { e.stopPropagation(); e.preventDefault(); } }, true);
  new MutationObserver(() => { if (opened && !rowOf(opened)?.querySelector('.swActs')) pull(opened, true); }).observe(list, { childList: true });

  // ---- historique : par jour, une conversation par ligne (renderHistory, public/app.js) ; appui long : son menu, qu'un iPhone n'ouvre pas tout seul
  const DAY = 864e5, rowsOf = $('#histList');
  const dayOf = (at, now = new Date()) => {
    const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY); if (days < 2) return t(days < 1 ? 'Aujourd’hui' : 'Hier');
    if (days < 7) return t('Ces derniers jours');
    const month = new Date(at).toLocaleDateString(LANG, { month: 'long', year: 'numeric' }); return month[0].toUpperCase() + month.slice(1);
  };
  F.historyLook = items => {
    if (!phone() && !wide()) return;
    let day = '', prev = null;
    for (const [i, li] of histRows().entries()) {
      const h = items[i]; if (!h) break;
      const d = dayOf(h.mtime), at = new Date(h.mtime), today = at.toDateString() === new Date().toDateString();
      if (d !== day) { li.dataset.day = d; prev?.classList.add('end'); day = d; }
      li.querySelector('.c').textContent = [(h.cwd || '').split(/[\\/]/).findLast(Boolean), today ? at.toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit' }) : at.toLocaleDateString(LANG, { day: 'numeric', month: 'short' }), h.elsewhere && `${t('plus récente sur')} ${h.elsewhere.name}`].filter(Boolean).join(' · ');
      prev = li;
    }
    prev?.classList.add('end');
  };
  let hold = 0, held = false, from = null;
  const letGo = () => { clearTimeout(hold); hold = 0; };
  rowsOf.addEventListener('touchstart', e => {
    const li = e.target.closest('li:not(.histErr)'), p = e.touches[0]; held = false; from = p; letGo(); if (!phone() || !li?.oncontextmenu || e.touches.length > 1) return;
    hold = setTimeout(() => { held = true; li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.clientX, clientY: p.clientY })); }, 550);
  }, { passive: true });
  rowsOf.addEventListener('touchmove', e => { const p = e.touches[0]; if (from && Math.hypot(p.clientX - from.clientX, p.clientY - from.clientY) > 10) letGo(); }, { passive: true }); // un doigt tremble toujours un peu
  for (const ev of ['touchend', 'touchcancel']) rowsOf.addEventListener(ev, letGo, { passive: true });
  rowsOf.addEventListener('contextmenu', () => { if (hold) { held = true; letGo(); } }, true); // Android l'ouvre lui-même
  rowsOf.addEventListener('click', e => { if (held) { held = false; e.stopPropagation(); e.preventDefault(); } }, true);

  new MutationObserver(waiting).observe(todo, { attributes: true, childList: true, characterData: true, subtree: true });
  waiting(); mark(); watch();
})();
