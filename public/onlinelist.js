'use strict';
// « Kalyxo en ligne », en haut de la liste : les sessions nées sur le Kalyxo en ligne (lib/serverlink.js). Un clic ouvre leur discussion, avec « Reprendre
// ici… » pour les ramener dans un dossier de cet ordinateur. Replié au départ ; absent sans Kalyxo en ligne, ou s'il n'en a pas.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {}), EVERY = 60e3, box = document.querySelector('#onlineList');
  if (!box || 'serveur' in document.documentElement.dataset) return;
  let list = [], busy = false;
  const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });
  const STATE = { working: 'travaille', starting: 'démarre', attention: 'attend une réponse', idle: 'prête' };
  function row(s) {
    const b = el('button', '', 'freqRow'), state = s.alive ? STATE[s.status] || 'prête' : 'en veille'; b.type = 'button'; b.title = s.name;
    b.append(el('span', s.name, 'n'), el('small', t(state)));
    b.onclick = () => F.readTalk?.({ id: s.conversation, title: s.name });
    return b;
  }
  function draw() {
    box.hidden = !list.length; box.replaceChildren();
    if (box.hidden) return;
    const closed = LS.get('csm.onlineClosed', true), head = el('button', t('Kalyxo en ligne'), 'freqHead'); head.type = 'button';
    head.title = t('Sessions créées sur ton Kalyxo en ligne : ouvre-les pour les ramener ici'); head.setAttribute('aria-expanded', String(!closed));
    head.append(el('b', String(list.length)));
    head.onclick = () => { LS.set('csm.onlineClosed', !closed); draw(); };
    box.append(head);
    if (!closed) box.append(...list.map(row));
  }
  async function load() {
    if (busy || document.hidden) return;
    busy = true;
    try { list = (await api('GET', '/api/serverlink/born')).sessions || []; draw(); } catch { /* serveur muet : la dernière liste reste */ } finally { busy = false; }
  }
  F.onlineList = load;
  setTimeout(load, 4000); setInterval(load, EVERY);
  document.addEventListener('visibilitychange', load);
})();
