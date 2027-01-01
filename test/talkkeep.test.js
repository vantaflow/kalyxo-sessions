'use strict';
// Conversations du Kalyxo en ligne gardées sur l'ordinateur (lib/talkserve.js, lib/talkkeep.js) : copie exacte, preuve recalculée des deux côtés, rien d'effacé.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const talkserve = require('../lib/talkserve'), talkkeep = require('../lib/talkkeep'), { filesOf, okPath, sumOf } = require('../lib/talkfiles');
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb', OLD = new Date(Date.now() - 3600e3), line = (uuid, text = 'x') => JSON.stringify({ type: 'user', uuid, message: { content: text } }) + '\n';
function make(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-garder-')), routes = [], asked = [], projects = path.join(root, 'serveur', 'projects', '-srv-x'), local = path.join(root, 'local'); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const d of [projects, local, path.join(root, 'ds'), path.join(root, 'dp')]) fs.mkdirSync(d, { recursive: true });
  const find = (dir, id) => { const f = path.join(dir, `${id}.jsonl`); return fs.existsSync(f) ? f : null; }, json = (res, code, v) => Object.assign(res, { code, v }), state = { locked: new Set(), unread: false, followed: new Set(), cut: 0, lie: null, hidden: new Set(), left: new Set(), keep: true };
  const srv = { DATA: path.join(root, 'ds'), json, readBody: async r => r, route: (method, re, fn) => routes.push({ method, re, fn }), transcriptPath: id => find(projects, id), conversationLocked: id => state.locked.has(id), lockedConversations: () => [...state.locked], locksUnread: () => state.unread,
    history: () => fs.readdirSync(projects).filter(f => f.endsWith('.jsonl')).map(f => ({ id: f.slice(0, -6), title: `Titre ${f.slice(-7, -6)}`, cwd: '/srv/x', lastPrompt: 'p', mtime: fs.statSync(path.join(projects, f)).mtimeMs })) };
  const served = talkserve(srv, { followed: id => state.followed.has(id), left: id => state.left.has(id) });
  async function call(method, p, { body, raw } = {}) {
    const url = new URL(p, 'http://x'), r = routes.find(x => x.method === method && x.re.test(url.pathname)), res = { writeHead(code) { this.code = code; }, end(b) { this.raw = b; } }; asked.push(`${method} ${url.pathname}`);
    if (raw && state.cut && --state.cut === 0) throw new Error('coupure');
    await r.fn({ req: body ? JSON.parse(body) : {}, res, m: url.pathname.match(r.re), url });
    if (res.code !== 200) throw Object.assign(new Error(res.v?.error || ''), { http: res.code, code: res.code === 404 ? 404 : 502 });
    if (raw) return { body: state.flood ? state.flood() : (async function* () { yield state.lie?.(res.raw) || res.raw; })() };
    return JSON.parse(JSON.stringify(state.edit?.(url.pathname, res.v) || res.v));
  }
  const mk = by => { const ctx = { DATA: path.join(root, 'dp'), transcriptPath: id => find(local, id), getSettings: () => ({ keepOnline: state.keep }), isWiping: () => false, conversationHidden: id => state.hidden.has(id) }; return talkkeep(ctx, { call, computer: () => by, name: () => 'mon-mac', ready: async () => true, chunk: 50 }); };
  const put = (rel, text, at = OLD) => { const f = path.join(projects, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); fs.utimesSync(f, at, at); }, kept = rel => path.join(root, 'dp', 'conversations-en-ligne', rel), read = rel => fs.readFileSync(kept(rel), 'utf8');
  return { root, projects, local, state, asked, served, put, kept, read, pc: mk('ordinateur-1'), again: () => mk('ordinateur-1'), other: () => mk('ordinateur-2'), proofs: id => served.proofs(id), gets: () => asked.filter(x => x.endsWith('/file')).length };
}

test('copie exacte, sous-agents compris ; preuve gardée par ordinateur ; rien de redemandé tant que rien ne change', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1', 'é'.repeat(200)) + line('m2')); k.put(`${A}/subagents/agent-1.jsonl`, line('s1')); k.put(`${A}/tool-results/r 1.txt`, 'résultat\n'); k.put(`${A}/vide.txt`, ''); k.put('memory/MEMORY.md', 'mémoire');
  await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), fs.readFileSync(path.join(k.projects, `${A}.jsonl`), 'utf8')); assert.equal(k.read(`${A}/subagents/agent-1.jsonl`), line('s1')); assert.equal(k.read(`${A}/tool-results/r 1.txt`), 'résultat\n'); assert.equal(k.read(`${A}/vide.txt`), ''); assert.ok(!fs.existsSync(k.kept('memory')));
  const p = k.proofs(A); assert.deepEqual([Object.keys(p), p['ordinateur-1'].name, /^[0-9a-f]{64}$/.test(p['ordinateur-1'].sum)], [['ordinateur-1'], 'mon-mac', true]);
  const n = k.gets(); await k.pc.pass(); assert.equal(k.gets(), n); assert.deepEqual(k.pc.copies().map(c => [c.id, c.title, c.cwd]), [[A, 'Titre a', '/srv/x']]); assert.ok(fs.existsSync(path.join(k.projects, `${A}.jsonl`)), 'le serveur garde tout');
});
test('suite : seuls les octets nouveaux ; coupée en route : reprise où elle en était ; réécrite là-bas : l’ancienne copie reste à côté', async t => {
  const k = make(t), first = line('m1', 'a'.repeat(300)); k.put(`${A}.jsonl`, first); k.state.cut = 3; await k.pc.pass(); assert.equal(k.proofs(A), null, 'coupée : aucune preuve'); assert.ok(!fs.existsSync(k.kept(`${A}.jsonl`)), 'jamais une copie incomplète');
  const before = k.gets(); await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), first); assert.ok(k.gets() - before < Math.ceil(first.length / 50), 'pas repris du début');
  const n = k.gets(); k.put(`${A}.jsonl`, first + line('m2')); await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), first + line('m2')); assert.ok(k.gets() - n <= 3, 'la suite seulement');
  k.put(`${A}.jsonl`, line('autre', 'b'.repeat(900))); await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), line('autre', 'b'.repeat(900))); const aside = fs.readdirSync(k.kept('.')).filter(f => f.endsWith('.ancien')); assert.equal(aside.length, 1); assert.equal(k.read(aside[0]), first + line('m2')); assert.ok(k.proofs(A)['ordinateur-1']);
});
test('hors du système : verrouillée, verrous pas relus, dossier protégé, suivie sur un ordinateur, encore en cours ; verrouillée après coup : copie cachée', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1')); k.put(`${B}.jsonl`, line('m1')); k.state.locked.add(A); k.state.followed.add(B); await k.pc.pass(); assert.equal(k.gets(), 0);
  k.state.locked.clear(); k.state.followed.clear(); k.state.unread = true; await k.pc.pass(); assert.equal(k.gets(), 0); k.state.unread = false; fs.writeFileSync(path.join(k.projects, '.garder'), ''); await k.pc.pass(); assert.equal(k.gets(), 0); fs.rmSync(path.join(k.projects, '.garder'));
  k.put(`${B}.jsonl`, line('m1'), new Date()); await k.pc.pass(); assert.deepEqual(k.pc.copies().map(c => c.id), [A]); k.state.locked.add(A); await k.pc.pass(); assert.deepEqual(k.pc.copies(), []); assert.equal(k.pc.fileOf(A), ''); assert.ok(fs.existsSync(k.kept(`${A}.jsonl`)), 'cachée, pas effacée'); k.state.locked.clear(); await k.pc.pass(); assert.equal(k.pc.copies().length, 1);
});
test('preuve : calculée sur le disque de l’ordinateur ; copie abîmée, réponse faussée ou liste falsifiée : jamais notée', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1')); k.state.lie = b => Buffer.from(b).fill(120); await k.pc.pass(); assert.equal(k.proofs(A), null); assert.ok(!fs.existsSync(k.kept(`${A}.jsonl`))); k.state.lie = null; await k.pc.pass(); assert.ok(k.proofs(A));
  fs.writeFileSync(k.kept(`${A}.jsonl`), 'abîmée'); k.put(`${A}/r.txt`, 'neuf'); await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), line('m1'), 'réparée avant de prouver'); assert.ok(k.proofs(A)['ordinateur-1'].sum);
  await k.other().pass(); assert.deepEqual(Object.keys(k.proofs(A)).sort(), ['ordinateur-1', 'ordinateur-2']);
  // somme refaite, comme le ferait un serveur piraté : le refus vient du chemin
  k.put(`${B}.jsonl`, line('m1')); for (const bad of ['../../dehors.jsonl', `${B}/../x`, `${B}/con.txt`, `${B}/a:b`, `${A}.jsonl`, '/etc/x', `${B}\\x`]) { k.state.edit = (p, v) => { if (!p.endsWith('/files')) return v; const files = [...v.files, { path: bad, size: 1, sha256: 'a'.repeat(64) }]; return { files, sum: sumOf(files) }; }; await k.pc.pass(); assert.equal(k.proofs(B), null, bad); }
  assert.ok(!fs.existsSync(path.join(k.root, 'dehors.jsonl')) && !fs.existsSync(k.kept(`${B}.jsonl`)));
});
test('déjà sur l’ordinateur : copiée d’ici sans rien demander au serveur, même si elle a continué ; un lien ou un nom impossible ailleurs : gardée en ligne, jamais dite complète', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1')); fs.writeFileSync(path.join(k.local, `${A}.jsonl`), line('m1') + line('suite écrite ici')); await k.pc.pass(); assert.equal(k.gets(), 0); assert.ok(k.proofs(A)); assert.equal(k.read(`${A}.jsonl`), line('m1'), 'la preuve porte sur la copie, pas sur le fichier de Claude');
  for (const n of ['fin.', 'aux.txt', '..', '.cache', 'a\nb', 'a/b']) assert.equal(okPath(`${A}/${n}`, A), n === 'a/b', n);
  if (process.platform !== 'win32') { k.put(`${B}.jsonl`, line('m1')); fs.mkdirSync(path.join(k.projects, B)); fs.symlinkSync('/etc/hostname', path.join(k.projects, B, 'lien')); assert.throws(() => filesOf(k.projects, B)); await k.pc.pass(); assert.equal(k.proofs(B), null); }
});
test('fiche illisible : les autres restent, et la sienne est refaite sans rien recevoir de nouveau', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1')); k.put(`${B}.jsonl`, line('m1')); await k.pc.pass(); const n = k.gets(); fs.writeFileSync(k.kept(`fiches/${A}.json`), '{"titre":'); const again = k.again();
  assert.deepEqual(again.copies().map(c => c.id), [B]); await again.pass(); assert.deepEqual(again.copies().map(c => c.id).sort(), [A, B]); assert.equal(k.gets(), n);
});
test('copie effacée ou raccourcie ici après sa preuve : refaite au passage suivant, même si le serveur ne demande rien', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1')); k.put(`${A}/r.txt`, 'résultat'); await k.pc.pass(); for (const harm of [() => fs.rmSync(k.kept(`${A}.jsonl`)), () => fs.truncateSync(k.kept(`${A}/r.txt`), 2)]) { harm(); await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), line('m1')); assert.equal(k.read(`${A}/r.txt`), 'résultat'); }
});
test('même taille, contenu différent : reprise du début, l’ancienne gardée à côté', async t => {
  const k = make(t), long = line('m1', 'a'.repeat(9000)); k.put(`${A}.jsonl`, long); await k.pc.pass(); const other = long.replace('aaa', 'bbb'); k.put(`${A}.jsonl`, other, new Date(OLD.getTime() + 5000)); await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), other); assert.ok(k.proofs(A)['ordinateur-1']); assert.equal(fs.readdirSync(k.kept('.')).filter(f => f.endsWith('.ancien')).length, 1);
});
test('verrou : la copie reste cachée tant que le serveur ne la redonne pas lui-même ; verrouillée sur un autre ordinateur, ou ici ; réglage éteint ; verrous pas relus', async t => {
  const k = make(t), ids = () => k.pc.copies().map(c => c.id); k.put(`${A}.jsonl`, line('m1')); await k.pc.pass(); assert.deepEqual(ids(), [A]);
  k.state.keep = false; k.state.locked.add(A); await k.pc.look(); assert.deepEqual(ids(), [], 'même réglage éteint'); k.state.locked.clear(); fs.renameSync(path.join(k.projects, `${A}.jsonl`), path.join(k.root, 'x')); await k.pc.look(); assert.deepEqual(ids(), [], 'disparue de la liste n’est pas déverrouillée'); assert.deepEqual(k.again().copies(), [], 'même après un redémarrage');
  fs.renameSync(path.join(k.root, 'x'), path.join(k.projects, `${A}.jsonl`)); await k.pc.look(); assert.deepEqual(ids(), [A], 'redonnée'); k.served.seal([A]); fs.renameSync(path.join(k.projects, `${A}.jsonl`), path.join(k.root, 'x')); await k.pc.look(); assert.deepEqual(ids(), [], 'retirée du serveur parce qu’un ordinateur l’a verrouillée');
  fs.renameSync(path.join(k.root, 'x'), path.join(k.projects, `${A}.jsonl`)); await k.pc.look(); assert.deepEqual(ids(), [A]); k.state.hidden.add(A); assert.deepEqual([ids(), k.pc.fileOf(A), k.pc.place(A, k.local)], [[], '', false], 'verrouillée ici'); k.state.hidden.clear(); k.state.unread = true; assert.equal(await k.pc.look(), null, 'verrous pas relus là-bas : on ne sait pas');
});
test('repartie sur un ordinateur : copiée et prouvée, mais pas proposée aux autres', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1')); await k.pc.pass(); assert.equal(k.pc.copies().length, 1); k.state.left.add(A); await k.pc.look(); assert.deepEqual([k.pc.copies(), k.pc.fileOf(A)], [[], '']); assert.ok(k.proofs(A)); assert.ok(fs.existsSync(k.kept(`${A}.jsonl`)));
});
test('serveur piraté qui répond sans fin : coupé à la taille demandée ; réglage éteint pendant une réception : arrêtée là', { timeout: 15000 }, async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1', 'a'.repeat(400))); let sent = 0; k.state.flood = async function* () { for (;;) { sent += 1000; yield Buffer.alloc(1000); } }; await k.pc.pass(); assert.ok(sent < 20000, String(sent)); assert.equal(k.proofs(A), null); k.state.flood = null;
  k.state.lie = b => { if (k.gets() % 5 === 0) k.state.keep = false; return b; }; await k.pc.pass(); assert.equal(k.proofs(A), null); assert.ok(!fs.existsSync(k.kept(`${A}.jsonl`))); k.state.lie = null; k.state.keep = true; await k.pc.pass(); assert.ok(k.proofs(A));
});
test('ordinateur restauré d’une sauvegarde plus ancienne : sa copie d’avant n’est pas prise pour celle qu’il a prouvée', async t => {
  const k = make(t), dir = k.kept('.'), save = path.join(k.root, 'sauvegarde'); k.put(`${A}.jsonl`, line('m1')); await k.pc.pass(); fs.cpSync(dir, save, { recursive: true }); k.put(`${A}.jsonl`, line('m1') + line('m2'), new Date(OLD.getTime() + 5000)); await k.pc.pass(); assert.equal(k.read(`${A}.jsonl`), line('m1') + line('m2'));
  fs.rmSync(dir, { recursive: true }); fs.cpSync(save, dir, { recursive: true }); const back = k.again(); assert.equal(k.read(`${A}.jsonl`), line('m1')); await back.pass(); assert.equal(k.read(`${A}.jsonl`), line('m1') + line('m2'));
});
test('liste des preuves et des verrous illisible au démarrage du serveur : il dit ne rien savoir, et rien n’est écrit par-dessus', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-tenu-')), routes = [], file = path.join(dir, 'conversations-recuperees.json'); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); fs.mkdirSync(file); // un dossier à sa place : lecture refusée
  const served = talkserve({ DATA: dir, route: (m, re, fn) => routes.push({ re, fn }), json: (res, code, v) => Object.assign(res, { code, v }), history: () => [], transcriptPath: () => null }, { followed: () => false, left: () => false }), res = {}, p = '/api/server/talks/keep';
  await routes.find(r => r.re.test(p)).fn({ res, url: new URL(`http://x${p}?by=ordinateur-1`) }); assert.deepEqual([res.code, res.v], [200, { later: true }]); served.seal([A]); assert.ok(fs.statSync(file).isDirectory());
});
