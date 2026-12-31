'use strict';
// Refonte Atelier (3.31) : Nouvelle session (modèles dans une liste, modèle Claude en boutons, options repliées) et barre d'envoi
// groupé de la vue partagée. Les champs d'origine restent (masqués) : mêmes valeurs, mêmes envois.
(() => {
  const $ = s => document.querySelector(s);
  const F = window.csmFeatures;
  const f = $('#formNew');

  // ---------------------------------------------------------------- modèles : un bouton, qui ouvre la liste
  // Fermé, il montre le modèle choisi. Ouvert : recherche, derniers utilisés, puis tous, rangés par provenance.
  const pick = $('#tplPick'), panel = $('#tplPanel'), search = $('#tplSearch'), box = $('#tplCards');
  const RECENT = 'csm.tplRecent', RECENT_MAX = 4;
  const recent = () => { const l = LS.get(RECENT, []); return Array.isArray(l) ? l : []; };
  function openPanel(on) {
    panel.hidden = !on; pick.setAttribute('aria-expanded', String(on));
    if (on) { search.value = ''; renderCards(); search.focus(); }
  }
  function card(value, name, desc) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tplCard'; b.setAttribute('role', 'radio'); b.dataset.v = value;
    const n = document.createElement('span'); n.className = 'tn'; n.textContent = name;
    const d = document.createElement('span'); d.className = 'td'; d.textContent = desc || '';
    b.append(n, d);
    b.onclick = () => { openPanel(false); pick.focus(); f.template.value = value; f.template.dispatchEvent(new Event('change')); };
    return b;
  }
  function syncCards() {
    for (const c of box.querySelectorAll('.tplCard')) {
      const on = c.dataset.v === f.template.value;
      c.classList.toggle('on', on); c.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    const cur = entries().find(e => e.v === f.template.value);
    pick.querySelector('.tn').textContent = cur ? cur.name : t('Session vide');
    pick.querySelector('.td').textContent = cur ? source(cur) : t('Sans modèle');
  }
  // à quoi sert un modèle : sa description, sinon le début de son premier message, sinon son dossier
  const about = x => x?.description || (x?.prompt || '').trim().split('\n')[0].slice(0, 120) || (x?.cwd || '').split(/[\\/]/).findLast(Boolean) || '';
  // modèles lus dans la liste déroulante (options + groupes d'extensions)
  function entries() {
    const out = [];
    for (const node of f.template.children) {
      if (node.tagName === 'OPTION' && node.value) {
        const x = (typeof templates !== 'undefined' ? templates : []).find(y => y.id === node.value);
        out.push({ v: node.value, name: node.textContent, desc: about(x), group: '' });
      } else if (node.tagName === 'OPTGROUP') {
        for (const o of node.children) out.push({ v: o.value, name: o.textContent, desc: about(extTemplates.find(y => y.id === o.value)), group: node.label });
      }
    }
    return out;
  }
  // sans description : la provenance, tue quand elle répète le nom (une extension d'un seul modèle porte souvent le même)
  const source = e => e.desc || (e.group === e.name ? '' : e.group);
  const title = text => { const h = document.createElement('div'); h.className = 'tplGroup'; h.textContent = text; return h; };
  function renderCards() {
    const all = entries(), q = search.value.trim().toLowerCase(), rows = [];
    const row = e => card(e.v, e.name, source(e));
    if (q) {
      const found = all.filter(e => `${e.name} ${e.desc} ${e.group}`.toLowerCase().includes(q));
      rows.push(...found.map(row));
      if (!found.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = t('Aucun modèle ne correspond.'); rows.push(p); }
    } else {
      rows.push(card('', t('Session vide'), t('Partir de zéro, sans modèle')));
      const last = all.length > 6 ? recent().map(v => all.find(e => e.v === v)).filter(Boolean).slice(0, RECENT_MAX) : [];
      if (last.length) rows.push(title(t('Derniers utilisés')), ...last.map(row));
      const rest = all.filter(e => !last.includes(e)), of = g => rest.filter(e => e.group === g), names = [...new Set(rest.map(e => e.group))];
      // « Autres » : extensions d'un seul modèle, sans un titre pour chacune
      const big = names.filter(g => !g || of(g).length > 1), small = names.filter(g => !big.includes(g)).flatMap(of);
      for (const g of big) rows.push(title(g || t('Mes modèles')), ...of(g).map(row));
      if (small.length) rows.push(...(big.length || last.length ? [title(t('Autres'))] : []), ...small.map(row));
    }
    box.replaceChildren(...rows);
    syncCards();
  }
  pick.onclick = () => openPanel(panel.hidden);
  search.oninput = renderCards;
  // Entrée : premier résultat, ou celui où l'on est ; flèches : dans la liste ; Échap : ferme la liste, pas la fenêtre
  panel.onkeydown = e => {
    const list = [...box.querySelectorAll('.tplCard')], at = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); openPanel(false); pick.focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); (e.target === search ? search.value.trim() && list[0] : list[at])?.click?.(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[Math.min(at + 1, list.length - 1)]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (at > 0) list[at - 1].focus(); else search.focus(); }
  };
  F.renderTemplateCards = renderCards;
  new MutationObserver(renderCards).observe(f.template, { childList: true, subtree: true });
  f.template.addEventListener('change', syncCards);

  // ---------------------------------------------------------------- modèle Claude en boutons
  function syncModel() {
    for (const b of $('#modelSeg').children) {
      const on = b.dataset.v === f.model.value;
      b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }
  for (const b of $('#modelSeg').children) b.onclick = () => { f.model.value = b.dataset.v; syncModel(); };
  f.model.addEventListener('change', syncModel);
  // valeurs posées par le code (ouverture, modèle de session) : surveillées à l'ouverture de la fenêtre
  const dlg = $('#dlgNew');
  new MutationObserver(() => {
    if (!dlg.open) return;
    openPanel(false); $('#nsOpts').open = false;
    syncModel(); renderCards(); syncOpts();
  }).observe(dlg, { attributes: true, attributeFilter: ['open'] });
  // options repliées : le résumé dit ce qui est réglé, sans avoir à les ouvrir
  function syncOpts() {
    const label = s => s.selectedOptions[0]?.textContent || '', on = (name, text) => (f[name].checked ? t(text) : '');
    const model = [...$('#modelSeg').children].find(b => b.dataset.v === f.model.value)?.textContent || f.model.value;
    $('#nsOptsSum').textContent = [model, f.mode.value && label(f.mode), !$('#wtBox').hidden && on('worktree', 'worktree'), on('remote', 'app Claude'), on('lockpw', 'mot de passe'),
      (f.qFive.value || f.qSeven.value) && t('plafond de quota'), f.extra.value.trim() && t('arguments')].filter(Boolean).join(' · ');
  }
  const soon = () => setTimeout(() => { syncModel(); syncOpts(); }, 0);
  for (const ev of ['input', 'change', 'click']) f.addEventListener(ev, soon);
  new MutationObserver(syncOpts).observe($('#wtBox'), { attributes: true, attributeFilter: ['hidden'] });
  dlg.addEventListener('close', () => { const v = f.template.value; if (dlg.returnValue === 'ok' && v) LS.set(RECENT, [v, ...recent().filter(x => x !== v)].slice(0, 12)); });

  // ---------------------------------------------------------------- vue partagée : envoi groupé
  const bar = $('#splitBar');
  function renderBar() {
    const ids = typeof visibleIds === 'function' ? visibleIds().filter(id => sessions.get(id)?.alive) : [];
    const split = document.querySelector('#terms')?.dataset.layout !== '1';
    bar.hidden = !split;
    $('#sbCount').textContent = `${ids.length} ${ids.length > 1 ? t('panneaux') : t('panneau')}`;
    bar.querySelector('button[type=submit]').disabled = !ids.length;
  }
  bar.onsubmit = async e => {
    e.preventDefault();
    const text = $('#sbText').value.trim(); if (!text) return;
    const ids = visibleIds().filter(id => sessions.get(id)?.alive);
    if (!ids.length) return;
    const failed = await F.sendTo(ids, text, $('#sbQueue').checked);
    if (failed.length < ids.length && $('#sbText').value.trim() === text) $('#sbText').value = ''; // personne ne l'a reçu, ou autre chose tapé entre-temps : gardé
  };
  new MutationObserver(renderBar).observe($('#terms'), { attributes: true, attributeFilter: ['data-layout'] });
  window.addEventListener('csm:session', renderBar);
  window.addEventListener('csm:active', renderBar);
  window.addEventListener('csm:ready', () => { renderBar(); renderCards(); });
})();
