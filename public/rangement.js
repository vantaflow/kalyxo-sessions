'use strict';
// Kalyxo en ligne, Réglages › Maintenance : projets inutilisés depuis une semaine, rangés sur Google Drive (lib/rangement.js). Bientôt rangés : on peut
// les garder. Rangés : on peut les reprendre. L'envoi et le retour sont faits par le serveur ; ici, l'état et les demandes.
Object.assign(EN, {
  'Projets rangés sur Google Drive': 'Projects stored on Google Drive', 'Un projet que tu n’utilises pas pendant une semaine quitte le serveur : sa copie est vérifiée sur ton Google Drive, puis il est retiré d’ici. « Reprendre » le ramène.': 'A project you do not use for a week leaves the server: its copy is checked on your Google Drive, then it is removed from here. “Bring back” returns it.',
  'Pas encore en marche : rien n’est rangé. Voici ce qui le serait.': 'Not running yet: nothing is stored. Here is what would be.', 'Place utilisée sur le serveur': 'Space used on the server', 'Bientôt rangés': 'Stored soon', 'le': 'on', 'Garder sur le serveur': 'Keep on the server', 'Gardés sur le serveur': 'Kept on the server', 'Ne plus garder': 'Stop keeping',
  'Rangés': 'Stored', 'Reprendre': 'Bring back', 'Retour demandé…': 'Return requested…', 'revient sur le serveur…': 'coming back to the server…', 'part sur Google Drive…': 'going to Google Drive…', 'rangé le': 'stored on', 'fichiers': 'files', 'échec, rien n’est perdu': 'failed, nothing is lost', 'Aucun projet rangé pour l’instant.': 'No project stored yet.', 'Il revient sur le serveur : quelques minutes.': 'It is coming back to the server: a few minutes.', 'Gardé sur le serveur.': 'Kept on the server.',
});
(() => {
  if (document.documentElement.dataset.serveur === undefined) return;
  const section = document.querySelector('section[data-st="diag"]');
  if (!section) return;
  // en ligne, « Maintenance » s'ouvre là (public/settings.js)
  const box = document.createElement('div');
  box.id = 'rangement'; box.hidden = true; section.prepend(box);
  const el = (tag, text = '', cls = '') => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; };
  const size = b => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' Go' : Math.max(1, Math.round(b / 1e6)) + ' Mo'), day = at => new Date(at).toLocaleDateString(document.documentElement.lang || [], { day: 'numeric', month: 'long' });
  let timer = null;
  async function ask(what, name, more, said) {
    try { await api('POST', '/api/rangement/' + what, { name, ...more }); if (said) toast(t(said)); } catch (e) { toast(e.message, true); }
    await draw();
  }
  function line(name, info, label, act, main) {
    const row = el('div', '', 'rgRow'), left = el('div'), b = label && el('button', t(label), main ? 'primary' : '');
    left.append(el('b', name), el('small', info)); row.append(left);
    if (b) { b.type = 'button'; b.onclick = () => { b.disabled = true; act(); }; row.append(b); }
    return row;
  }
  function stored(p) {
    if (p.state === 'envoi') return line(p.name, t('part sur Google Drive…'));
    if (p.state === 'retour') return line(p.name, t('revient sur le serveur…'));
    const info = p.state === 'echec' ? [t('échec, rien n’est perdu'), p.why] : [p.at && `${t('rangé le')} ${day(p.at)}`, p.size && size(p.size), p.files && `${p.files} ${t('fichiers')}`];
    if (p.asked) return line(p.name, t('Retour demandé…'));
    return line(p.name, info.filter(Boolean).join(' · '), 'Reprendre', () => ask('reprendre', p.name, {}, 'Il revient sur le serveur : quelques minutes.'), true);
  }
  const group = (title, rows) => (rows.length ? [el('h4', t(title)), ...rows] : []);
  async function draw() {
    const d = await api('GET', '/api/rangement').catch(() => null);
    box.hidden = !d?.on;
    if (!d?.on) return;
    const pct = d.disk?.total ? Math.round(d.disk.used / d.disk.total * 100) : 0, bar = el('div', '', 'rgBar'), fill = el('i'); fill.style.width = Math.min(100, pct) + '%'; if (pct >= 70) bar.classList.add('high'); bar.append(fill);
    box.replaceChildren(el('h3', t('Projets rangés sur Google Drive')), el('p', t('Un projet que tu n’utilises pas pendant une semaine quitte le serveur : sa copie est vérifiée sur ton Google Drive, puis il est retiré d’ici. « Reprendre » le ramène.'), 'hint'),
      ...(d.active ? [] : [el('p', t('Pas encore en marche : rien n’est rangé. Voici ce qui le serait.'), 'rgOff')]),
      ...(pct ? [el('div', `${t('Place utilisée sur le serveur')} : ${pct} % (${size(d.disk.used)} / ${size(d.disk.total)})`), bar] : []),
      ...group('Bientôt rangés', d.next.map(p => line(p.name, p.at ? `${t('le')} ${day(p.at)}` : '', 'Garder sur le serveur', () => ask('garder', p.name, {}, 'Gardé sur le serveur.')))),
      ...group('Rangés', d.projects.map(stored)),
      ...group('Gardés sur le serveur', d.keep.map(n => line(n, '', 'Ne plus garder', () => ask('garder', n, { keep: false })))),
      ...(d.next.length || d.projects.length || d.keep.length ? [] : [el('p', t('Aucun projet rangé pour l’instant.'), 'hint')]));
    clearTimeout(timer); if (!section.hidden && box.isConnected && d.projects.some(p => p.asked || p.state === 'envoi' || p.state === 'retour')) timer = setTimeout(draw, 15000); // suit le mouvement
  }
  window.addEventListener('csm:settings-page', e => { if (e.detail === 'diag') void draw(); });
})();
