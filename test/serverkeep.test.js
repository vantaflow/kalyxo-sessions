'use strict';
// Une session, deux endroits : garde-fous, chaque côté seul face à un faux voisin (le vrai aller-retour est dans test/serverlink.test.js)
const { test, after } = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { Readable } = require('node:stream');
process.env.CSM_KEEP_MS = '40'; process.env.CSM_FRESH_MS = '400';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kalyxo-garde-')), HOME = path.join(TMP, 'maison'); fs.mkdirSync(HOME); process.env.HOME = HOME; process.env.USERPROFILE = HOME;
const { keepOnPc, sealsOf } = require('../lib/serverpc'), { keepOnServer } = require('../lib/serverkeep'), { tailHash } = require('../lib/serverfiles');
const sleep = ms => new Promise(r => { setTimeout(r, ms); }), CONV = 'aaaaaaaa-0000-4000-8000-000000000001', AUTRE = 'aaaaaaaa-0000-4000-8000-000000000002';
const until = async (f, what) => { for (let i = 0; i < 150; i++) { if (await f()) return; await sleep(20); } assert.fail(`délai dépassé : ${what}`); }; // eslint-disable-line no-await-in-loop -- attente
const error = (code, message) => Object.assign(new Error(message), { code });
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// ordinateur, face à un serveur dont on choisit les réponses
let count = 0;
function pc({ words = [], never = [], session = {} } = {}) {
  count++;
  const file = path.join(TMP, `talk${count}.jsonl`), seen = [], told = [], on = {}; fs.writeFileSync(file, '{"a":1}\n');
  const s = { id: `s${count}`, name: 'Duo', cwd: TMP, claudeSessionId: CONV, pty: {}, status: 'idle', ...session }, sessions = new Map([[s.id, s]]), far = { state: 'home' }, answers = {};
  s.serverCopy = { id: 'w1', repos: [], conv: CONV, size: fs.statSync(file).size, ok: { files: [], words: [], company: false } };
  const ctx = {
    sessions, persist() { }, broadcast: m => told.push(m.what), publicView: x => x, hubNever: () => never, on: (ev, fn) => { on[ev] = fn; },
    pauseAndSave: async (x, o) => { assert.equal(o?.wait, false, 'jamais toute la synchro avant de partir'); seen.push('pause'); if (!x.stuck) x.pty = null; x.paused = true; }, restartSession: async x => { assert.ok(!x.onServer && !x.leaving, 'jamais deux Claude'); seen.push('restart'); x.pty = {}; },
  };
  const call = async (method, p, { body } = {}) => {
    const what = p.replace(/^\/api\/server\/(work\/\w+\/)?/, '').replace(/\?.*/, ''), b = Buffer.isBuffer(body) ? body.toString() : JSON.parse(body || '{}'); if (what !== 'homes') seen.push(what);
    far.last = { ...far.last, [what]: b };
    if (answers[what]) return answers[what](b);
    return what === 'homes' ? { sessions: { w1: { ...far } } } : {};
  };
  const kept = keepOnPc(ctx, { call, error, transcript: () => file, show() { }, busy: new Set(), copyOne: async () => ({}), words: () => words, sendPack: async (x, url, fill, ready) => { const pack = fs.mkdtempSync(path.join(TMP, 'p-')); await fill(pack); ready(); return call('POST', url, {}); } });
  return { s, file, seen, told, far, answers, kept, on, end: () => sessions.clear(), say: text => fs.appendFileSync(file, JSON.stringify({ text }) + '\n') };
}

test('ordinateur : la suite part seule ; mot à garder ou dépôt d’entreprise nouveaux, rien ne part tant que ce n’est pas permis', async () => {
  const a = pc({ words: ['zibeline'], never: ['hermine'] });
  a.say('bonjour'); await until(() => /bonjour/.test(a.far.last?.mirror || ''), 'la suite part');
  for (const [text, why] of [['une hermine', 'mot interdit'], ['une zibeline', 'mot interdit'], ['https://dev.azure.com/x', 'dépôt d’entreprise']]) {
    a.far.last.mirror = ''; a.say(text); await until(() => a.s.serverCopy.held === why, text); await sleep(120); assert.equal(a.far.last.mirror, '', `${text} : rien ne part`); // eslint-disable-line no-await-in-loop -- l'un après l'autre
    a.kept.allow(a.s); await until(() => a.far.last.mirror.includes(text), `${text} : permis`); assert.equal(a.s.serverCopy.held, undefined); // eslint-disable-line no-await-in-loop -- idem
  }
  a.end();
});
test('ordinateur : demandée, elle s’endort ici et part ; réponse perdue, elle ne repart ici que si le serveur dit ne pas l’avoir', async () => {
  const a = pc(); a.far.want = true; await until(() => a.s.onServer, 'partie'); assert.deepEqual(a.seen, ['pause', 'leave']); assert.equal(a.s.paused, true); assert.equal(a.s.serverCopy, undefined); assert.equal(a.s.leaving, undefined); a.end();
  // réponse perdue, mais elle a démarré là-bas
  const b = pc(); b.answers.leave = () => { b.far.state = 'here'; throw error(502, 'coupé'); }; b.far.want = true; await until(() => b.s.onServer, 'elle est là-bas'); assert.ok(!b.seen.includes('restart')); b.end();
  // serveur muet : elle attend, endormie ; puis il range encore ; puis il dit ne rien avoir
  const c = pc(); let mute = false; c.answers.homes = () => { if (mute) throw error(502, 'muet'); return { sessions: { w1: { state: c.far.state, want: c.far.want } } }; };
  c.answers.leave = () => { mute = true; throw error(502, 'coupé'); }; c.far.want = true; await until(() => mute, 'départ'); await sleep(200); assert.equal(c.s.leaving, 'ran'); assert.ok(!c.seen.includes('restart'), 'jamais relancée dans le doute');
  c.far.state = 'landing'; mute = false; await sleep(700); assert.ok(c.s.leaving && !c.seen.includes('restart'), 'le serveur range encore'); c.far = Object.assign(c.far, { state: 'home', want: false }); await until(() => c.seen.includes('restart'), 'relancée ici'); assert.equal(c.s.leaving, undefined); assert.ok(c.s.serverCopy); c.end();
});
test('ordinateur : jamais retirée pendant qu’on s’en sert ; un départ raté n’est pas retenté sans cesse', async () => {
  for (const [state, what] of [[{ status: 'working' }, 'works'], [{ status: 'attention' }, 'asks'], [{ draftLen: 3 }, 'types'], [{ bgShells: 1 }, 'bg']]) {
    const a = pc({ session: state }); a.far.want = true; await until(() => a.far.last?.homes?.busy?.w1 === what, what); await sleep(120); assert.ok(!a.s.onServer, what); // eslint-disable-line no-await-in-loop -- l'un après l'autre
    a.far.sure = true; await sleep(200); assert.equal(!!a.s.onServer, what !== 'works', `${what} : l’utilisateur insiste`); a.end(); // eslint-disable-line no-await-in-loop -- idem
  }
  const b = pc(); b.answers.leave = () => { throw error(502, 'non'); }; b.far.want = true; await until(() => b.seen.includes('restart'), 'refusée, repartie ici'); assert.ok(b.seen.includes('refuse')); await sleep(300); assert.equal(b.seen.filter(x => x === 'pause').length, 1, 'pas coupée sans cesse'); b.end();
  const c = pc({ session: { stuck: true } }); c.far.want = true; await until(() => c.seen.includes('refuse'), 'Claude ne s’arrête pas'); assert.ok(!c.seen.includes('leave'), 'la main ne part pas'); assert.ok(!c.s.onServer); c.end();
});
test('ordinateur : verrouillée, elle ne reste pas ailleurs ; plus gardée alors qu’elle a repris là-bas, rien n’y est arrêté', async () => {
  const a = pc(); a.s.lock = { x: 1 }; await until(() => !a.s.serverCopy, 'retirée'); assert.deepEqual(a.far.last.done, { copy: true, purge: true }); assert.ok(!a.seen.includes('mirror')); assert.ok(a.s.pty, 'elle continue ici'); a.end();
  const b = pc(); b.s.lock = { x: 1 }; b.on.removed(b.s); assert.deepEqual(b.far.last.done, { copy: true, purge: true }, 'fermée et verrouillée : sa copie part'); b.end();
  const c = pc(); c.answers.done = () => { throw error(502, 'la session a repris sur le serveur'); }; await c.kept.drop(c.s); assert.ok(c.s.onServer, 'la main est là-bas'); assert.equal(c.s.pty, null); c.end();
});
test('accord au fichier près : le même fichier changé, ou un autre, redemande', () => {
  const dir = path.join(TMP, 'depots'); fs.mkdirSync(path.join(dir, 'p'), { recursive: true }); fs.writeFileSync(path.join(dir, 'p', 'a.env'), 'X=1'); const w = [{ what: 'fichiers secrets', repo: 'p', files: ['a.env'] }], ok = sealsOf(w, dir);
  assert.deepEqual(sealsOf(w, dir), ok); fs.writeFileSync(path.join(dir, 'p', 'a.env'), 'X=2'); assert.notDeepEqual(sealsOf(w, dir), ok);
});

// serveur, face à un ordinateur dont on choisit les demandes
function server(works = {}) {
  const root = path.join(TMP, `projets${++count}`), routes = [], sessions = new Map(), started = []; fs.mkdirSync(path.join(root, '.recu-vieux'), { recursive: true });
  const talk = c => path.join(HOME, '.claude', 'projects', `x${count}`, `${c}.jsonl`), ctx = { sessions, persist() { }, broadcast() { }, publicView: s => s, on() { }, route: (m, re, fn) => routes.push([m, re, fn]), json: (res, code, body) => Object.assign(res, { code, body }), readBody: async req => JSON.parse(await new Response(Readable.toWeb(req)).text() || '{}'),
    transcriptPath: c => (fs.existsSync(talk(c)) ? talk(c) : ''), pauseAndSave: async s => { s.pty = null; }, restartSession: async s => { started.push(s.id); s.pty = {}; } };
  const home = keepOnServer(ctx, { works, save() { }, live: id => sessions.get(id), talkOf: s => s.claudeSessionId, root, error, receive: async () => ({ sent: {}, inside: '' }) });
  const ask = async (p, body = '') => { const url = new URL(p, 'http://x'), [, re, fn] = routes.find(r => r[1].test(url.pathname)), res = {}; await fn({ req: Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body && JSON.stringify(body))]), res, m: re.exec(url.pathname), url }); return res; };
  fs.mkdirSync(path.dirname(talk(CONV)), { recursive: true });
  return { root, sessions, started, home, ask, talk, works };
}
const mirror = (from, tail, more = '') => `/api/server/work/w1/mirror?conv=${CONV}&from=${from}&tail=${tail}${more}`;
test('serveur : envois coupés jetés au démarrage ; ordinateur cru présent le temps de repasser', () => {
  const works = { w1: { dir: '/x', repos: [], home: { name: 'PC', seen: 1, landing: true } } }, v = server(works); assert.deepEqual(fs.readdirSync(v.root), []); assert.ok(Date.now() - works.w1.home.seen < 1000); assert.equal(works.w1.home.landing, undefined);
});
test('serveur : discussion renvoyée depuis le début, l’ancienne reste entière jusqu’au bout ; conversation ouverte ici, refusée ; verrouillée, effacée', async () => {
  const works = { w1: { dir: path.join(TMP, 'w'), repos: [], home: { name: 'PC', seen: Date.now() } } }, v = server(works), s = { id: 'w1', name: 'Duo', claudeSessionId: CONV, homeOn: 'PC' }, f = v.talk(CONV); v.sessions.set('w1', s); fs.writeFileSync(f, 'ancienne\n');
  const one = Buffer.from('un\n'), two = Buffer.from('deux\n'), total = one.length + two.length;
  assert.equal((await v.ask(mirror(3, 'faux'), two)).code, 409); assert.equal((await v.ask(mirror(0, '', `&total=${total}`), one)).code, 200); assert.equal(fs.readFileSync(f, 'utf8'), 'ancienne\n', 'à moitié arrivée : rien ne change');
  assert.equal((await v.ask(mirror(one.length, tailHash(`${f}.arrive`, one.length), `&total=${total}`), two)).code, 200); assert.equal(fs.readFileSync(f, 'utf8'), 'un\ndeux\n'); assert.equal(fs.readdirSync(path.dirname(f)).filter(x => x.endsWith('.ancien')).length, 1);
  v.sessions.set('w2', { id: 'w2', claudeSessionId: AUTRE, pty: {} }); assert.equal((await v.ask(mirror(0, '').replace(CONV, AUTRE), one)).code, 409, 'ouverte ici dans une autre session');
  v.home.purge('w1'); assert.deepEqual(fs.readdirSync(path.dirname(f)), []);
});
test('serveur : ordinateur en train de la rendre, ni forcée ni annulée ; au milieu de quelque chose, l’utilisateur le sait ; éteint, il choisit', async () => {
  const works = { w1: { dir: path.join(TMP, 'w'), repos: [], home: { name: 'PC', seen: Date.now() } } }, v = server(works), s = { id: 'w1', name: 'Duo', claudeSessionId: CONV, homeOn: 'PC' }; v.sessions.set('w1', s);
  await v.ask('/api/server/homes', { ids: ['w1'], busy: { w1: 'asks' } }); assert.deepEqual((await v.ask('/api/server/home/w1', {})).body, { waiting: true, busy: 'asks' }); await v.ask('/api/server/home/w1', { sure: true }); assert.equal((await v.ask('/api/server/homes', { ids: ['w1', 'inconnue'] })).body.sessions.w1.sure, true);
  await v.ask('/api/server/homes', { ids: ['w1'], leaving: ['w1'] }); for (const b of [{ force: true }, { cancel: true }]) assert.deepEqual((await v.ask('/api/server/home/w1', b)).body, { waiting: true, moving: true }); // eslint-disable-line no-await-in-loop -- l'un après l'autre
  assert.deepEqual(v.started, []); await sleep(500); assert.equal((await v.ask('/api/server/home/w1', {})).body.off, true); assert.deepEqual(v.started, []); assert.equal((await v.ask('/api/server/home/w1', { force: true })).body.started, true); assert.deepEqual(v.started, ['w1']); assert.equal(works.w1.home, undefined);
});
test('message envoyé dès l’ouverture : il attend que Claude lise ses touches ; ce qui est tapé ensuite reste après lui', async () => {
  const { send, type } = require('../lib/typing'), out = [], s = { pty: { write: d => out.push(d) }, readyAt: Date.now() + 400 };
  send(s, 'bonjour'); type(s, 'x'); await sleep(200); assert.deepEqual(out, [], 'trop tôt'); await sleep(700); assert.deepEqual(out, ['\x1b[200~bonjour\x1b[201~', '\r', 'x']);
  out.length = 0; send(s, 'suite'); assert.deepEqual(out, ['\x1b[200~suite\x1b[201~'], 'ensuite : tout de suite');
});
test('deux messages coup sur coup : chacun a son Entrée, jamais collés en un seul', async () => {
  const { send } = require('../lib/typing'), out = [], s = { pty: { write: d => out.push(d) } };
  send(s, 'premier'); send(s, 'second'); await sleep(500); assert.deepEqual(out, ['\x1b[200~premier\x1b[201~', '\r', '\x1b[200~second\x1b[201~', '\r']);
  out.length = 0; send(s, 'perdu'); s.pty = { write: d => out.push(`neuf ${d}`) }; await sleep(300); assert.deepEqual(out, ['\x1b[200~perdu\x1b[201~'], 'Claude relancé entre-temps : rien d’écrit dans le nouveau'); send(s, 'après'); await sleep(300); // et sans attendre : la file de l'ancien n'efface pas ce message
  send(s, 'ancien'); const n = out.length; s.pty = { write: d => out.push(`tiers ${d}`) }; send(s, 'neuf'); await sleep(400); assert.deepEqual(out.slice(n), ['tiers \x1b[200~neuf\x1b[201~', 'tiers \r']); out.length = 3; assert.deepEqual(out.slice(1), ['neuf \x1b[200~après\x1b[201~', 'neuf \r']);
});
