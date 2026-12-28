'use strict';
// Mode chat : bouton « Chat » de la barre, la même conversation que le terminal en bulles (lib/chat.js). Le terminal continue derrière.
// Texte de Claude rendu élément par élément (mdview.js) : jamais d'innerHTML avec un texte venu de la conversation.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {}), btn = $('#btnChat');
  const KEEP = 400; // éléments gardés à l'écran ; les plus anciens se rechargent en remontant
  const chats = new Map(); // session → { box, list, foot, ta, conv, from, to, more, items, sent, busy }
  const trays = new Map(); // session → fichiers joints pas encore envoyés
  const drafts = { // texte commencé, gardé si la fenêtre se recharge
    get: id => { try { return sessionStorage.getItem('csm.chatdraft.' + id) || ''; } catch { return ''; } },
    set: (id, v) => { try { if (v) sessionStorage.setItem('csm.chatdraft.' + id, v); else sessionStorage.removeItem('csm.chatdraft.' + id); } catch { /* stockage refusé */ } },
    delete: id => drafts.set(id, ''),
  };
  const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const button = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = fn; return b; };
  const isOn = id => LS.get(`csm.chat.${id}`, false) === true;
  const usable = s => !!s && !s.locked && !s.onServer;
  const hour = at => (at ? new Date(at).toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit' }) : '');

  // ---------------------------------------------------------------- images
  const pictures = new Map(); // adresse → promesse d'une image locale (URL blob) ; les 60 dernières
  const isPicture = name => /\.(?:png|jpe?g|gif|webp)$/i.test(name);
  async function fetchPicture(url) {
    const r = await fetch(url, { headers: { 'X-CSM-Token': TOKEN, 'X-CSM-Unlock': window.csmUnlockHeader?.() || '', 'X-CSM-Master': window.csmMaster?.ticket || '' } });
    if (!r.ok) throw new Error(String(r.status));
    return URL.createObjectURL(await r.blob());
  }
  function picture(url) {
    if (!pictures.has(url)) {
      pictures.set(url, fetchPicture(url));
      if (pictures.size > 60) { const [old, p] = pictures.entries().next().value; pictures.delete(old); p.then(u => URL.revokeObjectURL(u), () => { }); }
    }
    return pictures.get(url);
  }
  // vignette : agrandie d'un clic (même fenêtre que dans le terminal)
  function thumb(src, name) {
    const b = button('', 'cThumb', () => { if (b.dataset.url) viewAttachment({ url: b.dataset.url, name, sent: false }); }), img = el('img');
    img.alt = name; b.title = name; b.append(img);
    Promise.resolve(src).then(u => { img.src = u; b.dataset.url = u; }, () => { b.replaceChildren('🖼'); });
    return b;
  }
  const fileUrl = (id, p) => `/api/sessions/${id}/chat/image?file=${encodeURIComponent(p.split(/[\\/]/).pop())}`;

  // fichiers envoyés par Kalyxo cités dans un texte (server.js, UPLOADS) : { text sans eux, files }
  const bare = w => (w.startsWith('"') && w.endsWith('"') ? w.slice(1, -1) : w), isUpload = w => bare(w).split(/[\\/]/).at(-2) === 'csm-uploads';
  function uploadsIn(text) {
    const words = text.split(/(\s)/);
    return { files: words.filter(isUpload).map(bare), text: words.filter(w => !isUpload(w)).join('').trim() };
  }

  // ---------------------------------------------------------------- messages
  async function copy(b, text) {
    try { await navigator.clipboard.writeText(text); b.textContent = t('Copié'); } catch { b.textContent = t('Copie impossible'); }
    setTimeout(() => { b.textContent = t('Copier'); }, 1500);
  }
  function bubble(x, c) {
    const mine = x.k === 'me', box = el('article', `cMsg ${x.k}`), body = el('div', 'cBody'), foot = el('footer', '', hour(x.at));
    if (x.k === 'other') box.append(el('small', 'cWho', t('Message d’une autre session')));
    if (x.k === 'claude') {
      body.append(window.renderMarkdown(x.text, { tables: true }));
      for (const pre of body.querySelectorAll('pre')) { const w = el('div', 'cCode'); pre.replaceWith(w); w.append(pre, button(t('Copier'), 'cCopy', e => { void copy(e.currentTarget, pre.textContent); })); }
    } else if (x.k === 'me' && !x.files && !x.images && x.text.includes('csm-uploads')) { // fichier joint resté sous forme de chemin
      const cited = uploadsIn(x.text); x.files = cited.files.map(p => joined(c, p)); body.textContent = cited.text;
    } else body.textContent = x.images ? x.text.replace(/\[Image #\d+\]\s?/g, '').trim() : x.text;
    const shots = (x.files || []).map(f => (f.url ? thumb(f.url, f.name) : el('span', 'cFile', '📄 ' + f.name)));
    for (let n = 0; n < (x.images || 0) && x.line !== undefined; n++) shots.push(thumb(picture(`/api/sessions/${c.id}/chat/image?conv=${encodeURIComponent(c.conv)}&line=${x.line}&n=${n}`), t('image jointe')));
    if (shots.length) { const row = el('div', 'cShots'); row.append(...shots); body.append(row); }
    if (!mine && x.text) foot.append(button(t('Copier'), 'cCopy', e => { void copy(e.currentTarget, x.text); }));
    box.append(body, foot);
    return box;
  }
  // actions de Claude qui se suivent : une seule ligne, dépliable ; le résultat de chacune dedans
  function tools(list, results) {
    const box = el('details', 'cTools'), bad = list.filter(x => results.get(x.id)?.ok === false).length, names = [...new Set(list.map(x => x.name.split('__').pop()))];
    const sum = el('summary', '', `${list.length} ${t(list.length > 1 ? 'actions' : 'action')} · ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}`);
    if (bad) sum.append(el('span', 'cBad', ` · ${bad} ${t('en erreur')}`));
    box.append(sum); box.dataset.key = list[0].id;
    box.addEventListener('toggle', () => {
      if (!box.open || box.childElementCount > 1) return; // contenu écrit à l'ouverture seulement
      for (const x of list) {
        const r = results.get(x.id), one = el('details', 'cTool'), head = el('summary');
        head.append(el('b', '', x.name.split('__').pop()), ' ', el('code', '', x.arg));
        one.append(head, el('pre', r?.ok === false ? 'cBad' : '', r ? r.text || t('(vide)') : t('en cours…'))); box.append(one);
      }
    });
    return box;
  }
  // pensée écrite par Claude : en retrait, dépliable si elle est longue
  function thought(x) {
    const long = x.text.length > 260, box = el(long ? 'details' : 'p', 'cThink');
    if (!long) { box.textContent = x.text; return box; }
    box.append(el('summary', '', x.text.slice(0, 160).trimEnd() + '…'), el('div', '', x.text));
    return box;
  }
  // phrase d'attente de Claude Code, la même que dans le terminal (« ✻ La mazal… (12s · …) ») ; '' : pas à l'écran
  const STARS = '✻✽✶✳✢·✦*';
  function saying(id) {
    const b = terms.get(id)?.term.buffer.active; if (!b) return '';
    for (let y = b.length - 1, n = 0; y >= 0 && n < 30; y--, n++) {
      const l = b.getLine(y)?.translateToString(true).trim() || '', end = l.indexOf('…');
      if (!STARS.includes(l[0] || ' ') || end < 3 || end > 120) continue;
      const time = /\((?:[^()]*?· )?((?:\d+h ?)?(?:\d+m ?)?\d+s)\b/.exec(l.slice(end, end + 120))?.[1];
      return l.slice(1, end + 1).trim() + (time ? ` (${time})` : '');
    }
    return '';
  }
  // trois points qui s'animent tant que Claude réfléchit ou travaille
  function dots() {
    const d = el('span', 'cDots'); d.setAttribute('aria-hidden', 'true'); d.append(el('i'), el('i'), el('i'));
    return d;
  }
  function tick(c) {
    const w = c.foot.querySelector('.cWork'); if (!w) return;
    const now = saying(c.id) || w.dataset.last || t('Claude travaille…'); // entre deux affichages : la dernière reste
    w.dataset.last = now; if (w.textContent !== now) w.textContent = now;
  }
  const NOTES = { compact: 'Conversation résumée par Claude pour faire de la place', stop: 'Interrompu' };
  const nodes = new WeakMap(); // message → bulle déjà faite : le Markdown n'est pas refait à chaque passage
  function bubbleOf(x, c) {
    const make = { note: () => el('p', 'cNote', t(NOTES[x.what])), think: () => thought(x) }[x.k] || (() => bubble(x, c));
    if (!nodes.has(x)) nodes.set(x, make());
    return nodes.get(x);
  }
  // texte en cours de sélection dans la liste : rien n'est redessiné dessous, repris au passage suivant
  function selecting(c) {
    const sel = getSelection();
    return !!sel && !sel.isCollapsed && c.list.contains(sel.anchorNode);
  }
  function draw(c) {
    c.late = selecting(c);
    if (c.late) return;
    const results = new Map(c.items.filter(x => x.k === 'result').map(x => [x.id, x])), out = [];
    let group = [];
    function flush() {
      if (group.length) out.push(tools(group, results));
      group = [];
    }
    for (const x of c.items) {
      if (x.k === 'tool') group.push(x);
      else if (x.k !== 'result') { flush(); out.push(bubbleOf(x, c)); }
    }
    flush();
    const busy = sessions.get(c.id)?.status === 'working';
    for (const x of c.sent) {
      const b = bubbleOf(x, c); b.classList.add('wait'); b.querySelectorAll('.cNow').forEach(old => old.remove()); out.push(b);
      if (busy) b.querySelector('footer').prepend(el('span', 'cNow', t('En attente') + ' · '), button(t('Envoyer maintenant'), 'cNow', () => sendNow(c)));
    }
    const open = new Set([...c.list.querySelectorAll('.cTools[open]')].map(d => d.dataset.key));
    if (c.more) out.unshift(button(t('Messages plus anciens'), 'cMore', () => { void older(c); }));
    if (!out.length) out.push(el('p', 'cNote', t('La conversation s’affichera ici dès ton premier message.')));
    c.list.replaceChildren(...out);
    for (const d of c.list.querySelectorAll('.cTools')) if (open.has(d.dataset.key)) d.open = true;
  }
  const atEnd = c => c.list.scrollHeight - c.list.scrollTop - c.list.clientHeight < 80;
  const toEnd = c => { c.list.scrollTop = c.list.scrollHeight; };

  // ---------------------------------------------------------------- lecture
  // texte envoyé d'ici : montré tout de suite, remplacé dès qu'il est dans la conversation
  function settle(c, fresh) {
    const flat = v => v.replace(/\[Image #\d+\]/g, ' ').replace(/\s+/g, ' ').trim();
    for (const x of fresh.filter(i => i.k === 'me')) { const i = c.sent.findIndex(y => flat(y.full) === flat(x.text) || flat(y.text) === flat(x.text)); if (i >= 0) c.sent.splice(i, 1); }
    c.sent = c.sent.filter(x => Date.now() - x.at < 10 * 60e3);
  }
  async function refresh(id) {
    const c = chats.get(id); if (!c || c.busy) return;
    c.busy = true;
    try {
      const q = c.conv ? `?conv=${encodeURIComponent(c.conv)}&after=${c.to}` : '', r = await api('GET', `/api/sessions/${id}/chat${q}`), reset = r.conv !== c.conv || r.from < c.to;
      if (chats.get(id) !== c) return;
      const end = !c.conv || atEnd(c);
      if (reset) { c.items = r.items; c.from = r.from; c.more = r.more; } else c.items.push(...r.items);
      c.conv = r.conv; c.to = r.to;
      if (!reset && !r.items.length && !c.late) return;
      settle(c, r.items);
      if (end && c.items.length > KEEP * 2) { // longue conversation laissée ouverte : relue depuis la fin
        c.conv = ''; c.busy = false; await refresh(id); return;
      }
      draw(c); if (end) toEnd(c);
    } catch (e) { if (!c.items.length) c.list.replaceChildren(el('p', 'cNote', t(e.message))); } finally { c.busy = false; }
  }
  async function older(c) {
    if (c.busy) return;
    c.busy = true;
    try {
      const r = await api('GET', `/api/sessions/${c.id}/chat?conv=${encodeURIComponent(c.conv)}&before=${c.from}`);
      if (r.conv !== c.conv) return;
      const was = c.list.scrollHeight - c.list.scrollTop;
      c.items.unshift(...r.items); c.from = r.from; c.more = r.more; draw(c); c.list.scrollTop = c.list.scrollHeight - was;
    } catch (e) { toast(t(e.message), true); } finally { c.busy = false; }
  }

  // ---------------------------------------------------------------- écrire
  // message arrivé pendant que Claude travaille : Claude Code le garde en attente. Son propre raccourci l'envoie tout de suite ; version plus
  // ancienne : Échap, qui arrête le travail en cours et passe au message
  function sendNow(c) {
    const own = screenLines(c.id, 40).some(l => /ctrl\+x ctrl\+s/i.test(l));
    send({ t: 'input', id: c.id, d: own ? '\x18\x13' : '\x1b' });
    setTimeout(() => { void refresh(c.id); }, 1200);
  }
  function screenLines(id, max) {
    const b = terms.get(id)?.term.buffer.active, out = [];
    for (let y = (b?.length || 0) - 1; y >= 0 && out.length < max; y--) out.unshift(b.getLine(y)?.translateToString(true) || '');
    return out;
  }
  // texte commencé, lu dans l'invite du terminal (« ❯ … » entre deux traits) ; '' : vide ou introuvable
  function promptText(id) {
    const L = screenLines(id, 60), rule = l => /^\s*─{10,}/.test(l), last = L.findLastIndex(rule), first = L.findLastIndex((l, i) => i < last && rule(l));
    if (last < 0 || first < 0) return '';
    // suggestion de Claude Code, en gris : pas un texte tapé
    const b = terms.get(id).term.buffer.active, line = b.getLine(b.length - L.length + first + 1), at = Math.max(0, (line?.translateToString(true) || '').search(/[^\s❯>]/));
    if (line?.getCell(at)?.isDim()) return '';
    const text = L.slice(first + 1, last).join('\n').replace(/^\s*[❯>]\s?/, '');
    return /^(?:Try "|Press up to edit)/.test(text) ? '' : tidyCopy(text, terms.get(id).term.cols).trim();
  }
  const paths = c => c.files.map(f => (/\s/.test(f.path) ? '"' + f.path + '"' : f.path));
  function drawFiles(c) {
    c.tray.hidden = !c.files.length;
    c.tray.replaceChildren(...c.files.map(f => {
      const box = el('span', 'cJoined'), off = button('×', 'cOff', () => { c.files.splice(c.files.indexOf(f), 1); drawFiles(c); });
      off.title = t('Retirer'); off.setAttribute('aria-label', `${t('Retirer')} ${f.name}`);
      box.append(f.url ? thumb(f.url, f.name) : el('span', 'cFile', '📄 ' + f.name), off); return box;
    }));
  }
  const joined = (c, p, url) => ({ path: p, name: p.split(/[\\/]/).pop().replace(/^\d{14}-[0-9a-f]{6}-/, ''), url: url || (isPicture(p) ? picture(fileUrl(c.id, p)) : '') });
  // téléphone : le terminal a sa propre zone de saisie (public/mobile.js)
  const phoneBox = () => (document.body.classList.contains('mobile') ? $('#mobileInput textarea') : null);
  // terminal → chat : le texte commencé là-bas arrive ici
  async function takeDraft(c) {
    const box = phoneBox();
    if (box?.value) { c.ta.value = [c.ta.value.trimEnd(), box.value].filter(Boolean).join('\n'); box.value = ''; box.dispatchEvent(new Event('input')); drafts.set(c.id, c.ta.value); grow(c.ta); }
    const s = sessions.get(c.id); if (!s?.alive || s.status === 'attention') return;
    try {
      const r = await api('POST', `/api/sessions/${c.id}/chat/draft`, { seen: promptText(c.id) });
      if (r.left) toast(t('Un texte avec une image collée est commencé dans le terminal : il y reste.'));
      if (r.text) c.ta.value = [c.ta.value.trimEnd(), r.text].filter(Boolean).join('\n');
      for (const p of r.files || []) c.files.push(joined(c, p));
      drafts.set(c.id, c.ta.value); drawFiles(c); grow(c.ta);
    } catch { /* version plus ancienne du serveur : le texte reste dans le terminal */ }
  }
  // chat → terminal : pareil dans l'autre sens ; refusé : il reste ici, et revient avec le chat
  async function giveDraft(c) {
    const text = [c.ta.value.trimEnd(), ...paths(c)].filter(Boolean).join(' '), s = sessions.get(c.id);
    const box = phoneBox();
    if (text && box) { box.value = text; box.dispatchEvent(new Event('input')); drafts.delete(c.id); trays.delete(c.id); return; }
    if (!text || !s?.alive || s.status === 'attention') return;
    try { await api('POST', `/api/sessions/${c.id}/chat/draft`, { put: text + (c.files.length ? ' ' : '') }); drafts.delete(c.id); trays.delete(c.id); } catch (e) { toast(t(e.message), true); }
  }
  // hauteur du texte, bordures comprises ; barre de défilement seulement au-delà du maximum
  function grow(ta) {
    ta.style.height = 'auto';
    const want = ta.scrollHeight + ta.offsetHeight - ta.clientHeight;
    ta.style.height = Math.min(want, 180) + 'px'; ta.style.overflowY = want > 180 ? 'auto' : 'hidden';
  }
  async function submit(c) {
    const own = c.ta.value.trim(), full = [own, ...paths(c)].filter(Boolean).join(' '); if (!full || c.sending) return;
    c.sending = true; c.go.disabled = true;
    try {
      await api('POST', `/api/sessions/${c.id}/chat`, { text: full });
      c.ta.value = ''; drafts.delete(c.id); grow(c.ta); c.sent.push({ k: 'me', text: own, full, files: c.files, at: Date.now() }); c.files = []; trays.set(c.id, c.files); drawFiles(c); draw(c); toEnd(c);
    } catch (e) { toast(t(e.message), true); } finally { c.sending = false; c.go.disabled = false; } // refusé : le texte reste
  }
  async function join(c, files) {
    for (const f of files) {
      try { // l'un après l'autre : dans l'ordre choisi
        const p = await uploadFile(f);
        c.files.push(joined(c, p, isImage(f) ? URL.createObjectURL(f) : '')); drawFiles(c);
      } catch (e) { toast(t(e.message), true); }
    }
    c.ta.focus();
  }
  F.chatFiles = (id, files) => {
    const c = chats.get(id);
    if (c) void join(c, files);
    return !!c;
  }; // menu « Joindre », dépôt sur la session (public/app.js)
  const CLIP = 'm21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.1a2 2 0 0 1-2.8-2.8l8.5-8.5';
  function clipIcon() {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    for (const [k, v] of Object.entries({ width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    p.setAttribute('d', CLIP); s.append(p); return s;
  }
  function build(id, host) {
    const box = el('section', 'chatView'), list = el('div', 'cList'), foot = el('div', 'cState'), tray = el('div', 'cTray'), form = el('form', 'cForm'), ta = el('textarea'), go = el('button', 'primary', t('Envoyer')), pick = el('input'), clip = button('', 'cClip', () => pick.click());
    box.setAttribute('aria-label', t('Chat')); list.tabIndex = 0; list.setAttribute('role', 'log'); list.setAttribute('aria-label', t('Messages'));
    ta.rows = 1; ta.placeholder = t('Écrire à Claude…'); ta.setAttribute('aria-label', t('Écrire à Claude…')); ta.value = drafts.get(id) || ''; go.type = 'submit';
    pick.type = 'file'; pick.multiple = true; pick.hidden = true; clip.append(clipIcon()); clip.title = t('Joindre un fichier ou une image'); clip.setAttribute('aria-label', clip.title);
    const stop = button('■', 'cStop', () => send({ t: 'input', id, d: '\x1b' })); stop.hidden = true; stop.title = t('Arrêter Claude'); stop.setAttribute('aria-label', stop.title);
    form.append(pick, clip, stop, ta, go); box.append(list, foot, tray, form); host.append(box);
    const c = { id, box, list, foot, tray, ta, go, stop, files: trays.get(id) || [], conv: '', from: 0, to: 0, more: false, items: [], sent: [], busy: false, state: '' };
    form.onsubmit = e => { e.preventDefault(); void submit(c); };
    pick.onchange = () => { void join(c, [...pick.files]); pick.value = ''; };
    ta.addEventListener('input', () => { drafts.set(id, ta.value); grow(ta); });
    // téléphone : Entrée va à la ligne, le bouton envoie ; Ctrl+Alt+T revient au terminal (raccourcis de l'app coupés dans un champ)
    ta.addEventListener('keydown', e => { if (e.ctrlKey && e.altKey && e.code === 'KeyT') { e.preventDefault(); toggle(id, false); } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !document.body.classList.contains('phone')) { e.preventDefault(); void submit(c); } });
    ta.addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); e.stopPropagation(); void join(c, f); } });
    box.addEventListener('dragover', e => { if (hasFiles(e.dataTransfer)) e.preventDefault(); });
    box.addEventListener('drop', e => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); e.stopPropagation(); void join(c, [...e.dataTransfer.files]); } });
    trays.set(id, c.files); drawFiles(c); chats.set(id, c); void takeDraft(c);
    let wide = 0; // largeur du champ : fenêtre élargie, téléphone tourné ; la hauteur, elle, est réglée par grow
    new ResizeObserver(() => { if (ta.clientWidth !== wide) { wide = ta.clientWidth; requestAnimationFrame(() => grow(ta)); } }).observe(ta);
    return c;
  }

  // ---------------------------------------------------------------- état : travaille, attend une réponse, en veille
  function state(c, s) {
    const key = `${s.status} ${s.statusSince} ${s.message} ${!!s.alive} ${!!s.sleeping}`;
    if (c.state === key) return;
    c.state = key;
    const end = atEnd(c), kids = [];
    if (s.status === 'attention') { kids.push(...[F.askCard?.(s.id)].filter(Boolean), button(t('Répondre dans le terminal'), 'ghost', () => toggle(s.id, false))); }
    else if (s.status === 'working') kids.push(dots(), el('span', 'cWork', t('Claude travaille…')));
    else if (s.sleeping) kids.push(el('span', '', t('En veille : ton message la réveille.')));
    else if (!s.alive) kids.push(el('span', '', t('Session arrêtée.')));
    c.stop.hidden = s.status !== 'working';
    if (c.sent.length) draw(c); // « Envoyer maintenant » : seulement pendant que Claude travaille
    c.foot.hidden = !kids.length; c.foot.replaceChildren(...kids); tick(c);
    if (end) toEnd(c);
  }
  // terminal remplacé (session relancée) : la vue est remise dans le nouveau
  function show(id) {
    const s = sessions.get(id), host = terms.get(id)?.el, on = usable(s) && isOn(id);
    let c = chats.get(id);
    if (c && (!host?.contains(c.box) || !on)) { c.box.remove(); chats.delete(id); c = null; }
    if (!on || !host) return;
    c ||= build(id, host);
    state(c, s); void refresh(id);
  }
  function bar() {
    const s = sessions.get(active), on = usable(s) && isOn(active);
    btn.hidden = !usable(s); btn.setAttribute('aria-pressed', String(on)); btn.querySelector('.lbl').textContent = on ? t('Terminal') : t('Chat');
    btn.title = on ? t('Revenir au terminal') : t('Lire et écrire comme dans une messagerie');
    document.body.classList.toggle('chatOn', on);
  }
  function toggle(id, on = !isOn(id)) {
    const c = chats.get(id); if (!on && c) void giveDraft(c);
    LS.set(`csm.chat.${id}`, on);
    show(id); bar();
    if (!on) terms.get(id)?.term.focus(); else if (!document.body.classList.contains('phone')) chats.get(id)?.ta.focus();
  }
  F.toggleChat = () => { if (usable(sessions.get(active))) toggle(active); };
  btn.onclick = F.toggleChat;
  window.addEventListener('csm:active', () => { bar(); if (active) show(active); });
  window.addEventListener('csm:session', e => {
    const id = e.detail?.s?.id;
    if (id === active) bar();
    if (chats.has(id) || (id === active && isOn(id))) show(id);
  });
  const visible = c => !document.hidden && c.box.offsetParent !== null;
  setInterval(() => { for (const c of chats.values()) if (visible(c)) tick(c); }, 500);
  setInterval(() => { for (const c of chats.values()) if (visible(c) && sessions.get(c.id)?.status === 'working') void refresh(c.id); }, 1500);
  setInterval(() => { for (const c of chats.values()) { if (!sessions.has(c.id)) { chats.delete(c.id); drafts.delete(c.id); } else if (visible(c)) show(c.id); } }, 6000);
})();
