'use strict';
// Écran Chantier (lib/chantiers.js) : lecture du journal et des décisions écrits par la méthode.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseJournal, parseDecisions, progress, STEPS } = require('../lib/chantiers');

const HEAD = '# Export PDF — journal\n\nformat: 2\nlancé par : utilisateur\nniveau : 2\n\n| date | étape | état | fait / décidé | preuve |\n|---|---|---|---|---|\n';
const row = (step, state, text = 'x') => `| 2026-12-24 10:00 | ${step} | ${state} | ${text} | — |\n`;
const states = (rows, n = 0) => progress(parseJournal(HEAD + rows.join('')).rows, n);

test('journal : titre, niveau, étapes et stories ; une ligne inconnue est ignorée', () => {
  const j = parseJournal(HEAD + row('cadrer', 'fait', 'a \\| b') + row('réaliser S-02', 'fait') + row('autre chose', 'fait'));
  assert.equal(j.title, 'Export PDF'); assert.equal(j.level, 2);
  assert.deepEqual(j.rows.map(r => [r.step, r.stories, r.state, r.text]), [['cadrer', [], 'fait', 'a | b'], ['realiser', [2], 'fait', 'x']]);
  assert.deepEqual(parseJournal('').rows, []);
});

test('avancement : la dernière ligne fait foi, un retour en arrière rouvre les étapes suivantes', () => {
  assert.equal(states([]).state, 'new');
  let p = states([row('cadrer', 'fait'), row('concevoir', 'fait'), row('decouper', 'fait'), row('realiser S-01', 'fait')], 3);
  assert.deepEqual(p.stories, { done: 1, total: 3 });
  assert.deepEqual(p.steps.map(s => s.state), ['done', 'done', 'done', 'now', 'todo', 'todo', 'todo', 'todo'], 'il reste des stories');
  assert.deepEqual(states([row('réaliser S-01, S-07', 'fait'), row('réaliser S-02 à S-06', 'fait')], 8).stories, { done: 7, total: 8 }, 'plages et listes');
  p = states([row('cadrer', 'fait'), row('concevoir', 'fait'), row('cadrer', 'repris')]);
  assert.deepEqual(p.steps.slice(0, 2).map(s => s.state), ['now', 'todo']);
  p = states([row('cadrer', 'suspendu')]); assert.equal(p.state, 'stopped'); assert.equal(p.steps[0].state, 'stopped');
  assert.equal(states(STEPS.map(s => row(s, 'fait'))).state, 'finished');
  assert.equal(states([row('cadrer', 'annulé')]).state, 'cancelled');
});

test('décisions : seules les lignes DC-n complètes', () => {
  const d = parseDecisions('| DC-n | question | choix | pourquoi | source | état |\n|---|---|---|---|---|---|\n| DC-1 | Format ? | A4 | usage | cahier p. 2 | par défaut |\n| DC-2 | court |\n| D-3 | a | b | c | d | e |');
  assert.deepEqual(d, [{ id: 'DC-1', question: 'Format ?', choice: 'A4', why: 'usage', source: 'cahier p. 2', label: 'par défaut', state: 'par defaut' }]);
  const st = x => { const y = parseDecisions(`| DC-1 | q | c | p | s | ${x} |`)[0]; return [y.state, y.label]; };
  assert.deepEqual(st('**bloquante**'), ['bloquante', 'bloquante']); assert.deepEqual(st('changé (avant : A4)'), ['change', 'changé (avant : A4)']); assert.deepEqual(st('À revoir'), ['', 'À revoir']);
});

test('chantier suivi depuis une session ouverte dans un autre dossier : affiché avec elle, gardé après un redémarrage ; session partagée ou retirée : non', async () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-suivi-'))), DATA = path.join(base, 'donnees'), old = process.env.CSM_CHANTIERS_HOME;
  const J = '# Zap — journal\n\nformat: 2\n\n| date | étape | état | fait | preuve |\n|---|---|---|---|---|\n| 2026-12-27 | cadrer | fait | x | y |\n', put = d => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'journal.md'), J); };
  try {
    process.env.CSM_CHANTIERS_HOME = path.join(base, 'dehors'); fs.mkdirSync(DATA);
    for (const d of ['autre', 'zap']) fs.mkdirSync(path.join(base, d, '.git'), { recursive: true });
    const doc = path.join(base, 'zap', 'docs', 'chantiers', 'tv'), out = path.join(base, 'dehors', 'zap', 'suite'); put(doc); put(out);
    const s = { id: 's', name: 'Zap', cwd: path.join(base, 'autre') }, c = { id: 'c', name: 'Contact', cwd: s.cwd, hookOnly: true };
    const boot = () => { const on = {}; let get, one; const ctx = { DATA, sessions: new Map([['s', s], ['c', c]]), on: (e, f) => { on[e] = f; }, json: (r, code, b) => { r.b = b; }, readBody: async () => ({}), route: (m, re, h) => { if (m === 'GET' && re.test('/api/chantiers')) get = h; if (m === 'GET' && re.test('/api/sessions/s/chantier')) one = h; } }; require('../lib/chantiers')(ctx); return { on, ctx, one: async id => { const r = {}; await one({ res: r, m: [0, id] }); return Array.isArray(r.b) ? r.b.map(x => x.slug) : r.b; }, list: async () => { const r = {}; await get({ res: r }); return r.b.map(x => [x.project, x.slug, x.sessions.map(y => y.id).join()]).sort((a, b) => a[1].localeCompare(b[1])); } }; };
    let k = boot(); assert.deepEqual(await k.list(), []); assert.equal(k.ctx.chantierOf(s), undefined);
    k.on.working(c, { cwd: doc }); k.on.working(s, { cwd: path.join(base, 'zap') }); assert.deepEqual(await k.list(), [], 'contact, ou simple passage dans le projet : rien');
    k.on.working(s, { cwd: s.cwd, dirs: [doc] }); assert.deepEqual(await k.list(), [['zap', 'suite', 's'], ['zap', 'tv', 's']]); assert.equal(k.ctx.chantierOf(s), 'tv'); assert.deepEqual(await k.one('s'), ['tv'], 'seulement celui où elle travaille');
    k = boot(); assert.equal((await k.list()).length, 2, 'gardé'); k.on.working(s, { tool_input: { file_path: path.join(out, 'journal.md') } }); assert.deepEqual(await k.list(), [['zap', 'suite', 's'], ['zap', 'tv', 's']], 'pas en double'); assert.deepEqual(await k.one('s'), ['suite', 'tv'], 'le dernier d’abord'); assert.deepEqual(await k.one('c'), []); k.on.working(s, { cwd: path.join(base, 'zap', 'docs', 'chantiers', 'absent') }); assert.equal(k.ctx.chantierOf(s), 'suite', 'dossier sans journal : pas un chantier');
    k.on.removed(s); assert.deepEqual(await k.list(), []);
  } finally { if (old === undefined) delete process.env.CSM_CHANTIERS_HOME; else process.env.CSM_CHANTIERS_HOME = old; fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test('chantier suivi dans des copies de travail (worktrees) effacées depuis : toujours retrouvé dans le projet d’origine', async () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-copies-'))), DATA = path.join(base, 'donnees'), FILE = path.join(DATA, 'chantiers-suivis.json'), old = process.env.CSM_CHANTIERS_HOME;
  const doc = (root, slug) => path.join(base, root, 'docs', 'chantiers', slug), put = (root, slug, step = 'cadrer') => { fs.mkdirSync(doc(root, slug), { recursive: true }); fs.writeFileSync(path.join(doc(root, slug), 'journal.md'), `# Zap — journal\n\nformat: 2\n\n| date | étape | état | fait | preuve |\n|---|---|---|---|---|\n| 2026-12-27 | ${step} | fait | x | y |\n`); };
  const copy = name => { put(name, 'tv'); fs.mkdirSync(path.join(base, 'zap', '.git', 'worktrees', name), { recursive: true }); fs.writeFileSync(path.join(base, name, '.git'), `gitdir: ${path.join(base, 'zap', '.git', 'worktrees', name)}\n`); }, drop = name => fs.rmSync(path.join(base, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  try {
    process.env.CSM_CHANTIERS_HOME = path.join(base, 'dehors'); fs.mkdirSync(DATA);
    for (const d of ['autre', 'zap', 'zapping']) fs.mkdirSync(path.join(base, d, '.git'), { recursive: true });
    put('zap', 'tv'); put('zap', 'suite'); put('zapping', 'tv');
    const s = { id: 's', name: 'Zap', cwd: path.join(base, 'autre') };
    const boot = () => { const on = {}; let one; const ctx = { DATA, sessions: new Map([['s', s]]), on: (e, f) => { on[e] = f; }, publicView: x => x, json: (r, code, b) => { r.b = b; }, readBody: async () => ({}), route: (m, re, h) => { if (m === 'GET' && re.test('/api/sessions/s/chantier')) one = h; } }; require('../lib/chantiers')(ctx); return { on, one: async () => { const r = {}; await one({ res: r, m: [null, 's'] }); return r.b.map(c => [c.project, c.slug]); } }; };
    let k = boot(); k.on.working(s, { cwd: doc('zap', 'suite') });
    for (const n of ['zap-s1', 'zap-s2', 'zap-s3', 'zap-s4']) { copy(n); k.on.working(s, { cwd: doc(n, 'tv') }); }
    assert.deepEqual(await k.one(), [['zap', 'tv'], ['zap', 'suite']], 'une copie de plus ne chasse pas un autre chantier');
    for (const n of ['zap-s1', 'zap-s2', 'zap-s3', 'zap-s4']) drop(n);
    assert.deepEqual(await k.one(), [['zap', 'tv'], ['zap', 'suite']], 'copies effacées'); k = boot(); assert.deepEqual(await k.one(), [['zap', 'tv'], ['zap', 'suite']], 'gardé après un redémarrage');
    // suivi noté avant cette correction : seulement des copies, effacées ; un dossier au nom voisin n'est pas pris pour le projet
    fs.writeFileSync(FILE, JSON.stringify({ s: ['zap-s27', 'zap-s26'].map(n => ({ root: path.join(base, n), slug: 'tv' })) })); k = boot(); assert.deepEqual(await k.one(), [['zap', 'tv']]);
    fs.writeFileSync(FILE, JSON.stringify({ s: [{ root: path.join(base, 'zappingx'), slug: 'tv' }, { root: path.join(base, 'inconnu-s1'), slug: 'tv' }] })); k = boot(); assert.deepEqual(await k.one(), []);
  } finally { if (old === undefined) delete process.env.CSM_CHANTIERS_HOME; else process.env.CSM_CHANTIERS_HOME = old; fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test('chantier demandé : suivi dès le lancement, avant le premier document ; journal écrit par une commande retrouvé à la fin du tour', async () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-depart-'))), DATA = path.join(base, 'donnees'), old = process.env.CSM_CHANTIERS_HOME;
  try {
    process.env.CSM_CHANTIERS_HOME = path.join(base, 'dehors'); fs.mkdirSync(DATA); fs.mkdirSync(path.join(base, 'tp', '.git'), { recursive: true });
    const s = { id: 's', name: 'TP', cwd: path.join(base, 'tp'), createdAt: Date.now() - 60e3 }, c = { ...s, id: 'c', hookOnly: true }, sent = [], on = {};
    const ctx = { DATA, sessions: new Map([['s', s], ['c', c]]), publicView: x => ({ id: x.id }), broadcast: m => sent.push(m.t), on: (e, f) => { (on[e] ||= []).push(f); }, json: () => { }, readBody: async () => ({}), route: () => { } };
    require('../lib/chantiers')(ctx); const fire = (e, ...a) => Promise.all(on[e].map(f => f(...a)));
    await fire('working', s, { prompt: 'parle-moi du /chantier' }); assert.equal(ctx.chantierView(s), undefined, 'seulement la commande elle-même');
    await fire('working', c, { prompt: '/chantier x' }); assert.equal(ctx.chantierView(c), undefined, 'jamais pour un contact');
    await fire('working', s, { prompt: '/chantier niveau 2 remplacer la box' }); assert.equal(ctx.chantierView(s), 'en préparation'); assert.equal(ctx.chantierOf(s), undefined); assert.deepEqual(sent, ['session']);
    await fire('idle', s); assert.equal(ctx.chantierView(s), 'en préparation', 'rien d’écrit : on attend');
    const d = path.join(s.cwd, 'docs', 'chantiers', 'box'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'journal.md'), '# Box — journal\n\nformat: 2\n\n| date | étape | état | fait | preuve |\n|---|---|---|---|---|\n| 2026-12-28 | cadrer | fait | x | y |\n');
    await fire('idle', s); assert.equal(ctx.chantierView(s), 'box');
  } finally { if (old === undefined) delete process.env.CSM_CHANTIERS_HOME; else process.env.CSM_CHANTIERS_HOME = old; fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
