'use strict';
// Mode chat : affichage de départ d'une session (réglage startView, sinon le terminal) et bouton « Chat » de la barre, la même conversation que le terminal en bulles (lib/chat.js). Le terminal continue derrière.
// Texte de Claude rendu élément par élément (mdview.js) : jamais d'innerHTML avec un texte venu de la conversation.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {}), btn = $('#btnChat');
  const KEEP = 400; // éléments gardés à l'écran ; les plus anciens se rechargent en remontant
  const chats = new Map(); // session → { box, list, foot, ta, conv, from, to, more, items, sent, busy }
  const trays = new Map(); // session → fichiers joints pas encore envoyés
  const held = new Map(); // session à mot de passe : texte commencé gardé en mémoire seulement, jamais dans le navigateur
  const drafts = { // texte commencé, gardé si la fenêtre se recharge ou si l'application redémarre (public/app.js keepText)
    get(id) {
      if (held.has(id)) return held.get(id);
      return keepText.get('chat:' + id);
    },
    set(id, v) {
      const lock = !!sessions.get(id)?.locked;
      if (lock && v) held.set(id, v); else held.delete(id);
      keepText.set('chat:' + id, lock ? '' : v);
    },
    delete: id => drafts.set(id, ''),
  };
  // envoi dont la réponse n'est pas revenue : même identifiant au renvoi (donné une seule fois à Claude), tant que tu n'as pas
  // retouché le texte ; gardé comme le texte commencé si la page se recharge
  const unsure = {
    get(id, text) {
      try { const x = JSON.parse(sessionStorage.getItem('csm.chatsend.' + id)); return x?.text === text && Date.now() - x.at < 600e3 ? x.mid : ''; } catch { return ''; }
    },
    set(id, text, mid) { try { sessionStorage.setItem('csm.chatsend.' + id, JSON.stringify({ text, mid, at: Date.now() })); } catch { /* stockage refusé */ } },
    clear(id) { try { sessionStorage.removeItem('csm.chatsend.' + id); } catch { /* stockage refusé */ } },
  };
  const newId = () => [...crypto.getRandomValues(new Uint32Array(4))].map(n => n.toString(16)).join('-');
  const ups = new Map(); // session → { going, lost, joining } : fichiers en envoi, même si le chat est refermé puis rouvert
  const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const button = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = fn; return b; };
  // choix fait pour cette session, sinon le réglage ; un affichage d'extension ou de chantier déjà ouvert passe d'abord. Réglages pas encore lus : terminal
  const own = id => LS.get(`csm.chat.${id}`, null), chosen = id => own(id) ?? SETTINGS.startView === 'chat';
  const usual = id => SETTINGS.startView === 'chat' && !F.viewShown?.(id), isOn = id => own(id) ?? usual(id);
  // retenu seulement s'il diffère de l'affichage de départ : sinon la session suit le réglage, même changé plus tard
  const choose = (id, on) => LS.set(`csm.chat.${id}`, on === usual(id) ? null : on);
  const takes = s => !s.onServer || (s.onServer.same && !s.onServer.split); // en ligne avec toute sa discussion : lue ici, et un message la ramène
  const usable = s => !!s && takes(s) && (!s.locked || F.isLockedHere?.(s.id) === false); // à mot de passe : une fois déverrouillée dans cette fenêtre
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
  function senderOf(x) {
    if (!x.from) return t('Message d’une autre session');
    if (x.from === 'Kalyxo') return t('Message de Kalyxo');
    const place = x.machine ? ` (${x.machine})` : '';
    return `${t('Message de la session')} « ${x.from} »${place}`;
  }
  function bubble(x, c) {
    const mine = x.k === 'me', box = el('article', `cMsg ${x.k}`), body = el('div', 'cBody'), foot = el('footer', '', hour(x.at));
    if (x.k === 'other') box.append(el('small', 'cWho', senderOf(x)));
    if (x.k === 'claude' || x.from) { // une session écrit comme Claude, en Markdown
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
  // actions de Claude qui se suivent : un petit terminal, fermé une fois fini ; ouvert et en direct pendant que Claude travaille
  const short = name => name.split('__').pop();
  function toolLines(x, r, fresh) {
    const box = el('div', 'tAct' + (fresh ? ' new' : '')), file = x.lines?.length && !/^(?:Bash|PowerShell)$/.test(x.name);
    if (file || !x.lines?.length) { const h = el('div', 'tHead'); h.append(el('b', '', short(x.name)), ' ', x.arg); box.append(h); }
    for (const [n, l] of (x.lines || []).entries()) {
      const row = el('div', { '+': 'tAdd', '-': 'tDel', $: 'tCmd' }[l[0]] || '', l);
      if (fresh) row.style.animationDelay = Math.min(n * 45, 2500) + 'ms';
      box.append(row);
    }
    if (x.more) box.append(el('div', 'tDim', `… ${x.more} ${t('lignes de plus')}`));
    // résultat : entier pour une commande ; pour un fichier, seulement s'il a échoué
    const said = r && (!file || !r.ok) ? r.text.split('\n') : [];
    for (const l of said.slice(0, 40)) box.append(el('div', r.ok ? 'tDim' : 'cBad', l || ' '));
    if (said.length > 40) box.append(el('div', 'tDim', `… ${said.length - 40} ${t('lignes de plus')}`));
    if (!r) box.append(el('div', 'tDim tWait', t('en cours…')));
    return box;
  }
  function tools(c, list, results, live) {
    const box = el('details', 'cTools cTerm' + (live ? ' live' : '')), bad = list.filter(x => results.get(x.id)?.ok === false).length, names = [...new Set(list.map(x => short(x.name)))], key = list[0].id;
    const sum = el('summary'), screen = el('div', 'tScreen'), sign = v => list.reduce((n, x) => n + (x.lines || []).filter(l => l[0] === v).length, 0), plus = sign('+'), minus = sign('-');
    sum.append(el('span', 'tDots'), `${list.length} ${t(list.length > 1 ? 'actions' : 'action')} · ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}`);
    if (plus) sum.append(el('span', 'tPlus', ` +${plus}`));
    if (minus) sum.append(el('span', 'tMinus', ` −${minus}`));
    if (bad) sum.append(el('span', 'cBad', ` · ${bad} ${t('en erreur')}`));
    box.append(sum, screen); box.dataset.key = key;
    const fill = () => { if (!screen.childElementCount) screen.append(...list.map(x => toolLines(x, results.get(x.id), live && !c.seen.has(x.id)))); };
    sum.onclick = () => { c.opened.set(key, !box.open); };
    box.ontoggle = () => { if (box.open) { fill(); place.put(); } };
    box.open = c.opened.get(key) ?? live;
    if (box.open) fill();
    for (const x of list) c.seen.add(x.id);
    // suit la dernière ligne, sauf si tu remontes dedans ; place gardée quand le bloc est redessiné
    const place = c.tails.get(key) || { pin: true, top: 0, touched: 0 };
    c.tails.set(key, place); follow(screen, place, () => screen.isConnected && visibleIds().includes(c.id), 24);
    requestAnimationFrame(() => place.put()); // une fois posé dans la page
    return box;
  }
  // pensée écrite par Claude : en retrait, dépliable si elle est longue
  function thought(x, c) {
    const long = x.text.length > 260, box = el(long ? 'details' : 'p', 'cThink');
    if (!long) { box.textContent = x.text; return box; }
    const sum = el('summary', '', x.text.slice(0, 160).trimEnd() + '…');
    box.append(sum, el('div', '', x.text)); stayOnOpen(c, box, sum);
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
  // ---------------------------------------------------------------- mémoire IA : cartes épinglées à leur heure dans la conversation
  const KINDS = { decision: ['🧭', 'Décision'], fix: ['🔧', 'Correction'], discovery: ['💡', 'Découverte'], change: ['🔄', 'Changement'], todo: ['📌', 'À faire'], preference: ['❤️', 'Préférence'] };
  const FEW = 12; // souvenirs montrés à l'ouverture d'un paquet
  function deck(view, list) {
    const box = el('details', 'cMem'), sum = el('summary'), pile = el('span', 'cPile');
    for (const o of list.slice(0, 4)) { const c = el('i'); c.dataset.kind = o.type; pile.append(c); }
    sum.append(pile, `${list.length} ${t(list.length > 1 ? 'souvenirs retenus' : 'souvenir retenu')}`); box.append(sum); box.dataset.key = 'm' + list[0].id;
    stayOnOpen(view, box, sum);
    const wall = el('div', 'cWall'), key = box.dataset.key, all = view.unfolded.has(key), cards = [...list].reverse(); // les derniers d'abord
    const card = o => {
      const [icon, name] = KINDS[o.type] || ['🧠', 'Souvenir'], c = el('article', 'cNoteCard'); c.dataset.kind = o.type;
      c.append(el('small', '', `${icon} ${t(name)}`), el('b', '', o.title), el('p', '', o.body)); return c;
    };
    wall.append(...cards.slice(0, all ? undefined : FEW).map(card)); box.append(wall);
    if (!all && cards.length > FEW) {
      const more = button(`${t('Voir les autres')} (${cards.length - FEW})`, 'cMore', () => { view.unfolded.add(key); more.remove(); wall.append(...cards.slice(FEW).map(card)); });
      box.append(more);
    }
    return box;
  }
  // souvenirs retenus ensemble (même analyse) : un seul paquet
  function decksOf(obs) {
    const out = [];
    for (const o of obs) { const last = out.at(-1); if (last && o.at - last.at < 90e3) last.list.push(o); else out.push({ at: o.at, list: [o] }); }
    return out;
  }
  function drawTopic(c) {
    const m = c.memory?.topic; c.topic.hidden = !m; if (!m) return;
    const line = (name, v) => { const p = el('p'); p.append(el('b', '', t(name) + ' '), v); return p; };
    c.topic.replaceChildren(el('summary', '', `🧠 ${m.title}`), ...[['Demande', m.request], ['Où on en est', m.state], ['La suite', m.next]].filter(x => x[1]).map(x => line(...x)));
  }
  async function loadMemory(c) {
    const m = await api('GET', `/api/sessions/${c.id}/chat/memory`).catch(() => null), key = m && JSON.stringify([m.topic, m.obs.length]);
    if (!m || key === c.memKey) return; // mémoire IA éteinte, serveur plus ancien, ou rien de nouveau
    c.memKey = key; c.memory = m;
    c.decks = decksOf(c.memory.obs); drawTopic(c); if (c.items.length) redraw(c);
  }
  // ---------------------------------------------------------------- barre du bas : ce que le terminal dit sous son invite (modèle, mode, commandes
  // en fond, contexte), et les limites Claude
  let quota = null;
  const FOOT = [[/bypass permissions on/i, 'bypassPermissions'], [/auto mode on/i, 'auto'], [/accept edits on/i, 'acceptEdits'], [/plan mode on/i, 'plan'], [/\? for shortcuts/i, '']];
  F.modeOnScreen = id => { const foot = screenLines(id, 40).filter(l => l.trim()).slice(-4).join('\n'); return FOOT.find(([re]) => re.test(foot))?.[1]; };
  const MODE = { '': 'Demande avant d’agir', acceptEdits: 'Modifie sans demander', plan: 'Plan', auto: 'Automatique', bypassPermissions: '⚠ Sans demander' };
  // « 17 min », « 2 h 09 », « 2 j 7 h »
  function until(at) {
    const min = Math.max(1, Math.round((at - Date.now()) / 60e3)), h = Math.floor(min / 60), d = Math.floor(h / 24);
    if (d) return `${d} ${t('j')} ${h % 24} h`;
    return h ? `${h} h ${String(min % 60).padStart(2, '0')}` : `${min} min`;
  }
  const modelShown = s => s.live?.model || modelArg(s).replace(/^claude-/, '').replace(/^./, x => x.toUpperCase()) || t('Modèle par défaut');
  function infoOf(s) {
    const out = [['model', modelShown(s)], ['mode', t(MODE[modeShown(s)])]], n = s.alive ? s.bgShells || 0 : 0;
    if (n) out.push(['bg', `${n} ${t('en fond')}`]);
    if (s.live?.ctx !== undefined) out.push(['ctx', `${t('contexte')} ${s.live.ctx} %`]);
    return out;
  }
  function limitsOf() {
    const one = (name, q, opts) => ({ name, left: Math.max(0, Math.round(100 - q.pct)), back: q.resetAt > Date.now() ? `${t('repart')} ${new Date(q.resetAt).toLocaleString(LANG, opts)} (${until(q.resetAt)})` : '' });
    const time = { hour: '2-digit', minute: '2-digit' };
    return [quota?.five && one('5 h', quota.five, time), quota?.seven && one('7 j', quota.seven, { weekday: 'short', ...time })].filter(Boolean);
  }
  // menu ouvert juste au-dessus de son bouton
  function pickFrom(b, items) {
    const r = b.getBoundingClientRect(), menu = $('#ctx');
    showMenu(items, r.left, 8);
    menu.style.top = `${Math.max(8, r.top - menu.getBoundingClientRect().height - 6)}px`;
  }
  const CHIPS = {
    model: (c, text) => { const b = button(text + ' ▾', 'cChip', e => pickFrom(e.currentTarget, modelItems(c.id))); b.title = t('Changer de modèle'); return b; },
    mode: (c, text) => { const b = button(text + ' ▾', 'cChip', e => pickFrom(e.currentTarget, modeItems(c.id))); b.title = t('Ce que Claude peut faire sans demander'); return b; },
    bg: (c, text) => { const b = button(text, 'cChip', () => toggle(c.id, false)); b.title = `${t('Commandes lancées par Claude qui tournent encore')} : ${t('Voir dans le terminal')}`; return b; },
    ctx: (c, text) => { const x = el('span', 'cCtx', text); x.title = t('Part de la mémoire de travail de Claude déjà utilisée dans cette conversation'); return x; },
  };
  function limitBox(q) {
    const box = el('span', 'cLeft'), bar = el('i'); bar.style.setProperty('--left', q.left + '%'); if (q.left <= 20) box.classList.add('low');
    box.append(el('b', '', t(q.name)), bar, `${t('reste')} ${q.left} %`, el('small', '', q.back));
    return box;
  }
  function drawQuota(c) {
    const s = sessions.get(c.id); if (!s) return;
    const info = infoOf(s), limits = limitsOf(), key = JSON.stringify([info, limits, !!s.locked]);
    if (c.barKey === key) return;
    c.barKey = key;
    const chip = ([k, text]) => {
      const x = CHIPS[k](c, text);
      if (s.locked && k !== 'bg') x.disabled = true; // à mot de passe : modèle et mode se lisent, sans se changer
      return x;
    };
    c.left.replaceChildren(...info.map(chip), ...limits.map(limitBox));
  }
  async function loadQuota() {
    if (!chats.size) return;
    try { quota = await api('GET', '/api/quota'); } catch { return; }
    for (const c of chats.values()) drawQuota(c);
  }
  window.addEventListener('csm:quota', () => { void loadQuota(); });

  function answered(x) {
    const box = el('article', 'cMsg me'), body = el('div', 'cBody cSaid'), foot = el('footer', '', hour(x.at));
    for (const [q, a] of x.list) { const p = el('p'); p.append(el('small', '', q), el('b', '', a)); body.append(p); }
    box.append(body, foot); return box;
  }
  // téléphone qui vibre, au-dessus d'« Envoyer » : Claude appelle une autre machine. Un appel dure souvent moins d'une seconde : montré au moins
  // RING ms ; pas de réponse au bout de dix minutes (Claude interrompu) : plus rien
  const RING = 6000, LOST = 10 * 60e3;
  function callsNow(c, results) {
    const now = Date.now(), out = [];
    for (const x of c.items.slice(-60)) {
      if (!x.call) continue;
      const r = results.get(x.id), late = now - x.at;
      const fresh = late < (r ? 20e3 : LOST); // conversation relue plus tard : rien ne sonne
      if (!c.rang.has(x.id)) c.rang.set(x.id, fresh ? now : 0);
      const since = now - c.rang.get(x.id);
      if (since < RING || (!r && late < LOST)) out.push({ ...x.call, bad: r?.ok === false, wait: !r });
    }
    return out;
  }
  function ring(c, results) {
    clearTimeout(c.ringing);
    const list = sessions.get(c.id)?.status === 'working' ? callsNow(c, results) : [], last = list.at(-1);
    c.box.classList.toggle('calling', !!last); c.call.hidden = !last;
    if (!last) { c.call.replaceChildren(); return; }
    const names = [...new Set(list.map(x => x.to))], text = names.slice(0, 2).join(', ') + (names.length > 2 ? '…' : ''), key = JSON.stringify([text, last.who, last.bad]);
    if (c.call.dataset.key !== key || !c.call.childElementCount) { // même appel : l'animation continue
      const box = el('span', 'cRing' + (last.bad ? ' bad' : '')), icon = el('i'); icon.setAttribute('aria-hidden', 'true');
      box.append(icon, el('b', '', text)); if (names.length === 1 && last.who) box.append(el('small', '', last.who));
      box.title = last.bad ? `${text} : ${t('pas joint')}` : `${t('Claude contacte')} ${text}`;
      if (last.bad) box.append(el('small', '', t('pas joint')));
      c.call.dataset.key = key; c.call.replaceChildren(box);
    }
    c.ringing = setTimeout(() => { if (chats.get(c.id) === c) ring(c, resultsOf(c)); }, 1000);
  }
  const resultsOf = c => new Map(c.items.filter(x => x.k === 'result').map(x => [x.id, x]));
  const NOTES = { compact: 'Conversation résumée par Claude pour faire de la place', stop: 'Interrompu' };
  // réponse d'une commande de Claude Code, telle quelle
  const output = x => el('pre', 'cOut', x.text);
  const nodes = new WeakMap(); // message → bulle déjà faite : le Markdown n'est pas refait à chaque passage
  function bubbleOf(x, c) {
    const make = { note: () => el('p', 'cNote', t(NOTES[x.what])), think: () => thought(x, c), answers: () => answered(x), out: () => output(x) }[x.k] || (() => bubble(x, c));
    if (!nodes.has(x)) nodes.set(x, make());
    return nodes.get(x);
  }
  // texte en cours de sélection dans la liste : rien n'est redessiné dessous, repris au passage suivant
  function selecting(c) {
    const sel = getSelection();
    return !!sel && !sel.isCollapsed && c.list.contains(sel.anchorNode);
  }
  // seulement ce qui change : un bloc de code que tu as fait défiler, resté en place, ne revient pas à son début
  function arrange(list, out) {
    const keep = new Set(out);
    [...list.childNodes].filter(n => !keep.has(n)).forEach(n => n.remove());
    out.forEach((n, i) => { if (list.childNodes[i] !== n) list.insertBefore(n, list.childNodes[i] || null); });
  }
  function draw(c) {
    c.late = selecting(c);
    if (c.late) return;
    const results = resultsOf(c), out = [];
    ring(c, results);
    let group = [], asked = 0; // asked : place de ta dernière demande
    const runs = []; // terminaux de la conversation : remplis à la fin, les deux derniers en direct
    function flush() {
      // recherches qui se suivent : une seule ligne (hunt.js) ; les autres actions, dans leur petit terminal
      const hunt = group.filter(x => csmHunt.placeOf(x.name)), acts = group.filter(x => !csmHunt.placeOf(x.name));
      if (hunt.length) { runs.push({ at: out.length, list: hunt, hunt: true }); out.push(null); }
      if (acts.length) { runs.push({ at: out.length, list: acts }); out.push(null); }
      group = [];
    }
    const first = c.items.find(x => x.at)?.at || 0, decks = (c.decks || []).filter(d => !c.more || d.at >= first);
    const piles = new Map(); // paquet affiché → ses souvenirs
    // rien entre deux paquets dans la conversation : un seul
    const pin = until => {
      const list = [];
      while (decks.length && decks[0].at <= until) list.push(...decks.shift().list);
      if (!list.length) return;
      flush();
      const above = piles.get(out.at(-1));
      if (above) { out.pop(); list.unshift(...above); }
      const box = deck(c, list);
      piles.set(box, list); out.push(box);
    };
    let said = ''; // Claude Code écrit parfois la même réponse deux fois
    for (const x of c.items) {
      if (x.k === 'out' && x.text === said) continue;
      said = x.k === 'out' ? x.text : '';
      if (x.at) pin(x.at);
      if (x.k === 'tool') group.push(x);
      else if (x.k !== 'result') {
        flush();
        if (x.k === 'me') asked = out.length;
        out.push(bubbleOf(x, c));
      }
    }
    flush(); pin(Infinity);
    // pendant que Claude travaille : les deux derniers restent ouverts, le temps de voir ce qui a changé
    const now = sessions.get(c.id)?.status === 'working' ? runs.filter(r => r.at > asked) : [], live = new Set(now.filter(r => !r.hunt).slice(-2));
    const searching = now.findLast(r => r.hunt && r.at >= out.length - 2 && (r.at === out.length - 1 || r.list.some(x => !results.has(x.id)))); // la dernière chose qu'il fait
    for (const r of runs) out[r.at] = r.hunt ? csmHunt.line(c, r.list, r === searching, x => toolLines(x, results.get(x.id), false)) : tools(c, r.list, results, live.has(r));
    const busy = sessions.get(c.id)?.status === 'working';
    for (const x of c.sent) {
      const b = bubbleOf(x, c); b.classList.add('wait'); b.querySelectorAll('.cNow').forEach(old => old.remove()); out.push(b);
      if (busy) b.querySelector('footer').prepend(el('span', 'cNow', t('En attente') + ' · '), button(t('Envoyer maintenant'), 'cNow', () => sendNow(c)));
    }
    const open = new Set([...c.list.querySelectorAll('.cMem[open]')].map(d => d.dataset.key));
    if (c.more) out.unshift(button(t('Messages plus anciens'), 'cMore', () => { void older(c); }));
    if (!out.length) out.push(el('p', 'cNote', t('La conversation s’affichera ici dès ton premier message.')));
    const was = c.list.scrollTop;
    arrange(c.list, out);
    for (const d of c.list.querySelectorAll('.cMem')) if (open.has(d.dataset.key)) d.open = true;
    if (c.list.scrollTop !== was) c.list.scrollTop = was; // l'élément cliqué, retiré le temps du dessin, faisait remonter la liste
  }
  // en bas tant que tu n'es pas remonté toi-même : retenu, car changer de session (terminal déplacé dans la page) ou charger une image remet la
  // liste en haut ou l'allonge sans que tu y sois pour rien
  const atEnd = c => { c.look(); return c.pin; };
  const toEnd = c => { c.pin = true; if (!c.press) { c.list.scrollTop = c.list.scrollHeight; c.at = c.list.scrollTop; } };
  // ouvert ou refermé par toi pour lire : la discussion reste là, et ne suit de nouveau la fin que si elle est encore à l'écran
  function stayOnOpen(c, box, sum) {
    let mine = false;
    sum.onclick = () => { mine = true; };
    box.ontoggle = () => {
      if (!mine) return; // rouvert en redessinant
      mine = false; const L = c.list; c.top = L.scrollTop; c.pin = L.scrollHeight - L.scrollTop - L.clientHeight < NEAR;
    };
  }
  const NEAR = 80; // assez près de la fin pour la suivre
  // bouton de la souris (ou doigt) posé sur la discussion : la redessiner là ferait perdre le clic. Dessinée au relâché
  function redraw(c, end = atEnd(c)) {
    if (c.press) { c.missed = true; return; }
    draw(c); if (end) toEnd(c);
  }
  function holdWhilePressed(c) {
    const free = () => {
      removeEventListener('pointerup', free, true); removeEventListener('pointercancel', free, true); removeEventListener('blur', free);
      c.freeing = setTimeout(() => { // après le clic lui-même, et ce qu'il ouvre
        const missed = c.missed; c.press = c.missed = false;
        if (missed) redraw(c); else if (atEnd(c)) toEnd(c);
      }, 60);
    };
    c.list.addEventListener('pointerdown', () => { clearTimeout(c.freeing); c.press = true; addEventListener('pointerup', free, true); addEventListener('pointercancel', free, true); addEventListener('blur', free); });
  }
  const stay = c => { c.put(); for (const p of c.tails.values()) p.put?.(); };
  // liste ou petit terminal suivi jusqu'en bas. p : { pin, top, touched, at (dernière place mise ici, en bas) } ; seul un geste de l'utilisateur (molette, doigt, souris, clavier, puis le
  // défilement qui s'enchaîne) change sa place ; le reste (déplacé dans la page, redessiné, allongé) la remet où elle était
  function follow(L, p, seen, near) {
    const byHand = () => Date.now() - p.touched <= 1500, read = () => { p.top = L.scrollTop; p.pin = L.scrollHeight - L.scrollTop - L.clientHeight < near; };
    // remonté à l'instant, mais le navigateur ne l'a pas encore annoncé (machine chargée) : lu ici, sinon on te ramènerait en bas
    p.look = () => { if (p.pin && L.clientHeight && byHand() && L.scrollTop && L.scrollTop < p.at - 1) read(); };
    // place perdue seulement : écrire pendant l'élan du doigt l'arrêterait (iPhone)
    p.put = () => {
      if (p.press) return;
      p.look();
      if (p.pin) { L.scrollTop = L.scrollHeight; p.at = L.scrollTop; }
      else if (!L.scrollTop && p.top) L.scrollTop = p.top;
    };
    for (const e of ['wheel', 'touchmove', 'pointerdown', 'keydown']) L.addEventListener(e, () => { p.touched = Date.now(); }, { passive: true });
    L.addEventListener('scroll', () => {
      if (!L.clientHeight || !seen()) return; // cachée, ou rangée hors de l'écran
      if (!byHand()) {
        if (p.pin || !L.scrollTop) p.put(); else p.top = L.scrollTop;
        return;
      }
      p.touched = Date.now(); read();
    });
    new ResizeObserver(() => { if (L.clientHeight) p.put(); }).observe(L);
  }
  function followScroll(c) {
    follow(c.list, c, () => visibleIds().includes(c.id), NEAR);
    holdWhilePressed(c);
    c.list.addEventListener('load', () => { if (atEnd(c)) toEnd(c); }, true); // image arrivée après le texte
  }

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
      c.conv = r.conv; c.to = r.to; c.ask = r.ask || null; if (sessions.has(id)) state(c, sessions.get(id));
      if (!reset && !r.items.length && !c.late) return;
      settle(c, r.items);
      if (end && c.items.length > KEEP * 2) { // longue conversation laissée ouverte : relue depuis la fin
        c.conv = ''; c.busy = false; await refresh(id); return;
      }
      redraw(c, end);
    } catch (e) { if (!c.items.length) c.list.replaceChildren(el('p', 'cNote', t(e.message))); } finally { c.busy = false; }
  }
  async function older(c) {
    if (c.busy) return;
    c.busy = true;
    try {
      const r = await api('GET', `/api/sessions/${c.id}/chat?conv=${encodeURIComponent(c.conv)}&before=${c.from}`);
      if (r.conv !== c.conv) return;
      const was = c.list.scrollHeight - c.list.scrollTop;
      c.items.unshift(...r.items); c.from = r.from; c.more = r.more; draw(c); c.list.scrollTop = c.list.scrollHeight - was; c.top = c.list.scrollTop;
    } catch (e) { toast(t(e.message), true); } finally { c.busy = false; }
  }

  // ---------------------------------------------------------------- écrire
  // message arrivé pendant que Claude travaille : Claude Code le garde en attente. Son propre raccourci l'envoie tout de suite ; version plus
  // ancienne : Échap, qui arrête le travail en cours et passe au message
  function sendNow(c) {
    const own = screenLines(c.id, 40).some(l => /ctrl\+x ctrl\+s/i.test(l));
    if (sendKey(c.id, own ? '\x18\x13' : '\x1b')) setTimeout(() => { void refresh(c.id); }, 1200);
  }
  // dernière ligne écrite du terminal : dans une grande fenêtre, une session neuve n'écrit qu'en haut
  function lastRow(b) {
    let y = (b?.length || 0) - 1;
    while (y >= 0 && !b.getLine(y)?.translateToString(true).trim()) y--;
    return y;
  }
  function screenLines(id, max) {
    const b = terms.get(id)?.term.buffer.active, out = [];
    for (let y = lastRow(b); y >= 0 && out.length < max; y--) out.unshift(b.getLine(y)?.translateToString(true) || '');
    return out;
  }
  // texte commencé, lu dans l'invite du terminal (« ❯ … » entre deux traits) ; '' : vide ou introuvable
  function promptText(id) {
    const L = screenLines(id, 60), rule = l => /^\s*─{10,}/.test(l), last = L.findLastIndex(rule), first = L.findLastIndex((l, i) => i < last && rule(l));
    if (last < 0 || first < 0) return '';
    // suggestion de Claude Code, en gris : pas un texte tapé
    const b = terms.get(id).term.buffer.active, line = b.getLine(lastRow(b) + 1 - L.length + first + 1), at = Math.max(0, (line?.translateToString(true) || '').search(/[^\s❯>]/));
    if (line?.getCell(at)?.isDim()) return '';
    const text = L.slice(first + 1, last).join('\n').replace(/^\s*[❯>]\s?/, '');
    return /^(?:Try "|Press up to edit)/.test(text) ? '' : tidyCopy(text, terms.get(id).term.cols).trim();
  }
  const paths = c => c.files.map(f => (/\s/.test(f.path) ? '"' + f.path + '"' : f.path));
  function drawFiles(c) {
    const n = c.up.going, going = n ? [el('span', 'cFile cGoing', `⏳ ${t('Envoi de')} ${n} ${t(n > 1 ? 'fichiers' : 'fichier')}…`)] : [];
    c.tray.hidden = !c.files.length && !n;
    c.tray.replaceChildren(...c.files.map(f => {
      const box = el('span', 'cJoined'), off = button('×', 'cOff', () => { c.files.splice(c.files.indexOf(f), 1); drawFiles(c); });
      off.title = t('Retirer'); off.setAttribute('aria-label', `${t('Retirer')} ${f.name}`);
      box.append(f.url ? thumb(f.url, f.name) : el('span', 'cFile', '📄 ' + f.name), off); return box;
    }), ...going);
  }
  const joined = (c, p, url) => ({ path: p, name: p.split(/[\\/]/).pop().replace(/^\d{14}-[0-9a-f]{6}-/, ''), url: url || (isPicture(p) ? picture(fileUrl(c.id, p)) : '') });
  // téléphone : le terminal a sa propre zone de saisie (public/mobile.js)
  const phoneBox = () => (document.body.classList.contains('mobile') ? $('#mobileInput textarea') : null);
  // terminal → chat : le texte commencé là-bas arrive ici
  async function takeDraft(c, asked) {
    const box = asked && phoneBox();
    if (box?.value) { c.ta.value = [c.ta.value.trimEnd(), box.value].filter(Boolean).join('\n'); box.value = ''; box.dispatchEvent(new Event('input')); drafts.set(c.id, c.ta.value); grow(c.ta); }
    const s = sessions.get(c.id); if (!s?.alive || s.status === 'attention') return;
    try {
      const r = await api('POST', `/api/sessions/${c.id}/chat/draft`, { seen: promptText(c.id), auto: !asked });
      if (r.left) toast(t('Un texte avec une image collée est commencé dans le terminal : il y reste.'));
      if (r.text) c.ta.value = [c.ta.value.trimEnd(), r.text].filter(Boolean).join('\n');
      for (const p of r.files || []) c.files.push(joined(c, p));
      drafts.set(c.id, c.ta.value); drawFiles(c); grow(c.ta);
      return r;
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
    // le temps de la mesure, le champ rétréci agrandit la discussion, que le navigateur fait alors remonter : remise à sa place
    const list = ta.closest('.chatView')?.querySelector('.cList'), was = list?.scrollTop;
    ta.style.height = 'auto';
    const want = ta.scrollHeight + ta.offsetHeight - ta.clientHeight;
    ta.style.height = Math.min(want, 180) + 'px'; ta.style.overflowY = want > 180 ? 'auto' : 'hidden';
    if (list && list.scrollTop !== was) list.scrollTop = was;
  }
  async function submit(c) {
    if (c.sending) return;
    c.sending = true; c.go.disabled = true;
    try {
      const { lost } = c.up; await c.up.joining; // photo encore en envoi : le message part avec elle
      if (c.up.lost !== lost) { toast(t('Le fichier joint n’est pas parti : ton message est resté ici. Joins-le de nouveau, ou envoie sans lui.'), true); return; }
      const own = c.ta.value.trim(), files = [...c.files], full = [own, ...paths(c)].filter(Boolean).join(' '); if (!full) return;
      const mid = unsure.get(c.id, full) || newId(); unsure.set(c.id, full, mid);
      await api('POST', `/api/sessions/${c.id}/chat`, { text: full, id: mid });
      unsure.clear(c.id);
      sentNow(c, own, full, files);
    } catch (e) { await refused(c, e); } finally { c.sending = false; c.go.disabled = false; }
  }
  // refusé : le texte reste. Un autre, commencé dans le terminal, est montré ici avec lui : à relire puis envoyer
  async function refused(c, e) {
    if (e.raw) unsure.clear(c.id); // le serveur a répondu : pas un doute
    const r = (e.raw || e.message).startsWith('un texte est déjà commencé') ? await takeDraft(c, true) : null;
    if (!r) toast(t(e.message), true);
    else if (!r.left) toast(t(r.text || r.files?.length ? 'Le texte commencé dans le terminal est repris ici : relis, puis envoie.' : 'La ligne du terminal est vidée : envoie de nouveau.'), true);
  }
  // ce qui est parti quitte le champ ; ce qui a été tapé ou joint pendant l'envoi reste
  function sentNow(c, own, full, files) {
    const now = c.ta.value.trimStart();
    c.ta.value = now.startsWith(own) ? now.slice(own.length).trimStart() : now;
    if (c.ta.value) drafts.set(c.id, c.ta.value); else drafts.delete(c.id);
    grow(c.ta); c.sent.push({ k: 'me', text: own, full, files, at: Date.now() });
    c.files = c.files.filter(f => !files.includes(f)); trays.set(c.id, c.files); drawFiles(c); draw(c); toEnd(c);
  }
  async function upload(c, files) {
    const here = () => chats.get(c.id) || c; // refermé puis rouvert pendant l'envoi : le nouvel écran
    c.up.going += files.length; drawFiles(here());
    for (const f of files) {
      try { // l'un après l'autre : dans l'ordre choisi
        const p = await uploadFile(f);
        here().files.push(joined(c, p, isImage(f) ? URL.createObjectURL(f) : ''));
      } catch (e) { c.up.lost++; toast(t(e.message), true); }
      c.up.going--; drawFiles(here());
    }
    if (c.id === active && !covered()) here().ta.focus(); // pas si tu écris dans une autre session entre-temps
  }
  function join(c, files) {
    c.up.joining = Promise.resolve(c.up.joining).then(() => upload(c, files)).catch(() => { });
    return c.up.joining;
  }
  F.chatFiles = (id, files) => {
    const c = chats.get(id);
    if (c) void join(c, files);
    return !!c;
  }; // trombone de la barre, menu « Joindre », dépôt sur la session (public/app.js)
  function build(id, host, asked) {
    const box = el('section', 'chatView'), topic = el('details', 'cTopic'), left = el('div', 'cQuota'), list = el('div', 'cList'), foot = el('div', 'cState'), call = el('div', 'cCall'), tray = el('div', 'cTray'), form = el('form', 'cForm'), ta = el('textarea'), go = el('button', 'primary', t('Envoyer'));
    box.setAttribute('aria-label', t('Chat')); list.tabIndex = 0; list.setAttribute('role', 'log'); list.setAttribute('aria-label', t('Messages'));
    ta.rows = 1; ta.placeholder = t('Écrire à Claude…'); ta.setAttribute('aria-label', t('Écrire à Claude…')); ta.value = drafts.get(id) || ''; go.type = 'submit';
    const stop = button('■', 'cStop', () => sendKey(id, '\x1b')); stop.hidden = true; stop.title = t('Arrêter Claude'); stop.setAttribute('aria-label', stop.title);
    const plus = button('+', 'cPlus', () => F.chatPlus?.(id, left)); plus.setAttribute('aria-label', t('Ajouter')); // téléphone (public/phone.js) ; caché sur ordinateur
    form.append(plus, stop, ta, go); topic.hidden = true; call.hidden = true; call.setAttribute('role', 'status'); box.append(topic, list, foot, call, tray, form, left); host.append(box);
    const up = ups.get(id) || { going: 0, lost: 0, joining: null }; ups.set(id, up);
    const c = { id, up, box, topic, left, list, foot, call, rang: new Map(), unfolded: new Set(), tray, ta, go, stop, files: trays.get(id) || [], conv: '', from: 0, to: 0, more: false, items: [], sent: [], busy: false, state: '', seen: new Set(), opened: new Map(), pin: true, top: 0, touched: 0, tails: new Map() };
    followScroll(c);
    form.onsubmit = e => { e.preventDefault(); void submit(c); };
    ta.addEventListener('input', () => { drafts.set(id, ta.value); unsure.clear(id); grow(ta); });
    // téléphone : Entrée va à la ligne, le bouton envoie ; Ctrl+Alt+T revient au terminal (raccourcis de l'app coupés dans un champ)
    ta.addEventListener('keydown', e => { if (e.ctrlKey && e.altKey && e.code === 'KeyT') { e.preventDefault(); e.stopPropagation(); toggle(id, false); } else if (e.key === 'Enter' && (e.altKey || e.metaKey) && !e.isComposing) { e.preventDefault(); ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !document.body.classList.contains('phone')) { e.preventDefault(); void submit(c); } });
    ta.addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); e.stopPropagation(); void join(c, f); } });
    box.addEventListener('dragover', e => { if (hasFiles(e.dataTransfer)) e.preventDefault(); });
    box.addEventListener('drop', e => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); e.stopPropagation(); void join(c, [...e.dataTransfer.files]); } });
    trays.set(id, c.files); drawFiles(c); chats.set(id, c); void takeDraft(c, asked); drawQuota(c); void loadQuota(); void loadMemory(c);
    let wide = 0; // largeur du champ : fenêtre élargie, téléphone tourné ; la hauteur, elle, est réglée par grow
    new ResizeObserver(() => { if (ta.clientWidth !== wide) { wide = ta.clientWidth; requestAnimationFrame(() => grow(ta)); } }).observe(ta);
    return c;
  }

  // ---------------------------------------------------------------- questions et autorisations de Claude
  const pause = ms => new Promise(r => { setTimeout(r, ms); });
  async function press(id, d) { send({ t: 'input', id, d }); await pause(260); }
  const cursorOn = (id, what) => screenLines(id, 40).some(l => /^\s*❯/.test(l) && what.test(l));
  // réponses données au clavier dans la question du terminal : chiffre = choix, « autre » = dernier choix puis texte
  async function typeAnswers(c, picks) {
    const { questions } = c.ask;
    for (const [i, q] of questions.entries()) {
      const p = picks[i], other = p.other.trim();
      for (const n of p.set) await press(c.id, String(n + 1));
      if (other) { await press(c.id, String(q.options.length + 1)); await press(c.id, other.replace(/[\x00-\x1f\x7f]+/g, ' ')); await press(c.id, '\r'); } // eslint-disable-line no-control-regex -- jamais une touche cachée dans le texte
      // plusieurs choix : « Next » ou « Submit », sous la liste
      for (let k = 0; q.multi && k < q.options.length + 4; k++) {
        if (cursorOn(c.id, /❯\s*(?:Submit|Next)\b/)) { await press(c.id, '\r'); break; }
        await press(c.id, '\x1b[B');
      }
    }
    if (questions.length > 1 && cursorOn(c.id, /1\.\s*Submit answers/)) await press(c.id, '1');
  }
  async function answer(c, box, picks) {
    if (!screenLines(c.id, 60).some(l => /esc to cancel/i.test(l))) { toast(t('La question n’est plus à l’écran du terminal.'), true); return; }
    if (ws?.readyState !== 1) { toast(t('Pas encore reconnecté : réessaie dans un instant'), true); return; }
    box.classList.add('done'); box.querySelectorAll('button, input').forEach(x => { x.disabled = true; });
    await typeAnswers(c, picks);
    await pause(1500); void refresh(c.id);
    if (c.ask && screenLines(c.id, 60).some(l => /esc to cancel/i.test(l))) { c.state = ''; toast(t('Claude attend encore : vérifie dans le terminal.'), true); state(c, sessions.get(c.id)); }
  }
  function askForm(c) {
    const box = el('section', 'cAsk'), qs = c.ask.questions, picks = qs.map(() => ({ set: [], other: '' })), direct = qs.length === 1 && !qs[0].multi;
    const go = button(t('Répondre'), 'primary', () => { void answer(c, box, picks); }), ready = () => { go.disabled = !picks.every(p => p.set.length || p.other.trim()); };
    for (const [i, q] of qs.entries()) {
      const p = picks[i], set = el('fieldset'), row = el('div', 'cOpts'); set.append(el('legend', '', q.question)); if (q.multi) set.append(el('small', '', t('Plusieurs choix possibles')));
      const marks = () => { row.querySelectorAll('button').forEach((b, n) => b.setAttribute('aria-pressed', String(p.set.includes(n)))); ready(); };
      const other = el('input'); other.type = 'text'; other.placeholder = t('Autre réponse…'); other.setAttribute('aria-label', other.placeholder);
      for (const [n, o] of q.options.entries()) {
        const b = button('', 'cOpt', () => {
          if (q.multi) p.set = p.set.includes(n) ? p.set.filter(x => x !== n) : [...p.set, n].sort((x, y) => x - y); else { p.set = [n]; p.other = other.value = ''; }
          marks(); if (direct) void answer(c, box, picks);
        });
        b.append(el('b', '', o.label), el('small', '', o.text)); row.append(b);
      }
      other.oninput = () => {
        p.other = other.value;
        if (!q.multi && other.value.trim()) p.set = [];
        marks();
      };
      other.onkeydown = e => { if (e.key === 'Enter' && !go.disabled) { e.preventDefault(); void answer(c, box, picks); } };
      set.append(row, other); box.append(set); marks();
    }
    ready(); box.append(go);
    return box;
  }
  // choix numérotés affichés par Claude Code (« ❯ 1. Yes », « 2. Yes, and don't ask again… », « 3. No… »)
  function menuOf(id) {
    let out = [];
    for (const l of screenLines(id, 30)) {
      const m = /^\s*(?:❯\s*)?([1-9])\.\s+(\S.*)$/.exec(l); if (!m) continue;
      if (m[1] === '1') out = [];
      if (Number(m[1]) === out.length + 1) out.push(m[2].trim());
    }
    return out;
  }
  function sayChoice(v) {
    if (/^yes$/i.test(v)) return t('Autoriser');
    if (/^no\b/i.test(v)) return t('Refuser');
    return /^yes\b/i.test(v) ? t('Autoriser et ne plus demander') : v;
  }
  // ce que Claude Code écrit juste au-dessus de sa question : l'outil, la commande, l'adresse… (jusqu'au trait ou à l'action d'avant)
  function shownAbove(id) {
    const L = screenLines(id, 40), q = L.findLastIndex(l => /Do you want|Would you like/i.test(l)), out = [];
    for (let i = q - 1; i >= 0 && out.length < 14; i--) {
      const l = L[i].trim();
      if (/^[─━═╌╭●⏺❯>]/.test(l)) break;
      if (l) out.unshift(l);
    }
    return out.join('\n');
  }
  // action demandée : la seule sans résultat, ou la seule que l'écran nomme ; dans le doute, aucune (jamais une phrase fausse)
  const flat = v => v.toLowerCase().replaceAll(/[^a-z0-9]/g, '');
  function waitingTools(c) {
    const done = new Set(c.items.filter(x => x.k === 'result').map(x => x.id)), last = c.items.findLastIndex(x => x.k === 'me');
    return c.items.slice(last + 1).filter(x => x.k === 'tool' && !done.has(x.id));
  }
  function askedTool(c, above) {
    const wait = waitingTools(c);
    if (wait.length < 2) return wait[0];
    const named = wait.filter(x => flat(above).includes(flat(short(x.name))));
    return named.length === 1 ? named[0] : undefined;
  }
  const WANTS = { Bash: 'Claude veut lancer une commande', PowerShell: 'Claude veut lancer une commande', Read: 'Claude veut lire un fichier', Edit: 'Claude veut modifier un fichier', MultiEdit: 'Claude veut modifier un fichier', NotebookEdit: 'Claude veut modifier un fichier',
    Write: 'Claude veut écrire un fichier', WebFetch: 'Claude veut ouvrir une page web', WebSearch: 'Claude veut chercher sur le web', Agent: 'Claude veut lancer un assistant', Task: 'Claude veut lancer un assistant' };
  const VERBS = [[/^(?:read|get|list|search|find|query|fetch|view|download)$/, 'lire'], [/^(?:send|reply|forward|post|publish|share)$/, 'envoyer ou publier'], [/^(?:create|add|insert|upload|write|copy)$/, 'créer'],
    [/^(?:update|edit|patch|modify|set|move|rename|label)$/, 'modifier'], [/^(?:delete|remove|trash|purge|drop|revoke)$/, 'supprimer']];
  function wantOf(x) {
    if (WANTS[x.name]) return t(WANTS[x.name]);
    const [mcp, server, ...rest] = x.name.split('__'), action = rest.join('__');
    if (mcp !== 'mcp' || !server || !action) return `${t('Claude veut utiliser')} ${x.name}`;
    // le verbe le plus fort l'emporte : « get_and_delete » se lit « supprimer »
    const words = action.toLowerCase().split(/[^a-z]+/), verb = VERBS.findLast(([re]) => words.some(w => re.test(w)))?.[1], where = server.replace(/^(?:claude_ai|plugin)_/, '').replaceAll('_', ' ').trim();
    return verb ? `${t('Claude veut')} ${t(verb)} ${t('dans')} ${where}` : `${t('Claude veut utiliser')} ${where}`;
  }
  // de quoi il s'agit : une phrase, le nom exact de l'action, puis le détail
  // Coffre : l'écran montre la valeur du secret, jamais recopiée ici. Action pas reconnue alors qu'un secret attend aussi : toutes celles qui
  // attendent, une par ligne (jamais une carte sans rien, l'utilisateur doit savoir ce qu'il autorise)
  function detailOf(c, q, x, above) {
    const vault = y => y.name.endsWith('__coffre'), wait = waitingTools(c);
    if (x) return vault(x) ? x.arg : q.cmd || above || x.arg;
    if (q.cmd) return q.cmd;
    if (wait.some(vault)) return wait.map(y => `${short(y.name)} · ${y.arg}`).join('\n');
    return !wait.length && /\bcoffre\s*\(/i.test(above) ? '' : above;
  }
  function about(c, q) {
    const above = shownAbove(c.id), x = q.kind === 'perm' ? askedTool(c, above) : undefined, detail = detailOf(c, q, x, above);
    const name = x ? short(x.name) : q.tool, out = [];
    if (x) out.push(el('p', 'cWant', wantOf(x)));
    if (name) out.push(el('small', '', name));
    if (detail) out.push(el('pre', q.risk ? 'cBad' : '', detail));
    if (!out.length && (q.ask || q.message)) out.push(el('p', '', q.ask || t(q.message)));
    return out;
  }
  // plus rien à autoriser : ni choix ni question à l'écran, et aucune action sans résultat dans la conversation
  const TOLD_MS = 5000; // réponse partie : le temps que le terminal efface la question, la carte ne revient pas
  const onScreen = c => menuOf(c.id).length > 1 || screenLines(c.id, 12).some(l => /Do you want|Would you like/i.test(l)); // la question y est encore
  const over = c => !onScreen(c) && !waitingTools(c).length;
  function wantsYou(c) {
    const q = F.askOf?.(c.id) || { kind: 'question', message: '', ask: '', tool: '', cmd: '' }, menu = menuOf(c.id), box = el('section', 'cAsk'), row = el('div', 'cRow');
    box.append(el('b', '', q.kind === 'perm' ? t('Claude demande ton accord') : t('Claude attend ta réponse')));
    box.append(...about(c, q));
    // déjà traitée entre-temps (autre fenêtre, terminal) : rien n'est tapé, un « 1 » irait dans le message suivant
    const shown = shownAbove(c.id);
    const say = d => {
      // texte de la demande fini de s'afficher après la carte (terminal lent) : la même. Un autre texte : une autre demande
      const now = sessions.get(c.id), text = shownAbove(c.id);
      if (now?.status === 'attention' && shown && text && !text.includes(shown)) { c.state = ''; state(c, now); toast(t('La demande vient de changer : relis-la, puis réponds'), true); return; }
      const late = q.kind === 'perm' && over(c);
      if (!late && !sendKey(c.id, d)) return; // liaison coupée : dit, et la carte reste utilisable
      box.classList.add('done'); row.querySelectorAll('button').forEach(b => { b.disabled = true; });
      if (late) return;
      c.told = sessions.get(c.id)?.statusSince; c.toldAt = Date.now();
      setTimeout(() => { // toujours à l'écran : la réponse n'est pas arrivée (liaison morte), la carte sert de nouveau
        const s = sessions.get(c.id);
        if (s?.status !== 'attention' || s.statusSince !== c.told || !onScreen(c)) return;
        c.told = 0; c.state = ''; state(c, s);
      }, TOLD_MS);
    };
    let list = q.kind === 'perm' && !over(c) ? [[t('Autoriser'), '1', ''], [t('Refuser'), '\x1b', '']] : [];
    if (menu.length > 1) list = menu.map((v, n) => [sayChoice(v), String(n + 1), v]);
    for (const [label, d, full] of list) { const b = button(label, d === '1' ? 'primary' : '', () => say(d)); b.title = full; row.append(b); }
    row.append(seeTerminal(c)); box.append(row);
    return box;
  }

  // menu de Claude Code ouvert dans le terminal (/model, /config, connexion…) : aucun signal, lu à l'écran, à la place de l'invite
  function menuUp(id) {
    const L = screenLines(id, 40).filter(l => l.trim()).slice(-8);
    return L.some(l => /\b(?:esc to (?:cancel|exit|close|go back)|enter to (?:confirm|select|continue))\b/i.test(l)) && !L.some(l => /shift\+tab to cycle|\? for shortcuts/i.test(l));
  }
  const seeTerminal = (c, cls = 'ghost') => button(t('Voir dans le terminal'), cls, () => toggle(c.id, false));
  function menuCard(c) {
    const box = el('section', 'cAsk'), row = el('div', 'cRow');
    row.append(seeTerminal(c, 'primary'), button(t('Fermer ce menu'), '', () => { if (sendKey(c.id, '\x1b')) setTimeout(() => show(c.id), 700); }));
    box.append(el('b', '', t('Claude a ouvert un menu dans le terminal')), row);
    return box;
  }
  function stopped(c, s) {
    const box = el('section', 'cAsk'), row = el('div', 'cRow'), why = s.message && !/^code 0$/.test(s.message) ? ` (${t(s.message)})` : '';
    row.append(button(t(s.claudeSessionId ? 'Reprendre' : 'Relancer'), 'primary', () => { Promise.resolve(resume(c.id)).catch(e => toast(t(e.message), true)); }), seeTerminal(c));
    if (s.leaving) { box.append(el('b', '', t('Elle part sur ton Kalyxo en ligne…')), el('p', '', t('La discussion continue là-bas dans un instant.'))); return box; }
    if (s.home) {
      row.firstChild.textContent = t(s.home.want ? 'Annuler la demande' : 'Reprendre ici');
      box.append(el('b', '', homeText(s.home)), el('p', '', t('La discussion suit ici. « Reprendre ici » : elle s’endort sur l’ordinateur et continue ici.')), row);
      return box;
    }
    const not = /^pas revenue du Kalyxo en ligne : (.*)$/.exec(s.message || '');
    if (s.onServer && not) box.append(el('b', '', t('Elle n’a pas pu revenir ici')), el('p', '', `${t(not[1])} ${t('Ton message attend : « Reprendre ici » réessaie.')}`), row);
    else if (s.onServer) box.append(el('b', '', t('Elle continue sur ton Kalyxo en ligne')), el('p', '', farWait(s).slice(3) || t('Ton message la ramène ici dès que Claude a fini.')), row);
    else if (s.liveOn) box.append(el('b', '', `${t('Session ouverte sur')} « ${s.liveOn} »`), el('p', '', t('S’il est éteint, ton message la relance ici.')), row);
    else box.append(el('b', '', t('Session arrêtée.') + why), el('p', '', t(s.gone ? 'Tes messages attendent ici : rien n’est relancé sans ton choix.' : 'Ton message la relance tout seul.')), row);
    return box;
  }

  // ---------------------------------------------------------------- état : travaille, attend une réponse, en veille
  // tourne sur un autre ordinateur : lue ici en direct, y écrire prend la main
  function farState(f) {
    const hint = el('span', '', t('Écris ici pour prendre la main.'));
    if (f.status === 'working') return [dots(), el('span', 'cWork', `${t('Claude travaille sur')} « ${t(f.on)} »`), hint];
    if (f.status === 'attention') return [el('b', '', `${t('Claude attend une réponse sur')} « ${t(f.on)} »`)];
    return [el('span', '', `${t('En lecture, en direct de')} « ${t(f.on)} ».`), hint];
  }
  function state(c, s) {
    drawQuota(c);
    const menu = !!s.alive && s.status === 'idle' && menuUp(c.id), slow = s.status === 'starting' && Date.now() - (s.statusSince || 0) > 12e3; // connexion à Claude demandée dans le terminal…
    const what = s.status === 'attention' ? askedTool(c, shownAbove(c.id))?.id || '' : ''; // l'action demandée arrive parfois après la question
    const past = s.status === 'attention' && !c.ask && c.told === s.statusSince && (!onScreen(c) || Date.now() - c.toldAt < TOLD_MS); // ta réponse est partie : l'action tourne, ou Claude a repris. Aucun signal ne le dit, la question n'est plus là
    // choix lus dans le terminal : ils y paraissent parfois après l'annonce de la demande, la carte est alors refaite avec ses boutons
    const choices = s.status === 'attention' && !c.ask ? `${onScreen(c)} ${over(c)} ${menuOf(c.id).join('|')} ${shownAbove(c.id)}` : '';
    const far = s.far, key = `${far ? far.status + far.on + far.message : ''} ${what} ${choices} ${menu} ${slow} ${past} ${c.ask?.at || ''} ${s.status} ${s.statusSince} ${s.message} ${!!s.alive} ${!!s.leaving} ${!!s.sleeping} ${s.liveOn || ''} ${s.home ? homeText(s.home) : ''}`;
    if (c.state === key) return;
    c.state = key;
    const end = atEnd(c), kids = [];
    const info = s.status === 'attention' && s.note && s.note === s.message;
    if (far) kids.push(...farState(far), ...(farWait(s) ? [el('small', 'cWait', farWait(s).slice(3))] : []));
    else if (c.ask) kids.push(askForm(c));
    else if (info) kids.push(el('span', 'cInfo', 'ℹ ' + t(s.message)));
    else if (s.status === 'attention' && !past) kids.push(wantsYou(c));
    else if (past || s.status === 'working') kids.push(dots(), el('span', 'cWork', t('Claude travaille…')));
    else if (s.sleeping && !s.liveOn) kids.push(el('span', '', t('En veille : ton message la réveille.')));
    else if (!s.alive) kids.push(stopped(c, s));
    else if (s.status === 'starting') kids.push(dots(), el('span', '', t(s.message || 'Claude démarre…')), ...(slow ? [seeTerminal(c)] : []));
    else if (menu) kids.push(menuCard(c));
    c.stop.hidden = s.status !== 'working';
    if (c.items.length) redraw(c, false); // terminal en direct, et « Envoyer maintenant » : seulement pendant que Claude travaille
    c.foot.hidden = !kids.length; c.foot.replaceChildren(...kids); tick(c);
    if (end) toEnd(c);
  }
  // verrouillée : rien de la conversation ne reste à l'écran ni en mémoire ; ton texte commencé t'attend, caché
  function forget(id) {
    const c = chats.get(id);
    if (sessions.get(id)?.locked) { drafts.set(id, c ? c.ta.value : drafts.get(id)); unsure.clear(id); }
    if (c) { clearTimeout(c.ringing); c.items = []; c.box.remove(); chats.delete(id); }
    let shown = false;
    for (const [url, p] of pictures) if (url.startsWith(`/api/sessions/${id}/`)) { shown = true; pictures.delete(url); p.then(u => URL.revokeObjectURL(u), () => { }); }
    if (shown && $('#dlgImage').open) { $('#dlgImage').close(); $('#dlgImage img').removeAttribute('src'); }
    bar();
  }
  // terminal remplacé (session relancée) : la vue est remise dans le nouveau
  function show(id, asked = false) {
    if (SETTINGS.startView && own(id) === usual(id)) choose(id, usual(id)); // choix d'avant ce réglage
    const s = sessions.get(id), host = terms.get(id)?.el, on = usable(s) && isOn(id);
    let c = chats.get(id);
    if (c && (!host?.contains(c.box) || !on)) { c.box.remove(); chats.delete(id); c = null; }
    if (!on || !host) return;
    c ||= build(id, host, asked);
    if (c.list.clientHeight) stay(c);
    state(c, s); void refresh(id);
  }
  function bar() {
    // verrouillée : le mode choisi reste affiché (bouton inactif), et se retrouve après le mot de passe
    const s = sessions.get(active), fits = !!s && takes(s), on = fits && isOn(active);
    btn.hidden = !fits; btn.disabled = fits && !usable(s); btn.setAttribute('aria-pressed', String(on)); btn.querySelector('.lbl').textContent = on ? t('Terminal') : t('Chat');
    btn.title = on ? t('Revenir au terminal') : `${t('Chat')} : ${t('Lire et écrire comme dans une messagerie')} (Ctrl+Alt+T)`; btn.setAttribute('aria-label', on ? t('Revenir au terminal') : t('Chat'));
    document.body.classList.toggle('chatOn', on);
  }
  function toggle(id, on = !isOn(id)) {
    const c = chats.get(id); if (!on && c) void giveDraft(c);
    choose(id, on);
    show(id, true); bar(); F.renderTypeBar?.(sessions.get(id));
    if (!on) terms.get(id)?.term.focus(); else if (!document.body.classList.contains('phone')) chats.get(id)?.ta.focus();
  }
  // session choisie, fenêtre fermée : on écrit dans le chat s'il est à l'écran ; faux : dans le terminal
  F.chatFocus = id => {
    const c = isOn(id) && chats.get(id);
    if (c && !document.body.classList.contains('phone')) c.ta.focus();
    return !!c;
  };
  // prompt de la bibliothèque, skill : ajouté au message en cours, à relire avant l'envoi ; faux : terminal
  F.chatInsert = (id, text) => {
    const c = isOn(id) && chats.get(id); if (!c) return false;
    const at = c.ta.selectionStart ?? c.ta.value.length, gap = at && !/\s$/.test(c.ta.value.slice(0, at)) ? ' ' : '';
    c.ta.setRangeText(gap + text, at, c.ta.selectionEnd ?? at, 'end'); c.ta.dispatchEvent(new Event('input')); c.ta.focus();
    return true;
  };
  F.chatOn = id => usable(sessions.get(id)) && isOn(id);
  F.chatBehind = id => usable(sessions.get(id)) && chosen(id); // ce qu'on retrouve en quittant l'affichage d'une extension
  // affichage d'une extension ouvert ou quitté (public/extensions.js) : fermé, le choix fait pour cette session est oublié, le réglage reprend
  F.closeChat = id => {
    const c = chats.get(id);
    LS.set(`csm.chat.${id}`, null);
    if (c && !chosen(id)) void giveDraft(c); // chat retrouvé ensuite : son texte l'attend
    show(id); bar();
  };
  F.showChat = id => { show(id); bar(); };
  F.toggleChat = () => { if (usable(sessions.get(active))) toggle(active); };
  btn.onclick = F.toggleChat;
  // écran partagé : les autres sessions visibles aussi
  const others = () => { for (const id of visibleIds()) if (id !== active && !chats.has(id) && isOn(id)) show(id); };
  window.addEventListener('csm:active', () => {
    bar();
    if (active) show(active);
    others();
  });
  window.addEventListener('csm:locked', e => forget(e.detail));
  window.addEventListener('csm:unlocked', () => { bar(); for (const id of visibleIds()) show(id); });
  window.addEventListener('csm:settings', () => { bar(); for (const id of visibleIds()) show(id); }); // réglage changé : sessions sans choix à elles
  window.addEventListener('csm:session', e => {
    const id = e.detail?.s?.id;
    if (id === active) bar();
    if (chats.has(id) || (isOn(id) && visibleIds().includes(id))) show(id);
  });
  const visible = c => !document.hidden && c.box.offsetParent !== null;
  setInterval(() => { for (const c of chats.values()) if (visible(c)) void loadMemory(c); }, 45e3);
  setInterval(() => { for (const c of chats.values()) if (visible(c)) tick(c); }, 500);
  setInterval(() => {
    for (const c of chats.values()) {
      const s = visible(c) && sessions.get(c.id);
      if (s?.status === 'working' || s?.far?.status === 'working') void refresh(c.id); else if (s) state(c, s); // menu ouvert, démarrage qui dure
    }
  }, 1500);
  setInterval(() => { for (const c of chats.values()) { if (!sessions.has(c.id)) { chats.delete(c.id); drafts.delete(c.id); } else if (!terms.has(c.id)) chats.delete(c.id); /* terminal rangé : refait à l'ouverture */ else if (visible(c)) show(c.id); } }, 6000);
})();
