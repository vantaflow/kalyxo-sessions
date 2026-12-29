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
  // l'utilisateur a demandé cette session à son Kalyxo en ligne (lib/courrier.js) : il choisit ici ce qui part, dans la fenêtre d'envoi habituelle
  let bringDlg = null, bringId = '';
  function askBring(w) {
    bringDlg?.remove(); bringId = w.id;
    const box = el('dialog', '', 'openAsk'), title = el('h3', `${t('Envoyer')} « ${w.name} » ${t('sur ton Kalyxo en ligne ?')}`), no = el('button', t('Refuser')), yes = el('button', t('Choisir quoi envoyer…'), 'primary'), row = el('div', '', 'row');
    const always = el('input'), keep = el('label', '', 'check'); always.type = 'checkbox'; keep.append(always, el('span', t('Ne plus demander pour cette session. Quand je le demanderai là-bas, tout son projet et toute sa conversation partiront seuls, y compris ce que Claude a lu. Un serveur piraté pourrait la demander aussi.')));
    bringDlg = box; title.tabIndex = -1;
    no.disabled = yes.disabled = true; setTimeout(() => { no.disabled = yes.disabled = false; }, 1200); // comme pour un message : jamais une réponse par une touche déjà partie
    no.onclick = () => { box.close(); api('POST', '/api/courrier/bring', { id: w.id }).catch(e => toast(t(e.message), true)); };
    yes.onclick = () => {
      box.close();
      if (always.checked) void window.csmFeatures.allowBring?.(w.session, true, true);
      void window.csmFeatures.sendToServer?.(w.session);
    };
    box.addEventListener('cancel', () => { setTimeout(look, 10 * 60e3); });
    row.append(no, yes);
    box.append(title, el('p', `${t('Demandé là-bas, par la session')} « ${w.from} ». ${t('Ici, elle sera mise en pause, intacte. Refuse si tu n’as rien demandé.')}`), el('p', `${t('Dossier')} : ${w.cwd || ''}`));
    if (w.why) box.append(el('p', `⚠ ${t('Pas envoyée toute seule :')} ${t(w.why)}`, 'err'));
    if (sessions.get(w.session)?.bringOk !== w.cwd) box.append(keep);
    box.append(row); document.body.append(box); box.showModal(); title.focus();
    if (!document.hasFocus()) sayServer(`${t('Envoyer')} « ${w.name} » ${t('sur ton Kalyxo en ligne ?')}`, t('Demandé depuis ton Kalyxo en ligne'), w.session);
  }
  function showBring(list) {
    if (bringId && !list.some(w => w.id === bringId)) { bringDlg?.close(); bringId = ''; } // envoyée, refusée ou retirée
    if (list[0] && list[0].id !== bringId && !bringDlg?.open) askBring(list[0]);
  }
  function show(list) {
    if (shownId && !list.some(l => l.id === shownId)) { dlg?.close(); shownId = ''; } // répondu dans une autre fenêtre, ou session fermée
    if (list[0] && !dlg?.open) ask(list[0]);
  }
  function look() {
    api('GET', '/api/courrier').then(show).catch(() => { });
    bringId = ''; api('GET', '/api/courrier/bring').then(showBring).catch(() => { });
  }
  // messages pas encore reçus : sur le Kalyxo en ligne, ceux qui attendent un ordinateur ; sur l'ordinateur, ceux qui attendent leur session
  const STATE = { computer: 'Attend l’ordinateur', sent: 'En route', typed: 'En cours d’envoi', session: 'Attend que la session soit ouverte ici, sans mot de passe ni partage', soon: 'Part dès que la session est au repos', ask: 'Attend ta réponse' };
  async function removeLetter(l, list) {
    try { await api('POST', '/api/courrier/remove', { id: l.id }); } catch (e) { toast(t(e.message), true); }
    await fillBox(list).catch(() => { }); // hors ligne : la liste reste telle quelle
  }
  function letterRow(l, list) {
    const li = el('li'), off = el('button', t('Retirer')), where = l.where ? ` · ${l.where}` : '';
    off.type = 'button'; off.setAttribute('aria-label', `${t('Retirer')} « ${l.to} »`);
    off.onclick = () => { off.disabled = true; void removeLetter(l, list); };
    li.append(el('b', `« ${l.from} » → « ${l.to} »`), el('small', `${t(STATE[l.state] || l.state)}${where} · ${new Date(l.at).toLocaleString()}`, 'hint'), el('p', l.bring ? t('Demande : ramener cette session ici') : l.text || t('Session verrouillée')), off);
    return li;
  }
  async function fillBox(list) {
    const rows = (await api('GET', '/api/courrier/box')).map(l => letterRow(l, list));
    list.replaceChildren(...(rows.length ? rows : [el('li', t('Aucun message en attente.'))]));
  }
  window.csmFeatures.openMailbox = async () => {
    const box = el('dialog', '', 'openAsk mailBox'), list = el('ul'), row = el('div', '', 'row'), shut = el('button', t('Fermer'));
    try { await fillBox(list); } catch (e) { toast(t(e.message), true); return; }
    shut.onclick = () => box.close(); box.onclose = () => box.remove(); row.append(shut);
    box.append(el('h3', t('Messages entre sessions en attente')), el('p', t('Un message reste gardé jusqu’à ce que la session le reçoive, ou que tu le retires.'), 'hint'), list, row);
    document.body.append(box); box.showModal(); shut.focus(); // jamais « Retirer » d'une simple touche Entrée
  };
  const open = document.querySelector('#mailBoxBtn'); if (open) open.onclick = () => { void window.csmFeatures.openMailbox(); };
  window.addEventListener('csm:ws', e => {
    if (e.detail?.t === 'mail') show(e.detail.list);
    if (e.detail?.t === 'bring') showBring(e.detail.list);
    if (e.detail?.t === 'broughtAway') { // partie seule : toujours dit ici
      const said = `« ${e.detail.name} » ${t('est partie sur ton Kalyxo en ligne, comme tu l’avais permis')}`;
      toast(said); sayServer(said, t('Demandé depuis ton Kalyxo en ligne'), e.detail.id);
    }
  });
  if (document.documentElement.dataset.serveur === undefined) setTimeout(look, 2000);
})();
