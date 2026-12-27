'use strict';
// Résumé du matin (lib/morning.js) : au premier geste après une longue absence, ce qui attend l'utilisateur, ce qui bloque, ce qui a
// avancé. À tout moment : palette, « Résumé des dernières heures ».
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {}), dlg = document.querySelector('#dlgMorning'), body = document.querySelector('#moBody');
  const PARTS = [['needs', 'T’attend', 'ask'], ['blocked', 'Bloqué', 'bad'], ['done', 'Ce qui a avancé', 'ok'], ['doing', 'En cours', 'run']], GAP = 10 * 60e3;
  function el(tag, cls, ...kids) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...kids.filter(Boolean));
    return e;
  }
  function line(x) {
    const account = document.documentElement.dataset.compte, url = x.state === 'approve' && x.here && account && x.branch?.startsWith('vps/') ? account : x.url;
    const name = x.n ? `${x.title} #${x.n}` : x.title, small = [x.text, x.next && `${t('Ensuite')} : ${x.next}`].filter(Boolean);
    let head = el('b', '', name);
    if (x.session) { head = el('button', 'moGo', name); head.type = 'button'; head.onclick = () => { dlg.close(); select(x.session); }; }
    else if (String(url || '').startsWith('https://')) { head = el('a', '', name); head.href = url; head.target = '_blank'; head.rel = 'noopener'; }
    return el('li', '', head, ...small.map(s => el('p', '', s)));
  }
  function show(d) {
    const parts = PARTS.filter(([k]) => d[k]?.length).map(([k, title, cls]) => el('section', 'mo-' + cls, el('h3', '', `${t(title)} (${d[k].length})`), el('ul', '', ...d[k].map(line))));
    document.querySelector('#moSince').textContent = `${t('Depuis')} ${new Date(d.since).toLocaleString(LANG === 'en' ? 'en' : 'fr', { weekday: 'long', hour: '2-digit', minute: '2-digit' })}`;
    body.replaceChildren(...(parts.length ? parts : [el('p', 'hint', t('Rien de nouveau.'))]));
    if (!dlg.open) dlg.showModal();
  }
  F.openMorning = async () => { try { show(await api('GET', '/api/morning?hours=12')); } catch (e) { toast(e.message, true); } };

  // premier geste après une absence : le résumé, puis « vu » ; jamais par-dessus une fenêtre ouverte ou une saisie
  let last = 0, busy = false;
  async function touched() {
    if (busy || Date.now() - last < GAP || document.hidden) return;
    busy = true; last = Date.now();
    try {
      const d = await api('GET', '/api/morning');
      if (d.show && !document.querySelector('dialog[open]')) show(d);
      await api('POST', '/api/morning/seen');
    } catch { last = 0; /* serveur occupé : au prochain geste */ } finally { busy = false; }
  }
  window.addEventListener('csm:ready', () => { for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, e => { if (!e.target?.closest?.('input, textarea, select, [contenteditable]')) touched().catch(() => { }); }, { capture: true, passive: true }); }, { once: true }); // jamais pendant une saisie
})();
