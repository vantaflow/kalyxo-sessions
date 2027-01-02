'use strict';
// « Fichiers » sur téléphone (onglet du bas, public/phone.js) : Mes fichiers du Kalyxo en ligne dans l'application, au lieu d'une page à part. Mêmes adresses
// que cette page (lib/serverdrive.js) ; sur ordinateur, le lien du bas de la liste ouvre toujours la page.
(() => {
  const F = window.csmFeatures, MAX = 300;
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const DOC = 'M7 3.500h7l4 4v13H7zM14 3.500v4h4', DIR = 'M3.500 7.500A1.500 1.500 0 0 1 5 6h4l2 2.500h8a1.500 1.500 0 0 1 1.500 1.500v7.500A1.500 1.500 0 0 1 19 19H5a1.500 1.500 0 0 1-1.500-1.500z';
  const title = el('h2', { id: 'filesTitle' }), back = el('button', { id: 'filesBack', type: 'button', hidden: true }, svgIcon('m14.5 5-7 7 7 7', 25), el('span', { textContent: t('Fichiers') }));
  const find = el('input', { type: 'search', id: 'filesSearch', placeholder: t('Chercher un fichier'), ariaLabel: t('Chercher un fichier'), autocomplete: 'off' }), body = el('div', { id: 'filesList' });
  const sheet = el('section', { id: 'filesSheet' }), wide = () => document.body.classList.contains('desk'); // ordinateur et tablette : dossiers à gauche, fichiers à droite
  const dlg = el('dialog', { id: 'dlgFiles', className: 'wide' }, el('div', { className: 'histHead' }, back, title, find), body, sheet);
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

  const nothing = q => (q ? t('Aucun fichier de ce nom.') : t('Rien pour l’instant. Demande à une session : « dépose le résultat dans Mes fichiers ».'));
  const counted = () => { // dossiers et leur nombre de fichiers ; « Sans dossier » à la fin
    const n = new Map();
    for (const f of all) n.set(f.folder, (n.get(f.folder) || 0) + 1);
    return [...n].sort(([a], [b]) => !a - !b || a.localeCompare(b));
  };
  function drawWide(q) {
    title.textContent = t('Fichiers'); back.hidden = true;
    const line = (path, color, name, small, d) => { const b = row(path, color, name, small, () => enter(d)); b.classList.toggle('on', folder === d && !q); return b; };
    body.replaceChildren(line(DOC, '#b8552f', t('Récents'), `${all.length} ${all.length > 1 ? t('fichiers') : t('fichier')}`, null), ...counted().map(([d, n]) => line(DIR, '#5b7a9a', folderName(d), `${n} ${n > 1 ? t('fichiers') : t('fichier')}`, d)));
    const hits = all.filter(f => (q ? f.path.toLowerCase().includes(q) : folder === null || f.folder === folder)).slice(0, folder === null && !q ? 24 : MAX);
    const tile = f => el('button', { type: 'button', className: 'fTile', title: f.path, onclick: () => menu(f) }, el('span', { className: 'paper', textContent: (/\.(\w{1,5})$/.exec(f.name)?.[1] || t('fichier')).toUpperCase() }), el('b', { textContent: f.name }), el('small', { textContent: [q || folder === null ? folderName(f.folder) : '', size(f.size), when(f.at)].filter(Boolean).join(' · ') }));
    const place = folder === null ? t('Récents') : folderName(folder), head = el('h1', { textContent: q ? t('Résultats') : place });
    if (failed) sheet.replaceChildren(note(t('Impossible de lire tes fichiers.')), el('button', { type: 'button', className: 'fAgain', textContent: t('Réessayer'), onclick: load }));
    else if (!hits.length) sheet.replaceChildren(note(known ? nothing(q) : t('Chargement…')));
    else sheet.replaceChildren(head, el('div', { className: 'fGrid' }, ...hits.map(tile)));
  }
  function draw() {
    const q = find.value.trim().toLowerCase(); if (wide()) { drawWide(q); return; }
    const hits = all.filter(f => (folder === null || f.folder === folder) && f.path.toLowerCase().includes(q));
    title.textContent = folder === null ? t('Fichiers') : folderName(folder); back.hidden = folder === null;
    if (failed) { body.replaceChildren(note(t('Impossible de lire tes fichiers.')), el('button', { type: 'button', className: 'fAgain', textContent: t('Réessayer'), onclick: load })); return; }
    if (!known) { body.replaceChildren(note(t('Chargement…'))); return; }
    if (!hits.length) { body.replaceChildren(note(nothing(q))); return; }
    if (folder !== null || q) { body.replaceChildren(...card('', hits.slice(0, MAX).map(fileRow)), ...(hits.length > MAX ? [note(t('Les plus récents seulement : cherche par le nom pour trouver les autres.'))] : [])); return; }
    const dirs = counted().map(([d, n]) => row(DIR, '#5b7a9a', folderName(d), `${n} ${n > 1 ? t('fichiers') : t('fichier')}`, () => enter(d)));
    body.replaceChildren(...card(t('Récents'), all.slice(0, 5).map(fileRow)), ...card(t('Dossiers'), dirs));
  }
  async function load() {
    try { all = (await call('/fichiers/liste')).sort((a, b) => b.at - a.at); failed = false; known = true; } catch { failed = !all.length; if (!failed) toast(t('Impossible de lire tes fichiers.'), true); }
    if (folder !== null && !all.some(f => f.folder === folder)) leave(); else draw(); // dernier fichier du dossier retiré
  }
  // un dossier par-dessus la liste ; « retour » du téléphone : la liste (sync, public/phone.js)
  function open(d) { folder = d; find.value = ''; dlg.classList.toggle('inFolder', d !== null); draw(); F.phoneSync(); }
  const enter = d => { open(d); body.scrollTop = 0; }, leave = () => open(null);
  back.onclick = leave; dlg.addEventListener('up', leave); // fermée, ou « retour » du téléphone (public/phone.js)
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
  F.openFiles = () => { open(null); dlg.showModal(); return load(); };
})();
