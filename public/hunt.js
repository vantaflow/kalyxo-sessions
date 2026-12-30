'use strict';
// Mode chat : Claude cherche. Les recherches qui se suivent tiennent sur une seule ligne, avec une image animée qui change selon l'endroit (mémoire,
// documents, web, fichiers du projet, mails). Fini : un résumé, le détail au clic.
(() => {
  // premier qui convient ; « où » complète « Claude cherche… » et le résumé
  const PLACES = [
    { key: 'web', re: /^(?:WebSearch|WebFetch)$/, on: 'Claude cherche sur le web', where: 'le web' },
    { key: 'mail', re: /__(?:outlook_email_search|outlook_calendar_search|chat_message_search|search_threads)$/, on: 'Claude cherche dans tes mails et messages', where: 'tes mails' },
    { key: 'docs', re: /__(?:savoir|sharepoint_search|sharepoint_folder_search|search_files|list_recent_files)$/, on: 'Claude cherche dans tes documents', where: 'tes documents' },
    { key: 'memory', re: /(?:kalyxo-mem|csm-memoire|memoire-commune)__(?:chercher|details|chronologie)$/, on: 'Claude cherche dans sa mémoire', where: 'sa mémoire' },
    { key: 'files', re: /^(?:Grep|Glob)$|__(?:search_code|repo_search_commits)$/, on: 'Claude cherche dans les fichiers du projet', where: 'les fichiers du projet' },
  ];
  const placeOf = name => PLACES.find(p => p.re.test(name)) || null;
  // dessins : trait seul, à la couleur du texte ; la loupe est commune et passe dessus
  const DRAW = {
    memory: '<g class="hA"><rect x="8" y="9" width="17" height="13" rx="2"/><path d="M11.500 13h10M11.500 16.500h6"/></g><g class="hB"><rect x="20" y="13" width="17" height="13" rx="2"/><path d="M23.500 17h10M23.500 20.500h6"/></g>',
    docs: '<path d="M22 10v17M22 10c-3-2.500-8-3-13-2.500v16.500c5-.5 10 0 13 3 3-3 8-3.500 13-3V7.500C30 7 25 7.500 22 10z"/><path class="hA" d="M22 10c3-2.500 8-3 13-2.500v16.500c-5-.5-10 0-13 3z"/>',
    web: '<circle cx="22" cy="17" r="11"/><path d="M11 17h22"/><ellipse class="hA" cx="22" cy="17" rx="5" ry="11"/>',
    files: '<path d="M8 11.500a2 2 0 0 1 2-2h7l3 3h13a2 2 0 0 1 2 2V25a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2z"/><g class="hA"><path d="M14 18h14"/></g><g class="hB"><path d="M14 22h9"/></g>',
    mail: '<rect x="8" y="9" width="28" height="18" rx="2.500"/><path class="hA" d="m9 11 13 9 13-9"/>',
  };
  const LENS = '<g class="hLens"><circle cx="0" cy="0" r="5.500"/><path d="m4 4 4.500 4.500"/></g>';
  const scene = key => `<svg class="hScene" viewBox="0 0 48 36" width="48" height="36" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DRAW[key]}${LENS}</svg>`;
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  // ce qui est cherché ; identifiant d'une fiche ou réglages bruts : rien à lire
  const wanted = x => (!x.arg || x.arg.startsWith('{') || /^[\w-]+:\d+$/.test(x.arg) ? '' : x.arg);
  const quoted = v => (v ? `« ${v} »` : '');
  const STEP = 1100; // chaque endroit reste au moins le temps d'être vu

  function searching(list, at) {
    const box = el('div', 'cHunt live'), pic = el('span', 'hPic'), text = el('span', 'hText'), what = el('span', 'hWhat');
    box.setAttribute('role', 'status'); box.append(pic, text, what);
    const show = () => {
      const x = list[at.i], p = placeOf(x.name);
      if (box.dataset.place !== p.key) { box.dataset.place = p.key; pic.innerHTML = scene(p.key); text.textContent = t(p.on) + '…'; }
      const v = wanted(x); what.textContent = quoted(v); what.title = v;
    };
    // discussion redessinée à chaque nouvelle recherche : le temps déjà passé sur celle-ci compte (at.since), sans quoi l'image prendrait du retard
    const go = () => { at.i++; at.since = Date.now(); show(); };
    const next = () => {
      if (!box.isConnected || at.i >= list.length - 1) return;
      go();
      setTimeout(next, STEP);
    };
    at.i = Math.min(at.i, list.length - 1); show();
    if (at.i < list.length - 1 && Date.now() - at.since >= STEP) go();
    setTimeout(next, Math.max(0, STEP - (Date.now() - at.since)));
    return box;
  }
  // rows(x) : détail d'une recherche dont le résultat se lit (fichiers, web) ; les autres : ce qui a été demandé
  function done(list, opened, key, rows) {
    const box = el('details', 'cHunt'), sum = el('summary'), places = [...new Set(list.map(x => t(placeOf(x.name).where)))], only = list.length === 1 ? wanted(list[0]) : '';
    sum.append(`🔎 ${list.length} ${t(list.length > 1 ? 'recherches' : 'recherche')} · ${places.join(', ')}`, only ? ' : ' + quoted(only) : '');
    const fill = () => {
      if (box.childElementCount > 1) return;
      const screen = el('div', 'tScreen');
      for (const x of list) {
        const p = placeOf(x.name);
        if (['files', 'web'].includes(p.key)) screen.append(rows(x));
        else screen.append(el('div', 'tAct', `${t(p.where)} : ${quoted(wanted(x)) || t('une fiche ouverte en entier')}`));
      }
      box.append(screen);
    };
    sum.onclick = () => { opened.set(key, !box.open); };
    box.ontoggle = () => { if (box.open) fill(); };
    box.append(sum); box.open = !!opened.get(key); if (box.open) fill();
    return box;
  }
  // list : recherches qui se suivent ; c : discussion (opened : blocs ouverts, hunts : avancée de l'animation)
  function line(c, list, live, rows) {
    const key = list[0].id; c.hunts ||= new Map();
    if (!c.hunts.has(key)) c.hunts.set(key, { i: 0, since: Date.now() });
    return live ? searching(list, c.hunts.get(key)) : done(list, c.opened, key, rows);
  }
  window.csmHunt = { placeOf, line };
})();
