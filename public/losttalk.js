'use strict';
// Conversation introuvable sur cette machine (lib/losttalk.js) : réessayer, ou en commencer une nouvelle. Jamais l'une à la place de l'autre.
(() => {
  const F = window.csmFeatures = window.csmFeatures || {};
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  F.lostTalk = id => {
    const s = sessions.get(id); if (!s) return;
    const no = el('button', { type: 'button', textContent: t('Annuler') }), fresh = el('button', { type: 'button', id: 'lostNew', textContent: t('Nouvelle conversation') }), again = el('button', { type: 'button', id: 'lostAgain', className: 'primary', textContent: t('Réessayer') });
    const dlg = el('dialog', { className: 'slDlg', id: 'lostDlg' }, el('h2', { textContent: `« ${s.name} » : ${t('conversation introuvable')}` }),
      el('p', { textContent: t('Son fichier n’est pas sur cette machine : disque pas branché, synchronisation pas finie, ou fichier effacé. « Réessayer » la reprend si elle est revenue.') }),
      el('p', { className: 'hint', textContent: t('« Nouvelle conversation » repart de zéro dans cette session. Si l’ancienne revient, tu la retrouveras dans l’Historique.') + (s.queue?.length ? ' ' + t('Tes messages en attente partiront dans la nouvelle.') : '') }),
      el('menu', {}, no, fresh, again));
    const go = body => async () => {
      no.disabled = fresh.disabled = again.disabled = true;
      try { await api('POST', `/api/sessions/${id}/restart`, body); } catch (e) { toast(t(e.message), true); }
      dlg.close();
    };
    no.onclick = () => dlg.close(); fresh.onclick = go({ fresh: true }); again.onclick = go({});
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
  };
})();
