'use strict';
// « Design » (barre du mode chat, panneau Aperçu) : l'utilisateur décrit un écran, Claude le dessine dans un fichier HTML du dossier (maquettes/) et
// l'aperçu l'affiche tout seul (lib/mockups.js, public/panel.js). Ensuite : le modifier, ou en faire du vrai code. Rien d'autre qu'un message à la session.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {}), DIR = 'maquettes';
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const KINDS = { app: ['Écran d’application', 'un écran d’application'], site: ['Page de site', 'une page de site web'], deck: ['Présentation', 'une présentation, une diapositive sous l’autre'], poster: ['Affiche ou visuel', 'une affiche ou un visuel'] };
  const SIZES = { both: ['Téléphone et ordinateur', 'lisible sur téléphone (390 px) comme sur ordinateur'], phone: ['Téléphone', 'pensé pour un téléphone (390 px de large)'], wide: ['Ordinateur', 'pensé pour un ordinateur (1280 px de large)'] };
  const slug = v => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 5).join('-').slice(0, 40) || 'page';
  // message à la session ; le texte de l'utilisateur tel quel, le reste fixe
  const RULES = 'Un seul fichier HTML complet, styles et scripts dedans, sans serveur à lancer ni image du web ; vrais textes, pas de faux texte latin ; soigné et cohérent avec le projet s’il a déjà un style. Ne change aucun autre fichier.';
  const ASK = {
    make: (text, kind, size, file) => `Dessine ${KINDS[kind][1]}, ${SIZES[size][1]}, dans « ${file} ».\n\nCe que je veux :\n${text}\n\n${RULES} Quand c’est prêt, dis-le en une phrase : je le vois dans l’aperçu.`,
    edit: (text, file) => `Modifie la maquette « ${file} ».\n\nCe qu’il faut changer :\n${text}\n\n${RULES}`,
    code: (text, file) => `La maquette « ${file} » me convient : fais-en du vrai code dans ce projet, avec ses outils et son style. Dis-moi d’abord en quelques lignes où tu comptes le mettre.` + (text && `\n\nÀ savoir :\n${text}`),
  };
  function pick(label, list) {
    const s = el('select', {}, ...Object.entries(list).map(([k, [name]]) => el('option', { value: k, textContent: t(name) })));
    return { s, row: el('label', {}, el('span', { textContent: t(label) }), ' ', s) };
  }
  // file : maquette à reprendre ; rien : une nouvelle
  function ask(id, what, file = '') {
    if (/[\p{Cc}«»]/u.test(file)) { toast(t('Renomme d’abord ce fichier : son nom contient des caractères spéciaux'), true); return; } // il est cité dans le message
    const TITLE = { make: 'Dessiner un écran', edit: 'Modifier la maquette', code: 'En faire du code' }, HINT = { make: 'Décris ce que tu veux : à quoi ça sert, ce qu’on y voit, l’ambiance.', edit: 'Dis ce qu’il faut changer.', code: 'Quelque chose à préciser ? (facultatif)' };
    const text = el('textarea', { rows: 5, maxLength: 8000, placeholder: t(HINT[what]) }), kind = pick('Quoi', KINDS), size = pick('Pour', SIZES);
    const no = el('button', { type: 'button', textContent: t('Annuler') }), ok = el('button', { type: 'button', className: 'primary', textContent: t(what === 'make' ? 'Dessiner' : 'Envoyer') });
    const dlg = el('dialog', { className: 'slDlg designDlg' }, el('h2', { textContent: t(TITLE[what]) }), ...(file ? [el('p', { className: 'hint', textContent: file })] : []), text, ...(what === 'make' ? [el('div', { className: 'designRow' }, kind.row, size.row)] : []), el('menu', {}, no, ok));
    text.setAttribute('aria-label', t(HINT[what]));
    no.onclick = () => dlg.close();
    ok.onclick = async () => {
      const v = text.value.trim();
      if (!v && what !== 'code') { text.focus(); return; }
      ok.disabled = true;
      const to = file || `${DIR}/${slug(v)}.html`, said = what === 'make' ? ASK.make(v, kind.s.value, size.s.value, to) : ASK[what](v, to);
      try { await api('POST', `/api/sessions/${id}/chat`, { text: said }); } catch (e) { toast(t(e.message), true); ok.disabled = false; return; } // le texte reste
      dlg.close();
      if (what !== 'code') { F.previewPage?.(id, to); F.showPanel('preview'); }
    };
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal(); text.focus();
  }
  F.designAsk = ask;
  F.designText = ASK; // essais
})();
