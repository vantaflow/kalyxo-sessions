'use strict';
// Une session, deux ordinateurs du même compte, avec le VRAI Worker de synchro (wrangler dev en local) et le faux claude : jamais deux
// Claude, serveur coupé puis revenu, ordinateur éteint puis rallumé. Demande les dépendances de sync-worker (npm --prefix sync-worker ci).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..'), DIR = path.join(ROOT, 'sync-worker'), W = path.join(DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-tour-')), STATE = path.join(TMP, 'relais');
const PORT = 23500 + Math.floor(Math.random() * 2000), U = `http://127.0.0.1:${PORT + 2}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms, what) {
  let last; for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } }
  const seen = await Promise.all([A, B].map(async K => (await Promise.race([K.list(), sleep(2000).then(() => [])]).catch(() => [])).map(s => [s.name, s.alive, s.status, s.message, s.liveOn, s.queue?.map(q => q.text)])));
  throw new Error(`délai dépassé : ${what} (${JSON.stringify(last)?.slice(0, 300)}) ${JSON.stringify(seen).slice(0, 900)}`);
}
const stop = p => new Promise(r => { if (!p || p.exitCode !== null) return r(); p.once('exit', r); p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 5000).unref(); });

let relay = null, A, B;
async function startRelay() {
  relay = spawn(process.execPath, [W, 'dev', '--local', '--port', String(PORT + 2), '--ip', '127.0.0.1', '--persist-to', STATE, '--var', 'STORE:do', '--var', 'TURN_GONE_MS:2500', '--var', 'LIVE_QUIET_MS:3000', '--var', 'TURN_GONE_BUSY_MS:6000', '--var', 'GDRIVE_CLIENT_ID:', '--show-interactive-dev-session=false'], { cwd: DIR, stdio: 'ignore' });
  await until(async () => (await fetch(U + '/health')).ok, 60000, 'relais prêt');
}
async function kalyxo(name, n) {
  const base = path.join(TMP, name), dirs = { home: path.join(base, 'home'), data: path.join(base, 'data'), work: path.join(base, 'work') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const env = {
    ...process.env, CSM_SHARE_CONFIRM: '1', CSM_PORT: String(PORT + n), CSM_DATA: dirs.data, HOME: dirs.home, USERPROFILE: dirs.home, CSM_SECRETS_FILE_ONLY: '1', CSM_HARDWARE_FILE: path.join(base, 'materiel.txt'), CSM_SYNC_INTERVAL: '1500',
    CSM_MEM_DB: path.join(base, 'mem.db'), CSM_NO_PLUGIN_INSTALL: '1', CSM_NO_RTK: '1', CSM_SEMANTIC_FAKE: '1', CSM_WIPE_DEPS: path.join(__dirname, 'fake-wipe-deps.js'), CSM_WIPE_LOG: path.join(base, 'effacement.jsonl'),
    CSM_CLAUDE: process.execPath, CSM_CLAUDE_ARGS: `"${path.join(__dirname, 'fake-claude.js')}"`, CSM_TURN_HOLD_MS: '2000', CSM_SYNC_PING: '500', CSM_TURN_CALM_MS: '1500', CSM_TURN_IDLE_MS: '3000', CSM_TURN_PASS_MS: '700', CSM_TURN_BUSY_MS: '200', CSM_TURN_BACK_MS: '500', CSM_HANDOVER_DELAY: '600000',
  };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|AZURE_|SYSTEM_ACCESSTOKEN)/.test(k)) delete env[k];
  const url = `http://127.0.0.1:${PORT + n}`, K = { dirs, url, proc: null };
  K.start = async () => { K.proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: 'ignore' }); await until(async () => (await fetch(url + '/')).status === 200, 20000, name + ' prêt'); };
  K.raw = async (method, p, body, headers = {}) => {
    const bin = Buffer.isBuffer(body);
    const r = await fetch(url + p, { method, headers: { 'X-CSM-Token': fs.readFileSync(path.join(dirs.data, 'token'), 'utf8').trim(), 'content-type': bin ? 'application/octet-stream' : 'application/json', ...headers }, body: bin || body === undefined ? body : JSON.stringify(body) });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { } return { status: r.status, body: j, text };
  };
  K.api = async (...a) => { const r = await K.raw(...a); assert.ok(r.status < 400, `${name} ${a[0]} ${a[1]} → ${r.status} ${r.text.slice(0, 300)}`); return r.body; };
  K.list = async () => K.api('GET', '/api/sessions');
  await K.start();
  return K;
}

before(async () => {
  execFileSync(process.execPath, [W, 'd1', 'execute', 'csm-sync', '--local', '--persist-to', STATE, '--file', 'schema.sql'], { cwd: DIR, stdio: 'ignore' });
  await startRelay();
  [A, B] = await Promise.all([kalyxo('mac', 0), kalyxo('pc', 1)]);
  for (const K of [A, B]) await K.api('PUT', '/api/settings', { syncServer: U }); // jamais le vrai serveur
  const { code } = await A.api('POST', '/api/sync/code', {});
  await A.api('PUT', '/api/settings', { syncCode: code, syncMachine: 'mac' }); await B.api('PUT', '/api/settings', { syncCode: code, syncMachine: 'pc' });
  const both = async () => { for (const K of [A, B]) await K.api('POST', '/api/sync/now'); };
  await until(async () => { await both(); return (await A.api('GET', '/api/sync/machines')).machines.length === 2 && (await B.api('GET', '/api/sync/machines')).machines.length === 2; }, 12000, 'les deux se connaissent').catch(async e => { for (const K of [A, B]) console.log(JSON.stringify((await K.raw('POST', '/api/sync/now')).body).slice(0, 900)); throw e; });
});
after(async () => { await Promise.all([stop(A?.proc), stop(B?.proc), stop(relay)]); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); });

// conversation telle qu'écrite sur le disque de cette machine
const talk = K => {
  const root = path.join(K.dirs.home, '.claude', 'projects'), out = [];
  for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) for (const f of fs.readdirSync(path.join(root, d)).filter(x => x.endsWith('.jsonl'))) out.push(fs.readFileSync(path.join(root, d, f), 'utf8'));
  return out.join('\n');
};
const times = (text, w) => text.split('\n').filter(l => l.includes('"user"') && l.includes(w)).length;

test('une session, deux ordinateurs : jamais deux Claude, tout reprend seul', { timeout: 170000 }, async () => {
  assert.deepEqual((await A.api('GET', '/api/sync/machines')).machines.map(m => m.on), [true, true]);

  const both = async () => { for (const K of [A, B]) await K.api('POST', '/api/sync/now'); };
  const { id } = await A.api('POST', '/api/sessions', { cwd: A.dirs.work, name: 'partout' }), a = async () => (await A.list()).find(s => s.id === id), b = async () => (await B.list()).find(s => s.name === 'partout');
  await until(async () => (await a()).status === 'idle', 20000, 'prête'); await A.api('POST', `/api/sessions/${id}/chat`, { text: 'premier message' });
  await until(async () => times(talk(A), 'premier message') === 1 && (await a()).status === 'idle', 20000, 'premier tour');
  await until(async () => { await both(); return (await b()) && times(talk(B), 'premier message') === 1; }, 30000, 'arrivée sur le pc');
  await until(async () => (await a()).status === 'idle', 15000, 'tour pris');
  const bid = (await b()).id, idle = f => async () => { const s = await f(); return s.alive && s.status === 'idle'; }, never = []; // jamais les deux à la fois
  const watch = setInterval(async () => { try { const [x, y] = [await a(), await b()]; if (x.alive && y.alive) never.push([x.message, y.message]); } catch { /* machine arrêtée */ } }, 250);
  // écrire sur le pc prend la main ; écrire sur le mac la reprend ; la conversation suit, rien en double
  await B.api('POST', `/api/sessions/${bid}/chat`, { text: 'ecrit sur le pc' });
  await until(async () => times(talk(B), 'ecrit sur le pc') === 1 && await idle(b)(), 30000, 'le pc a la main'); assert.equal((await a()).alive, false, 'le mac est en lecture');
  assert.equal(times(talk(B), 'premier message'), 1); await until(async () => { await both(); return times(talk(A), 'ecrit sur le pc') === 1; }, 20000, 'vu sur le mac');
  await A.api('POST', `/api/sessions/${id}/chat`, { text: 'retour sur le mac' });
  await until(async () => times(talk(A), 'retour sur le mac') === 1 && await idle(a)(), 30000, 'le mac a la main'); assert.equal((await b()).alive, false);

  // lecteur : le pc affiche la session, il voit l'écran et la discussion du mac en direct, sans attendre la synchro
  const W = require('ws'), seen = []; let shown = '';
  const win = new W(`${B.url.replace('http', 'ws')}/ws?lazy=1&token=${fs.readFileSync(path.join(B.dirs.data, 'token'), 'utf8').trim()}`);
  win.on('message', d => { const m = JSON.parse(d); if (m.id === bid && m.t === 'clear') shown = ''; if (m.id === bid && (m.t === 'out' || m.t === 'replay')) shown = (m.t === 'replay' ? '' : shown) + m.d; if (m.t === 'session' && m.s.id === bid && m.s.far) seen.push(m.s.far.status); });
  await new Promise(r => win.on('open', r)); win.send(JSON.stringify({ t: 'sub', ids: [bid] }));
  await until(async () => (await b()).far?.on === 'mac' && shown.includes('retour sur le mac'), 20000, 'écran du mac vu sur le pc'); const t0 = Date.now();
  const LIVE = 'travail-long en direct'; // assez long pour que l'état « au travail » se voie
  await A.api('POST', `/api/sessions/${id}/chat`, { text: LIVE });
  await until(async () => shown.includes(`echo: ${LIVE}`), 12000, 'suite vue en direct'); assert.ok(Date.now() - t0 < 12000);
  await until(async () => (await B.api('GET', `/api/sessions/${bid}/chat`)).items.some(x => x.k === 'me' && x.text === LIVE), 8000, 'discussion lue là-bas');
  assert.ok(seen.includes('working'), 'état suivi'); assert.equal((await b()).alive, false);
  await until(async () => (await a()).status === 'idle', 15000, 'fini');

  // serveur coupé : le message attend, l'autre machine aussi ; au retour, il part seul, une fois, et une seule machine tourne
  await stop(relay); await sleep(2500);
  const kept = await A.api('POST', `/api/sessions/${id}/chat`, { text: 'pendant la coupure' }); assert.equal(kept.queued, true);
  await sleep(2500); assert.equal(times(talk(A), 'pendant la coupure'), 0, 'retenu'); assert.equal((await b()).alive, false);
  await startRelay();
  await until(async () => times(talk(A), 'pendant la coupure') === 1, 40000, 'envoyé au retour'); await sleep(1500);
  assert.equal(times(talk(A), 'pendant la coupure'), 1, 'une seule fois'); assert.equal((await b()).alive, false); assert.equal((await a()).alive, true);

  // le mac s'éteint : le pc continue avec toute la conversation ; rallumé, le mac ne relance pas la sienne et reçoit la suite
  await until(async () => (await a()).status === 'idle', 15000, 'au repos'); await stop(A.proc);
  await until(async () => { const s = await b(); if (!s.alive && s.status !== 'starting') await B.raw('POST', `/api/sessions/${bid}/restart`, {}); return s.alive && s.status === 'idle'; }, 40000, 'le pc prend la suite');
  assert.equal(times(talk(B), 'pendant la coupure'), 1, 'rien ne manque');
  await B.api('POST', `/api/sessions/${bid}/chat`, { text: 'suite du pc' }); await until(async () => times(talk(B), 'suite du pc') === 1 && (await b()).status === 'idle', 20000, 'suite');
  await A.start(); await until(async () => { await both(); return times(talk(A), 'suite du pc') === 1; }, 40000, 'la suite arrive sur le mac');
  assert.equal((await a()).alive, false, 'un seul Claude'); assert.equal((await b()).alive, true); assert.equal((await A.list()).filter(s => s.name.startsWith('partout')).length, 1, 'une seule session');
  win.close(); clearInterval(watch); assert.deepEqual(never, [], 'jamais deux Claude');
});

test('passage de main dans les pires moments : aucun message perdu ni doublé, jamais deux Claude', { timeout: 170000 }, async () => {
  const at = K => async () => (await K.list()).find(s => s.name === 'rude'), a = at(A), b = at(B), say = async (K, f, text) => K.api('POST', `/api/sessions/${(await f()).id}/chat`, { text });
  const both = async () => { for (const K of [A, B]) await K.raw('POST', '/api/sync/now'); }, idle = f => async () => { const s = await f(); return s?.alive && s.status === 'idle'; };
  const once = (K, ...words) => words.every(w => times(talk(K), w) === 1), never = [];
  await A.api('POST', '/api/sessions', { cwd: A.dirs.work, name: 'rude' }); await until(idle(a), 20000, 'prête'); await say(A, a, 'rude-un');
  await until(async () => { await both(); return once(B, 'rude-un'); }, 30000, 'arrivée sur le pc');
  let paused = false; const watch = setInterval(async () => { if (paused) return; try { const [x, y] = [await a(), await b()]; if (x.alive && y.alive && !paused) never.push(1); } catch { /* arrêtée */ } }, 250);

  // relancée sans rien écrire : Claude ajoute des lignes techniques, qui ne partent pas ; la main passe quand même, dans les deux sens
  await A.api('POST', `/api/sessions/${(await a()).id}/restart`, {}); await until(idle(a), 20000, 'relancée'); await say(B, b, 'rude-relance');
  await until(async () => once(B, 'rude-un', 'rude-relance') && await idle(b)(), 25000, 'main passée après une simple relance');
  await say(A, a, 'rude-retour'); await until(async () => once(A, 'rude-relance', 'rude-retour') && await idle(a)(), 25000, 'main revenue');

  // messages encore en file sur le mac quand le pc demande la main
  const { id } = await a(); await Promise.all([A.api('POST', `/api/sessions/${id}/queue`, { text: 'rude-file1' }), A.api('POST', `/api/sessions/${id}/queue`, { text: 'rude-file2' }), say(B, b, 'rude-pc')]);
  await until(async () => once(B, 'rude-un', 'rude-file1', 'rude-file2', 'rude-pc'), 40000, 'file du mac d’abord, puis le pc');

  // le pc est coupé net, puis rallumé : rien n'y tourne forcément, le mac peut quand même reprendre
  await until(idle(b), 15000, 'pc au repos'); await both(); B.proc.kill('SIGKILL'); await sleep(300); await B.start();
  await say(A, a, 'rude-apres-panne'); await until(async () => once(A, 'rude-file2', 'rude-pc', 'rude-apres-panne') && await idle(a)(), 45000, 'le mac reprend après la panne');

  // le mac s'endort (processus figé) ; le pc continue ; au réveil, un message écrit aussitôt sur le mac ne part pas dans l'ancien Claude
  await until(async () => { await both(); return once(B, 'rude-apres-panne'); }, 20000, 'à jour'); paused = true; A.proc.kill('SIGSTOP');
  await say(B, b, 'rude-pendant-veille'); await until(async () => once(B, 'rude-pendant-veille') && await idle(b)(), 40000, 'le pc continue');
  A.proc.kill('SIGCONT'); await say(A, a, 'rude-au-reveil');
  await until(async () => { await both(); return once(A, 'rude-un', 'rude-pendant-veille', 'rude-au-reveil') && await idle(a)(); }, 45000, 'réveil : la suite du pc, puis le message');
  await until(async () => { await both(); return once(B, 'rude-pendant-veille', 'rude-au-reveil'); }, 20000, 'pareil sur le pc');
  assert.equal((await b()).alive, false); clearInterval(watch); assert.deepEqual(never, []);
});

test('le mac dort, le pc travaille puis rend la session ; au réveil, la suite du pc n’est ni perdue ni recouverte', { timeout: 150000 }, async () => {
  const at = K => async () => (await K.list()).find(s => s.name === 'dort'), a = at(A), b = at(B), say = async (K, f, text) => K.api('POST', `/api/sessions/${(await f()).id}/chat`, { text });
  const both = async () => { for (const K of [A, B]) await K.raw('POST', '/api/sync/now'); }, idle = f => async () => { const s = await f(); return s?.alive && s.status === 'idle'; }, once = (K, ...words) => words.every(w => times(talk(K), w) === 1);
  await A.api('POST', '/api/sessions', { cwd: A.dirs.work, name: 'dort' }); await until(idle(a), 20000, 'prête'); await say(A, a, 'dort-un'); await until(async () => { await both(); return once(B, 'dort-un') && await idle(a)(); }, 30000, 'arrivée sur le pc');
  A.proc.kill('SIGSTOP'); await say(B, b, 'dort-pc'); await until(async () => once(B, 'dort-pc') && await idle(b)(), 40000, 'le pc continue'); await sleep(1200); await until(idle(b), 15000, 'pc au repos'); await B.raw('POST', '/api/sync/now');
  await B.api('POST', `/api/sessions/${(await b()).id}/sleep`, {}); await until(async () => !(await b()).alive, 15000, 'en veille sur le pc'); await sleep(7000); // le tour est rendu
  A.proc.kill('SIGCONT'); await say(A, a, 'dort-reveil');
  await until(async () => { await both(); return once(A, 'dort-un', 'dort-pc', 'dort-reveil') && await idle(a)(); }, 45000, 'la suite du pc, puis le message');
  await until(async () => { await both(); return once(B, 'dort-un', 'dort-pc', 'dort-reveil'); }, 20000, 'pareil sur le pc');
});
