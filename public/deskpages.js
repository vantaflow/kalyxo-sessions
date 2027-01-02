'use strict';
// « Historique » sur ordinateur et tablette (public/desk.js) : la liste à gauche, la conversation choisie à droite, lue sans être relancée. « Reprendre » la
// continue, comme avant ; un double clic ou Entrée aussi.
(() => {
  const F = window.csmFeatures, desk = () => document.body.classList.contains('desk'), dlg = $('#dlgHistory');
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const sheet = el('section', { id: 'histSheet' }); dlg.append(sheet);
  let shown = '', sel = 0, turn = 0; // shown : conversation affichée, et ce qui change sa page ; sel : ligne choisie au dernier dessin ; turn : une réponse en retard ne remplace pas celle choisie depuis
  const keyOf = h => [h.id, !!h.closed, !!h.managed, h.title].join('\n');
  const wipe = () => { shown = ''; turn++; sheet.replaceChildren(); };
  const bubble = x => {
    const body = el('div', { className: 'cBody' });
    if (x.k === 'claude') body.append(window.renderMarkdown(x.text, { tables: true })); else body.textContent = x.text;
    return el('article', { className: `cMsg ${x.k === 'claude' ? 'claude' : 'me'}` }, body);
  };
  const said = r => r.items.filter(x => (x.k === 'me' || x.k === 'claude') && x.text).map(bubble);
  async function local(h, box) {
    const r = await api('GET', `/api/history/${h.id}/chat`), more = el('button', { type: 'button', className: 'cMore', textContent: t('Messages plus anciens'), hidden: !r.more }); let from = r.from;
    more.onclick = async () => {
      more.disabled = true;
      try { const old = await api('GET', `/api/history/${h.id}/chat?before=${from}`), was = box.scrollHeight - box.scrollTop; from = old.from; more.after(...said(old)); more.hidden = !old.more; box.scrollTop = box.scrollHeight - was; } catch (e) { toast(t(e.message), true); } finally { more.disabled = false; }
    };
    return [more, ...said(r)];
  }
  async function show(h) {
    const mine = ++turn, box = el('div', { className: 'cList' }, el('p', { className: 'hint', textContent: t('Chargement…') })), base = (h.cwd || '').split(/[\\/]/).findLast(Boolean) || '';
    const when = new Date(h.mtime).toLocaleString(LANG, { dateStyle: 'medium', timeStyle: 'short' }), again = h.managed ? 'Afficher' : 'Reprendre', label = h.online || h.closed ? 'Lire…' : again;
    shown = keyOf(h);
    sheet.replaceChildren(el('header', {}, el('div', {}, el('h1', { textContent: h.title }), el('p', { textContent: [base, when].filter(Boolean).join(' · ') })),
      el('button', { type: 'button', className: 'primary', textContent: t(label), onclick: () => tell(resumeHistory(h)) })), box);
    if (h.closed) { box.replaceChildren(el('p', { className: 'hint', textContent: t('Conversation verrouillée : son mot de passe l’ouvre.') })); return; }
    let parts;
    try { parts = h.online ? [...F.talkView((await api('GET', `/api/serverlink/talks/${h.id}`)).text).childNodes] : await local(h, box); } catch (e) { parts = [el('p', { className: 'hint', textContent: t(e.message) })]; }
    if (mine !== turn) return;
    box.replaceChildren(...(parts.length ? parts : [el('p', { className: 'hint', textContent: t('Conversation vide.') })])); box.scrollTop = box.scrollHeight;
  }
  const point = i => { histSel = sel = i; histRows().forEach((x, k) => x.classList.toggle('sel', k === i)); };
  F.historyPick = (h, li) => {
    if (!desk() || !dlg.classList.contains('page')) return false;
    point(histRows().indexOf(li)); if (shown !== keyOf(h)) void show(h);
    return true;
  };
  const look = F.historyLook;
  // liste redessinée : une autre ligne visée (flèches, première d'une recherche) s'affiche ; sinon celle qu'on lit reste, si elle y est encore
  F.historyLook = items => {
    look(items);
    if (!desk() || !dlg.open) return;
    if (!items.length) { wipe(); return; }
    const id = shown.split('\n')[0], kept = histSel === sel ? items.findIndex(h => h.id === id) : -1, at = kept >= 0 ? kept : Math.min(histSel, items.length - 1);
    point(at);
    if (shown !== keyOf(items[at])) void show(items[at]);
  };
  // fermée, ou une session vient d'être verrouillée : rien d'une conversation ne reste à l'écran ni dans la page
  dlg.addEventListener('close', () => { if (!dlg.open) wipe(); });
  window.addEventListener('csm:locked', () => { wipe(); if (dlg.open) loadHistory().then(renderHistory).catch(() => { }); });

  // dernier fichier : l'écran est construit, on le montre (public/premier.js)
  document.body.classList.remove('early');
})();
