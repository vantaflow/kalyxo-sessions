'use strict';
// Centre d'attention (refonte Atelier, 3.32) : toutes les demandes des sessions au même endroit —
// autorisations (Autoriser, Toujours pour ce projet, Refuser), questions (réponse directe) et tâches terminées
// à relire. Les réponses sont des frappes envoyées à la session, exactement comme au clavier dans son terminal
// (1 = oui, 2 = oui pour ce projet, Échap = non). Sessions verrouillées : ni contenu ni action.
(() => {
  const $ = s => document.querySelector(s);
  const F = window.csmFeatures;
  const RISK = /\b(git\s+push|push\s+--force|rm\s+-rf?|rmdir|del\s+\/|drop\s+(table|database)|delete\s+from|truncate|deploy|publish|npm\s+publish|wrangler\s+deploy|kubectl|terraform\s+apply|format\s+[a-z]:|shutdown|curl[^|]*\|\s*(ba)?sh)\b/i;
  const READ_ONLY = /^(?:Read|Glob|Grep|LS|WebFetch|WebSearch|NotebookRead)\b/, WRITES = /\b(?:command|Bash|PowerShell|Edit|Write|Update|MultiEdit|NotebookEdit)\b/i;

  // dernières lignes utiles du terminal d'une session (contexte de la demande)
  function context(id, n = 12) {
    const tt = terms.get(id); if (!tt) return '';
    const b = tt.term.buffer.active, out = [];
    for (let y = b.length - 1; y >= 0 && out.length < n; y--) {
      const l = b.getLine(y)?.translateToString().trimEnd();
      if (l && l.trim() && !/^[─━═╭╰│\s]+$/.test(l)) out.unshift(l);
    }
    return out.join('\n');
  }
  // Sépare une demande d'autorisation en : phrase de la demande, outil + commande concernés, reste du contexte.
  // Mise en page de Claude Code : « Bash command » (ou « Edit file »…), la commande indentée, puis « Do you want to proceed? ».
  const NL = '\n';
  const ASK = /Do you want|proceed|permission|autoris|approv/i;
  const TOOL = /^\s*(?:(?:Bash|Read|Edit|Write|Update|MultiEdit|NotebookEdit|Glob|Grep|WebFetch|WebSearch|Task)\(.*(?:[\r\n\u2028\u2029]\s*)?|[A-Z][\w ]*(?:command|file)\s*)$/;
  function splitPerm(ctx) {
    const L = ctx.split(NL);
    let q = -1; for (let i = L.length - 1; i >= 0; i--) if (ASK.test(L[i])) { q = i; break; }
    if (q < 0) return { ask: '', tool: '', cmd: '', rest: ctx };
    let h = -1; for (let i = q - 1; i >= Math.max(0, q - 8); i--) if (TOOL.test(L[i])) { h = i; break; }
    if (h < 0) return { ask: L[q].trim(), tool: '', cmd: '', rest: L.filter((_, i) => i !== q).join(NL) };
    // la description d'une commande (« Read log file ») n'est pas l'outil : l'en-tête « Bash command », plus haut, l'emporte
    for (let i = h - 1; i >= Math.max(0, q - 12); i--) if (/^\s*[A-Z][\w ]*command\s*$/.test(L[i])) { h = i; break; }
    const call = /^\s*(\w+)\((.*)\)\s*$/.exec(L[h]);
    const body = L.slice(h + 1, q).map(x => x.replace(/^ {1,4}/, '')).join(NL).trim();
    return {
      ask: L[q].trim(), tool: call ? call[1] : L[h].trim(), cmd: call ? call[2] : body,
      rest: [...L.slice(0, h), ...L.slice(q + 1)].join(NL),
    };
  }
  // lecture seule : jugé sur la demande elle-même, pas sur ce qui est affiché au-dessus (« Read(a.js) », puis « npm install »)
  function readsOnly(ctx) {
    const p = splitPerm(ctx), L = ctx.split(NL), q = L.findLastIndex(l => ASK.test(l)), h = L.findLastIndex((l, i) => i < q && TOOL.test(l));
    return READ_ONLY.test(p.tool) && h >= 0 && !L.slice(0, q).some((l, i) => WRITES.test(l) && (i > h || TOOL.test(l) || /^\s*[A-Z][\w ]*(?:command|file)\b/.test(l)));
  }
  const ago = ts => {
    const m = Math.max(0, Math.round((Date.now() - ts) / 60000)), since = m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
    if (m < 1) return t('à l’instant');
    return LANG === 'en' ? `${since} ago` : `il y a ${since}`;
  };

  const isPerm = (s, ctx) => /permission|autoris|approv|proceed|Do you want/i.test(`${s.message} ${ctx.slice(-400)}`);
  const CHOICE = { yes: '1', always: '2', no: '\x1b' };

  // open : aussi les sessions à mot de passe déverrouillées dans cette fenêtre (mode chat) ; jamais dans le centre d'attention
  const hidden = (s, open) => !!s.locked && !(open && F.isLockedHere?.(s.id) === false);
  function items(open = false) {
    const out = [];
    for (const s of sorted().filter(x => !hidden(x, open))) {
      if (s.status === 'attention' && s.note && s.note === s.message) out.push({ s, kind: 'review', ctx: context(s.id, 6) }); // bilan de fin de tour, pas une question
      else if (s.status === 'attention') {
        const ctx = context(s.id);
        const perm = isPerm(s, ctx);
        out.push({ s, kind: perm ? 'perm' : 'question', ctx, risk: perm && RISK.test(ctx), readOnly: perm && readsOnly(ctx) && !RISK.test(ctx) });
      } else if (s.status === 'idle' && s.message === 'terminé' && unread.has(s.id)) {
        out.push({ s, kind: 'review', ctx: context(s.id, 6) });
      }
    }
    // autorisations à risque d'abord, puis autorisations, questions, relectures
    const rank = x => (x.kind === 'perm' ? (x.risk ? 0 : 1) : x.kind === 'question' ? 2 : 3);
    return out.sort((a, b) => rank(a) - rank(b) || a.s.statusSince - b.s.statusSince);
  }

  const keys = sendKey; // faux : liaison coupée, dit à l'écran (public/app.js)
  // réponse uniquement si la session attend toujours (la demande a pu être réglée dans le terminal entre-temps)
  const stillAsks = id => sessions.get(id)?.status === 'attention';
  // seen : ce que la carte montrait. Une autre demande est arrivée entre-temps dans la même session : rien n'est envoyé, la carte est refaite
  const answer = (id, d, seen) => {
    if (!stillAsks(id)) { render(true); return false; }
    if (seen && (seen.since !== sessions.get(id).statusSince || seen.ctx !== context(id))) { render(true); toast(t('La demande vient de changer : relis-la, puis réponds'), true); return false; }
    return keys(id, d);
  };
  // texte libre : ni échappement (sortie du collage encadré) ni caractère de contrôle
  const clean = v => v.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  const drafts = new Map(); // réponse en cours de saisie, par session (survit aux reconstructions)
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = fn; return b; };

  function card(x) {
    const s = x.s, art = el('article', `atCard ${x.kind}${x.risk ? ' risk' : ''}`);
    art.dataset.sid = s.id;
    const head = el('div', 'atHead');
    const dot = el('span', `dot ${s.status}`);
    const kind = x.kind === 'perm' ? (x.risk ? t('autorisation · risque') : x.readOnly ? t('autorisation · lecture') : t('autorisation')) : x.kind === 'question' ? t('question') : t('à relire');
    head.append(dot, el('b', '', s.name), el('span', `atKind k-${x.kind}${x.risk ? ' risk' : ''}`, kind), el('span', 'atWhen', ago(s.statusSince)));
    art.append(head);
    if (x.kind !== 'review' && s.message && s.message !== 'attend une réponse') art.append(el('p', '', t(s.message)));
    if (x.kind === 'perm') {
      const p = splitPerm(x.ctx);
      if (p.ask) art.append(el('p', 'atAsk', p.ask));
      if (p.cmd) {
        const box = el('div', 'atCmdBox');
        if (p.tool) box.append(el('span', 'atCmdLbl', p.tool));
        box.append(el('pre', 'atCmd', p.cmd));
        art.append(box);
      }
      if (p.rest.trim()) art.append(el('pre', 'atCtx', p.rest));
    } else if (x.ctx) art.append(el('pre', 'atCtx', x.ctx));
    const acts = el('div', 'atActs'), seen = { since: s.statusSince, ctx: x.ctx };
    // un seul appui : le second irait à la demande suivante. La carte est refaite ensuite
    const done = () => { acts.querySelectorAll('button').forEach(b => { b.disabled = true; }); cards.delete(s.id); setTimeout(() => render(true), 400); };
    if (x.kind === 'perm') {
      acts.append(
        btn(t('Autoriser'), 'primary', () => { if (answer(s.id, '1', seen)) done(); }),
        btn(t('Toujours pour ce projet'), '', () => { if (answer(s.id, '2', seen)) done(); }),
        btn(t('Refuser'), 'danger', () => { if (answer(s.id, '\x1b', seen)) done(); }));
    } else {
      // question : réponse à la demande ; à relire : message suivant à la session (elle a fini son tour et attend
      // une nouvelle consigne), sans ouvrir la session
      const review = x.kind === 'review';
      const inp = el('input'); inp.placeholder = review ? t('Répondre à la session…') : t('Ta réponse…');
      inp.setAttribute('aria-label', `${t('Réponse à')} ${s.name}`);
      inp.value = drafts.get(s.id) || '';
      inp.addEventListener('input', () => drafts.set(s.id, inp.value));
      const go = () => {
        const v = clean(inp.value).trim(); if (!v) return;
        if (review) {
          const cur = sessions.get(s.id), info = cur?.status === 'attention' && cur.note && cur.note === cur.message;
          if (cur?.status !== 'idle' && !info) { render(true); return; } // la session a repris, ou attend maintenant une autorisation
          if (!keys(s.id, `\x1b[200~${v}\x1b[201~`)) return;
          unread.delete(s.id); api('POST', `/api/sessions/${s.id}/seen`).catch(() => { });
        } else if (!answer(s.id, `\x1b[200~${v}\x1b[201~`, seen)) return;
        setTimeout(() => keys(s.id, '\r'), 120); inp.value = ''; drafts.delete(s.id); done();
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      acts.append(inp, btn(t('Répondre'), 'primary', go));
    }
    if (x.kind === 'review') {
      acts.append(btn(t('Voir les modifications'), '', () => { $('#dlgAttention').close(); select(s.id); F.showPanel?.('changes'); }));
      acts.append(btn(t('Marquer comme vu'), '', () => { unread.delete(s.id); api('POST', `/api/sessions/${s.id}/seen`).catch(() => { }); render(true); }));
    }
    acts.append(btn(t('Ouvrir la session'), 'ghost', () => { $('#dlgAttention').close(); select(s.id); }));
    art.append(acts);
    return art;
  }

  // demande d'une seule session, pour le mode chat (public/chat.js) : { kind, ask, tool, cmd, risk }
  F.askOf = id => {
    const x = items(true).find(i => i.s.id === id && i.kind !== 'review');
    return x ? { kind: x.kind, risk: x.risk, message: x.s.message, ...(x.kind === 'perm' ? splitPerm(context(id, 30)) : { ask: '', tool: '', cmd: '' }) } : null;
  };
  // fenêtre ouverte : rien ne bouge sous le doigt. Une carte n'est refaite que si sa demande a changé, garde sa place, et une nouvelle demande se
  // met à la suite ; l'ordre (risques d'abord) est refait à l'ouverture
  const cards = new Map(); // session → { key, art }
  let order = [], pressing = false;
  function cardOf(x) {
    const key = JSON.stringify([x.kind, !!x.risk, !!x.readOnly, x.ctx, x.s.name, x.s.status, x.s.message, x.s.statusSince]), old = cards.get(x.s.id);
    if (old?.key === key) { old.art.querySelector('.atWhen').textContent = ago(x.s.statusSince); return old.art; }
    const art = card(x); cards.set(x.s.id, { key, art });
    return art;
  }
  function inPlace(list) {
    const at = x => { const i = order.indexOf(x.s.id); return i < 0 ? order.length : i; }, out = [...list].sort((a, b) => at(a) - at(b));
    order = out.map(x => x.s.id);
    return out;
  }
  $('#atList').addEventListener('pointerdown', () => {
    pressing = true;
    const ends = ['pointerup', 'pointercancel', 'blur'];
    const free = ev => {
      if (ev.type === 'blur' && ev.target !== window) return; // un champ qui perd le curseur au moment de l'appui : le doigt est encore posé
      for (const e of ends) removeEventListener(e, free, true);
      setTimeout(() => { pressing = false; render(); }, 60); // après le clic lui-même
    };
    for (const e of ends) addEventListener(e, free, true);
  });
  function render(force) {
    const list = items();
    // compteur dans la barre du haut
    const b = $('#btnAttention');
    if (b) { b.hidden = !list.length; $('#atCount').textContent = list.length; b.classList.toggle('hot', list.some(x => x.kind === 'perm')); }
    const dlg = $('#dlgAttention'); if (!dlg?.open) return;
    $('#atTitleCount').textContent = list.length;
    const ro = list.filter(x => x.readOnly);
    $('#atReadOnly').hidden = !ro.length;
    $('#atReadOnly').textContent = `${t('Autoriser les lectures seules')} (${ro.length})`;
    // saisie en cours dans la liste : pas de reconstruction périodique (focus et frappe gardés) ;
    // reconstruction demandée (après une réponse) : la saisie et le focus sont rétablis
    const box = $('#atList'), f = document.activeElement;
    const typing = !!f && f.tagName === 'INPUT' && box.contains(f);
    if (!force && (typing || pressing)) return;
    const sid = typing ? f.closest('[data-sid]')?.dataset.sid : null;
    const sel = typing ? [f.selectionStart, f.selectionEnd] : null;
    const next = list.length ? inPlace(list).map(cardOf) : [el('p', 'atEmpty', t('Rien à traiter. Tes sessions travaillent.'))];
    if (next.length !== box.children.length || next.some((n, i) => n !== box.children[i])) box.replaceChildren(...next);
    for (const id of cards.keys()) if (!list.some(x => x.s.id === id)) cards.delete(id);
    for (const id of drafts.keys()) if (!list.some(x => x.s.id === id && x.kind !== 'perm')) drafts.delete(id);
    if (sid && typing) { const i = box.querySelector(`[data-sid="${CSS.escape(sid)}"] input`); if (i) { i.focus(); try { i.setSelectionRange(...sel); } catch { } } }
  }
  $('#atReadOnly').onclick = () => { for (const x of items().filter(y => y.readOnly)) if (stillAsks(x.s.id)) keys(x.s.id, '1'); setTimeout(() => render(true), 400); };
  F.openAttention = () => { const d = $('#dlgAttention'); if (!d.open) { order = []; d.showModal(); } render(true); };
  $('#btnAttention').onclick = F.openAttention;
  window.addEventListener('csm:session', () => render());
  setInterval(render, 5000); // « il y a N min »
  window.addEventListener('csm:ready', render);
  F.attentionItems = items; F.readsOnly = readsOnly;
  // vue partagée : un panneau dont la session attend une autorisation affiche Oui / Toujours / Non
  F.paneAsk = id => { const s = sessions.get(id); return !!(s && !s.locked && s.status === 'attention' && isPerm(s, context(id))); };
  F.answerPerm = (id, choice) => { if (CHOICE[choice] && answer(id, CHOICE[choice])) setTimeout(() => render(true), 400); };
})();
