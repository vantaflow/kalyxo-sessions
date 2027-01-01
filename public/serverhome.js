'use strict';
// Kalyxo en ligne : session ouverte sur un ordinateur, endormie ici (lib/serverkeep.js). « Reprendre ici » la demande : l'ordinateur finit sa réponse,
// s'endort et la rend. Éteint : relancée ici seulement si l'utilisateur le veut, avec ce qui était arrivé.
const BUSY = { works: 'il finit sa réponse', asks: 'Claude y attend ta réponse', types: 'un texte y est commencé', bg: 'une commande y tourne encore' }; // ce qui la retient là-bas
(() => {
  if (!('serveur' in document.documentElement.dataset)) return;
  const F = window.csmFeatures = window.csmFeatures || {};
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const when = at => new Date(at).toLocaleString(LANG === 'en' ? 'en-GB' : 'fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ask = (id, b) => api('POST', `/api/server/home/${id}`, b);
  function confirmOff(id, r) {
    const no = el('button', { type: 'button', textContent: t('Annuler') }), ok = el('button', { type: 'button', className: 'primary', textContent: t('Relancer ici quand même') });
    const dlg = el('dialog', { className: 'slDlg' }, el('h2', { textContent: `« ${r.name} » ${t('ne répond pas')}` }),
      el('p', { textContent: `${t('Il est éteint ou sans Internet. La discussion d’ici est à jour jusqu’à :')} ${when(r.synced)}.` }),
      el('p', { className: 'hint', textContent: t('Les fichiers changés sur l’ordinateur depuis ne sont pas ici. À son retour, la session s’y mettra en veille toute seule, et rien n’y sera effacé.') }), el('menu', {}, no, ok));
    no.onclick = () => dlg.close();
    ok.onclick = async () => { ok.disabled = true; try { await ask(id, { force: true }); toast(t('Elle démarre ici')); } catch (e) { toast(t(e.message), true); } dlg.close(); };
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
  }
  // elle est au milieu de quelque chose là-bas : l'utilisateur choisit d'attendre ou de couper
  function confirmBusy(id, busy, name) {
    const wait = el('button', { type: 'button', textContent: t('Attendre') }), now = el('button', { type: 'button', className: 'primary', textContent: t('La prendre maintenant') });
    const dlg = el('dialog', { className: 'slDlg' }, el('h2', { textContent: `« ${name} » : ${t(BUSY[busy])}` }),
      el('p', { textContent: t('Elle arrivera seule dès que ce sera fini. La prendre maintenant arrête ce qui est en cours là-bas ; la discussion et les fichiers viennent quand même.') }), el('menu', {}, wait, now));
    wait.onclick = () => dlg.close();
    now.onclick = async () => { now.disabled = true; try { await ask(id, { sure: true }); toast(t('Elle arrive')); } catch (e) { toast(t(e.message), true); } dlg.close(); };
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
  }
  F.homeTake = async id => {
    const s = sessions.get(id);
    if (s?.home?.moving) { toast(t('Elle arrive')); return; }
    try {
      if (s?.home?.want) { await ask(id, { cancel: true }); toast(t('Demande annulée')); return; }
      const r = await ask(id, {});
      if (r.off) confirmOff(id, r); else if (r.busy && r.busy !== 'works') confirmBusy(id, r.busy, s?.home?.name || ''); else toast(`${t('Demandé à')} « ${s?.home?.name || ''} » : ${t('elle arrive dès que sa réponse en cours est finie')}`);
    } catch (e) { toast(t(e.message), true); }
  };
})();
// état d'une session ouverte sur un ordinateur, en une ligne
function homeText(h) { // eslint-disable-line no-unused-vars -- app.js
  if (h.moving) return `${t('arrive de')} ${h.name}…`;
  if (h.want && h.on) return h.busy ? `${t('demandée à')} ${h.name} · ${t(BUSY[h.busy])}` : `${t('demandée à')} ${h.name}…`;
  if (h.why) return `${t('ouverte sur')} ${h.name} · ⚠ ${h.why}`;
  if (!h.on) return `${t('en veille')} · ${t('ouverte sur')} ${h.name} (${t('éteint')})`;
  const busy = h.busy ? ' · ' + t(BUSY[h.busy]) : '';
  return `${t('ouverte sur')} ${h.name}${busy}`;
}
