'use strict';
// Message laissé par une session du Kalyxo en ligne pour une session d'ici qui peut agir sans demander d'autorisation (lib/courrier.js) :
// l'utilisateur le lit en entier, puis le donne ou le jette. Fermer la fenêtre ne répond pas : la question revient plus tard.
(() => {
  let dlg = null, shownIds = [];
  const answering = new Set();
  const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });
  // l'un après l'autre, dans l'ordre où ils ont été écrits ; l'un d'eux déjà traité ailleurs n'empêche pas les suivants
  async function answer(list, ok) {
    let done = 0, wrong = '';
    for (const l of list) answering.add(l.id);
    for (const { id, session } of list) await api('POST', '/api/courrier/answer', { id, session, ok }).then(() => { done++; }, e => { wrong = e.message; });
    for (const l of list) answering.delete(l.id);
    if (wrong) { toast(t(wrong), true); look(); }
    else if (ok) toast(done > 1 ? `${done} ${t('messages donnés à la session')}` : t('Message donné à la session'));
  }
  // tous ceux qui attendent pour la même session, dans une seule fenêtre : un par un, ils semblaient revenir sans fin
  function ask(list) {
    const first = list[0], many = list.length > 1;
    dlg?.remove(); shownIds = list.map(l => l.id);
    dlg = el('dialog', '', 'openAsk');
    const no = el('button', t(many ? 'Tout jeter' : 'Jeter')), yes = el('button', many ? `${t('Donner à la session')} (${list.length})` : t('Donner à la session'), 'primary'), row = el('div', '', 'row');
    const title = el('h3', many ? `${list.length} ${t('messages de ton Kalyxo en ligne')}` : t('Message de ton Kalyxo en ligne')); title.tabIndex = -1;
    // elle peut s'ouvrir pendant une frappe, ou à la place de la précédente : ni Entrée ni double-clic ne répond à un message pas encore lu
    no.disabled = yes.disabled = true; setTimeout(() => { no.disabled = yes.disabled = false; }, 1200);
    no.onclick = () => { dlg.close(); void answer(list, false); };
    yes.onclick = () => { dlg.close(); void answer(list, true); };
    row.append(no, yes);
    dlg.addEventListener('cancel', () => { setTimeout(look, 10 * 60e3); }); // fermée avec Échap : elle revient dans dix minutes
    const letters = el('div', '', many ? 'mailMany' : '');
    for (const l of list) {
      letters.append(el('p', `« ${l.from} » ${t('écrit à la session')} « ${l.name} » · ${new Date(l.at).toLocaleString()}`));
      if (l.doubt) letters.append(el('p', '⚠ ' + t('Elle l’a peut-être déjà reçu : Kalyxo ou Claude s’est arrêté juste après. Regarde sa conversation avant de le redonner.'), 'err'));
      letters.append(el('blockquote', l.text));
    }
    dlg.append(title); if (!first.doubt || many) dlg.append(el('p', '⚠ ' + t(many ? 'Cette session peut agir sans te demander d’autorisation : lis les messages avant de les lui donner.' : 'Cette session peut agir sans te demander d’autorisation : lis le message avant de le lui donner.'), 'err'));
    dlg.append(letters, row); document.body.append(dlg); dlg.showModal(); title.focus();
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
    if (shownIds.length && !list.some(l => shownIds.includes(l.id))) { dlg?.close(); shownIds = []; } // répondu dans une autre fenêtre, ou session fermée
    const left = list.filter(l => !answering.has(l.id)); // réponse en route : pas remontré entre deux
    if (left[0] && !dlg?.open) ask(left.filter(l => l.session === left[0].session));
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
