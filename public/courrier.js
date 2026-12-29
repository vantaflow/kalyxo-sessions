'use strict';
// Message laissé par une session du Kalyxo en ligne pour une session d'ici qui peut agir sans demander d'autorisation (lib/courrier.js) :
// l'utilisateur le lit en entier, puis le donne ou le jette. Fermer la fenêtre ne répond pas : la question revient plus tard.
(() => {
  let dlg = null, shownId = '';
  const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });
  async function answer({ id, session }, ok) {
    try { await api('POST', '/api/courrier/answer', { id, session, ok }); if (ok) toast(t('Message donné à la session')); } catch (e) { toast(t(e.message), true); }
  }
  function ask(l) {
    dlg?.remove(); shownId = l.id;
    dlg = el('dialog', '', 'openAsk');
    const no = el('button', t('Jeter')), yes = el('button', t('Donner à la session'), 'primary'), row = el('div', '', 'row');
    const title = el('h3', t('Message de ton Kalyxo en ligne')); title.tabIndex = -1;
    // elle peut s'ouvrir pendant une frappe, ou à la place de la précédente : ni Entrée ni double-clic ne répond à un message pas encore lu
    no.disabled = yes.disabled = true; setTimeout(() => { no.disabled = yes.disabled = false; }, 1200);
    no.onclick = () => { dlg.close(); answer(l, false).catch(() => { }); };
    yes.onclick = () => { dlg.close(); answer(l, true).catch(() => { }); };
    row.append(no, yes);
    dlg.addEventListener('cancel', () => { setTimeout(look, 10 * 60e3); }); // fermée avec Échap : elle revient dans dix minutes
    dlg.append(title, el('p', `« ${l.from} » ${t('écrit à la session')} « ${l.name} » · ${new Date(l.at).toLocaleString()}`),
      el('p', '⚠ ' + t(l.doubt ? 'Elle l’a peut-être déjà reçu : Kalyxo ou Claude s’est arrêté juste après. Regarde sa conversation avant de le redonner.' : 'Cette session peut agir sans te demander d’autorisation : lis le message avant de le lui donner.'), 'err'), el('blockquote', l.text), row);
    document.body.append(dlg); dlg.showModal(); title.focus();
  }
  function show(list) {
    if (shownId && !list.some(l => l.id === shownId)) { dlg?.close(); shownId = ''; } // répondu dans une autre fenêtre, ou session fermée
    if (list[0] && !dlg?.open) ask(list[0]);
  }
  function look() { api('GET', '/api/courrier').then(show).catch(() => { }); }
  window.addEventListener('csm:ws', e => { if (e.detail?.t === 'mail') show(e.detail.list); });
  if (document.documentElement.dataset.serveur === undefined) setTimeout(look, 2000);
})();
