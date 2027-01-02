'use strict';
// « Fichiers » sur téléphone (onglet du bas, public/phone.js) : Mes fichiers du Kalyxo en ligne dans l'application, au lieu d'une page à part. Mêmes adresses
// que cette page (lib/serverdrive.js) ; sur ordinateur, le lien du bas de la liste ouvre toujours la page.
(() => {
  const F = window.csmFeatures, MAX = 300;
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const DOC = 'M7 3.500h7l4 4v13H7zM14 3.500v4h4', DIR = 'M3.500 7.500A1.500 1.500 0 0 1 5 6h4l2 2.500h8a1.500 1.500 0 0 1 1.500 1.500v7.500A1.500 1.500 0 0 1 19 19H5a1.500 1.500 0 0 1-1.500-1.500z';
  const title = el('h2', { id: 'filesTitle' }), back = el('button', { id: 'filesBack', type: 'button', hidden: true }, svgIcon('m14.5 5-7 7 7 7', 25), el('span', { textContent: t('Fichiers') }));
  const find = el('input', { type: 'search', id: 'filesSearch', placeholder: t('Chercher un fichier'), ariaLabel: t('Chercher un fichier'), autocomplete: 'off' }), body = el('div', { id: 'filesList' });
  const dlg = el('dialog', { id: 'dlgFiles', className: 'wide' }, el('div', { className: 'histHead' }, back, title, find), body);
  dlg.setAttribute('aria-labelledby', 'filesTitle'); document.body.append(dlg);

  let all = [], folder = null, failed = false, known = false; // folder : dossier ouvert ; null : récents et dossiers. known : liste déjà lue
  async function call(path, sent) {
    const r = await fetch(path, sent ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) } : { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    return r.json(); // accès expiré : la page du code, illisible ici
  }
  const size = n => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} ${t('Ko')}` : `${(n / 1e6).toLocaleString(LANG, { maximumFractionDigits: 1 })} ${t('Mo')}`);
  const when = at => new Date(at).toLocaleDateString(LANG, { day: 'numeric', month: 'short' }), folderName = d => d || t('Sans dossier');
  const row = (path, color, name, small, go) => {
    const tile = el('span', { className: 'tile' }, svgIcon(path, 19)); tile.style.background = color;
    return el('button', { type: 'button', className: 'fRow', onclick: go }, tile, el('span', { className: 'tx' }, el('b', { textContent: name }), el('small', { textContent: small })));
  };
  const fileRow = f => row(DOC, '#b8552f', f.name, [folder === null ? folderName(f.folder) : '', size(f.size), when(f.at)].filter(Boolean).join(' · '), () => menu(f));
  const card = (head, rows) => [...(head ? [el('h3', { textContent: head })] : []), el('div', { className: 'fCard' }, ...rows)];
  const note = (text, ...more) => el('p', { className: 'fNote', textContent: text }, ...more);

  function draw() {
    const q = find.value.trim().toLowerCase(), hits = all.filter(f => (folder === null || f.folder === folder) && f.path.toLowerCase().includes(q));
    title.textContent = folder === null ? t('Fichiers') : folderName(folder); back.hidden = folder === null;
    if (failed) { body.replaceChildren(note(t('Impossible de lire tes fichiers.')), el('button', { type: 'button', className: 'fAgain', textContent: t('Réessayer'), onclick: load })); return; }
    if (!known) { body.replaceChildren(note(t('Chargement…'))); return; }
    if (!hits.length) { body.replaceChildren(note(q ? t('Aucun fichier de ce nom.') : t('Rien pour l’instant. Demande à une session : « dépose le résultat dans Mes fichiers ».'))); return; }
    if (folder !== null || q) { body.replaceChildren(...card('', hits.slice(0, MAX).map(fileRow)), ...(hits.length > MAX ? [note(t('Les plus récents seulement : cherche par le nom pour trouver les autres.'))] : [])); return; }
    const counts = new Map(); for (const f of all) counts.set(f.folder, (counts.get(f.folder) || 0) + 1);
    const dirs = [...counts].sort(([a], [b]) => !a - !b || a.localeCompare(b)).map(([d, n]) => row(DIR, '#5b7a9a', folderName(d), `${n} ${n > 1 ? t('fichiers') : t('fichier')}`, () => enter(d)));
    body.replaceChildren(...card(t('Récents'), all.slice(0, 5).map(fileRow)), ...card(t('Dossiers'), dirs));
  }
  async function load() {
    try { all = (await call('/fichiers/liste')).sort((a, b) => b.at - a.at); failed = false; known = true; } catch { failed = !all.length; if (!failed) toast(t('Impossible de lire tes fichiers.'), true); }
    if (folder !== null && !all.some(f => f.folder === folder)) leave(); else draw(); // dernier fichier du dossier retiré
  }
  // un dossier par-dessus la liste ; « retour » du téléphone : la liste (même repère que les pages des Réglages, public/phoneset.js)
  function enter(d) { folder = d; find.value = ''; draw(); body.scrollTop = 0; if (!history.state?.set) history.pushState({ set: 1 }, ''); }
  function leave() { const was = folder !== null; folder = null; find.value = ''; draw(); if (was && history.state?.set) history.back(); }
  back.onclick = leave; dlg.addEventListener('close', leave);
  window.addEventListener('popstate', e => { if (!e.state?.set && folder !== null) { folder = null; find.value = ''; draw(); } });
  find.addEventListener('input', draw);

  // ---- un fichier : télécharger, lien direct, retirer
  const address = f => '/fichiers/d/' + f.path.split('/').map(encodeURIComponent).join('/');
  function menu(f) {
    F.phoneSheet(f.name, [
      ['Télécharger', () => { const a = el('a', { href: address(f), download: f.name }); dlg.append(a); a.click(); a.remove(); }],
      ['Copier un lien direct (24 h)', () => share(f)],
      '-', ['Retirer', () => F.phoneSheet(t('Retirer ce fichier ?'), [['Retirer', () => remove(f), { danger: true }], ['Annuler', () => { }]]), { danger: true }],
    ]);
  }
  // Safari ne copie que pendant l'appui : l'adresse, demandée au serveur, lui est promise ; refusé, un second appui copie
  async function share(f) {
    const url = call('/fichiers/lien', { path: f.path }).then(j => {
      if (!j.url) throw new Error('lien');
      return location.origin + j.url;
    });
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': url.then(u => new Blob([u], { type: 'text/plain' })) })]); } catch {
      let u; try { u = await url; } catch { toast(t('Lien impossible : recharge la page'), true); return; }
      F.phoneSheet(t('Lien prêt'), [['Copier', () => clip.copy(u)]]); return;
    }
    toast(t('Lien copié : il marche 24 heures, sans code'));
  }
  async function remove(f) { try { await call('/fichiers/retirer', { path: f.path }); } catch { toast(t('Fichier introuvable ou déjà retiré'), true); } await load(); }
  F.openFiles = () => { folder = null; find.value = ''; draw(); dlg.showModal(); return load(); };
})();
