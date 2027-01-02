'use strict';
// « Nouvelle session » sur téléphone : un panneau qui monte du bas. D'abord le message, puis le dossier et le modèle en une ligne chacun ; le reste est dans
// Options. Même formulaire que sur ordinateur (openNew, public/app.js), rangé autrement (public/phone.css).
(() => {
  const F = window.csmFeatures, dlg = $('#dlgNew'), f = $('#formNew'), phone = () => document.body.classList.contains('phone');
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const row = (id, label, go) => el('button', { type: 'button', id, onclick: go }, el('span', { textContent: t(label) }), el('span', { className: 'val' }));
  const parts = p => p.split(/[\\/]/).filter(Boolean), base = p => parts(p).pop() || p;
  const models = () => [...$('#modelSeg').children];
  const dir = row('nsDir', 'Dossier', folders), model = row('nsModel', 'Modèle', () => F.phoneSheet(t('Modèle'), models().map(b => [b.textContent, () => b.click(), { kbd: b.dataset.v === f.model.value ? '✓' : '' }])));
  f.cwd.closest('label').before(el('div', { id: 'nsRows' }, dir, model)); f.cwd.closest('label').id = 'nsPath';
  f.prepend(el('button', { type: 'button', id: 'nsCancel', textContent: t('Annuler'), onclick: () => dlg.close('cancel') }));
  function folders() {
    const known = [...$('#dirs').options].map(o => o.value).slice(0, 6), now = f.cwd.value.trim(), twice = p => known.some(x => x !== p && base(x) === base(p));
    F.phoneSheet(t('Dossier'), [
      ...known.map(p => [twice(p) ? `${base(p)} (${parts(p).at(-2) || '/'})` : base(p), () => { f.cwd.value = p; f.cwd.dispatchEvent(new Event('input', { bubbles: true })); }, { kbd: p === now ? '✓' : '' }]),
      '-', ['Parcourir…', () => $('#btnBrowse').click()], ['Écrire le chemin…', () => { f.classList.add('typed'); f.cwd.focus(); }],
    ]);
  }
  F.newShown = () => {
    const at = f.cwd.value.trim(); dir.lastChild.textContent = at ? base(at) : t('Choisir…'); dir.classList.toggle('none', !at);
    model.lastChild.textContent = models().find(b => b.dataset.v === f.model.value)?.textContent || f.model.value;
  };
  for (const ev of ['input', 'change', 'click']) f.addEventListener(ev, () => setTimeout(F.newShown, 0));
  // aucun dossier : le champ du chemin est caché, le navigateur ne pourrait pas le montrer du doigt
  f.cwd.addEventListener('invalid', e => { if (phone() && !f.classList.contains('typed')) { e.preventDefault(); folders(); } });
  new MutationObserver(() => {
    if (!dlg.open) return;
    f.classList.remove('typed'); dlg.classList.remove('tall'); F.newShown();
    if (phone()) { document.activeElement?.blur?.(); dlg.scrollTop = 0; }
  }).observe(dlg, { attributes: true, attributeFilter: ['open'] });
  // un champ de texte ouvert : tout l'écran, et jusqu'à la fermeture. Revenir en arrière déplacerait le bouton pendant qu'on l'appuie, et l'appui serait perdu
  dlg.addEventListener('focusin', e => { if (e.target.matches('textarea, input:not([type=checkbox])')) dlg.classList.add('tall'); });
  F.phoneChoices(dlg, '#formNew label');
})();
