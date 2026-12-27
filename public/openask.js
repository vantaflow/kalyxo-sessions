'use strict';
// Une session demande à en ouvrir une autre (lib/peers.js, ordinateurs) : question à l'écran, une demande à la fois. Fermer la fenêtre ne
// répond pas : la question revient au prochain message ou au prochain chargement, tant qu'elle n'a pas dix minutes.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {});
  let dlg = null, shownId = '';
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  async function answer(id, ok) {
    try { const r = await api('POST', '/api/peers/open/answer', { id, ok }); if (r.opened) select(r.id); } catch (e) { toast(t(e.message), true); }
  }
  function ask(q) {
    dlg?.remove(); shownId = q.id;
    dlg = el('dialog', '', 'openAsk');
    const no = el('button', t('Refuser')), yes = el('button', t('Ouvrir'), 'primary'), row = el('div', '', 'row');
    no.onclick = () => { dlg.close(); answer(q.id, false).catch(() => { }); };
    yes.onclick = () => { dlg.close(); answer(q.id, true).catch(() => { }); };
    row.append(no, yes);
    dlg.append(el('h3', t('Ouvrir une nouvelle session ?')), el('p', `« ${q.by} » ${t('demande à ouvrir la session')} « ${q.name} ».`), el('p', `${t('Dossier')} : ${q.cwd}`));
    if (q.mode === 'bypassPermissions') dlg.append(el('p', '⚠ ' + t('Elle travaillera sans te demander d’autorisation.'), 'err'));
    dlg.append(el('small', t('Son premier message, écrit par la session :'), 'hint'), el('blockquote', q.start), row);
    document.body.append(dlg); dlg.showModal(); no.focus(); // « Refuser » par défaut
  }
  F.openAsk = list => {
    if (shownId && !list.some(q => q.id === shownId)) { dlg?.close(); shownId = ''; } // répondu ailleurs, ou périmé
    const q = list[0];
    if (q && !dlg?.open) ask(q);
  };
  if (document.documentElement.dataset.serveur === undefined) setTimeout(() => { api('GET', '/api/peers/open/asked').then(F.openAsk).catch(() => { }); }, 1500);
})();
