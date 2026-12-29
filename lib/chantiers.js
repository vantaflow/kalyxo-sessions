'use strict';
// Écran Chantier (public/chantiers.js) : chantiers des dossiers de sessions, lus dans les documents que la méthode écrit
// (plugin/chantier) : journal.md (étapes), stories/, decisions.md (choix pris à la place de l'utilisateur). Lecture
// seule ; changer une décision ou reprendre = un message à une session. Dossiers cherchés : docs/chantiers du dépôt (et de
// ses worktrees) et ~/.csm-chantiers/<dépôt> (documents hors du dépôt). Un dépôt qui a une session verrouillée n'est pas
// lu du tout ; un nom de dépôt porté par deux projets connus non plus (on ne sait pas à qui sont ces documents).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { projectRoot } = require('./projectcard');

const STEPS = ['cadrer', 'concevoir', 'decouper', 'realiser', 'auditer', 'corriger', 'verifier', 'livrer'];
const MAX_READ = 512 * 1024, MAX_DIRS = 300, MAX_SHOWN = 60;
const SLUG = /^\w[\w.-]{0,79}$/;
// documents montrés à l'écran, dans l'ordre de lecture : [fichier, titre] ; aucun autre fichier n'est lisible par là
const DOCS = [['documents/cahier-des-charges.md', 'Cahier des charges'], ['prd.md', 'Ce que le produit doit faire'], ['ux.md', 'Écrans'], ['brief.md', 'Résumé du projet'], ['etat-des-lieux.md', 'Ce qui existe déjà'], ['conception.md', 'Comment ce sera construit'], ['rapport-final.md', 'Bilan']];
const plain = v => String(v).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// lignes d'un tableau Markdown : cellules, « \| » compris, sans l'en-tête ni le séparateur
function tableRows(text) {
  return String(text).split('\n').filter(l => /^\s*\|.*\|\s*$/.test(l) && !/^[\s|:-]+$/.test(l))
    .map(l => l.trim().slice(1, -1).split(/(?<!\\)\|/).map(c => c.trim().replaceAll(String.raw`\|`, '|')));
}

// « s-01 », « s-02 a s-06 », « s-01, s-07 » → numéros
function storiesIn(text) {
  const out = new Set();
  for (const m of text.matchAll(/s-(\d{1,3})(?: ?(?:a|-|–|\.\.|→) ?s-(\d{1,3}))?/g)) {
    const from = Number(m[1]), to = Math.min(Number(m[2] || m[1]), from + 99);
    for (let n = from; n <= to; n++) out.add(n);
  }
  return [...out];
}

function parseJournal(text) {
  const head = (text.split('\n').find(l => l.startsWith('# ')) || '').slice(2).trim(), cut = head.lastIndexOf('—');
  const title = cut > 0 && plain(head.slice(cut + 1)).trim() === 'journal' ? head.slice(0, cut).trim() : head;
  const level = /^niveau\s*:\s*([0-3])/m.exec(text)?.[1];
  const rows = tableRows(text).filter(c => c.length >= 4 && plain(c[0]) !== 'date').map(c => {
    const [step, ...more] = plain(c[1]).split(/\s+/);
    return { at: c[0], step, stories: storiesIn(more.join(' ')), state: plain(c[2]), text: c[3] };
  }).filter(r => STEPS.includes(r.step));
  return { title, level: level === undefined ? null : Number(level), rows };
}

// état de chaque étape : la dernière ligne du journal dit où on en est ; ce qui la suit est à refaire ou à venir
function progress(rows, stories) {
  const last = rows.at(-1), done = new Set(rows.filter(r => r.step === 'realiser' && r.state === 'fait').flatMap(r => r.stories));
  const total = Math.max(stories, done.size), at = last ? STEPS.indexOf(last.step) : -1;
  const steps = STEPS.map((id, i) => {
    if (i < at) return { id, state: 'done' };
    if (i > at) return { id, state: 'todo' };
    if (last.state === 'suspendu' || last.state === 'annule') return { id, state: 'stopped' };
    return { id, state: last.state === 'fait' && !(id === 'realiser' && done.size < total) ? 'done' : 'now' };
  });
  let state = 'running';
  if (!last) state = 'new';
  else if (last.state === 'annule') state = 'cancelled';
  else if (last.state === 'suspendu') state = 'stopped';
  else if (last.step === 'livrer' && last.state === 'fait') state = 'finished';
  return { steps, state, stories: { done: done.size, total }, last: last ? { at: last.at, step: last.step, text: last.text.slice(0, 600) } : null };
}

const DEC_STATES = ['par defaut', 'confirme', 'change', 'bloquante', 'attend un avis exterieur'];
function parseDecisions(text) {
  return tableRows(text).filter(c => c.length >= 6 && /^DC-\d{1,3}$/.test(c[0])).slice(0, 40)
    .map(([id, question, choice, why, source, raw]) => {
      const label = raw.replaceAll('*', '').trim(), low = plain(label); // « **bloquante** », « changé (avant : A4) »
      return { id, question, choice, why, source, label, state: DEC_STATES.find(s => low.startsWith(s)) || '' };
    });
}

// fichier ordinaire (jamais un lien), début seulement au-delà de MAX_READ
async function read(file) {
  try {
    const st = await fs.promises.lstat(file);
    if (!st.isFile()) return null;
    if (st.size <= MAX_READ) return { text: await fs.promises.readFile(file, 'utf8'), at: st.mtimeMs };
    const fh = await fs.promises.open(file, 'r');
    try { const b = Buffer.alloc(MAX_READ); await fh.read(b, 0, MAX_READ, st.size - MAX_READ); return { text: b.toString('utf8'), at: st.mtimeMs }; } finally { await fh.close(); }
  } catch { return null; }
}
async function readOne(dir, slug) {
  const base = path.join(dir, slug), j = await read(path.join(base, 'journal.md'));
  if (!j) return null;
  const { title, level, rows } = parseJournal(j.text);
  let stories = 0;
  try { stories = (await fs.promises.readdir(path.join(base, 'stories'))).filter(f => /^S-\d+\.md$/.test(f)).length; } catch { /* pas encore découpé */ }
  const d = await read(path.join(base, 'decisions.md'));
  const docs = (await Promise.all(DOCS.map(async ([file, name]) => { try { const st = await fs.promises.lstat(path.join(base, file)); return st.isFile() ? { file, name, at: st.mtimeMs } : null; } catch { return null; } }))).filter(Boolean);
  return { slug, docs, title: title || slug, level, at: Math.max(j.at, d?.at || 0), ...progress(rows, stories), decisions: d ? parseDecisions(d.text) : [] };
}

const real = async p => { try { return await fs.promises.realpath(p); } catch { return ''; } };
// sous-dossiers d'un dossier de chantiers, s'il est vraiment dans « base » (docs/chantiers peut être un lien vers ailleurs)
async function slugsOf(dir, base) {
  const [d, b] = await Promise.all([real(dir), real(base)]);
  if (!d || !b || !d.startsWith(b + path.sep)) return [];
  try { return (await fs.promises.readdir(d, { withFileTypes: true })).filter(e => e.isDirectory() && SLUG.test(e.name)).map(e => ({ dir: d, slug: e.name })); } catch { return []; }
}

const readText = f => { try { return fs.readFileSync(f, 'utf8').slice(0, 64 * 1024); } catch { return ''; } };
// dépôt d'un dossier : le principal pour un worktree, et les noms sous lesquels la méthode a pu ranger ses documents
function repoOf(root) {
  const link = /^gitdir:\s*(\S.*)$/m.exec(readText(path.join(root, '.git')))?.[1]?.trim();
  const at = link ? path.resolve(root, link) : '', cut = at.lastIndexOf(path.join(path.sep, '.git', 'worktrees') + path.sep);
  const main = cut > 0 ? at.slice(0, cut) : root;
  const url = readText(path.join(main, '.git', 'config')).split('\n').map(x => x.split('=')).find(x => x.length > 1 && x[0].trim() === 'url')?.slice(1).join('=').trim() || '';
  const remote = path.posix.basename(url.replaceAll('\\', '/')).replace(/\.git$/, '');
  return { main, names: [...new Set([path.basename(main), remote])].filter(n => SLUG.test(n)) };
}

// nom du chantier dans un tel chemin (chantierRoot)
function slugIn(p, home) {
  const full = path.resolve(String(p)), rel = path.relative(home, full), mark = path.join(path.sep, 'docs', 'chantiers') + path.sep, i = full.indexOf(mark);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep)[1] || '';
  return i > 0 ? full.slice(i + mark.length).split(path.sep)[0] : '';
}
// dossier de projet dont une session suit le chantier, d'après un chemin où elle travaille : <projet>/docs/chantiers/<nom>… ou
// ~/.csm-chantiers/<projet>/<nom>… ; '' : pas un chantier
function chantierRoot(p, home) {
  const full = path.resolve(String(p)), parts = path.relative(home, full).split(path.sep);
  if (parts.length >= 2 && parts[0] !== '..' && !path.isAbsolute(parts[0]) && SLUG.test(parts[0]) && SLUG.test(parts[1])) return path.join(home, parts[0]);
  const mark = path.join(path.sep, 'docs', 'chantiers') + path.sep, i = full.indexOf(mark);
  return i > 0 && SLUG.test(slugIn(p, home)) ? full.slice(0, i) : '';
}

const journalOf = (root, slug) => path.join(root, 'docs', 'chantiers', slug, 'journal.md');
// projet d'origine d'une copie de travail (worktree) déjà effacée : le dossier voisin dont elle porte le nom (« appli » pour « appli-s27 ») et qui
// a ce chantier, s'il n'y en a qu'un ; sinon ''
function originOf(root, slug) {
  const parent = path.dirname(root), name = path.basename(root);
  let near = []; try { near = fs.readdirSync(parent); } catch { /* dossier parti aussi */ }
  const mains = new Set(near.filter(n => name.startsWith(n + '-') && fs.existsSync(journalOf(path.join(parent, n), slug))).map(n => repoOf(path.join(parent, n)).main));
  return mains.size === 1 ? [...mains][0] : '';
}

const START = /^\/chantier(?::[\w-]+)?(?:\s|$)/, STARTING = 'en préparation';
module.exports = function chantiers(ctx) {
  const { route, json, readBody, sessions } = ctx;
  const home = () => process.env.CSM_CHANTIERS_HOME || path.join(os.homedir(), '.csm-chantiers');
  // chantiers où une session travaille vraiment (onglet « Affichage »), même ouverte dans un autre dossier : au plus trois, le dernier d'abord ;
  // { root, slug, main } ; root : là où elle travaille, souvent une copie (worktree) effacée une fois finie ; main : le projet d'origine, qui reste
  const LINKS = path.join(ctx.DATA || os.tmpdir(), 'chantiers-suivis.json');
  let links = {};
  if (ctx.DATA) try { links = JSON.parse(fs.readFileSync(LINKS, 'utf8')) || {}; } catch { /* aucun */ }
  // un seul par chantier, quel que soit le nombre de copies ; main manquant : noté avant, complété ici
  const tidy = list => {
    const seen = new Set();
    return list.map(x => ({ ...x, main: x.main || (fs.existsSync(x.root) ? repoOf(x.root).main : originOf(x.root, x.slug)) || x.root }))
      .filter(x => { const k = `${x.main}|${x.slug}`; return !seen.has(k) && seen.add(k); }).slice(0, 3);
  };
  for (const [id, list] of Object.entries(links)) links[id] = tidy(Array.isArray(list) ? list.filter(x => typeof x?.root === 'string' && SLUG.test(x.slug || '')) : []);
  const saveLinks = () => {
    if (!ctx.DATA || ctx.isWiping?.()) return;
    try { fs.writeFileSync(LINKS, JSON.stringify(links), { mode: 0o600 }); } catch (e) { console.error('[Kalyxo] chantiers suivis :', e.message); }
  };
  ctx.on?.('working', (s, d) => {
    if (s.hookOnly || s.collabTurn || ctx.collabOf?.(s)) return; // partagée avec un contact : aucun projet ajouté par elle
    // demandé à l'instant : suivi dès le départ (liste vide), avant le premier document ; l'onglet « Affichage » apparaît tout de suite
    if (!links[s.id] && typeof d?.prompt === 'string' && START.test(d.prompt)) { links[s.id] = []; saveLinks(); ctx.broadcast?.({ t: 'session', s: ctx.publicView(s) }); }
    const seen = [d?.tool_input?.file_path, d?.cwd, ...(Array.isArray(d?.dirs) ? d.dirs : [])].filter(p => typeof p === 'string');
    for (const p of seen) {
      const root = chantierRoot(p, home());
      const slug = root && slugIn(p, home()), old = links[s.id] || [];
      if (!root || (old[0]?.root === root && old[0].slug === slug) || !fs.existsSync(path.join(root, path.dirname(root) === path.resolve(home()) ? '' : path.join('docs', 'chantiers'), slug, 'journal.md'))) continue;
      links[s.id] = tidy([{ root, slug }, ...old]); saveLinks();
      ctx.broadcast?.({ t: 'session', s: ctx.publicView(s) });
    }
  });
  ctx.chantierOf = s => links[s.id]?.[0]?.slug;
  ctx.chantierView = s => ctx.chantierOf(s) || (links[s.id] ? STARTING : undefined); // montré dans la fiche de la session (server.js publicView)
  // demandé, et son journal écrit autrement que par l'outil d'écriture (commande, script) : le seul chantier du projet né depuis
  async function adopt(s) {
    const mine = (await list().catch(() => [])).filter(c => c.at >= s.createdAt && c.sessions.some(x => x.id === s.id)), root = mine.length === 1 && chantierRoot(path.join(mine[0].base, 'journal.md'), home());
    if (!root || links[s.id]?.length !== 0) return;
    links[s.id] = tidy([{ root, slug: mine[0].slug }]); saveLinks();
    ctx.broadcast?.({ t: 'session', s: ctx.publicView(s) });
  }
  ctx.on?.('idle', async s => {
    if (links[s.id]?.length === 0) await adopt(s);
    if (links[s.id]) ctx.broadcast?.({ t: 'view', id: s.id });
  });
  ctx.on?.('removed', s => { if (links[s.id]) { delete links[s.id]; saveLinks(); } });
  const rootOf = s => { try { return projectRoot(s.cwd); } catch { return s.cwd; } };
  // dépôts des sessions : { main, names, roots, sessions, locked }
  function repos() {
    const out = new Map();
    const add = (s, root) => {
      const { main, names } = repoOf(root);
      // documents rangés hors du dépôt : ceux du projet connu de ce nom, s'il n'y en a qu'un
      const same = path.dirname(root) === path.resolve(home()) ? [...out.values()].filter(r => r.names.includes(path.basename(root))) : [];
      const at = same.length === 1 ? same[0].main : main;
      if (!out.has(at)) out.set(at, { main, names, roots: new Set(), sessions: [], locked: false });
      const r = out.get(at);
      if (at === main) r.roots.add(root);
      if (!r.sessions.includes(s)) r.sessions.push(s);
      r.locked ||= !!s.lock;
    };
    for (const s of sessions.values()) if (s.cwd) add(s, rootOf(s));
    const followed = [...sessions.values()].flatMap(s => (links[s.id] || []).flatMap(x => [...new Set([x.root, x.main])]).filter(r => fs.existsSync(r)).map(root => ({ s, root }))), apart = x => path.dirname(x.root) === path.resolve(home());
    for (const x of [...followed.filter(f => !apart(f)), ...followed.filter(apart)]) add(x.s, x.root); // projets d'abord : ils disent à qui sont les documents rangés à part
    return [...out.values()];
  }
  async function list() {
    const all = repos(), owners = new Map();
    for (const r of all) for (const n of r.names) owners.set(n, (owners.get(n) || 0) + 1);
    const lists = await Promise.all(all.filter(r => !r.locked).map(async repo => {
      const inside = [...repo.roots].map(root => slugsOf(path.join(root, 'docs', 'chantiers'), root));
      const outside = repo.names.filter(n => owners.get(n) === 1).map(n => slugsOf(path.join(home(), n), home()));
      return (await Promise.all([...inside, ...outside])).flat().map(x => ({ ...x, repo }));
    }));
    const read1 = await Promise.all(lists.flat().slice(0, MAX_DIRS).map(async f => {
      const c = await readOne(f.dir, f.slug);
      return c && { ...c, base: path.join(f.dir, f.slug), key: `${f.repo.main}|${f.slug}`, project: path.basename(f.repo.main), sessions: f.repo.sessions.map(s => ({ id: s.id, name: s.name })) };
    }));
    // même chantier vu depuis plusieurs worktrees : le plus récent
    const best = new Map();
    for (const c of read1.filter(Boolean)) if (!best.has(c.key) || best.get(c.key).at < c.at) best.set(c.key, c);
    return [...best.values()].sort((a, b) => b.at - a.at).slice(0, MAX_SHOWN);
  }
  // session lancée par « Démarrer » : nommée d'après le début de l'idée, puis d'après le vrai titre du chantier dès que Claude l'a écrit ;
  // jamais si l'utilisateur l'a renommée entre-temps
  ctx.on?.('idle', async s => {
    if (!s.autoName) return;
    if (s.name !== s.autoName) { delete s.autoName; return; }
    // celui où elle travaille (links), sinon le seul du projet écrit depuis son lancement
    const own = ctx.chantierOf(s), mine = (await list().catch(() => [])).filter(c => (own ? c.slug === own : c.at >= s.createdAt) && c.sessions.some(x => x.id === s.id)), title = mine[0]?.title.trim().slice(0, 60);
    if (mine.length !== 1 || !title || title === mine[0].slug || s.name !== s.autoName) return;
    delete s.autoName;
    ctx.renameSession(s, title);
  });
  route('GET', /^\/api\/chantiers$/, async ({ res }) => json(res, 200, (await list()).map(({ base, ...c }) => c)));
  // onglet « Affichage » d'une session : les chantiers où elle travaille
  route('GET', /^\/api\/sessions\/(\w+)\/chantier$/, async ({ res, m }) => {
    const mine = links[m[1]] || [], of = c => mine.findIndex(x => x.slug === c.slug);
    if (!sessions.has(m[1]) || sessions.get(m[1]).lock) return json(res, 404, { error: 'session inconnue' });
    json(res, 200, (await list()).filter(c => of(c) >= 0 && c.sessions.some(x => x.id === m[1])).sort((a, b) => of(a) - of(b)).map(({ base, ...c }) => c));
  });
  // texte d'un document du chantier (DOCS seulement, vrai dossier du chantier, jamais un lien)
  route('GET', /^\/api\/chantiers\/doc$/, async ({ res, url }) => {
    const q = url.searchParams, c = (await list()).find(x => x.key === q.get('key')), d = c?.docs.find(x => x.file === q.get('file'));
    if (!d) return json(res, 404, { error: 'document introuvable' });
    const file = path.join(c.base, d.file), dir = await real(path.dirname(file)), base = await real(c.base);
    const r = dir === base || dir === path.join(base, 'documents') ? await read(file) : null;
    json(res, r ? 200 : 404, r ? { name: d.name, text: r.text, at: r.at } : { error: 'document introuvable' });
  });

  // message à une session du même projet : reprendre, ou changer une décision (une ligne, tapée par l'utilisateur)
  route('POST', /^\/api\/chantiers\/say$/, async ({ req, res }) => {
    const b = await readBody(req) || {}, s = sessions.get(String(b.session || '')), slug = String(b.slug || '');
    if (!s || s.lock) return json(res, 404, { error: 'session inconnue' });
    if (!SLUG.test(slug)) return json(res, 400, { error: 'chantier inconnu' });
    if (ctx.getSettings?.().chantier === false) return json(res, 409, { error: 'méthode Chantier désactivée' });
    if (!(await list()).some(c => c.slug === slug && c.sessions.some(x => x.id === s.id))) return json(res, 404, { error: 'ce chantier n’est pas dans le projet de cette session' });
    let text = `/chantier ${slug}`;
    if (b.decision !== undefined) {
      const choice = String(b.choice || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      if (!/^DC-\d{1,3}$/.test(String(b.decision)) || !choice) return json(res, 400, { error: 'décision ou choix manquant' });
      text = `Chantier ${slug} — ${b.decision} : ${choice}`;
    }
    if (b.file !== undefined) {
      const change = String(b.change || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
      if (!DOCS.some(([f]) => f === b.file) || !change) return json(res, 400, { error: 'document ou changement manquant' });
      text = `Chantier ${slug} — document ${b.file} : ${change}`;
    }
    if (!s.pty && !s.sleeping) return json(res, 409, { error: 'session arrêtée : reprends-la d’abord' });
    ctx.enqueue(s, text);
    json(res, 200, { ok: true });
  });
};
Object.assign(module.exports, { parseJournal, parseDecisions, progress, chantierRoot, STEPS });
