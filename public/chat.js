'use strict';
// Mode chat : bouton « Chat » de la barre, la même conversation que le terminal en bulles (lib/chat.js). Le terminal continue derrière.
// Texte de Claude rendu élément par élément (mdview.js) : jamais d'innerHTML avec un texte venu de la conversation.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {}), btn = $('#btnChat');
  const KEEP = 400; // éléments gardés à l'écran ; les plus anciens se rechargent en remontant
  const chats = new Map(); // session → { box, list, foot, ta, conv, from, to, more, items, sent, busy }
  const drafts = new Map();
  const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const button = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = fn; return b; };
  const isOn = id => LS.get(`csm.chat.${id}`, false) === true;
  const usable = s => !!s && !s.locked && !s.onServer;
  const hour = at => (at ? new Date(at).toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit' }) : '');

  // ---------------------------------------------------------------- messages
  async function copy(b, text) {
    try { await navigator.clipboard.writeText(text); b.textContent = t('Copié'); } catch { b.textContent = t('Copie impossible'); }
    setTimeout(() => { b.textContent = t('Copier'); }, 1500);
  }
  function bubble(x) {
    const mine = x.k === 'me', box = el('article', `cMsg ${x.k}`), body = el('div', 'cBody'), foot = el('footer', '', hour(x.at));
    if (x.k === 'other') box.append(el('small', 'cWho', t('Message d’une autre session')));
    if (x.k === 'claude') {
      body.append(window.renderMarkdown(x.text, { tables: true }));
      for (const pre of body.querySelectorAll('pre')) { const w = el('div', 'cCode'); pre.replaceWith(w); w.append(pre, button(t('Copier'), 'cCopy', e => { void copy(e.currentTarget, pre.textContent); })); }
    } else body.textContent = x.text;
    if (x.images) body.append(el('small', 'cImg', `🖼 ${x.images} ${t(x.images > 1 ? 'images jointes' : 'image jointe')}`));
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
  function bubbleOf(x) {
    const make = { note: () => el('p', 'cNote', t(NOTES[x.what])), think: () => thought(x) }[x.k] || (() => bubble(x));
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
      else if (x.k !== 'result') { flush(); out.push(bubbleOf(x)); }
    }
    flush();
    for (const x of c.sent) { const b = bubbleOf(x); b.classList.add('wait'); out.push(b); }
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
    const flat = v => v.replace(/\s+/g, ' ').trim();
    for (const x of fresh.filter(i => i.k === 'me')) { const i = c.sent.findIndex(y => flat(y.text) === flat(x.text)); if (i >= 0) c.sent.splice(i, 1); }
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
  // hauteur du texte, bordures comprises ; barre de défilement seulement au-delà du maximum
  function grow(ta) {
    ta.style.height = 'auto';
    const want = ta.scrollHeight + ta.offsetHeight - ta.clientHeight;
    ta.style.height = Math.min(want, 180) + 'px'; ta.style.overflowY = want > 180 ? 'auto' : 'hidden';
  }
  async function submit(c) {
    const text = c.ta.value; if (!text.trim() || c.sending) return;
    c.sending = true; c.go.disabled = true;
    try {
      await api('POST', `/api/sessions/${c.id}/chat`, { text });
      c.ta.value = ''; drafts.delete(c.id); grow(c.ta); c.sent.push({ k: 'me', text: text.trim(), at: Date.now() }); draw(c); toEnd(c);
    } catch (e) { toast(t(e.message), true); } finally { c.sending = false; c.go.disabled = false; } // refusé : le texte reste
  }
  async function join(c, files) {
    for (const f of files) {
      try { // l'un après l'autre : dans l'ordre choisi
        const p = await uploadFile(f), v = c.ta.value, gap = v && !/\s$/.test(v) ? ' ' : '';
        c.ta.value = v + gap + (/\s/.test(p) ? '"' + p + '"' : p) + ' ';
      } catch (e) { toast(t(e.message), true); }
    }
    drafts.set(c.id, c.ta.value); grow(c.ta); c.ta.focus();
  }
  const CLIP = 'm21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.1a2 2 0 0 1-2.8-2.8l8.5-8.5';
  function clipIcon() {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    for (const [k, v] of Object.entries({ width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    p.setAttribute('d', CLIP); s.append(p); return s;
  }
  function build(id, host) {
    const box = el('section', 'chatView'), list = el('div', 'cList'), foot = el('div', 'cState'), form = el('form', 'cForm'), ta = el('textarea'), go = el('button', 'primary', t('Envoyer')), pick = el('input'), clip = button('', 'cClip', () => pick.click());
    box.setAttribute('aria-label', t('Chat')); list.tabIndex = 0; list.setAttribute('role', 'log'); list.setAttribute('aria-label', t('Messages'));
    ta.rows = 1; ta.placeholder = t('Écrire à Claude…'); ta.setAttribute('aria-label', t('Écrire à Claude…')); ta.value = drafts.get(id) || ''; go.type = 'submit';
    pick.type = 'file'; pick.multiple = true; pick.hidden = true; clip.append(clipIcon()); clip.title = t('Joindre un fichier ou une image'); clip.setAttribute('aria-label', clip.title);
    form.append(pick, clip, ta, go); box.append(list, foot, form); host.append(box);
    const c = { id, box, list, foot, ta, go, conv: '', from: 0, to: 0, more: false, items: [], sent: [], busy: false, state: '' };
    form.onsubmit = e => { e.preventDefault(); void submit(c); };
    pick.onchange = () => { void join(c, [...pick.files]); pick.value = ''; };
    ta.addEventListener('input', () => { drafts.set(id, ta.value); grow(ta); });
    // téléphone : Entrée va à la ligne, le bouton envoie ; Ctrl+Alt+T revient au terminal (raccourcis de l'app coupés dans un champ)
    ta.addEventListener('keydown', e => { if (e.ctrlKey && e.altKey && e.code === 'KeyT') { e.preventDefault(); toggle(id, false); } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !document.body.classList.contains('phone')) { e.preventDefault(); void submit(c); } });
    ta.addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); void join(c, f); } });
    chats.set(id, c);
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
    else if (s.status === 'working') kids.push(dots(), el('span', 'cWork', t('Claude travaille…')), button(t('Arrêter'), 'ghost', () => send({ t: 'input', id: s.id, d: '\x1b' })));
    else if (s.sleeping) kids.push(el('span', '', t('En veille : ton message la réveille.')));
    else if (!s.alive) kids.push(el('span', '', t('Session arrêtée.')));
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
