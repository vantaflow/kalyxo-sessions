'use strict';
// Menu d'une session : « Continuer sur le serveur… », « Reprendre ici », « Voir sur le serveur » (lib/serverlink.js).
(() => {
  if ('serveur' in document.documentElement.dataset) return; // déjà sur le serveur
  const F = window.csmFeatures = window.csmFeatures || {};
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const fail = e => toast(t(e.message), true);
  let link = { app: '', login: '' };
  // pas de réponse au démarrage (réseau pas encore là) : redemandé vite, puis de moins en moins souvent ; sinon l'option manquait au menu dix minutes
  let soon = 0, tries = 0;
  const ask = () => api('GET', '/api/serverlink').then(l => { link = l; }).catch(() => { }).then(() => {
    clearTimeout(soon); soon = 0;
    if (!link.app && tries < 7) { soon = setTimeout(ask, 3000 * 2 ** tries); tries++; }
  });
  const refresh = () => { tries = 0; return ask(); };
  window.addEventListener('csm:ready', refresh);
  window.addEventListener('csm:online', refresh);
  setInterval(refresh, 10 * 60e3);

  const pickDir = async () => (window.csmNative ? window.csmNative.pickFolder('') : (await api('POST', '/api/pick-folder', { initial: '' }).catch(() => ({}))).path);
  // poids lisible ; gros : signalé, c'est lui qui fait durer l'envoi
  const weight = n => {
    if (!n) return '';
    const big = n >= 1024 ** 3, v = (n / (big ? 1024 ** 3 : 1048576)).toLocaleString(LANG === 'en' ? 'en-GB' : 'fr-FR', { maximumFractionDigits: big ? 1 : 0 });
    return `${n < 1048576 ? '< 1' : v} ${t(big ? 'Go' : 'Mo')}`;
  };
  const noteOf = r => {
    const w = r.size ? `${weight(r.size)} · ` : '';
    if (r.company) return `· ${w}${t('dépôt d’entreprise')}`;
    return r.plain ? `· ${w}${t('dossier')} · ${r.dir}` : `· ${w}${r.dir}`;
  };
  // un avertissement en une ligne : projet, raison, fichiers (les premiers, puis le nombre total)
  function warningText(w) {
    const more = w.count > w.files.length ? `… ${w.count}` : '', passages = w.lines ? `, ${w.lines} ${t('passages')}` : '';
    return (w.repo ? w.repo + ' : ' : '') + t(w.what) + (w.files.length ? ` (${w.files.join(', ')}${more}${passages})` : '');
  }
  // réponse avec ses détails (fichiers en cause, confirmation possible)
  async function post(url, body) {
    const r = await reach(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSM-Token': TOKEN, 'X-CSM-Unlock': window.csmUnlockHeader?.() || '', 'X-CSM-Master': window.csmMaster?.ticket || '' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), j);
    return j;
  }
  window.csmFeatures.sendToServer = id => open(id); // demande venue du Kalyxo en ligne (public/courrier.js)
  async function open(id) {
    let plan; try { plan = await api('GET', `/api/serverlink/${id}/plan`); } catch (e) { fail(e); return; }
    const boxes = [], rows = el('div', { className: 'slRepos' });
    const addRepo = (r, checked) => {
      const box = el('input', { type: 'checkbox', checked });
      boxes.push({ r, box }); rows.append(el('label', { className: 'check', title: r.dir }, box, el('span', {}, r.name, ' ', el('small', { textContent: noteOf(r) }))));
    };
    for (const r of plan.repos) addRepo(r, r.first && !r.company);
    if (!boxes.length) rows.append(el('p', { className: 'hint', textContent: t('Aucun dossier trouvé dans cette session : seule la discussion part. Ajoute ceux dont Claude a besoin.') }));
    const more = el('button', { type: 'button', textContent: t('Ajouter un dossier…') });
    more.onclick = async () => {
      const dir = await pickDir();
      const old = boxes.find(b => b.r.dir === dir);
      if (old) old.box.checked = true; else if (dir) addRepo({ dir, name: dir.split(/[\\/]/).filter(Boolean).pop(), company: false }, true);
      if (dir) again();
    };
    const radio = (value, text, checked) => { const i = el('input', { type: 'radio', name: 'slTalk', value, checked }); return { i, row: el('label', { className: 'check' }, i, el('span', { textContent: text })) }; };
    const full = radio('full', t('Conversation complète (conseillé) : le même historique des deux côtés, tenu à jour ici. Tout part, y compris ce que Claude a lu (mémoire, fichiers, résultats de commandes)'), true);
    const clean = radio('clean', t('Copie nettoyée : tes demandes et les réponses, sans les mots ci-dessous ni les secrets. L’historique n’est pas commun'), false);
    const words = el('input', { value: plan.words.join(', '), spellcheck: false, autocomplete: 'off' }), msg = el('p', { className: 'hint warn', role: 'alert' });
    const no = el('button', { type: 'button', textContent: t('Annuler') }), ok = el('button', { type: 'button', className: 'primary', textContent: t('Envoyer') });
    const dlg = el('dialog', { className: 'slDlg' }, el('h2', { textContent: `${t('Continuer sur le serveur')} : ${plan.name}` }),
      el('p', { className: 'hint', textContent: t('Elle continue même ordinateur éteint, avec le compte Claude connecté sur le serveur. Ici, elle est mise en pause, intacte.') }),
      el('fieldset', {}, el('legend', { textContent: t('Projets et dossiers à envoyer') }), rows, more),
      el('fieldset', {}, el('legend', { textContent: t('Discussion') }), full.row, clean.row),
      el('label', {}, t('Mots à garder sur l’ordinateur (séparés par des virgules)'), words), msg, el('menu', {}, no, ok));
    let accept = '';
    const again = () => { accept = ''; ok.textContent = t('Envoyer'); msg.textContent = ''; };
    dlg.addEventListener('change', again);
    no.onclick = () => dlg.close();
    ok.onclick = async () => {
      ok.disabled = no.disabled = true; msg.textContent = t('Envoi en cours…');
      try {
        const r = await post(`/api/serverlink/${id}/send`, { repos: boxes.filter(b => b.box.checked).map(b => b.r.dir), full: full.i.checked, words: words.value.split(','), accept });
        dlg.close(); toast(t('Session envoyée : elle continue sur le serveur') + (r.removed ? ` (${r.removed} ${t('passage(s) retiré(s)')})` : '') + (r.skipped.length ? ` — ${t('non envoyés :')} ${r.skipped.slice(0, 5).join(', ')}${r.skipped.length > 5 ? '…' : ''}` : '') + (r.late ? ` — ${t('elle termine ici la demande en cours')}` : ''));
      } catch (e) {
        const lines = (e.warnings || []).map(warningText);
        msg.replaceChildren(t(e.message), ...lines.flatMap(l => [el('br'), '• ' + l]), ...(e.confirm ? [el('br'), t('Tu choisis : envoyer quand même, ou décocher ce dossier.')] : []));
        if (e.confirm) { accept = e.confirm; ok.textContent = t('Envoyer quand même'); }
      } finally { ok.disabled = no.disabled = false; }
    };
    const onStep = e => { if (e.detail.id === id && ok.disabled) msg.textContent = progress(e.detail); };
    window.addEventListener('csm:sending', onStep);
    dlg.addEventListener('close', () => { window.removeEventListener('csm:sending', onStep); dlg.remove(); });
    document.body.append(dlg); dlg.showModal();
  }
  // avancée de l'envoi : quantité, vitesse et temps restant, mesurés sur les dix dernières secondes
  let marks = [];
  function progress({ step, done, size }) {
    if (step === 'pack') { marks = []; return t('Préparation de la copie…'); }
    if (step === 'open') return t('Tout est arrivé. Ouverture sur le serveur…');
    const now = Date.now(), mo = v => (v / 1048576).toLocaleString(LANG === 'en' ? 'en-GB' : 'fr-FR', { maximumFractionDigits: v < 10485760 ? 1 : 0 });
    marks.push({ at: now, done }); marks = marks.filter(m => now - m.at < 10000 || m === marks.at(-1));
    const text = `${t('Envoi :')} ${mo(done)} ${t('Mo sur')} ${mo(size)}`, first = marks[0], speed = now > first.at ? (done - first.done) / ((now - first.at) / 1000) : 0;
    if (now - first.at < 1500 || !speed) return text;
    const left = (size - done) / speed, rest = left < 60 ? t('moins d’une minute') : `${t('encore')} ${Math.ceil(left / 60)} min`;
    return `${text} · ${mo(speed)} ${t('Mo/s')} · ${rest}`;
  }
  const broughtBack = r => toast([r.branches.length ? `${t('Session revenue. Code du serveur dans une branche à part :')} ${r.branches.map(b => b.branch).join(', ')}` : t('Session revenue.'), ...(r.files || []).filter(f => f.added.length).map(f => `${f.added.length} ${t('fichier(s) dans')} ${f.dir}.`), t('Appuie sur Entrée pour donner la suite à Claude.'), ...r.failed.map(f => `${t('non intégré :')} ${f.name}`), r.rest.length ? `${t('resté sur le serveur :')} ${r.rest.join(', ')}` : ''].filter(Boolean).join(' '));
  async function bring(id) {
    toast(t('Retour en cours…'));
    try { const r = await post(`/api/serverlink/${id}/bring`, {}); broughtBack(r); } catch (e) { fail(e); }
  }
  // Historique : les conversations du serveur, dans la même liste que celles d'ici ; un appui ouvre la conversation en lecture seule
  const box = document.querySelector('#histServer');
  let talks = [], opened = 0;
  // texte du serveur (lib/servertext.js clean) découpé aux titres qu'il pose lui-même, jamais à ceux écrits par Claude
  const TITLES = ['## Demande', '## Réponse', '## Résumé du début'];
  function talkParts(text) {
    const parts = [];
    for (const line of String(text || '').split('\n')) {
      const k = TITLES.indexOf(line);
      if (k >= 0 || !parts.length) parts.push({ me: k === 0, sum: k === 2, lines: [] }); // sans titre : début coupé, conversation trop longue
      if (k < 0) parts.at(-1).lines.push(line);
    }
    return parts.map(p => ({ ...p, text: p.lines.join('\n').trim() })).filter(p => p.text);
  }
  function talkBubble(p) {
    const body = el('div', { className: 'cBody' }), box = el('article', { className: `cMsg ${p.me ? 'me' : 'claude'}` });
    if (p.sum) box.append(el('small', { className: 'cWho', textContent: t('Résumé du début') }));
    if (p.me) body.textContent = p.text; else body.append(window.renderMarkdown(p.text, { tables: true }));
    box.append(body); return box;
  }
  // comme le mode chat : les derniers messages d'abord, les plus anciens à la demande
  const TALK_PAGE = 60;
  function talkView(raw) {
    const list = el('div', { className: 'cList talkText', tabIndex: 0 }), parts = talkParts(raw);
    if (!parts.length) { list.append(el('p', { className: 'hint', textContent: t('Conversation vide.') })); return list; }
    let from = Math.max(0, parts.length - TALK_PAGE);
    const more = el('button', { type: 'button', className: 'cMore', textContent: t('Messages plus anciens') });
    more.hidden = !from; list.append(more, ...parts.slice(from).map(talkBubble));
    more.onclick = () => {
      const was = list.scrollHeight - list.scrollTop, start = Math.max(0, from - TALK_PAGE);
      more.after(...parts.slice(start, from).map(talkBubble)); from = start; more.hidden = !from; list.scrollTop = list.scrollHeight - was;
    };
    return list;
  }
  async function readTalk(h) {
    let r; try { r = await api('GET', `/api/serverlink/talks/${h.id}`); } catch (e) { fail(e); return; }
    const text = talkView(r.text), close = el('button', { type: 'button', textContent: t('Fermer') });
    const take = el('button', { type: 'button', className: 'primary', textContent: t('Reprendre ici…'), title: t('Choisis le dossier d’ici où elle continue. Rien n’y est remplacé, et le dossier du serveur ne change pas.') }), msg = el('p', { className: 'hint warn', role: 'alert' });
    const dlg = el('dialog', { className: 'talkDlg' }, el('h2', { textContent: r.title || h.title }), el('p', { className: 'hint', textContent: h.copy ? t('Copie gardée sur cet ordinateur, en lecture seule.') : t('Conversation du serveur, en lecture seule.') }), text, msg, el('menu', {}, close, take));
    close.onclick = () => dlg.close();
    take.onclick = async () => {
      take.disabled = true; msg.textContent = '';
      try {
        const dir = await pickDir();
        if (!dir) return;
        msg.textContent = t('Retour en cours…');
        const take = copy => post(`/api/serverlink/talks/${h.id}/take`, { dir, ...(copy ? { copy } : {}) });
        const r = await take(false).catch(e => { // le serveur ne l'a plus, ou ne répond pas : la copie d'ici, si l'utilisateur la veut
          if (!e.copy || !confirm(`${t(e.message)}\n\n${t('Reprendre la copie gardée sur cet ordinateur ? Si cette conversation continue aussi en ligne, elle aura deux suites différentes.')}`)) throw e;
          return take(true);
        });
        dlg.close(); document.querySelector('#dlgHistory').close(); broughtBack(r); select(r.id); F.onlineList?.();
      } catch (e) { msg.textContent = t(e.message); } finally { take.disabled = false; }
    };
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal(); text.scrollTop = text.scrollHeight;
  }
  const say = text => { box.hidden = !text; box.textContent = text; };
  F.onlineTalks = () => talks;
  F.serverHistory = async () => {
    const turn = ++opened;
    talks = []; say('');
    try {
      const r = await api('GET', '/api/serverlink/talks');
      if (turn !== opened) return;
      talks = r.talks.map(h => ({ ...h, online: true })); if (talks.length) renderHistory();
      if (r.full) say(t('Cet ordinateur n’a plus assez de place pour garder toutes tes conversations en ligne. Elles restent sur le serveur.'));
      if (r.down) say(t('Le serveur ne répond pas : seules les copies gardées sur cet ordinateur sont affichées.'));
    } catch (e) { if (turn === opened) { talks = []; say(`${t('Le serveur ne répond pas : ses conversations ne sont pas affichées.')} (${t(e.message)})`); } }
  };
  F.serverBring = bring; F.readTalk = h => { void readTalk(h); }; F.talkView = talkView;
  // permise d'avance : « ramène-la ici », dit sur le Kalyxo en ligne, l'envoie sans question (lib/courrier.js). Se règle sur cet ordinateur seulement
  async function allowBring(id, ok, sure = false) {
    const warn = t('Quand tu le demanderas là-bas, tout son projet et toute sa conversation partiront seuls, y compris ce que Claude a lu. Un serveur piraté pourrait la demander aussi.');
    if (ok && !sure && !confirm(`« ${sessions.get(id)?.name} »\n\n${warn}`)) return;
    try { await api('POST', '/api/courrier/allow', { session: id, ok }); toast(t(ok ? 'Permis pour cette session' : 'Elle demandera de nouveau')); } catch (e) { fail(e); }
  }
  F.allowBring = allowBring;
  // une session gardée des deux côtés a changé d'état : toujours dit ici
  const MOVED = {
    kept: 'Elle reste aussi en veille sur ton Kalyxo en ligne, et la discussion y suit. Pour arrêter : menu de la session.',
    away: 'Reprise sur ton Kalyxo en ligne : elle dort ici, et la discussion suit.',
    late: 'Elle avait déjà repris en ligne : le dernier code changé ici n’y est pas.',
    split: 'Relancée en ligne pendant qu’elle avançait ici : les deux discussions ne se suivent plus. Rien n’est effacé.',
    held: 'La discussion ne part plus en ligne, à confirmer dans le menu de la session :',
  };
  F.serverMoved = m => {
    if (!MOVED[m.what]) return;
    const why = m.what === 'held' ? ' ' + t(sessions.get(m.id)?.serverCopy?.held || '') : '';
    toast(`« ${m.name} » · ${t(MOVED[m.what])}${why}`, m.what === 'split' || m.what === 'held');
  };
  // copie endormie sur le Kalyxo en ligne : la discussion y suit
  function copyItems(id, s) {
    const o = s.serverCopy; if (!o) return [];
    const send = b => api('POST', `/api/serverlink/${id}/copy`, b).catch(fail);
    return [...(o.held ? [[`⚠ ${t('Discussion plus envoyée :')} ${t(o.held)}. ${t('Envoyer quand même')}`, () => send({ allow: true })]] : []),
      [t('Ne plus garder de copie en veille sur le serveur'), () => { if (confirm(t('La session quitte la liste du Kalyxo en ligne. Tu continues ici, rien n’est effacé.'))) void send({}); }]]; // l'erreur est déjà dite par send
  }
  F.serverItems = id => {
    const s = sessions.get(id);
    if (!s || (!link.app && !s.onServer)) return [];
    if (!s.onServer) return ['-', [t('Continuer sur le serveur…'), () => open(id), { disabled: !!s.locked || s.status === 'working' || s.status === 'attention' }],
      ...copyItems(id, s), [`${s.bringOk === s.cwd ? '✓ ' : ''}${t('Mon Kalyxo en ligne peut la ramener sans demander')}`, () => allowBring(id, s.bringOk !== s.cwd), { disabled: !!s.locked }]];
    return ['-', [t('Reprendre ici (depuis le serveur)'), () => bring(id)], [t('Voir sur le serveur'), () => window.open(link.login || '', '_blank', 'noopener'), { disabled: !link.login }],
      [t('Abandonner la copie du serveur…'), () => { if (confirm(t('Abandonner le travail fait sur le serveur ? La session y est retirée de la liste, et tu continues ici sans lui. Pour le ramener, choisis plutôt « Reprendre ici ».'))) api('POST', `/api/serverlink/${id}/forget`).catch(fail); }]];
  };
})();
