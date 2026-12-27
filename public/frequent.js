'use strict';
// « À rouvrir », en haut de la liste : les sessions en veille dont l'utilisateur se sert le plus (lib/frequent.js). Un clic rouvre la session ;
// un clic sur le titre replie. Montré avec « En cours » et « En veille » ; absent s'il n'y a rien à rouvrir.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {}), SHOWN = 5, EVERY = 10 * 60e3, GAP = 1500;
  const box = document.querySelector('#frequent');
  let list = [], at = 0, opening = false;
  const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });
  // « aujourd’hui », « hier », « il y a 3 jours », dans la langue de l'app
  const when = ts => new Intl.RelativeTimeFormat(LANG, { numeric: 'auto' }).format(ts ? Math.min(0, Math.floor((ts - new Date().setHours(0, 0, 0, 0)) / 86400e3)) : 0, 'day');
  async function load() {
    if (Date.now() - at < EVERY || document.hidden) return;
    at = Date.now();
    try { list = await api('GET', '/api/frequent'); F.frequent(); } catch { /* serveur qui démarre : au prochain passage */ }
  }
  async function openAll(rows) {
    opening = true; F.frequent();
    for (const s of rows) { // l'une après l'autre : pas cinq Claude lancés d'un coup
      try { await api('POST', `/api/sessions/${s.id}/restart`); } catch (e) { toast(`${s.name} : ${t(e.message)}`, true); }
      await new Promise(r => { setTimeout(r, GAP); });
    }
    opening = false; F.frequent();
  }
  function row(s, x) {
    const b = el('button', '', 'freqRow'); b.type = 'button'; b.dataset.freq = s.id;
    b.title = `${s.name}\n${s.cwd}`;
    b.append(el('span', s.name, 'n'), el('small', `${x.n} ${t(x.n > 1 ? 'demandes' : 'demande')} · ${x.days} ${t(x.days > 1 ? 'jours' : 'jour')} · ${when(s.usedAt)}`));
    b.onclick = () => select(s.id);
    return b;
  }
  F.frequent = () => {
    const rows = list.map(x => ({ x, s: sessions.get(x.id) })).filter(({ s }) => s && !s.alive && !s.locked && !s.lock && !s.paused && !s.onServer && !s.awayOn && !s.liveOn).slice(0, SHOWN);
    box.hidden = !rows.length || !['running', 'sleeping'].includes(stFilter);
    box.replaceChildren();
    if (box.hidden) return;
    const closed = LS.get('csm.freqClosed', false), head = el('button', t('À rouvrir'), 'freqHead'); head.type = 'button';
    head.title = t('Tes sessions en veille les plus utilisées ces 14 derniers jours'); head.setAttribute('aria-expanded', String(!closed));
    head.append(el('b', String(rows.length)));
    head.onclick = () => { LS.set('csm.freqClosed', !closed); F.frequent(); };
    box.append(head);
    if (closed) return;
    box.append(...rows.map(({ s, x }) => row(s, x)));
    if (rows.length > 1) {
      const all = el('button', opening ? t('Ouverture…') : t('Tout rouvrir'), 'freqAll'); all.type = 'button'; all.disabled = opening;
      all.onclick = () => { openAll(rows.map(r => r.s)).catch(() => { }); };
      box.append(all);
    }
  };
  setTimeout(load, 2500); setInterval(load, 60e3);
  document.addEventListener('visibilitychange', load);
})();
