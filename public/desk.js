'use strict';
// Kalyxo sur ordinateur et sur tablette (maquette acceptée le 02/01/2027). body.desk (public/mobile.js) : plus large qu'un téléphone. Trois zones : les
// rubriques à gauche (la barre d'onglets du téléphone, public/phone.js), la liste, et une grande feuille pour ce qu'on lit et ce qu'on écrit. Rien n'est
// refait : mêmes écrans, mêmes boutons, rangés autrement (public/desk.css). body.slim : tablette debout, la liste devient un tiroir.
(() => {
  const F = window.csmFeatures, B = document.body, desk = () => B.classList.contains('desk');
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const click = id => () => $(id).click(), shown = id => { const b = $(id); return !!b && !b.hidden; };

  // ---- barre d'une session : Discussion ou Terminal en toutes lettres ; l'état sous le nom (curSay, public/phone.js) ; le reste dans « … »
  const chat = $('#btnChat'), view = $('#btnView');
  const seg = el('span', { id: 'viewSeg', hidden: true }); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', t('Façon de voir la session'));
  const talk = el('button', { type: 'button', textContent: t('Discussion'), onclick: () => { if (!F.chatOn?.(active)) chat.click(); } }), term = el('button', { type: 'button', textContent: t('Terminal'), onclick: () => { if (F.chatOn?.(active)) chat.click(); } });
  seg.append(talk, term); chat.before(seg);
  function sync() {
    const on = !!F.chatOn?.(active); seg.hidden = chat.hidden;
    for (const [b, v] of [[talk, on], [term, !on]]) { b.classList.toggle('on', v); b.setAttribute('aria-pressed', String(v)); }
  }
  new MutationObserver(sync).observe(chat, { attributes: true }); window.addEventListener('csm:active', sync); sync();

  // « … » : ce que la barre montrait en boutons, puis le menu habituel de la session
  const more = $('#btnMore'), usual = more.onclick;
  more.onclick = e => {
    const s = sessions.get(active); if (!desk() || !s) { usual(e); return; }
    const r = more.getBoundingClientRect(), at = [r.right, r.bottom + 6], lay = layout;
    showMenu([
      ...(shown('#btnView') ? [[$('#btnView .lbl').textContent, () => view.click()]] : []),
      ...[['1', 'Une session'], ['2c', 'Deux côte à côte'], ['2r', 'Deux l’une sous l’autre'], ['4', 'Quatre (2×2)']].map(([k, n]) => [n, () => $(`#layoutPop [data-layout="${k}"]`).click(), { kbd: k === lay ? '✓' : '' }]), '-',
      ['Joindre un fichier…', () => pickFiles(s.id)], ['Renommer', () => renameSession(s.id)], ...(HOSTED ? [] : [['Ouvrir dans…', () => showMenu(openItems(s.id), ...at)]]), ['Toutes les actions…', () => showMenu(sessionItems(s.id), ...at)], '-',
      s.alive ? ['Mettre en pause', () => pauseSession(s.id)] : ['Reprendre', () => resume(s.id)], ['Fermer', () => closeSession(s.id), { danger: true }],
    ], ...at);
  };

  // ---- liste : « … » à côté du +, pour ce qui sert moins souvent
  const tools = $('#btnTools'), sheet = tools.onclick;
  tools.onclick = e => {
    if (!desk()) { sheet(e); return; }
    const r = tools.getBoundingClientRect();
    showMenu([['Nouveau groupe', () => newGroup()], [SETTINGS.compactSidebar ? 'Déplier la barre latérale' : 'Réduire la barre latérale', click('#btnCompact')],
      ...(shown('#btnMachines') ? [['Piloter une autre machine', click('#btnMachines')]] : []), ...(shown('#btnHostRestart') ? ['-', ['Redémarrer Kalyxo', click('#btnHostRestart')]] : [])], r.right, r.bottom + 6);
  };

  // ---- « + » du champ : au-dessus du bouton (sur téléphone, un panneau du bas : public/phone.js)
  const plus = F.chatPlus;
  F.chatPlus = (id, infos) => {
    if (!desk()) { plus(id, infos); return; }
    const r = infos.parentElement.querySelector('.cPlus').getBoundingClientRect();
    showMenu([['Photo ou fichier…', () => pickFiles(id)], ['Mes prompts…', () => F.openPrompts(id)]], r.left, r.top - 92);
  };

  // ---- rubrique « Outils » : leur liste à la place des sessions, l'outil dans la feuille. Les raccourcis clavier ouvrent le même outil sans quitter la liste
  const SCREENS = ['boardHide', 'chantierHide', 'hubHide', 'partyHide'];
  const TOOLS = [
    ['Tableau des sessions', 'boardOn', '#5b7a9a', 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v12h-4z', click('#btnBoard')],
    ['Chantiers', 'chantierOn', '#b5502a', 'M4 18h16M6 18v-3a6 6 0 0 1 12 0v3M10 9.500V6h4v3.500', click('#btnChantiers')],
    ['Savoir', 'hubOn', '#4d7d5c', 'M5 5.500A2 2 0 0 1 7 4h12v14H7a2 2 0 0 0-2 2zM19 18v2H7', () => F.openHub()],
    ['Party mode', 'partyOn', '#6b5a8e', 'M4 5h11v8H8l-4 3zM18 9h2v10l-3-2h-6v-2', click('#btnParty')],
    ['Skills', '', '#a86a0c', 'M5 19h3L19 8l-3-3L5 16z', click('#btnSkills')],
    ['Mes prompts', '', '#5b7a9a', 'M5 5h14v10H9l-4 4z', () => F.openPrompts(active)],
    ['Usage et quotas', '', '#4d7d5c', 'M4.500 17a8.500 8.500 0 1 1 15 0M12 14l4-4.500', () => F.openUsage()],
    ['Coffre', '', '#70737b', 'M7.500 11h9a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM8.500 11V8a3.500 3.500 0 0 1 7 0v3', click('#btnVault')],
  ];
  const list = el('section', { id: 'toolList' }, el('h2', { textContent: t('Outils') })); list.setAttribute('aria-label', t('Outils')); $('#side').append(list);
  const rows = TOOLS.map(([name, cls, color, path, open]) => {
    const tile = el('span', { className: 'tile' }, svgIcon(path, 20)); tile.style.background = color;
    const run = () => {
      if (!cls || !B.classList.contains(cls)) open();
      B.classList.remove('sideOpen');
    };
    const b = el('button', { type: 'button', onclick: run }, tile, el('span', { textContent: t(name) })); list.append(b);
    return [b, cls];
  });
  const mark = () => {
    for (const [b, cls] of rows) b.classList.toggle('on', !!cls && B.classList.contains(cls));
    rows[3][0].hidden = !shown('#btnParty');
  };
  new MutationObserver(mark).observe(B, { attributes: true, attributeFilter: ['class'] }); mark();
  F.openTools = () => {
    B.classList.add('toolsOn');
    if (B.classList.contains('slim')) B.classList.add('sideOpen');
    if (!rows.some(([, cls]) => cls && B.classList.contains(cls))) click('#btnBoard')();
  };
  // rubrique « Sessions » : la liste et la session ; tablette debout, déjà dessus : la liste s'ouvre ou se ferme
  F.leaveTools = () => {
    const away = B.classList.contains('toolsOn') || rows.some(([, cls]) => cls && B.classList.contains(cls));
    B.classList.remove('toolsOn'); for (const hide of SCREENS) F[hide]?.();
    if (B.classList.contains('slim')) B.classList.toggle('sideOpen', away || !B.classList.contains('sideOpen'));
  };

  // ---- « À traiter » : à gauche, une ligne par demande ; à droite, toutes les cartes (public/attention.js)
  const cards = $('#atList'), index = el('nav', { id: 'atIndex' }); index.setAttribute('aria-label', t('Demandes')); cards.before(index);
  const where = () => index.replaceChildren(...[...cards.querySelectorAll('.atCard')].map(c => el('button', { type: 'button', onclick: () => c.scrollIntoView({ block: 'start', behavior: 'smooth' }) },
    el('i', { className: c.querySelector('.dot')?.className || 'dot' }), el('b', { textContent: c.querySelector('.atHead b')?.textContent || '' }), el('small', { textContent: (c.querySelector('.atAsk') || c.querySelector('p') || c.querySelector('.atKind'))?.textContent || '' }))));
  new MutationObserver(where).observe(cards, { childList: true }); where();

  // Échap : la page ouverte se ferme, on revient à la session
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !desk() || document.querySelector('dialog:modal')) return;
    const d = document.querySelector('dialog.page[open]'); if (!d || $('#ctx').matches(':popover-open')) return;
    e.preventDefault(); d.close();
  });
})();
