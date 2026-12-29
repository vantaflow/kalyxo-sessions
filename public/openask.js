'use strict';
// Une session demande à en ouvrir une autre (lib/peers.js, ordinateurs) : question à l'écran, une demande à la fois. Fermer la fenêtre ne
// répond pas : la question revient au prochain message ou au prochain chargement, tant qu'elle n'a pas dix minutes.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {});
  let dlg = null, shownId = '';
  const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });
  async function answer(id, ok) {
    try { const r = await api('POST', '/api/peers/open/answer', { id, ok }); if (r.id) select(r.id); else if (r.opened) toast(r.text); } catch (e) { toast(t(e.message), true); }
  }
  function ask(q) {
    dlg?.remove(); shownId = q.id;
    dlg = el('dialog', '', 'openAsk');
    const no = el('button', t('Refuser')), yes = el('button', t('Ouvrir'), 'primary'), row = el('div', '', 'row');
    no.onclick = () => { dlg.close(); answer(q.id, false).catch(() => { }); };
    yes.onclick = () => { dlg.close(); answer(q.id, true).catch(() => { }); };
    row.append(no, yes);
    dlg.append(el('h3', q.machine ? `${t('Ouvrir une nouvelle session sur')} ${q.machine} ?` : t('Ouvrir une nouvelle session ?')), el('p', `« ${q.by} » ${t('demande à ouvrir la session')} « ${q.name} ».`), el('p', `${t('Dossier')} : ${q.cwd}`));
    if (q.machine) dlg.append(el('p', `${t('Tu réponds ici ; la session s’ouvrira là-bas, sur')} ${q.machine}.`));
    if (q.type) dlg.append(el('p', `${t('Type')} : ${q.type}`));
    if (q.mode === 'bypassPermissions') dlg.append(el('p', '⚠ ' + t('Elle travaillera sans te demander d’autorisation.'), 'err'));
    dlg.append(el('small', t('Son premier message, écrit par la session :'), 'hint'), el('blockquote', q.start), row);
    document.body.append(dlg); dlg.showModal(); no.focus(); // « Refuser » par défaut
  }
  F.openAsk = list => {
    if (shownId && !list.some(q => q.id === shownId)) { dlg?.close(); shownId = ''; } // répondu ailleurs, ou périmé
    const q = list[0];
    if (q && !dlg?.open) ask(q);
  };
  // demandes du serveur reçues sans fenêtre ouverte (lib/peers.js) : dites maintenant
  async function late() {
    for (const x of await api('GET', '/api/peers/phone/said')) { const title = x.error ? t('Ouverture refusée') : `${t('Session ouverte par ton serveur')} : ${x.name}`; toast(`${title} · ${new Date(x.at).toLocaleString()}`, !!x.error); sayServer(title, x.text, ''); }
  }
  if (document.documentElement.dataset.serveur === undefined) setTimeout(() => { late().catch(() => { }); api('GET', '/api/peers/open/asked').then(F.openAsk).catch(() => { }); }, 1500);
})();
