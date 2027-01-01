'use strict';
// Espaces d'autres personnes (session-server/) : porte à plusieurs adresses, programme qui crée et ferme les espaces, attente des mises à jour.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawnSync } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const { createPorte, readSpaces } = require('../session-server/porte');
const { createEspaces, createNames, capacity, steady, IDLE_MS, STEADY } = require('../session-server/espaces');
const { othersOf } = require('../session-server/enligne');

const LOGIN = 'https://compte.exemple.test', APP = 'https://app.exemple.test', APP2 = 'https://app2.exemple.test', APP3 = 'https://app3.exemple.test';
const MOI = 'a'.repeat(64), LEA = 'b'.repeat(64), SAM = 'd'.repeat(64), SANS = 'e'.repeat(64), sha = s => crypto.createHash('sha256').update(s).digest('hex');
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port))), sleep = ms => new Promise(r => { setTimeout(r, ms); });
let dir, sync, porte, port, ports, servers, accounts, down = false, table, opts;
const kalyxo = name => { const s = http.createServer((q, r) => r.end(name)); new WebSocketServer({ server: s }).on('connection', ws => { ws.on('error', () => { }); ws.on('message', m => ws.send(name + ' ' + m)); }); return s; };
const reset = () => { accounts = { [sha(MOI)]: { on: true, owner: true }, [sha(LEA)]: { on: true, owner: false, place: true }, [sha(SAM)]: { on: true, owner: false, place: true }, [sha(SANS)]: { on: true, owner: false, place: false } }; };
const espace = (key, app, p) => ({ k: sha(key), app, host: '127.0.0.1', port: p });
const write = l => fs.writeFileSync(table, JSON.stringify({ espaces: l }));

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'espaces-')); table = path.join(dir, 'espaces.json'); reset();
  servers = ['moi', 'lea', 'sam'].map(kalyxo); ports = await Promise.all(servers.map(listen));
  sync = http.createServer((q, r) => { let b = ''; q.on('data', c => { b += c; }); q.on('end', () => { if (down) return r.writeHead(500).end(); if (q.url === '/porte/compte') { const a = accounts[JSON.parse(b).space]; r.writeHead(a ? 200 : 404); return r.end(JSON.stringify(a || {})); } r.writeHead(accounts[sha(String(q.headers.authorization).slice(7))] ? 200 : 401); return r.end('{}'); }); });
  fs.writeFileSync(path.join(dir, 'cles'), sha(MOI) + '\n'); write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]);
  opts = { parts: { entries: 500 }, loginUrl: LOGIN, appUrl: APP, checkUrl: `http://127.0.0.1:${await listen(sync)}/memory/status`, keysFile: path.join(dir, 'cles'), spacesFile: table, stateFile: path.join(dir, 'acces.json'), upstreamHost: '127.0.0.1', upstreamPort: ports[0], iconFile: path.join(__dirname, '..', 'public', 'icon.png'), sweepMs: 40 };
  porte = createPorte(opts); port = await listen(porte);
});
after(() => { for (const s of [porte, sync, ...servers]) { s.closeAllConnections(); s.close(); } fs.rmSync(dir, { recursive: true, force: true }); });

const ask = (base, method, p, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: new URL(base).host, ...headers } }, res => { let b = ''; res.on('data', c => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); });
  r.on('error', reject); r.end(body);
});
let ip = 0;
const post = (action, key, from = `192.0.2.${++ip % 250}`) => ask(LOGIN, 'POST', '/serveur/' + action, { headers: { origin: LOGIN, 'x-real-ip': from }, body: JSON.stringify({ key }) });
const ticket = async key => { const r = await post('entrer', key), u = JSON.parse(r.body).url; assert.ok(u, `entrée refusée : ${r.status} ${r.body}`); return new URL(u); };
const enter = async key => { const u = await ticket(key), e = await ask(u.origin, 'GET', u.pathname + u.search); return e.headers['set-cookie'][0].split(';')[0]; };
const get = async (base, cookie, p = '/', headers = {}) => { const r = await ask(base, 'GET', p, { headers: { cookie, ...headers } }); return r.status === 200 ? r.body : r.status; };
const socket = (base, cookie, origin = base) => new Promise(resolve => { const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=x`, { headers: { host: new URL(base).host, cookie }, origin }); ws.on('open', () => resolve(ws)); ws.on('error', () => resolve(null)); });
const closed = ws => new Promise(r => { ws.once('close', r); });

test('deux codes : chacun arrive dans son espace, à son adresse ; cookie et billet ne valent rien ailleurs', async () => {
  for (const [key, base, name] of [[MOI, APP, 'moi'], [LEA, APP2, 'lea'], [SAM, APP3, 'sam']]) {
    assert.equal((await ticket(key)).origin, base); const c = await enter(key); assert.equal(await get(base, c), name);
    for (const other of [APP, APP2, APP3].filter(x => x !== base)) { assert.equal(await get(other, c, '/api/sessions'), 401, `${name} → ${other}`); assert.equal(await socket(other, c), null); }
    const u = await ticket(key), wrong = base === APP ? APP2 : APP; const r = await ask(wrong, 'GET', u.pathname + u.search); assert.equal(r.status, 302); assert.equal(r.headers['set-cookie'], undefined); assert.ok(r.headers.location.startsWith(LOGIN));
    assert.equal((await ask(base, 'GET', u.pathname + u.search)).headers['set-cookie'], undefined, 'billet usé par l’essai');
  }
});
test('temps réel : seulement chez soi, et depuis sa propre adresse', async () => {
  const c = await enter(LEA); assert.equal(await socket(APP2, c, APP), null); assert.equal(await socket(APP2, c, APP3), null);
  const ws = await socket(APP2, c); ws.send('ici'); assert.equal(String(await new Promise(r => { ws.once('message', r); })), 'lea ici'); ws.close();
});
test('« fermer tous les accès » : ceux de cette personne seulement, connexions et billets compris', async () => {
  const mine = await enter(MOI), hers = await enter(LEA), his = await enter(SAM), a = await socket(APP, mine), b = await socket(APP2, hers), pending = await ticket(LEA), kept = await ticket(MOI), end = closed(b);
  assert.equal((await post('fermer', LEA)).status, 200); await end; assert.equal(await get(APP2, hers, '/api/x'), 401); assert.equal((await ask(APP2, 'GET', pending.pathname + pending.search)).headers['set-cookie'], undefined);
  assert.equal(await get(APP, mine), 'moi'); assert.equal(await get(APP3, his), 'sam'); assert.equal(a.readyState, WebSocket.OPEN); assert.ok((await ask(APP, 'GET', kept.pathname + kept.search)).headers['set-cookie']);
  const again = await enter(LEA), end2 = closed(a); await post('fermer', MOI); await end2; assert.equal(await get(APP, mine, '/api/x'), 401); assert.equal(await get(APP2, again), 'lea'); assert.equal(await get(APP3, his), 'sam');
});
test('autre adresse du serveur : ni lecture en douce, ni écriture, ni cadre ; un lien ouvert marche', async () => {
  for (const [key, base, name, sister] of [[MOI, APP, 'moi', APP2], [LEA, APP2, 'lea', APP]]) {
    const c = await enter(key), from = (site, mode, dest) => ({ 'sec-fetch-site': site, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest });
    for (const s of ['same-site', 'cross-site']) { assert.equal(await get(base, c, '/api/sessions', from(s, 'no-cors', 'image')), 403); assert.equal(await get(base, c, '/', from(s, 'navigate', 'iframe')), 403); assert.equal(await get(base, c, '/', from(s, 'navigate', 'document')), name); }
    assert.equal(await get(base, c, '/fichiers', from('same-site', 'navigate', 'iframe')), name, 'cadre de Mon compte'); assert.equal(await get(base, c, '/api/sessions', from('same-origin', 'cors', 'empty')), name);
    assert.equal((await ask(base, 'POST', '/api/x', { headers: { cookie: c, ...from('same-site', 'cors', 'empty') } })).status, 403); assert.equal((await ask(base, 'POST', '/api/x', { headers: { cookie: c, origin: sister } })).status, 403); assert.equal((await ask(base, 'POST', '/api/x', { headers: { cookie: c, origin: base } })).status, 200);
  }
});
test('sans place : refusée ; place accordée mais espace pas prêt : « préparation », jamais chez le propriétaire', async () => {
  assert.equal((await post('entrer', SANS)).status, 403); assert.equal((await post('entrer', 'c'.repeat(64))).status, 403, 'inconnu');
  write([espace(SAM, APP3, ports[2])]); const r = await post('entrer', LEA); assert.equal(r.status, 409); assert.equal(JSON.parse(r.body).error, 'preparation'); assert.equal((await ask(APP2, 'GET', '/')).status, 421);
  write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]); down = true; try { assert.equal((await post('entrer', LEA)).status, 503); } finally { down = false; }
});
test('place retirée, option éteinte, code changé ou espace réattribué : accès et connexions fermés, celui du propriétaire jamais', async () => {
  const mine = await enter(MOI), steps = [() => { accounts[sha(LEA)].place = false; }, () => write([espace(SAM, APP3, ports[2])]), () => write([espace(SANS, APP2, ports[1])]), () => { accounts[sha(LEA)] = { on: false, owner: false, place: false }; }, () => { accounts[sha(LEA)] = { on: true, owner: true, place: true }; }];
  for (const go of steps) { const c = await enter(LEA), ws = await socket(APP2, c), end = closed(ws); await sleep(100); assert.equal(await get(APP2, c), 'lea'); go(); await end; assert.notEqual(await get(APP2, c, '/api/x'), 'lea'); assert.equal(await get(APP, mine), 'moi'); reset(); write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]); }
  const c = await enter(LEA); down = true; await sleep(150); down = false; assert.equal(await get(APP2, c), 'lea', 'synchro muette : rien n’est fermé');
});
test('table des espaces : doublon, clé ou adresse du propriétaire, ligne illisible : refus, jamais l’espace du propriétaire', () => {
  const ok = { k: '1'.repeat(64), app: APP2, host: '10.77.1.2', port: 7892 }, two = { k: '2'.repeat(64), app: APP3, host: '10.77.2.2', port: 7892 }, r = (l, ...a) => readSpaces(JSON.stringify({ espaces: l }), ...a).map(x => x.name);
  assert.deepEqual(r([ok, two]), ['app2.exemple.test', 'app3.exemple.test']);
  assert.deepEqual(r([ok, { ...two, k: ok.k }]), []); assert.deepEqual(r([ok, { ...two, app: ok.app }]), []); assert.deepEqual(r([ok, { ...two, host: ok.host }]), []);
  assert.deepEqual(r([ok, two], [ok.k]), ['app3.exemple.test']); assert.deepEqual(r([ok, two], [], ['app2.exemple.test']), ['app3.exemple.test']);
  for (const bad of [{ k: 'x' }, { app: 'http://app2.exemple.test' }, { app: APP2 + '/x' }, { host: '192.0.2.1' }, { host: '10.77.1.999' }, { host: 'exemple.test' }, { port: 0 }, { port: '7892' }]) assert.deepEqual(r([{ ...ok, ...bad }]), [], JSON.stringify(bad));
  for (const t of ['', '{', '[]', 'null', '{"espaces":{}}', '{"espaces":[null,1]}']) assert.deepEqual(readSpaces(t), [], t);
});
test('le code du propriétaire mène chez lui même si la table le cite ; ses 50 accès et ceux d’une autre personne ne se poussent pas', async () => {
  write([espace(MOI, APP2, ports[1]), espace(SAM, APP3, ports[2])]); assert.equal((await ticket(MOI)).origin, APP); assert.equal((await ask(APP2, 'GET', '/')).status, 421);
  write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]); const mine = await enter(MOI); let first = ''; for (let i = 0; i < 52; i++) { const c = await enter(LEA); first ||= c; }
  assert.equal(await get(APP, mine), 'moi'); assert.equal(await get(APP2, first, '/api/x'), 401);
});
test('essais comptés par adresse Internet : partagés dans une même maison', async () => { for (let i = 0; i < 10; i++) await post('entrer', 'c'.repeat(64), '198.51.100.7'); assert.equal((await post('entrer', LEA, '198.51.100.7')).status, 429); assert.equal((await post('entrer', LEA, '198.51.100.8')).status, 200); });
test('sans fichier d’espaces : comme avant, y compris pour une lecture venue d’une adresse voisine', async () => {
  const old = createPorte({ ...opts, spacesFile: undefined, stateFile: path.join(dir, 'acces-seul.json') }), keep = port; port = await listen(old);
  try { const c = await enter(MOI); assert.equal(await get(APP, c, '/api/x', { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' }), 'moi'); assert.equal((await post('entrer', LEA)).status, 409); assert.equal((await ask(APP2, 'GET', '/')).status, 421); assert.doesNotMatch(fs.readFileSync(path.join(dir, 'acces-seul.json'), 'utf8'), /"h"/); } finally { old.closeAllConnections(); old.close(); port = keep; }
});

// demande brute sur une connexion gardée ouverte, comme le fait un serveur web : tout ce qui revient
const raw = (host, cookie, extra, ms = 400) => new Promise(resolve => { const c = require('net').connect(port, '127.0.0.1'); let b = ''; c.on('data', d => { b += d; }); c.on('error', () => { }); c.write(`GET /ws?token=x HTTP/1.1\r\nHost: ${new URL(host).host}\r\nOrigin: ${host}\r\nCookie: ${cookie}\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${extra}\r\n\r\n`); let shut = false; c.on('close', () => { shut = true; }); setTimeout(() => { if (!shut) c.write('GET /secret HTTP/1.1\r\nHost: autre.test\r\nCookie: du-proprietaire\r\n\r\n'); setTimeout(() => { c.destroy(); resolve({ text: b, shut }); }, 150); }, ms); });
test('SEC-1 : espace qui répond autre chose qu’un vrai accord WebSocket : 502, connexion fermée, rien de la demande suivante ne lui parvient', async () => {
  const got = [], answers = ['HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok', 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: faux\r\n\r\n', 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: foo\r\nConnection: Upgrade\r\n\r\n', 'n’importe quoi\r\n\r\n']; let n = 0;
  const bad = require('net').createServer(c => { c.on('error', () => { }); c.on('data', d => { got.push(String(d)); c.write(answers[n]); }); }), p = await listen(bad); write([espace(LEA, APP2, p), espace(SAM, APP3, ports[2])]);
  try {
    const c = await enter(LEA); for (n = 0; n < answers.length; n++) { const r = await raw(APP2, c, 'Upgrade: websocket'); assert.match(r.text, /^HTTP\/1\.1 502 /, answers[n]); assert.match(r.text, /Connection: close/); assert.ok(r.shut, 'fermée'); }
    assert.ok(!got.join('').includes('/secret') && !got.join('').includes('du-proprietaire')); const before = got.length;
    for (const u of ['Upgrade: foo', 'Upgrade: h2c', 'Upgrade: websocket, foo']) { const r = await raw(APP2, c, u); assert.match(r.text, /^HTTP\/1\.1 403 /, u); assert.ok(r.shut); } assert.equal(got.length, before, 'jamais transmise');
  } finally { bad.close(); write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]); }
  const mine = await enter(MOI); assert.match((await raw(APP, mine, 'Upgrade: foo')).text, /^HTTP\/1\.1 403 /, 'le propriétaire aussi'); const ok = await raw(APP, mine, 'Upgrade: websocket', 100); assert.match(ok.text, /^HTTP\/1\.1 101 [\s\S]*s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
});
test('SEC-6 et SEC-10 : espace d’une autre personne muet sans accès ouvert ; adresse reprise : restes du navigateur effacés à l’entrée', async () => {
  let asked = 0; const quiet = http.createServer((q, r) => { asked++; r.end('page'); }), p = await listen(quiet), link = '/partage/' + 'a'.repeat(48); write([{ ...espace(LEA, APP2, p), reprise: true }, espace(SAM, APP3, ports[2])]);
  try {
    const i = await ask(APP2, 'GET', '/icon.png'); assert.equal(i.status, 200); assert.equal(i.headers['content-type'], 'image/png'); assert.equal((await ask(APP2, 'GET', link)).status, 401); assert.equal((await ask(APP2, 'GET', '/')).status, 302); assert.equal(asked, 0, 'jamais réveillé par un inconnu');
    const u = await ticket(LEA), e = await ask(APP2, 'GET', u.pathname + u.search); assert.equal(e.headers['clear-site-data'], '"cache", "storage"'); assert.equal(await get(APP2, e.headers['set-cookie'][0].split(';')[0], link), 'page'); const m = await ticket(MOI); assert.equal((await ask(APP, 'GET', m.pathname + m.search)).headers['clear-site-data'], undefined);
    assert.equal((await ask(APP, 'GET', link)).body, 'moi', 'lien direct du propriétaire inchangé'); assert.equal((await ask(APP, 'GET', '/icon.png')).body, 'moi');
  } finally { quiet.closeAllConnections(); quiet.close(); write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]); }
});

// ---------------------------------------------------------------- programme des espaces : faux système, vraies décisions
const DOM = 'exemple.test', named = { [`${'1'.repeat(24)}`]: 'app2', [`${'2'.repeat(24)}`]: 'app3', [`${'3'.repeat(24)}`]: 'app4' };
async function bench({ mem = 5000, disk = 40, fail = () => false, ...more } = {}) {
  const base = fs.mkdtempSync(path.join(dir, 'prog-')), p = n => path.join(base, n), B = { calls: [], users: new Set(), active: new Set(), busy: new Set(), mounts: new Set(), umountFails: false, live: true, wild: '', taken: [], away: [], clock: 1e12, mem, used: 0, units: {}, slice: 2048, disk, fail, on: true, list: [], accounts: {}, reports: [], muet: false };
  for (const d of ['etat', 'root/images', 'etc/coffre', 'porte']) fs.mkdirSync(p(d), { recursive: true }); fs.writeFileSync(p('claude'), ''); fs.writeFileSync(p('cles'), sha(MOI));
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', c => { b += c; }); q.on('end', () => { b = JSON.parse(b); if (q.url === '/porte/espaces') { if (B.muet || q.headers.authorization !== 'Bearer cle') return r.writeHead(500).end(); B.reports.push(b); return r.end(JSON.stringify(B.on ? { on: true, max: 2, list: B.list, wish: B.wish || [] } : { on: false, max: 2, list: [] })); } const a = B.accounts[b.space]; r.writeHead(a === undefined ? 500 : 200); return r.end(JSON.stringify(a || {})); }); });
  const sh = (cmd, args) => {
    const line = [cmd, ...args].join(' '); B.calls.push(line); if (B.fail(line)) throw new Error('raté : ' + line.slice(0, 60));
    if (cmd === 'getent') { if (!B.users.has(args[1])) throw new Error('absent'); return ''; } if (cmd === 'useradd') B.users.add(args.at(-1)); if (cmd === 'userdel') B.users.delete(args[0]);
    if (cmd === 'fallocate') fs.writeFileSync(args[2], 'disque'); if (cmd === 'systemd-creds') fs.writeFileSync(args.at(-1), 'x');
    if (cmd === 'systemctl' && args[0] === 'show') { const u = args.at(-1), max = u === 'kalyxo-espaces.slice' ? B.slice : B.units[u]; return `LoadState=${max === undefined ? 'not-found' : 'loaded'}\nMemoryMax=${Number.isFinite(max) ? max * 1048576 : 'infinity'}\nControlGroup=/${u}\n`; }
    if (cmd === 'systemctl' && args[0] === 'set-property') { B.slice = Number(/MemoryMax=(\d+)M/.exec(line)[1]); return ''; }
    if (cmd === 'systemctl') { const units = args.filter(x => x.startsWith('kalyxo-')); if (args[0] === 'is-active') { if (!B.active.has(units[0])) throw new Error('inactive'); return 'active\n'; } for (const u of units) if (['start', 'enable', 'restart'].includes(args[0])) B.active.add(u); else B.active.delete(u); }
    if (cmd === 'mountpoint') { if (!B.mounts.has(args.at(-1))) throw new Error('pas monté'); return ''; } for (const u of args.filter(x => cmd === 'systemctl' && /-disque@/.test(x))) { const at = path.join(p('root'), /@(\d+)/.exec(u)[1]); if (args[0] === 'start') B.mounts.add(at); else if (args[0] === 'stop' && !B.umountFails) B.mounts.delete(at); }
    if (cmd === 'nsenter') return args.at(-1) === 'attendre' ? 'pret' : B.busy.has(args[0].split('netns/espace')[1]) ? 'oui' : 'non';
    return '';
  };
  const url = `http://127.0.0.1:${await listen(srv)}`, prog = createEspaces({ state: p('etat'), sync: url, key: 'cle', keysFile: p('cles'), table: p('porte/espaces.json'), loginUrl: LOGIN, domain: DOM, names: { taken: () => B.taken, wild: async () => B.wild, ip: () => '203.0.113.9', check: async l => ({ clear: l.filter(n => !B.away.includes(n)), away: l.filter(n => B.away.includes(n)) }) }, live: async app => { B.calls.push('visite ' + app); return B.live; }, ...more, root: p('root'), etc: p('etc'), claude: p('claude'), gateGroup: 'porte', reserve: ['kalyxo.service', 'csm-sync.service'], heldMb: g => (g === '/kalyxo-espaces.slice' ? B.used : 500), sh, now: () => B.clock, freeMb: () => B.mem, diskGb: () => B.disk });
  Object.assign(B, { p, pass: prog.pass, state: prog.read, table: () => { try { return JSON.parse(fs.readFileSync(p('porte/espaces.json'), 'utf8')).espaces; } catch { return null; } }, stop: () => { srv.closeAllConnections(); srv.close(); },
    add: (space, ref, host = named[ref]) => { B.list.push({ space, ref, host }); B.accounts[space] = { on: true, owner: false, place: true }; } });
  return B;
}
const R1 = '1'.repeat(24), R2 = '2'.repeat(24), R3 = '3'.repeat(24), K = n => String(n).repeat(64);
test('création : compte, disque, réseau, coffre et service à elle ; la porte ne l’apprend qu’à la fin ; rien refait au passage suivant', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); let early; B.fail = l => { if (/^nsenter.*attendre/.test(l)) early = B.table(); return false; };
  await B.pass(); assert.equal(early, null, 'table écrite après la réponse de Kalyxo'); assert.deepEqual(B.table(), [{ k: K(4), app: APP2, host: '10.77.1.2', port: 7892 }]); assert.ok(B.users.has('kalyxo-e1')); assert.equal(fs.readFileSync(B.p('etc/1.env'), 'utf8'), `KALYXO_URL=${APP2}\nKALYXO_COMPTE=${LOGIN}/\n`);
  assert.ok(B.calls.some(l => /^fallocate -l 10G/.test(l))); assert.ok(B.calls.filter(l => l.startsWith('nsenter')).every(l => l.includes('--reuid=65534') && l.includes('--no-new-privs')), 'jamais interrogé avec les droits de root'); assert.deepEqual(B.reports.at(-1).spaces, [{ ref: R1, host: 'app2', state: 'pret' }]);
  const n = B.calls.length; await B.pass(); assert.ok(!B.calls.slice(n).some(l => /^(useradd|fallocate|mkfs|systemd-creds|userdel)/.test(l)));
});
test('création ratée à chaque étape : tout est défait, l’erreur est dite, nouvel essai plus tard', async t => {
  for (const step of [/^useradd/, /^fallocate/, /^mkfs/, /start kalyxo-espace-disque/, /^install/, /^systemd-creds/, /enable --now kalyxo-espace-reseau/, /enable --now kalyxo-espace-relais/, /start kalyxo-espace@/, /^nsenter.*attendre/]) {
    const B = await bench({ fail: l => step.test(l) }); t.after(B.stop); B.add(K(4), R1); await B.pass();
    assert.deepEqual(B.state().slots, [], String(step)); assert.equal(B.users.size, 0, String(step)); assert.deepEqual(fs.readdirSync(B.p('root/images')), []); assert.deepEqual(fs.readdirSync(B.p('root')), ['images']); assert.deepEqual(fs.readdirSync(B.p('etc')), ['coffre']); assert.deepEqual(fs.readdirSync(B.p('etc/coffre')), []); assert.equal([...B.active].filter(u => !u.includes('is-active')).length, 0, String(step)); assert.deepEqual(B.table(), []);
    assert.equal(B.reports.at(-1).spaces[0].state, 'erreur'); const n = B.calls.length; await B.pass(); assert.ok(!B.calls.slice(n).some(l => l.startsWith('useradd')), 'pas tout de suite'); B.fail = () => false; B.clock += 6 * 60e3; await B.pass(); assert.equal(B.state().slots[0].state, 'pret');
  }
});
test('coupé en pleine création : défait au passage suivant, puis refait', async t => {
  const B = await bench(); t.after(B.stop); B.users.add('kalyxo-e1'); fs.writeFileSync(B.p('root/images/1.img'), 'à moitié'); fs.writeFileSync(B.p('etat/etat.json'), JSON.stringify({ slots: [{ n: 1, ref: R1, space: K(4), app: APP2, state: 'creation' }], failed: [] })); B.add(K(4), R1);
  await B.pass(); assert.ok(B.calls.includes('userdel kalyxo-e1')); assert.equal(B.state().slots[0].state, 'pret'); assert.equal(B.table().length, 1);
});
test('retirée ou option éteinte : fermée, données gardées ; rouverte au même endroit ; jamais donnée à quelqu’un d’autre', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); fs.writeFileSync(B.p('root/images/1.img'), 'travail de Léa'); B.on = false; await B.pass();
  assert.deepEqual(B.table(), []); assert.equal(B.active.size, 0); assert.equal(fs.readFileSync(B.p('root/images/1.img'), 'utf8'), 'travail de Léa'); assert.ok(B.users.has('kalyxo-e1')); assert.deepEqual(B.reports.at(-1).kept, [{ n: 1, since: B.clock }]); assert.ok(!B.calls.some(l => /^(userdel|rm|mkfs.*1\.img.*){2}/.test(l)));
  B.on = true; const n = B.calls.length; await B.pass(); assert.equal(B.table()[0].host, '10.77.1.2'); assert.ok(!B.calls.slice(n).some(l => /^(useradd|fallocate|mkfs)/.test(l))); assert.equal(fs.readFileSync(B.p('root/images/1.img'), 'utf8'), 'travail de Léa');
  B.list = []; B.add(K(5), R2); await B.pass(); assert.equal(B.state().slots.find(x => x.ref === R1).state, 'ferme'); assert.equal(B.table()[0].host, '10.77.2.2', 'autre numéro'); assert.equal(fs.readFileSync(B.p('root/images/1.img'), 'utf8'), 'travail de Léa');
});
test('ne croit pas la liste : propriétaire, compte fermé ou sans place, doublon, forme douteuse ; jamais plus d’espaces que le serveur ne peut en tenir', async t => {
  const B = await bench({ mem: 3100 }); t.after(B.stop); for (const [k, r] of [[sha(MOI), R1], [K(4), R1], [K(5), R2], [K(6), R3], ['../x', R1], [K(7), 'x; rm -rf /']]) B.add(k, r); B.accounts[K(4)] = { on: true, owner: true, place: true }; B.accounts[K(5)] = { on: false, owner: false, place: true };
  await B.pass(); assert.deepEqual(B.table().map(x => x.k), [K(6)]); assert.ok(!B.calls.some(l => l.includes('rm -rf')));
  B.list = []; for (const [k, r] of [[K(6), R3], [K(8), R1], [K(9), R2]]) B.add(k, r); await B.pass(); assert.equal(B.table().length, 2);
});
test('synchro muette ou réponse incertaine : rien n’ouvre, rien ne ferme ; code de synchro changé : l’espace suit', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); const was = B.table(); B.muet = true; await B.pass(); assert.deepEqual(B.table(), was); B.muet = false; delete B.accounts[K(4)]; await B.pass(); assert.deepEqual(B.table(), was);
  B.list = []; B.add(K(5), R1); await B.pass(); assert.deepEqual(B.table(), [{ ...was[0], k: K(5) }]); assert.equal(B.state().slots.length, 1);
});
test('pas assez de mémoire ou de disque : pas créée, avec l’explication', async t => {
  for (const [o, re] of [[{ mem: 900 }, /mémoire insuffisante : 900 Mo/], [{ disk: 12 }, /disque insuffisant : 12 Go/]]) { const B = await bench(o); t.after(B.stop); B.add(K(4), R1); await B.pass(); assert.match(B.reports.at(-1).spaces[0].error, re); assert.equal(B.users.size, 0); }
});
test('au repos : endormie après 30 minutes sans connexion ni travail, relancée par sa prise', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); const app = 'kalyxo-espace@1.service', later = async ms => { B.clock += ms; await B.pass(); };
  B.busy.add('1'); await later(IDLE_MS * 2); assert.ok(B.active.has(app), 'une session travaille'); B.busy.clear(); B.active.add('kalyxo-espace-relais@1.service'); await later(IDLE_MS * 2); assert.ok(B.active.has(app), 'page ouverte'); B.active.delete('kalyxo-espace-relais@1.service');
  await later(1000); await later(IDLE_MS - 1000); assert.ok(B.active.has(app)); await later(2000); assert.ok(!B.active.has(app)); assert.ok(B.active.has('kalyxo-espace-relais@1.socket'), 'prise gardée'); assert.equal(B.table().length, 1, 'toujours connue de la porte');
});
test('SEC-9 : arrêt à moitié raté : repris à chaque passage, dit une seule fois ; rappel à 30 jours, sans rien effacer', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); let jam = true; B.fail = l => jam && /^systemctl stop .*kalyxo-espace@1/.test(l); B.on = false; await B.pass(); await B.pass(); await B.pass();
  const said = re => B.calls.filter(l => l.startsWith('/usr/local/sbin/csm-dire') && re.test(l)).length; assert.deepEqual(B.table(), [], 'la porte l’a oublié tout de suite'); assert.ok(B.active.has('kalyxo-espace@1.service')); assert.equal(said(/ne s’arrête pas/), 1); assert.equal(B.reports.at(-1).kept[0].stuck, true);
  jam = false; await B.pass(); assert.equal(B.active.size, 0); assert.equal(B.reports.at(-1).kept[0].stuck, undefined); assert.equal(said(/encore gardées/), 0);
  B.clock += 31 * 864e5; await B.pass(); await B.pass(); assert.equal(said(/encore gardées/), 1); assert.ok(fs.existsSync(B.p('root/images/1.img'))); assert.ok(B.users.has('kalyxo-e1'));
});
test('SEC-10 : adresse choisie ; donnée ensuite à quelqu’un d’autre, la porte le sait, et le signal reste', async t => {
  const B = await bench(); t.after(B.stop); const now = () => B.table().map(x => [x.app, x.reprise === true]), LEA_URL = `https://lea.${DOM}`; B.add(K(4), R1, 'lea'); await B.pass(); assert.deepEqual(now(), [[LEA_URL, false]]); B.on = false; await B.pass(); B.on = true; await B.pass(); assert.deepEqual(now(), [[LEA_URL, false]], 'la même personne : rien à effacer');
  B.list = []; B.add(K(6), R3, 'lea'); await B.pass(); assert.deepEqual(now(), [[LEA_URL, true]], 'autre personne : signalée'); B.on = false; await B.pass(); B.on = true; await B.pass(); assert.deepEqual(now(), [[LEA_URL, true]], 'le signal reste');
});
test('autre adresse acceptée : table, réglages et redémarrage ; l’ancienne ne mène plus nulle part ; de nouveau vérifiée', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1, 'lea'); await B.pass(); B.list = []; B.live = false; B.add(K(4), R1, 'louise'); await B.pass();
  assert.deepEqual(B.table().map(x => x.app), [`https://louise.${DOM}`]); assert.match(fs.readFileSync(B.p('etc/1.env'), 'utf8'), /KALYXO_URL=https:\/\/louise\./); assert.ok(B.calls.includes('systemctl try-restart kalyxo-espace@1.service')); assert.equal(B.state().slots.length, 1, 'mêmes données');
  assert.deepEqual(B.reports.at(-1).spaces, [{ ref: R1, host: 'louise', state: 'certificat' }]); B.live = true; B.clock += 60e3; await B.pass(); assert.equal(B.reports.at(-1).spaces[0].state, 'pret');
});
test('certificat en retard : dans la table (il se demande là), jamais dit prêt avant de répondre ; dit une fois au propriétaire', async t => {
  const B = await bench(); t.after(B.stop); B.live = false; B.add(K(4), R1); await B.pass(); assert.equal(B.table().length, 1); assert.equal(B.reports.at(-1).spaces[0].state, 'certificat'); B.clock += 16 * 60e3; await B.pass(); await B.pass();
  assert.equal(B.calls.filter(l => /csm-dire.*ne s’ouvre pas encore/.test(l)).length, 1); assert.match(B.reports.at(-1).spaces[0].error, /certificat/); B.live = true; B.clock += 15 * 60e3; await B.pass(); const n = B.calls.filter(l => l.startsWith('visite')).length; await B.pass(); assert.equal(B.calls.filter(l => l.startsWith('visite')).length, n, 'plus rien à vérifier'); assert.equal(B.reports.at(-1).spaces[0].error, undefined);
});
test('certificat absent : visites après 1, 2, 5 puis 15 minutes, cinq échecs au plus dans la première demi-heure ; nouvelle adresse : aussitôt', async t => {
  const B = await bench(); t.after(B.stop); B.live = false; B.add(K(4), R1, 'lea'); const at = []; for (let m = 0; m < 60; m++) { const n = B.calls.length; await B.pass(); if (B.calls.slice(n).some(l => l.startsWith('visite'))) at.push(m); B.clock += 60e3; } assert.deepEqual(at, [0, 1, 3, 8, 23, 38, 53]);
  B.list = []; B.add(K(4), R1, 'louise'); const n = B.calls.length; await B.pass(); assert.ok(B.calls.slice(n).includes(`visite https://louise.${DOM}`));
});
test('avis du DNS gardés d’un passage à l’autre : annoncés dès le début du suivant, même si le DNS se tait', async t => {
  let was = 'x'; const B = await bench({ names: { taken: () => [], wild: async w => { was = w; return w ?? ''; }, ip: () => '203.0.113.9', check: async l => ({ clear: l.filter(x => x === 'zoe'), away: l.filter(x => x !== 'zoe') }) } }); t.after(B.stop); B.wish = ['zoe', 'blog']; await B.pass(); assert.equal(was, undefined);
  const n = B.reports.length; await B.pass(); assert.equal(was, '', 'dernier avis rendu au programme'); assert.deepEqual([B.reports[n].clear, B.reports[n].away], [['zoe'], ['blog']], '« Accepter » reste possible pendant le passage');
});
test('changement d’adresse raté puis refait : « déjà servie à quelqu’un d’autre » n’est pas oublié', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1, 'lea'); await B.pass(); B.list = []; B.add(K(5), R2, 'zoe'); await B.pass(); B.list = []; B.add(K(5), R2, 'lea'); const f = B.p('etc/2.env'); fs.rmSync(f); fs.mkdirSync(f); await B.pass();
  assert.deepEqual(B.table().map(x => x.app), [`https://zoe.${DOM}`], 'pas encore changée'); fs.rmdirSync(f); await B.pass(); assert.deepEqual(B.table().map(x => [x.app, x.reprise]), [[`https://lea.${DOM}`, true]]);
});
test('nombre de personnes : mémoire, disque et adresses ; endormies comprises ; la part du propriétaire et de la synchro d’abord', async t => {
  const c = o => capacity({ free: 9000, used: 0, reserve: 0, disk: 500, disks: 0, numbers: 199, ...o }); assert.equal(c({}), 6); assert.equal(c({ reserve: 4000 }), 3); assert.equal(c({ free: 7000, used: 2000 }), 6, 'ce que prennent les espaces éveillés leur est déjà compté'); assert.equal(c({ disk: 35 }), 2); assert.equal(c({ disk: 35, disks: 2 }), 4, 'disques déjà réservés'); assert.equal(c({ disk: 3, disks: 1 }), 1); assert.equal(c({ numbers: 1, disks: 2 }), 3); assert.equal(c({ free: 100, reserve: 4000 }), 0); assert.equal(c({ free: 1e6, disk: 1e5 }), 50);
  const B = await bench({ mem: 9000, disk: 500 }); t.after(B.stop); Object.assign(B.units, { 'kalyxo.service': 4096, 'csm-sync.service': Infinity }); await B.pass(); assert.equal(B.reports.at(-1).top, 3, '(9000 - 400 de marge - 3596 du propriétaire - 512 de la synchro) / 1300');
});
test('nombre annoncé stable : une variation passagère ne compte pas, il faut plusieurs passages d’accord et de la marge pour monter', () => {
  const s = {}, go = (low, high = low, n = 1) => { for (let i = 0; i < n; i++) steady(s, low, high); return s.top; }; assert.equal(go(4, 3), 3); assert.equal(go(4, 3, 50), 3, 'juste au bord : ne bouge pas'); assert.equal(go(2, 2, STEADY - 1), 3); go(3); assert.equal(go(2, 2, STEADY - 1), 3, 'compte remis à zéro'); assert.equal(go(2), 2);
  assert.equal(go(5, 5, STEADY - 1), 2); assert.equal(go(4), 4, 'le plus bas de ce qui a été vu'); for (let i = 0; i < 40; i++) go(i % 2 ? 3 : 5); assert.equal(s.top, 4, 'clignotement ignoré'); go(4); go(1, 1, STEADY - 1); assert.equal(go(0), 1, 'baisse au plus juste'); assert.equal(go(0, 0, STEADY), 0);
});
test('serveur devenu trop petit : aucune personne acceptée n’est fermée, même après un réveil ; personne de plus n’est créé', async t => {
  const B = await bench({ mem: 6000, disk: 80 }); t.after(B.stop); for (const [k, r] of [[4, R1], [5, R2], [6, R3]]) B.add(K(k), r); await B.pass(); assert.equal(B.table().length, 3); assert.equal(B.slice, 3072, 'mémoire commune relevée : 1 Go chacune'); assert.ok(B.calls.some(l => /set-property --runtime kalyxo-espaces\.slice MemoryMax=3072M TasksMax=1536/.test(l)));
  B.mem = 1400; for (let i = 0; i < STEADY + 1; i++) await B.pass(); assert.equal(B.reports.at(-1).top, 1); assert.equal(B.table().length, 3); assert.equal(B.state().slots.filter(x => x.state === 'pret').length, 3); B.on = false; await B.pass(); B.on = true; await B.pass(); assert.equal(B.table().length, 3, 'éteint puis rallumé : chacun retrouve le sien');
  const R4 = '4'.repeat(24); B.add(K(7), R4, 'alix'); await B.pass(); assert.equal(B.table().length, 3); assert.match(B.reports.at(-1).spaces.find(x => x.ref === R4).error, /une personne de plus/); B.mem = 9000; for (let i = 0; i < STEADY + 6; i++) { B.clock += 60e3; await B.pass(); } assert.equal(B.table().length, 4);
});
test('mémoire commune impossible à relever : deux personnes au plus éveillées, les autres attendent', async t => {
  const B = await bench({ mem: 9000, disk: 80, fail: l => l.includes('set-property') }); t.after(B.stop); for (const [k, r] of [[4, R1], [5, R2], [6, R3]]) B.add(K(k), r); await B.pass(); assert.equal(B.table().length, 2);
});
test('adresse prise par le serveur web, mal écrite ou en double : jamais d’espace', async t => {
  const B = await bench(); t.after(B.stop); B.taken = ['admin']; for (const [k, r, h] of [[4, R1, 'admin'], [5, R2, '../x'], [6, R3, undefined], [7, R1, 'xn--lea-9ia'], [8, R1, 'le--a']]) { B.list = []; B.add(K(k), r, h); if (h === undefined) delete B.list[0].host; await B.pass(); assert.deepEqual(B.table() || [], []); } assert.equal(B.users.size, 0); assert.deepEqual(B.reports.at(-1).taken, ['admin']);
  B.list = []; B.add(K(4), R1, 'lea'); B.add(K(5), R2, 'lea'); await B.pass(); assert.equal(B.table().length, 1); assert.match(B.reports.at(-1).spaces.find(x => x.ref === R2).error, /déjà en service/); B.wish = ['zoe', 'blog', '<x>']; B.away = ['blog']; await B.pass(); assert.deepEqual([B.reports.at(-1).clear, B.reports.at(-1).away], [['zoe'], ['blog']]);
});
test('noms : seule l’adresse générique compte ; un enregistrement à part, un DNS muet, un générique absent ou ailleurs, un serveur web pas réglé', async () => {
  const web = path.join(dir, 'Caddyfile'), no = c => Object.assign(new Error(c), { code: c }), Z = {}; let mute = false, star = ['203.0.113.9'];
  fs.writeFileSync(web, '# vieux.exemple.test\napp.exemple.test {\n}\nstatus.exemple.test, WWW.exemple.test {\n}\nautre.exemple.testament {\n}\n{\n on_demand_tls {\n ask http://127.0.0.1:7894/\n}\n}\n');
  const resolve = async (n, t) => { if (mute) throw no('ETIMEOUT'); const z = Z[n.split('.')[0]]; if (z) { if (z[t]) return z[t]; throw no('ENODATA'); } if (t === 'A' && star) return star; throw no(star ? 'ENODATA' : 'ENOTFOUND'); };
  const N = createNames({ domain: DOM, loginUrl: LOGIN, askPort: 7894, web: [web], resolve, ips: () => ['203.0.113.9'] }); assert.deepEqual(N.taken().sort(), ['app', 'status', 'www']); assert.equal(await N.wild(), '');
  Object.assign(Z, { mail: { MX: [{ exchange: 'x', priority: 1 }] }, alias: { A: ['203.0.113.9'], CNAME: ['ailleurs.test'] }, proxy: { A: ['198.51.100.1'] }, texte: { A: ['203.0.113.9'], TXT: [['x']] } });
  assert.deepEqual(await N.check(['lea', 'mail', 'alias', 'proxy', 'texte', 'app']), { clear: ['lea'], away: ['mail', 'alias', 'proxy', 'texte', 'app'] }); mute = true; assert.deepEqual(await N.check(['lea']), { clear: [], away: [] }, 'sans réponse : rien d’affirmé'); assert.equal(await N.wild(''), '', 'dernier avis gardé'); assert.equal(await N.wild(), 'dns'); mute = false;
  star = null; assert.equal(await N.wild(''), 'dns'); star = ['198.51.100.7']; assert.equal(await N.wild(''), 'dns', 'mène à un autre serveur'); star = ['203.0.113.9']; fs.writeFileSync(web, 'app.exemple.test {\n}\n# ask http://127.0.0.1:7894/\n'); assert.equal(await N.wild(''), 'web');
});
test('certificats à la demande : seulement l’adresse d’un espace ouvert, et jamais pour quelqu’un d’Internet', async t => {
  const p = await listen(porte.ask); t.after(() => porte.ask.close()); const go = (d, h = {}) => new Promise((r, j) => http.get({ host: '127.0.0.1', port: p, path: '/?domain=' + encodeURIComponent(d), headers: h, agent: false }, x => { x.resume(); r(x.statusCode); }).on('error', j));
  assert.equal(await go('app2.exemple.test'), 200); for (const d of ['app.exemple.test', 'compte.exemple.test', 'inconnu.exemple.test', 'app2.exemple.test.pirate.test', 'x.app2.exemple.test', '', '*']) assert.equal(await go(d), 404, d); for (const h of [{ 'x-real-ip': '192.0.2.1' }, { 'x-forwarded-for': '192.0.2.1' }]) assert.equal(await go('app2.exemple.test', h), 404);
  write([]); assert.equal(await go('app2.exemple.test'), 404, 'espace fermé : plus de certificat'); write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]);
});
test('entrée par le seul code de synchro : adresse tapée ou lien de mail → Mon compte → retour chez soi, jamais chez un autre ; accès gardé : direct', async () => {
  const mail = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, typed = { ...mail, 'sec-fetch-site': 'none' };
  for (const h of [mail, typed]) { const r = await ask(APP2, 'GET', '/', { headers: h }); assert.equal(r.status, 302); assert.equal(r.headers.location, `${LOGIN}/compte?vers=%2F`); }
  const u = await ticket(LEA); assert.equal(u.origin, APP2); const e = await ask(APP2, 'GET', u.pathname + u.search, { headers: { ...mail, 'sec-fetch-site': 'same-site' } }); assert.equal(e.status, 302); assert.equal(e.headers.location, '/'); assert.match(e.headers['set-cookie'][0], /SameSite=Lax/); const c = e.headers['set-cookie'][0].split(';')[0];
  for (const h of [mail, typed]) assert.equal(await get(APP2, c, '/', h), 'lea', 'accès encore ouvert'); assert.equal((await ticket(SAM)).origin, APP3, 'venu de l’adresse d’un autre : on arrive chez soi');
  const NEW = 'f'.repeat(64); accounts[sha(NEW)] = { on: true, owner: false, place: true }; accounts[sha(LEA)] = { on: false, owner: false, place: false }; write([espace(NEW, APP2, ports[1]), espace(SAM, APP3, ports[2])]);
  assert.equal(await get(APP2, c, '/api/x'), 401, 'ancien code : accès fermé'); assert.equal((await post('entrer', LEA)).status, 403); assert.equal(await get(APP2, await enter(NEW)), 'lea', 'nouveau code : le même espace'); reset(); write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]);
});
test('état du programme illisible : il s’arrête au lieu de tout recréer', async t => { const B = await bench(); t.after(B.stop); B.add(K(4), R1); fs.writeFileSync(B.p('etat/etat.json'), '{'); await assert.rejects(B.pass()); assert.equal(B.calls.length, 0); });

test('mise à jour : attend les autres personnes, six heures au plus, puis les relance ; un espace muet ne bloque personne', () => {
  let state = {}, clock = 1, busy = 'oui', back = ''; const calls = [], said = [], sh = (c, a) => { calls.push([c, ...a].join(' ')); if (a[0] === 'list-units') return 'kalyxo-espace@1.service loaded active running x\nkalyxo-espace@12.service loaded active running x\n'; if (c === 'nsenter') return a.at(-1) === 'attendre' ? back : busy; return ''; };
  const o = othersOf({ sh, read: () => state, save: s => { state = s; }, say: (...a) => said.push(a), now: () => clock });
  // un passage toutes les dix minutes pendant h heures → heures vraiment attendues
  const wait = h => { let n = 0; for (let i = 0; i < h * 6; i++) { if (o.othersBusy()) n++; clock += 600e3; } return n / 6; };
  clock = 1e12; const first = wait(7); assert.ok(first > 5.5 && first <= 6.2, String(first)); state = { sha: 'installé', attente: state.attente }; assert.equal(wait(10), 0, 'autre mise à jour le même jour : plus de report'); clock += 8 * 3600e3; const next = wait(7); assert.ok(next > 5.5 && next <= 6.2, 'le lendemain : de nouveau six heures'); busy = 'non'; assert.equal(o.othersBusy(), false);
  o.restartOthers(); assert.ok(calls.includes('systemctl restart kalyxo-espace@1') && calls.includes('systemctl restart kalyxo-espace@12')); assert.equal(said.length, 2); back = 'pret'; o.restartOthers(); assert.equal(said.length, 2);
  assert.equal(othersOf({ sh: () => { throw new Error('pas de systemd'); }, read: () => ({}), save() { }, say() { } }).othersBusy(), false, 'aucun espace : rien ne change');
});
const DEPLOY = path.join(__dirname, '..', 'session-server', 'deploy'), unitOf = n => fs.readFileSync(path.join(DEPLOY, n), 'utf8');
test('services : rien du propriétaire, dossier et projets à elle seule, limites posées', () => {
  const u = unitOf('kalyxo-espace@.service'), env = u.match(/^Environment=.*$/gm).join(' ');
  assert.match(env, /HOME=\/srv\/kalyxo-espaces\/%i\/maison /); assert.match(env, /CSM_DATA=\/srv\/kalyxo-espaces\/%i\/maison\/donnees/); assert.match(u, /^User=kalyxo-e%i$/m); { const mb = f => Number(/^MemoryMax=(\d+)M$/m.exec(unitOf(f))[1]); assert.ok(2 * (mb('kalyxo-espace@.service') + mb('kalyxo-espace-relais@.service')) <= 2048, 'deux personnes au maximum tiennent dans la part commune : aucune ne fait arrêter l’autre'); }
  assert.doesNotMatch(u, /\/srv\/kalyxo\b(?!-)/); assert.doesNotMatch(env, /TOKEN|ACTION_KEY|HUB/); assert.deepEqual(u.match(/^EnvironmentFile=.*$/gm), ['EnvironmentFile=/etc/kalyxo-espaces/%i.env']); assert.match(unitOf('kalyxo-espaces.slice'), /^MemoryMax=2G$/m);
  for (const d of ['/etc', '/run', '/var', '/srv', '/opt', '/usr/local']) assert.match(u, new RegExp(`^TemporaryFileSystem=.*${d}:ro`, 'm'), d); assert.doesNotMatch(u, /PrivateTmp/); assert.match(u, /\/dev\/shm:.*size=64M/); for (const k of ['SystemCallFilter=@system-service', 'SystemCallArchitectures=native', 'RestrictAddressFamilies=', 'OOMScoreAdjust=500', 'LogRateLimitBurst=', 'ExecCondition=']) assert.ok(u.includes('\n' + k), k);
  const net6 = unitOf('reseau-espace.sh'); assert.match(net6, /disable_ipv6=1/); assert.match(net6, /ip6tables -I/); for (const n of ['100.64.0.0/10', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16']) assert.ok(net6.includes(n), n);
  for (const f of ['reseau.sh', 'reseau-espace.sh']) assert.doesNotMatch(unitOf(f), /ip_forward=0/);
  const net = unitOf('reseau.sh'), gate = '-i vkalyxo -d 10.77.0.1/32 -p tcp --dport 7896 -j ACCEPT'; // guichet des dépôts : les sessions du propriétaire seulement
  assert.ok(net.indexOf(`    rule filter INPUT ${gate}`) > net.indexOf('    rule filter INPUT -i vkalyxo -j REJECT'), 'insérée après le refus, donc lue avant'); assert.ok(net.includes(`unrule filter INPUT ${gate}`)); assert.doesNotMatch(unitOf('reseau-espace.sh'), /7896/);
});
test('NOUV-1 : aucun dossier relié en root ne peut être remplacé par la personne ; racine de son disque à root', async t => {
  // chemins de la personne dans les réglages que systemd suit en root : exactement un niveau sous la racine de son disque, et un dossier créé par root
  const made = new Set(['maison', 'tmp', 'var-tmp']), u = unitOf('kalyxo-espace@.service'), src = [...u.matchAll(/^(?:BindPaths|BindReadOnlyPaths|ReadWritePaths|WorkingDirectory)=(.*)$/gm)].flatMap(m => m[1].split(/\s+/)).map(x => x.replace(/^-/, '').split(':')[0]).filter(x => x.startsWith('/srv/'));
  assert.ok(src.length >= 5); for (const p of src) { const rest = /^\/srv\/kalyxo-espaces\/%i\/([^/]+)$/.exec(p)?.[1]; assert.ok(made.has(rest), p); }
  assert.match(u, /^BindPaths=\S+\/tmp:\/tmp \S+\/var-tmp:\/var\/tmp$/m);
  for (const f of fs.readdirSync(DEPLOY).filter(n => /^kalyxo-espace/.test(n) && n !== 'kalyxo-espace@.service')) assert.doesNotMatch(unitOf(f), /^(Bind\w*Paths|ReadWritePaths|WorkingDirectory|EnvironmentFile|LoadCredential\w*)=.*\/srv\//m, f);
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); const inst = B.calls.filter(l => l.startsWith('install -d')), root = B.p('root/1');
  assert.equal(inst[0], `install -d -m 755 -o root -g root ${root}`); assert.deepEqual(inst.slice(1, 4), [...made].map(d => `install -d -m 700 -o kalyxo-e1 -g kalyxo-e1 ${path.join(root, d)}`)); assert.ok(inst.slice(4).every(l => l.includes(path.join(root, 'maison') + path.sep))); assert.ok(B.calls.some(l => l.includes(`--home-dir ${path.join(root, 'maison')} `)));
});
test('NOUV-2 : on n’entre dans l’espace d’une autre personne que depuis Mon compte ou l’application ; billet gardé après un refus', async () => {
  for (const site of ['cross-site', 'none', 'same-origin']) { const u = await ticket(LEA), go = h => ask(APP2, 'GET', u.pathname + u.search, { headers: h }), r = await go({ 'sec-fetch-site': site }); assert.equal(r.status, 403, site); assert.equal(r.headers['set-cookie'], undefined); assert.equal((await go({ 'sec-fetch-site': 'same-site' })).status, 302, 'le bon chemin marche encore'); }
  const app = await ticket(LEA), e = await ask(APP2, 'GET', app.pathname + app.search); assert.equal(e.status, 302); assert.ok(e.headers['set-cookie'], 'application d’ordinateur : pas d’en-tête'); const m = await ticket(MOI); assert.ok((await ask(APP, 'GET', m.pathname + m.search, { headers: { 'sec-fetch-site': 'none' } })).headers['set-cookie'], 'propriétaire : inchangé');
});
test('dossiers de projets : tirés du dossier de chaque compte, donc copies et ménage (.ordinateur, .anciens, .recu-*) jamais communs', () => {
  const homes = ['1', '2'].map(n => { const h = path.join(dir, 'maison', n); fs.mkdirSync(path.join(h, 'projets', '.recu-reste'), { recursive: true }); return h; });
  const run = `const os=require('os');os.homedir=()=>process.argv[1];const R={};require('./lib/serverfolders')({route:(m,b,f)=>R[m]=f,json:(r,c,v)=>console.log(v.dir),readBody:async q=>q});R.GET({url:new URL('http://x/?dir=')})`;
  const got = homes.map(h => spawnSync(process.execPath, ['-e', run, h], { cwd: path.join(__dirname, '..'), env: { ...process.env, CSM_SERVER: '1' }, encoding: 'utf8' }).stdout.trim()); assert.deepEqual(got, homes.map(h => path.join(fs.realpathSync(h), 'projets')).map((x, i) => (got[i] === path.join(homes[i], 'projets') ? got[i] : x)));
  const lib = path.join(__dirname, '..', 'lib'); for (const f of fs.readdirSync(lib).filter(n => /^server.*\.js$/.test(n))) assert.doesNotMatch(fs.readFileSync(path.join(lib, f), 'utf8'), /['"`]\/srv\//, `${f} : aucun dossier du serveur écrit en dur`);
});

// porte à part : chaque espace a sa part, petite ici ; l'espace de Léa peut ne jamais répondre
async function small(t, up, more = {}) {
  const file = path.join(dir, `part-${++ip}.json`), p = await listen(up), gate = createPorte({ ...opts, parts: { requests: 4, sockets: 2, perMin: 40, entries: 5, tickets: 3 }, stateFile: file, idleMs: 300, ...more }), keep = port;
  write([espace(LEA, APP2, p), espace(SAM, APP3, ports[2])]); port = await listen(gate); t.after(() => { gate.closeAllConnections(); gate.close(); up.closeAllConnections(); up.close(); port = keep; write([espace(LEA, APP2, ports[1]), espace(SAM, APP3, ports[2])]); });
}
test('un espace qui sature la porte n’a que sa part : demandes, temps réel, débit ; le propriétaire et l’autre personne passent toujours', async t => {
  const mute = http.createServer(() => { }); new WebSocketServer({ server: mute }); await small(t, mute, { idleMs: 60e3 });
  const [lea, moi, sam] = [await enter(LEA), await enter(MOI), await enter(SAM)]; const stuck = Array.from({ length: 4 }, () => ask(APP2, 'GET', '/', { headers: { cookie: lea } }).catch(() => 'coupée')); await sleep(150);
  const no = await ask(APP2, 'GET', '/', { headers: { cookie: lea } }); assert.equal(no.status, 429); assert.equal(no.headers['retry-after'], '10');
  const ws = [await socket(APP2, lea), await socket(APP2, lea), await socket(APP2, lea)]; assert.deepEqual(ws.map(Boolean), [true, true, false]); const gone = closed(ws[0]); ws[0].close(); await gone; await sleep(50); const again = await socket(APP2, lea); assert.ok(again, 'place rendue');
  for (let i = 0; i < 60; i++) assert.equal((await ask(APP2, 'GET', '/', { headers: { cookie: lea } })).status, 429);
  const many = await Promise.all(Array.from({ length: 100 }, () => get(APP, moi))); assert.ok(many.every(x => x === 'moi'), 'propriétaire : aucune limite de cette sorte'); assert.equal(await get(APP3, sam), 'sam'); const mine = await Promise.all(Array.from({ length: 5 }, () => socket(APP, moi))); assert.ok(mine.every(Boolean));
  for (const w of [...ws, again, ...mine]) w?.terminate(); void stuck;
});
test('débit : au-delà de sa part dans la minute, refusé ; revient à la minute suivante', async t => {
  let clock = Date.now(); await small(t, kalyxo('lea'), { now: () => clock }); const lea = await enter(LEA); let ok = 0; for (let i = 0; i < 60; i++) if (await get(APP2, lea) === 'lea') ok++; assert.equal(ok, 40); clock += 61e3; assert.equal(await get(APP2, lea), 'lea');
});
test('entrées et billets : comptés par espace, refusés avant de déranger la synchro, sans bloquer la maison ni le propriétaire', async t => {
  await small(t, kalyxo('lea')); const at = '198.51.100.40', first = new URL(JSON.parse((await post('entrer', LEA, at)).body).url); for (let i = 0; i < 4; i++) assert.equal((await post('entrer', LEA, at)).status, 200);
  assert.equal((await ask(APP2, 'GET', first.pathname + first.search)).headers['set-cookie'], undefined, 'trois billets au plus : le plus ancien est oublié'); const asked = down; down = true; for (let i = 0; i < 15; i++) assert.equal((await post('entrer', LEA, at)).status, 429, 'synchro pas appelée'); down = asked;
  assert.equal((await post('entrer', MOI, at)).status, 200, 'même maison'); assert.equal((await post('entrer', SAM, at)).status, 200);
  // un code juste n'efface pas les essais ratés de la même adresse
  const bad = '198.51.100.41'; for (let i = 0; i < 9; i++) await post('entrer', 'c'.repeat(64), bad); assert.equal((await post('entrer', MOI, bad)).status, 200); await post('entrer', 'c'.repeat(64), bad); assert.equal((await post('entrer', 'c'.repeat(64), bad)).status, 429);
});
test('espace qui ne répond jamais : abandonné, place rendue ; un long téléchargement qui avance n’est pas coupé', async t => {
  const slow = http.createServer((q, r) => { if (q.url !== '/long') return; let n = 0; const h = setInterval(() => { r.write('x'); if (++n === 8) { clearInterval(h); r.end(); } }, 120); }); await small(t, slow); const lea = await enter(LEA);
  assert.equal(await get(APP2, lea), 502); assert.equal(await get(APP2, lea, '/long'), 'x'.repeat(8)); for (let i = 0; i < 6; i++) assert.equal(await get(APP2, lea), 502, 'places rendues');
});
test('espace passé à quelqu’un d’autre pendant l’attente du réveil : la connexion en direct n’est pas reliée', async t => {
  let go; const late = http.createServer(); late.on('upgrade', (q, sock) => { sock.on('error', () => { }); go = () => sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}\r\n\r\n`); });
  await small(t, late); const lea = await enter(LEA), w = socket(APP2, lea); await until(() => go); write([espace(LEA, APP2, ports[2])]); go(); assert.equal(await w, null);
});
const until = async f => { for (let i = 0; i < 100 && !f(); i++) await sleep(20); assert.ok(f()); };
test('disque qui ne se démonte pas : image gardée, dit une fois, les autres espaces se ferment et s’ouvrent quand même', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); B.add(K(5), R2); B.umountFails = true; B.fail = l => /start kalyxo-espace@2/.test(l); await B.pass(); await B.pass(); await B.pass();
  assert.equal(B.state().slots.find(x => x.n === 2).state, 'creation'); assert.ok(fs.existsSync(B.p('root/images/2.img')), 'jamais effacée tant qu’elle est montée'); assert.ok(B.users.has('kalyxo-e2')); assert.equal(B.calls.filter(l => /csm-dire.*reste à défaire/.test(l)).length, 1); assert.equal(B.state().slots.filter(x => x.ref === R2).length, 1, 'pas de second essai par-dessus');
  B.list = B.list.filter(x => x.ref !== R1); await B.pass(); assert.deepEqual(B.table(), []); assert.ok(!B.active.has('kalyxo-espace@1.service'), 'retrait appliqué malgré la panne du 2'); assert.equal(B.reports.at(-1).kept[0].stuck, true, 'disque du 1 encore monté : signalé');
  B.on = false; fs.rmSync(B.p('cles')); await B.pass(); assert.equal(B.active.has('kalyxo-espace@1.service'), false, 'éteindre ne demande aucun autre fichier'); fs.writeFileSync(B.p('cles'), sha(MOI));
  B.umountFails = false; await B.pass(); assert.equal(B.state().slots.some(x => x.n === 2), false); assert.ok(!fs.existsSync(B.p('root/images/2.img'))); assert.equal(B.reports.at(-1).kept[0].stuck, undefined);
});
test('table de la porte impossible à écrire : les espaces retirés s’arrêtent quand même', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); B.fail = l => l.startsWith('chgrp'); B.on = false; await B.pass(); assert.ok(!B.active.has('kalyxo-espace@1.service')); assert.equal(B.state().slots[0].state, 'ferme'); B.fail = () => false; await B.pass(); assert.deepEqual(B.table(), []);
});
test('réseau et services : débit et connexions bornés, serveur jamais joint, disque jamais monté deux fois, espaces relancés avec le serveur', () => {
  const n = unitOf('reseau-espace.sh'), code = n.replace(/(^|\s)#.*$/gm, ''); assert.equal(code.match(/qdisc replace .* tbf rate 50mbit/g).length, 2); assert.match(code, /hashlimit-above 50\/sec/); assert.doesNotMatch(code, /INPUT.*--dports|80,443/); assert.deepEqual(code.match(/^ {4}rule filter INPUT.*$/gm).map(l => l.trim().split(' ').at(-1)), ['REJECT', 'ACCEPT']);
  const made = [...code.matchAll(/^\s*(?:for n in \$INTERNES; do )?rule (.*?)(?:; done)?$/gm)].map(m => m[1]).sort(), undone = [...code.matchAll(/^\s*(?:for n in \$INTERNES; do )?unrule (.*?)(?:; done)?$/gm)].map(m => m[1]).sort(); assert.deepEqual(undone, made.map(x => x.trim()), 'chaque règle posée est retirée');
  assert.match(unitOf('kalyxo-espace-disque@.service'), /mountpoint -q \S+ \|\| exec \S*mount /); assert.match(unitOf('deployer.sh'), /kalyxo-espace@\*\.service/); assert.match(unitOf('kalyxo-enligne.service'), /^MemoryMax=/m); assert.match(unitOf('kalyxo.service'), /^InaccessiblePaths=.*-\/srv\/kalyxo-espaces/m); assert.match(fs.readFileSync(path.join(__dirname, '..', 'session-server', 'enligne.js'), 'utf8'), /--max-old-space-size=64', '\/opt\/kalyxo-espaces\/sonde\.js'/);
});
test('synchro muette : au bout d’une heure, les autres personnes sont fermées, jamais le propriétaire ; rouvertes à la première réponse', async t => {
  let clock = Date.now(); await small(t, kalyxo('lea'), { now: () => clock, sweepMs: 20, parts: { requests: 4, sockets: 2, perMin: 1000, entries: 20, tickets: 3 } }); const [lea, moi] = [await enter(LEA), await enter(MOI)]; await sleep(60); down = true; t.after(() => { down = false; });
  await sleep(500); // les réponses parties avant la coupure sont toutes arrivées (machine lente) : sinon elles remettent l'heure à zéro après l'avance d'horloge
  clock += 50 * 60e3; await sleep(80); assert.equal(await get(APP2, lea), 'lea', 'moins d’une heure : rien ne change'); clock += 15 * 60e3; let seen; for (let i = 0; i < 400 && seen !== 401; i++) { await sleep(20); seen = await get(APP2, lea, '/api/x'); } assert.equal(seen, 401); assert.equal(await get(APP, moi), 'moi'); assert.equal((await post('entrer', LEA)).status, 503); down = false; assert.equal(await get(APP2, await enter(LEA)), 'lea');
});
test('synchro muette, côté serveur : espace fermé après une heure, dit une fois, données gardées, rouvert seul ; limite réelle annoncée', async t => {
  const B = await bench(); t.after(B.stop); B.add(K(4), R1); await B.pass(); B.busy.add('1'); assert.equal(B.reports.at(-1).top, 2); B.muet = true; const app = 'kalyxo-espace@1.service'; await B.pass(); B.clock += 50 * 60e3; await B.pass(); assert.ok(B.active.has(app)); B.clock += 11 * 60e3; await B.pass(); await B.pass();
  assert.ok(!B.active.has(app)); assert.deepEqual(B.table(), []); assert.ok(fs.existsSync(B.p('root/images/1.img'))); assert.equal(B.calls.filter(l => /csm-dire.*par prudence/.test(l)).length, 1); B.muet = false; await B.pass(); assert.ok(B.active.has(app)); assert.equal(B.table().length, 1);
});
test('table des espaces : l’adresse du Kalyxo du propriétaire, relais ou direct, n’est jamais un espace', async t => {
  await small(t, kalyxo('lea'), { kalyxoHost: `127.0.0.1:${ports[1]}` }); const lea = await enter(LEA); write([espace(LEA, APP2, ports[1])]); assert.equal((await ask(APP2, 'GET', '/', { headers: { cookie: lea } })).status, 421, 'Kalyxo en direct'); write([espace(LEA, APP2, ports[0])]); assert.equal((await ask(APP2, 'GET', '/')).status, 421, 'son relais');
  await small(t, kalyxo('x'), { upstreamHost: '10.77.0.2', upstreamPort: 7892 }); write([{ ...espace(LEA, APP2, 7890), host: '10.77.0.2' }]); assert.equal((await ask(APP2, 'GET', '/')).status, 421, 'même machine, autre port');
});
