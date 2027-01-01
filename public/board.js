'use strict';
// Tableau des sessions en colonnes (3.113, Ctrl+Alt+J ou bouton de la barre latérale) : à la place du terminal, comme
// le party mode. Colonnes : attend ta réponse, travaille, à relire (au repos avec des modifications non committées),
// terminée (au repos, rien à committer), au repos (veille, pause, arrêtée). Carte : nom, groupe, message, branche,
// fichiers et lignes modifiés, dernier résultat des tests. Clic : ouvre la session.
(() => {
  const F = window.csmFeatures || (window.csmFeatures = {});
  const view = $('#boardView'), cols = $('#boardCols');
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  let data = [], timer = null;
  const shown = () => !view.hidden;

  const COLS = [
    ['attention', 'Attend ta réponse', '⏸'], ['working', 'Travaille', '⏳'], ['review', 'À relire', '🔍'], ['done', 'Terminée', '✓'], ['rest', 'Au repos', '☾'],
  ];
  function column(x) {
    const s = sessions.get(x.id) || x, away = awayState(s), st = away || s.status;
    if (st === 'attention') return 'attention';
    if (st === 'working' || st === 'starting') return 'working';
    if (away) return 'done';
    if (!x.alive || x.sleeping || x.paused || s.status === 'exited') return 'rest';
    return x.git?.files ? 'review' : 'done';
  }
  function ago(ts) {
    if (!ts) return '';
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return t('à l’instant');
    if (m < 60) return m + ' min';
    if (m < 1440) return Math.round(m / 60) + ' h';
    return Math.round(m / 1440) + ' ' + t('j');
  }
  function testsBadge(ts) {
    if (!ts) return '';
    if (!ts.done) return '<span class="bdRun">⏳ ' + t('tests') + '</span>';
    return ts.code === 0 ? '<span class="bdOk">✓ ' + t('tests') + '</span>' : '<span class="bdKo">✗ ' + t('tests') + '</span>';
  }
  function gitBadges(g) {
    if (!g) return '';
    let h = '<span title="' + esc(g.repo) + '">⎇ ' + esc(g.branch) + '</span>';
    if (g.files) h += '<span>' + g.files + ' ' + t(g.files > 1 ? 'fichiers' : 'fichier') + '</span><span class="bdAdd">+' + g.add + '</span><span class="bdDel">−' + g.del + '</span>';
    return h;
  }
  function card(x) {
    const s = sessions.get(x.id) || x;
    const msg = (awayState(s) || s.status) === 'attention' ? s.far?.message || s.message || x.message : '';
    return '<li class="bdCard" data-id="' + esc(x.id) + '" tabindex="0"><b>' + esc(s.name || x.name) + '</b>'
      + (x.group ? '<small class="bdGroup">' + esc(x.group) + '</small>' : '')
      + (msg ? '<p class="bdMsg">' + esc(msg) + '</p>' : '')
      + '<div class="bdMeta">' + gitBadges(x.git) + testsBadge(x.tests) + (x.queue ? '<span>' + x.queue + ' ' + t('en file') + '</span>' : '')
      + '<span class="bdAgo">' + ago(s.lastActivity || x.lastActivity) + '</span></div></li>';
  }
  function columnHtml([k, label, ic], items) {
    const sorted = [...items];
    sorted.sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0));
    const body = sorted.map(card).join('') || '<li class="bdEmpty">' + t('Aucune') + '</li>';
    return '<section class="bdCol bd-' + k + '"><h3>' + ic + ' ' + t(label) + ' <small>' + items.length + '</small></h3><ul>' + body + '</ul></section>';
  }
  // carte sous le doigt ou la souris : redessinée une fois relâchée, sinon le clic tombait dans le vide
  let pressed = 0, due = false;
  cols.addEventListener('pointerdown', () => { pressed = Date.now(); });
  for (const ev of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(ev, () => { if (pressed) { pressed = 0; setTimeout(() => { if (due && !pressed) render(); }, 60); } });
  function render() {
    if (!shown()) return;
    if (pressed && Date.now() - pressed < 3000) { due = true; return; }
    due = false;
    const on = document.activeElement?.closest?.('.bdCard')?.dataset.id;
    const by = Object.fromEntries(COLS.map(c => [c[0], []]));
    for (const x of data) by[column(x)].push(x);
    cols.innerHTML = COLS.map(c => columnHtml(c, by[c[0]])).join('');
    cols.querySelectorAll('.bdCard').forEach(li => {
      const go = () => { hide(); select(li.dataset.id); };
      li.onclick = go; li.onkeydown = e => { if (e.key === 'Enter') go(); };
      if (li.dataset.id === on) li.focus(); // choisie au clavier : elle le reste
    });
  }
  // « Où en est-on » (lib/topics.js) : chaque sujet et son étape ; sur le serveur, une proposition s'approuve dans l'administration (public/panel.js)
  const STEP = { fix: ['bad', 'À corriger'], approve: ['ask', 'À approuver'], testing: ['run', 'En test'], work: ['off', 'En cours'], merged: ['off', 'Fusionné'], live: ['ok', 'En ligne'] };
  function topicHtml(x, here) {
    const [cls, label] = STEP[x.state], step = x.state === 'merged' && here ? 'Bientôt en ligne' : label;
    const url = (x.state === 'approve' && here && F.approveUrl?.(x.branch)) || x.url, title = esc(x.title) + (x.n ? ' <small>#' + x.n + '</small>' : '');
    const why = x.reasons.slice(0, 3).map(r => '<p>' + esc(r.title) + ' : ' + esc(r.text) + '</p>').join('');
    return '<li><span class="tpStep ' + cls + '">' + t(step) + '</span><div>' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + title + '</a>' : '<b>' + title + '</b>') + why + '</div><small class="tpAgo">' + ago(x.at) + '</small></li>';
  }
  function repoHtml(r) {
    const list = r.error ? '<p class="err">' + esc(t(r.error)) + '</p>' : '<ul>' + r.topics.map(x => topicHtml(x, r.here)).join('') + '</ul>';
    return '<details open><summary>' + t('Où en est-on') + ' <small>' + esc(r.repo.split('/')[1]) + ' · ' + t('vu') + ' ' + ago(r.at) + '</small></summary>' + list + '</details>';
  }
  // Kalyxo hébergé (lib/serverstate.js) : version installée, ce qui attend et pourquoi
  const HOLD = {
    none: ['ok', 'À jour', 'Rien à installer.'], 'tests-bad': ['bad', 'Bloquée', 'Les tests de la version officielle ont échoué : ton serveur garde sa version, qui marche.'],
    moving: ['run', 'En attente', 'Une session arrive, repart, attend ta réponse ou a une commande en arrière-plan. La version s’installera juste après (six heures au plus).'],
    'tests-run': ['run', 'En test', 'GitHub teste la version officielle. Elle s’installera seule si tout est vert.'],
    busy: ['run', 'En attente', 'Tests verts. L’installation attend que plus aucune session ne travaille :'], soon: ['run', 'Bientôt', 'Tests verts : installation dans quelques minutes. Les sessions reprennent seules.'],
  };
  const go = n => (n / 1024 ** 3).toLocaleString(document.documentElement.lang || 'fr', { maximumFractionDigits: n < 10 * 1024 ** 3 ? 1 : 0 }) + ' ' + t('Go');
  function stateHtml(s) {
    const [cls, label, text] = s.seenAt ? HOLD[s.hold] : ['off', 'Inconnu', 'GitHub n’a pas répondu, ou aucune session n’est ouverte dans le projet Kalyxo.'];
    const why = (s.next?.reasons || []).slice(0, 3).map(r => '<p>' + esc(r.title) + ' : ' + esc(r.text) + '</p>').join('');
    const list = s.next ? '<p>' + t('En attente d’installation') + ' : ' + s.next.list.map(x => esc(x.title) + ' (n° ' + Number(x.n) + ')').join(', ') + '</p>' : '';
    const warn = s.disk?.low ? '⚠ ' : '';
    const disk = s.disk ? warn + t('Place libre') + ' ' + go(s.disk.free) + ' / ' + go(s.disk.total) + ' · ' : '';
    return '<details open data-server><summary>' + t('État du serveur') + ' <small>' + t('version') + ' ' + esc(s.version) + (s.commit ? ' (' + esc(s.commit.slice(0, 7)) + ')' : '') + ' · ' + t('démarré') + ' : ' + ago(s.startedAt) + '</small></summary>'
      + '<ul><li><span class="tpStep ' + cls + '">' + t(label) + '</span><div><b>' + t(text) + (s.hold === 'busy' && s.seenAt ? ' ' + esc(s.working.join(', ')) : '') + '</b>' + list + why
      + '<p>' + disk + t('Mémoire libre') + ' ' + go(s.memory.free) + ' / ' + go(s.memory.total) + '</p></div></li></ul></details>';
  }
  async function loadTopics(fresh) {
    const el = $('#boardTopics'); let list; try { list = await api('GET', '/api/topics' + (fresh ? '?fresh=1' : '')); } catch { return; } // garde ce qui est affiché
    const state = document.documentElement.dataset.serveur === undefined ? null : await api('GET', '/api/server/state').catch(() => null);
    const shut = kind => !!el.querySelector(`details${kind}:not([open])`), closed = { server: shut('[data-server]'), topics: shut(':not([data-server])') };
    el.innerHTML = (state ? stateHtml(state) : '') + list.map(repoHtml).join('');
    el.querySelectorAll('details').forEach(d => { if (closed[d.dataset.server === undefined ? 'topics' : 'server']) d.open = false; });
  }
  async function load() {
    try { data = await api('GET', '/api/board'); } catch (e) { cols.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
    render();
  }
  function show() {
    window.csmFeatures.partyHide?.(); window.csmFeatures.chantierHide?.(); window.csmFeatures.hubHide?.();
    view.hidden = false; document.body.classList.add('boardOn');
    load().catch(() => { }); loadTopics().catch(() => { });
    clearInterval(timer); timer = setInterval(() => { if (shown() && !document.hidden) { load().catch(() => { }); loadTopics().catch(() => { }); } }, 15000);
  }
  function hide() {
    if (!shown()) return;
    view.hidden = true; document.body.classList.remove('boardOn'); clearInterval(timer);
    requestAnimationFrame(() => { try { fitAll(true); } catch { /* aucun terminal */ } });
  }
  F.toggleBoard = () => (shown() ? hide() : show());
  F.boardHide = hide;
  F.boardRender = () => render(); // état d'une session changé (public/app.js) : carte déplacée sans attendre
  $('#btnBoard').onclick = () => F.toggleBoard();
  $('#boardClose').onclick = hide;
  $('#boardRefresh').onclick = () => { load().catch(() => { }); loadTopics(true).catch(() => { }); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && shown() && !document.querySelector('dialog[open]')) { e.preventDefault(); hide(); } });
})();
