'use strict';
// Conversations du Kalyxo en ligne gardées sur l'ordinateur (lib/talkserve.js, lib/talkkeep.js) : copie exacte, preuve recalculée des deux côtés, rien d'effacé.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const talkserve = require('../lib/talkserve'), talkkeep = require('../lib/talkkeep'), { filesOf, okPath } = require('../lib/talkfiles');
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb', OLD = new Date(Date.now() - 3600e3), line = (uuid, text = 'x') => JSON.stringify({ type: 'user', uuid, message: { content: text } }) + '\n';
function make(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-garder-')), routes = [], asked = [], projects = path.join(root, 'serveur', 'projects', '-srv-x'), local = path.join(root, 'local'); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const d of [projects, local, path.join(root, 'ds'), path.join(root, 'dp')]) fs.mkdirSync(d, { recursive: true });
  const find = (dir, id) => { const f = path.join(dir, `${id}.jsonl`); return fs.existsSync(f) ? f : null; }, json = (res, code, v) => Object.assign(res, { code, v }), state = { locked: new Set(), unread: false, followed: new Set(), cut: 0, lie: null };
  const srv = { DATA: path.join(root, 'ds'), json, readBody: async r => r, route: (method, re, fn) => routes.push({ method, re, fn }), transcriptPath: id => find(projects, id), conversationLocked: id => state.locked.has(id), locksUnread: () => state.unread,
    history: () => fs.readdirSync(projects).filter(f => f.endsWith('.jsonl')).map(f => ({ id: f.slice(0, -6), title: `Titre ${f.slice(-7, -6)}`, cwd: '/srv/x', lastPrompt: 'p', mtime: fs.statSync(path.join(projects, f)).mtimeMs })) };
  const served = talkserve(srv, { followed: id => state.followed.has(id) });
  async function call(method, p, { body, raw } = {}) {
    const url = new URL(p, 'http://x'), r = routes.find(x => x.method === method && x.re.test(url.pathname)), res = { writeHead(code) { this.code = code; }, end(b) { this.raw = b; } }; asked.push(`${method} ${url.pathname}`);
    if (raw && state.cut && --state.cut === 0) throw new Error('coupure');
    await r.fn({ req: body ? JSON.parse(body) : {}, res, m: url.pathname.match(r.re), url });
    if (res.code !== 200) throw Object.assign(new Error(res.v?.error || ''), { http: res.code, code: res.code === 404 ? 404 : 502 });
    return raw ? { arrayBuffer: async () => state.lie?.(res.raw) || res.raw } : JSON.parse(JSON.stringify(state.edit?.(url.pathname, res.v) || res.v));
  }
  const mk = by => { const ctx = { DATA: path.join(root, 'dp'), transcriptPath: id => find(local, id), getSettings: () => ({}), isWiping: () => false }; return talkkeep(ctx, { call, computer: () => by, name: () => 'mon-mac', ready: async () => true, chunk: 50 }); };
  const put = (rel, text, at = OLD) => { const f = path.join(projects, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); fs.utimesSync(f, at, at); }, kept = rel => path.join(root, 'dp', 'conversations-en-ligne', rel), read = rel => fs.readFileSync(kept(rel), 'utf8');
  return { root, projects, local, state, asked, served, put, kept, read, pc: mk('ordinateur-1'), other: () => mk('ordinateur-2'), proofs: id => served.proofs(id), gets: () => asked.filter(x => x.endsWith('/file')).length };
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
  k.put(`${B}.jsonl`, line('m1')); for (const bad of ['../../dehors.jsonl', `${B}/../x`, `${B}/con.txt`, `${B}/a:b`, `${A}.jsonl`, '/etc/x', `${B}\\x`]) { k.state.edit = (p, v) => (p.endsWith('/files') ? { ...v, files: [...v.files, { path: bad, size: 1, sha256: 'a'.repeat(64) }] } : v); await k.pc.pass(); assert.equal(k.proofs(B), null, bad); }
  assert.ok(!fs.existsSync(path.join(k.root, 'dehors.jsonl')) && !fs.existsSync(k.kept(`${B}.jsonl`)));
});
test('déjà sur l’ordinateur à l’identique : prouvée sans rien copier ; un lien ou un nom impossible ailleurs : gardée en ligne, jamais dite complète', async t => {
  const k = make(t); k.put(`${A}.jsonl`, line('m1')); fs.copyFileSync(path.join(k.projects, `${A}.jsonl`), path.join(k.local, `${A}.jsonl`)); await k.pc.pass(); assert.equal(k.gets(), 0); assert.ok(k.proofs(A)); assert.deepEqual(k.pc.copies(), []);
  for (const n of ['fin.', 'aux.txt', '..', '.cache', 'a\nb', 'a/b']) assert.equal(okPath(`${A}/${n}`, A), n === 'a/b', n);
  if (process.platform !== 'win32') { k.put(`${B}.jsonl`, line('m1')); fs.mkdirSync(path.join(k.projects, B)); fs.symlinkSync('/etc/hostname', path.join(k.projects, B, 'lien')); assert.throws(() => filesOf(k.projects, B)); await k.pc.pass(); assert.equal(k.proofs(B), null); }
});
