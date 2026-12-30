// Entrée du propriétaire dans l'administration depuis Mon compte (src/owner-entry.js) : le Worker entier, sur une base en mémoire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { memoryDb } from './helpers-db.mjs';
import worker from './worker-node.mjs';

const hex = n => crypto.randomBytes(n).toString('hex'), sha = v => crypto.createHash('sha256').update(v).digest('hex');
const HOST = 'https://compte.exemple.test', ADMIN = 'https://admin.exemple.test';
function server(t, vars = {}) {
  const key = hex(32), other = hex(32), mails = [], down = { on: false }, real = globalThis.fetch;
  const env = { DB: memoryDb(), STORE: 's3', S3_ENDPOINT: 'https://s3.test', S3_BUCKET: 'b', S3_REGION: 'r', S3_KEY_ID: 'x', S3_SECRET: 'y', ADMIN_TOTP: 'JBSWY3DPEHPK3PXP', SIGNUP: 'invite', OWNER_SPACE: sha(key), RESEND_API_KEY: 'k', MAIL_FROM: 'Kalyxo <a@exemple.test>', ...vars };
  for (const k of [key, other]) env.DB.raw.exec(`INSERT INTO csm_spaces (space, createdAt, ipHash) VALUES ('${sha(k)}', 1, '')`);
  env.DB.raw.exec(`INSERT INTO csm_owner_mail VALUES (1, 'moi@exemple.test', 1)`);
  globalThis.fetch = async (u, o) => { if (u !== 'https://api.resend.com/emails') throw new Error('appel inattendu ' + u); if (down.on) return new Response('', { status: 500 }); const b = JSON.parse(o.body); mails.push({ to: b.to[0], subject: b.subject, text: b.text, code: /\n(\d{6})\n/.exec(b.text)?.[1] }); return new Response('{}'); };
  t.after(() => { globalThis.fetch = real; });
  const tasks = [], ctx = { waitUntil: p => tasks.push(p) };
  const send = async (base, p, body, h) => { const r = await worker.fetch(new Request(base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'cf-connecting-ip': '192.0.2.1', ...h }, body: JSON.stringify(body || {}) }), env, ctx); while (tasks.length) await Promise.all(tasks.splice(0)); return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] || '', set: r.headers.get('set-cookie') || '' }; };
  const acc = (p, body, { cookie = '', k = key, ...h } = {}) => send(HOST, '/account/admin' + p, body, { authorization: 'Bearer ' + k, cookie, ...h });
  const enter = ticket => send(ADMIN, '/admin/api/enter', { ticket });
  const code = async () => { assert.equal((await acc('/mail')).status, 200); return mails.at(-1).code; };
  return { env, mails, down, acc, enter, send, code, other, key };
}
const ticketOf = u => { assert.ok(u.startsWith(ADMIN + '/#entree=')); return u.split('=')[1]; };

test('nouveau navigateur : code par mail, puis plus rien à taper ; billet valable une fois, session ouverte', async t => {
  const x = server(t), a = await x.acc('');
  assert.deepEqual(a.body, { need: 'code', mail: 'm•••@exemple.test' });
  const o = await x.acc('/open', { code: await x.code() }); assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.equal(x.mails[0].to, 'moi@exemple.test'); assert.ok(x.mails[0].subject.startsWith(x.mails[0].code), 'titre différent à chaque mail'); assert.equal(o.body.rescue.length, 8); assert.match(o.set, /^__Host-csm_proprio=[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict/);
  const tk = ticketOf(o.body.url), s = await x.enter(tk); assert.equal(s.status, 200); assert.match(s.set, /^csm_admin=.*Path=\/; HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await x.enter(tk)).status, 401, 'billet déjà utilisé');
  const r = await worker.fetch(new Request(ADMIN + '/admin/api/spaces', { headers: { cookie: s.cookie } }), x.env, {}); assert.equal(r.status, 200);
  const again = await x.acc('', {}, { cookie: o.cookie }); assert.ok(again.body.url); assert.equal(x.mails.length, 1);
  assert.equal((await x.acc('', {}, { cookie: '__Host-csm_proprio=' + hex(32) })).body.need, 'code');
  const all = JSON.stringify(['csm_owner_codes', 'csm_owner_passes', 'csm_audit'].map(n => x.env.DB.raw.prepare('SELECT * FROM ' + n).all()));
  for (const v of [tk, o.cookie.split('=')[1], ...o.body.rescue.map(c => c.replaceAll('-', ''))]) assert.ok(!all.includes(v), 'empreintes seulement');
});
test('réservée au propriétaire, à sa page et à un serveur qui envoie des mails', async t => {
  const x = server(t);
  assert.equal((await x.acc('', {}, { k: x.other })).status, 404); assert.equal((await x.acc('', {}, { k: hex(32) })).status, 401);
  assert.equal((await x.acc('', {}, { origin: 'https://pirate.test' })).status, 403); assert.equal((await x.acc('', {}, { 'sec-fetch-site': 'same-site' })).status, 403);
  for (const p of ['/address', '/address-confirm', '/rescue']) assert.equal((await x.acc(p, { mail: 'pirate@exemple.test', code: '000000' })).status, 403, p);
  assert.equal((await server(t, { RESEND_API_KEY: '' }).acc('')).status, 404);
});
test('codes : faux, périmé, remplacé, essais et envois limités ; mail non parti : dit, et code annulé', async t => {
  const x = server(t), c1 = await x.code(), c2 = await x.code();
  if (c1 !== c2) assert.equal((await x.acc('/open', { code: c1 })).status, 403, 'remplacé');
  x.env.DB.raw.exec('UPDATE csm_owner_codes SET exp = 1'); assert.equal((await x.acc('/open', { code: c2 })).status, 403, 'périmé');
  const c3 = await x.code(), bad = c3 === '000000' ? '111111' : '000000';
  const rs = await Promise.all(Array.from({ length: 8 }, () => x.acc('/open', { code: bad }))); assert.ok(rs.some(r => r.status === 429)); assert.ok(!rs.some(r => r.status === 200));
  assert.equal((await x.acc('/open', { code: c3 })).status, 429, 'même le bon, après trop d’essais');
  assert.equal((await x.acc('/open', { code: await x.code() })).status, 200, 'un nouveau code repart de zéro');
  x.down.on = true; assert.equal((await x.acc('/mail')).status, 502); assert.equal(x.env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM csm_owner_codes WHERE kind = 'mail'`).get().n, 0);
  x.down.on = false; const out = []; for (let i = 0; i < 6; i++) out.push((await x.acc('/mail')).status); assert.ok(out.includes(429));
});
test('même code envoyé deux fois en même temps : une seule entrée', async t => {
  const x = server(t), code = await x.code(), r = await Promise.all([1, 2, 3].map(() => x.acc('/open', { code })));
  assert.deepEqual(r.map(y => y.status).sort(), [200, 403, 403]);
});
test('boîte mail perdue : code de secours une seule fois, nouvelle adresse confirmée avant de compter, ancienne prévenue', async t => {
  const x = server(t), { rescue } = (await x.acc('/open', { code: await x.code() })).body;
  const r = await x.acc('/open', { rescue: rescue[0].toLowerCase() }); assert.equal(r.status, 200); assert.equal(r.body.change, true); assert.equal(r.body.left, 7);
  assert.equal((await x.acc('/open', { rescue: rescue[0] })).status, 403, 'déjà utilisé');
  const k = { cookie: r.cookie }; assert.equal((await x.acc('/address', { mail: 'pas une adresse' }, k)).status, 400);
  assert.equal((await x.acc('/address', { mail: 'neuf@exemple.test' }, k)).status, 200); const c = x.mails.at(-1); assert.equal(c.to, 'neuf@exemple.test');
  assert.equal((await x.acc('')).body.mail, 'm•••@exemple.test', 'pas encore changée');
  assert.equal((await x.acc('/open', { code: c.code })).status, 403, 'ce code n’ouvre rien');
  assert.equal((await x.acc('/address-confirm', { code: c.code }, k)).status, 200); assert.equal((await x.acc('')).body.mail, 'n•••@exemple.test'); assert.equal(x.mails.at(-1).to, 'moi@exemple.test');
  const n = (await x.acc('/rescue', {}, k)).body.rescue; assert.equal(n.length, 8); assert.equal((await x.acc('/open', { rescue: rescue[1] })).status, 403, 'anciens annulés'); assert.equal((await x.acc('/open', { rescue: n[0] })).status, 200);
});
test('ADMIN_ENTRY=compte : mot de passe et application de codes fermés, l’entrée depuis Mon compte reste', async t => {
  const x = server(t, { ADMIN_ENTRY: 'compte' });
  assert.equal((await x.send(ADMIN, '/admin/api/login', { code: '123456' })).status, 403);
  assert.equal((await x.enter(ticketOf((await x.acc('/open', { code: await x.code() })).body.url))).status, 200);
});
test('code de synchro volé, sans la boîte mail : ne supprime pas le compte, ne ferme pas les codes de secours', async t => {
  const x = server(t), { rescue } = (await x.acc('/open', { code: await x.code() })).body, thief = { 'cf-connecting-ip': '198.51.100.9' };
  assert.equal((await x.send(HOST, '/account/delete-space', { confirm: 'SUPPRIMER' }, { authorization: 'Bearer ' + x.key })).status, 403);
  const del = await worker.fetch(new Request(HOST + '/space', { method: 'DELETE', headers: { authorization: 'Bearer ' + x.key, 'content-type': 'application/json' }, body: '{}' }), x.env, {}); assert.equal(del.status, 403);
  for (let i = 0; i < 12; i++) await x.acc('/open', { rescue: 'FAUX' + i }, thief);
  assert.equal((await x.acc('/open', { rescue: rescue[0] }, thief)).status, 429); assert.equal((await x.acc('/open', { rescue: rescue[0] })).status, 200);
});
test('tout se ferme : navigateurs déconnectés, ou code de synchro changé ; un faux cookie devant le vrai ne gêne pas', async t => {
  const x = server(t), open = async () => { const o = await x.acc('/open', { code: await x.code() }); return { o, s: await x.enter(ticketOf(o.body.url)) }; };
  const see = async cookie => (await worker.fetch(new Request(ADMIN + '/admin/api/spaces', { headers: { cookie } }), x.env, {})).status;
  let { o, s } = await open(); assert.equal(await see(`csm_admin=9999999999999.${hex(16)}.${hex(32)}; ${s.cookie}`), 200);
  assert.equal((await x.send(HOST, '/account/browsers-close', {}, { authorization: 'Bearer ' + x.key })).status, 200);
  assert.equal(await see(s.cookie), 401); assert.equal((await x.acc('', {}, { cookie: o.cookie })).body.need, 'code');
  ({ o, s } = await open()); assert.equal(await see(s.cookie), 200);
  x.env.OWNER_SPACE = sha(x.other); assert.equal(await see(s.cookie), 401, 'plus le compte du propriétaire'); assert.equal((await x.acc('', {}, { cookie: o.cookie, k: x.other })).body.need, 'code');
});
test('ordinateur coupé ou à effacer : l’administration ouverte dans son navigateur se ferme, ce navigateur est à confirmer', async t => {
  for (const [path, body] of [['/account/device', { dev: 'aaaaaaaaaaaa', blocked: true }], ['/account/wipe', { dev: 'aaaaaaaaaaaa' }]]) {
    const x = server(t), o = await x.acc('/open', { code: await x.code() }), s = await x.enter(ticketOf(o.body.url));
    const see = async () => (await worker.fetch(new Request(ADMIN + '/admin/api/spaces', { headers: { cookie: s.cookie } }), x.env, {})).status; assert.equal(await see(), 200);
    x.env.DB.raw.exec(`INSERT INTO csm_devices (space, dev, name, seen) VALUES ('${sha(x.key)}', 'aaaaaaaaaaaa', 'volé', 1)`);
    const r = await x.send(HOST, path, body, { authorization: 'Bearer ' + x.key }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(await see(), 401, path); assert.equal((await x.acc('', {}, { cookie: o.cookie })).body.need, 'code');
  }
});
test('ADMIN_ENTRY=compte sans adresse liée : l’ancienne entrée reste ouverte, jamais les deux fermées', async t => {
  const x = server(t, { ADMIN_ENTRY: 'compte' }); x.env.DB.raw.exec('DELETE FROM csm_owner_mail');
  assert.equal((await x.send(ADMIN, '/admin/api/login', { code: '123456' })).status, 401);
});
test('Cockpit : gardé par la session de l’administration, jamais lancé par une page voisine', async t => {
  const x = server(t), ask = async (h = {}) => { const r = await worker.fetch(new Request(ADMIN + '/admin/api/cockpit', { headers: h, redirect: 'manual' }), x.env, {}); return [r.status, r.headers.get('location')]; };
  assert.deepEqual(await ask(), [401, null]); assert.deepEqual(await ask({ 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-site' }), [302, HOST + '/?vers=cockpit']);
  const dns = async v => (await worker.fetch(new Request(ADMIN + '/admin/api/cockpit?vers=' + v, { headers: { 'sec-fetch-mode': 'navigate' }, redirect: 'manual' }), x.env, {})).headers.get('location');
  assert.equal(await dns('dns'), HOST + '/?vers=dns'); assert.equal(await dns('https://pirate.test'), HOST + '/?vers=cockpit');
  const { cookie } = await x.enter(ticketOf((await x.acc('/open', { code: await x.code() })).body.url));
  assert.deepEqual(await ask({ cookie }), [204, null]); assert.deepEqual(await ask({ cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-site' }), [204, null]);
  for (const site of ['same-site', 'cross-site']) assert.equal((await ask({ cookie, 'sec-fetch-mode': 'websocket', 'sec-fetch-site': site }))[0], 403);
  await x.send(HOST, '/account/browsers-close', {}, { authorization: 'Bearer ' + x.key }); assert.equal((await ask({ cookie }))[0], 401, 'fermé avec le reste');
});
test('à approuver : dans l’administration seulement, session exigée, plus rien par Mon compte', async t => {
  const x = server(t), s = await x.enter(ticketOf((await x.acc('/open', { code: await x.code() })).body.url)), real = globalThis.fetch, h = { cookie: s.cookie }, st = async (p, b, hd) => (await x.send(ADMIN, '/admin/api/' + p, b, hd)).status, get = async hd => (await worker.fetch(new Request(ADMIN + '/admin/api/pulls', { headers: hd }), x.env, { waitUntil() { } })).status;
  assert.equal(await get(h), 404, 'serveur sans dépôt réglé');
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); Object.assign(x.env, { APPROVE_REPO: 'moi/depot', APPROVE_APP_ID: '987654', APPROVE_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64') });
  let asked = 0; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (u, o) => { if (!String(u).startsWith('https://api.github.com/')) return real(u, o); asked++; const q = new URL(u).pathname; return new Response(JSON.stringify(q.endsWith('/installation') ? { id: 7 } : q.endsWith('/access_tokens') ? { token: 'jeton' } : []), { status: /pulls\/\d+$/.test(q) ? 404 : 200 }); };
  assert.equal(await get({}), 401); assert.equal(await st('pull-merge', { n: 1, sha: 'a'.repeat(40) }, {}), 401); assert.equal(await st('publish', { tag: 'v9.9.9', sha: 'a'.repeat(40) }, {}), 401, 'publier : jamais sans la session du propriétaire'); assert.equal((await x.acc('/pulls', {})).status, 404); assert.equal((await x.acc('/pull-merge', { n: 1 })).status, 404); assert.equal(asked, 0, 'GitHub jamais appelé sans session');
  assert.equal(await get(h), 200); assert.ok(asked > 0); assert.ok(await st('pull-merge', { n: 1, sha: 'a'.repeat(40) }, h) >= 400, 'proposition inconnue refusée'); assert.ok(await st('publish', { tag: 'v9.9.9', sha: 'a'.repeat(40) }, h) >= 400, 'version inconnue refusée');
});
test('compte invité : supprimé pour de bon seulement après révocation, avec ses fiches ; jamais le propriétaire ni un abonnement en cours', async t => {
  const x = server(t), s = await x.enter(ticketOf((await x.acc('/open', { code: await x.code() })).body.url)), db = x.env.DB.raw, ami = 'c'.repeat(64), sub = 'd'.repeat(64), now = Date.now(); Object.assign(x.env, { STORE: 'do', HUB: { idFromName: n => n, get: () => ({ fetch: async () => new Response('{}') }) } });
  for (const [sp, kind, until] of [[ami, 'ami', null], [sub, 'payant', now + 9e8]]) { db.prepare("INSERT INTO csm_spaces (space, createdAt, ipHash) VALUES (?, 1, '')").run(sp); db.prepare("INSERT INTO csm_accounts (space, line, person, kind, until, machines, at) VALUES (?, ?, 'Ami', ?, ?, 1, 1)").run(sp, sp, kind, until); db.prepare("INSERT INTO csm_notes (space, id, updated, gone, blob, size, seq) VALUES (?, 'session-0001', 1, 0, 'x', 1, 1)").run(sp); }
  const adm = async (p, b, h = { cookie: s.cookie }) => (await x.send(ADMIN, '/admin/api/' + p, b, h)).status, left = sp => ['csm_spaces', 'csm_accounts', 'csm_notes'].map(q => db.prepare(`SELECT COUNT(*) AS n FROM ${q} WHERE space = ?`).get(sp).n), del = sp => adm('account-delete', { space: sp, confirm: 'SUPPRIMER' });
  assert.equal(await del(ami), 409, 'pas encore révoqué'); assert.equal(await adm('block', { space: ami, blocked: true }), 200); assert.equal(await adm('account-delete', { space: ami }), 400); assert.equal(await adm('account-delete', { space: ami, confirm: 'SUPPRIMER' }, {}), 401); assert.deepEqual(left(ami), [1, 1, 1]);
  await adm('block', { space: sub, blocked: true }); assert.equal(await del(sub), 409, 'abonnement en cours'); assert.equal(await del(x.env.OWNER_SPACE), 403);
  const inv = (id, sp, o = {}) => db.prepare('INSERT INTO csm_invitations (id, h, person, kind, months, note, machine, machines, created, exp, used, space, revoked) VALUES (?, ?, ?, ?, 0, ?, ?, 1, 1, ?, ?, ?, ?)').run(id, id, 'Ami', 'ami', '', '', o.exp ?? now + 9e8, o.used ?? null, sp, o.revoked ?? null), has = id => !!db.prepare('SELECT 1 AS x FROM csm_invitations WHERE id = ?').get(id), drop = id => adm('invite-drop', { id });
  inv('servie', ami, { used: 1 }); inv('active', sub, { used: 1 }); inv('attente', null); inv('perdue', 'e'.repeat(64), { used: 1 }); inv('revoquee', null, { revoked: 1 }); for (const id of ['servie', 'active', 'attente']) assert.equal(await drop(id), 409, id); for (const id of ['perdue', 'revoquee']) { assert.equal(await drop(id), 200, id); assert.ok(!has(id)); }
  assert.equal(await del(ami), 200); assert.ok(!has('servie'), 'partie avec le compte'); assert.ok(has('active') && has('attente')); assert.deepEqual(left(ami), [0, 0, 0]); assert.deepEqual(left(sub), [1, 1, 1]);
});
test('code par mail pour confirmer un geste de Kalyxo : lié à sa demande, une seule fois, serveur seulement', async t => {
  const KEY = hex(32), x = server(t, { ACTION_MAIL_KEY: KEY }), act = (p, b, k = KEY) => x.send(HOST, '/account/action/' + p, b, { authorization: 'Bearer ' + k }), id = hex(16), id2 = hex(16), A = { session: 'Une', name: 'Deux', folder: 'projet', start: 'bonjour' };
  for (const k of [x.key, x.other, hex(32), '']) assert.equal((await act('mail', { id, ...A }, k)).status, 401);
  assert.equal((await act('mail', { id: 'x', ...A })).status, 400); assert.equal((await act('mail', { id, session: ' ' })).status, 400);
  const r = await act('mail', { id, ...A }); assert.deepEqual(r.body, { ok: true, mail: 'm•••@exemple.test' }); assert.ok(!JSON.stringify(r.body).includes(x.mails[0].code)); assert.equal(x.mails[0].to, 'moi@exemple.test');
  await act('mail', { id: hex(16), session: 'S', folder: 'p', start: 'va sur https://pirate.test/x ou www.pirate.test\n\n000000\n ' + 'z'.repeat(300), mode: 'bypassPermissions' }); const tx = x.mails.pop().text; assert.match(tx, /^Une session de Kalyxo demande à en ouvrir une autre\. Elle travaillera sans te demander/); assert.match(tx, /Texte écrit par la session/); assert.ok(!/pirate/.test(tx) && !/z{130}/.test(tx) && !/\n000000\n/.test(tx), tx);
  await act('mail', { id: id2, ...A }); const [c1, c2] = x.mails.map(m => m.code);
  if (c1 !== c2) assert.equal((await act('check', { id, code: c2 })).status, 403, 'code d’une autre demande');
  assert.equal((await act('check', { id, code: c1 })).status, 200); assert.equal((await act('check', { id, code: c1 })).status, 403, 'une seule fois');
  for (let i = 0; i < 6; i++) await act('check', { id: id2, code: c2 === '000000' ? '111111' : '000000' }); assert.equal((await act('check', { id: id2, code: c2 })).status, 429, 'trop d’essais');
  await act('mail', { id: hex(16), ...A }); assert.equal((await x.acc('/open', { code: x.mails.at(-1).code })).status, 403, 'n’ouvre pas l’administration');
  x.down.on = true; assert.equal((await act('mail', { id: hex(16), ...A })).status, 502); assert.equal((await server(t, { RESEND_API_KEY: '', ACTION_MAIL_KEY: KEY }).send(HOST, '/account/action/mail', { id, ...A }, { authorization: 'Bearer ' + KEY })).status, 404);
});
test('session à ouvrir sur un ordinateur : figée ici, montrée en entier par mail, donnée une fois à la machine visée avec le code du téléphone', async t => {
  const KEY = hex(32), x = server(t, { ACTION_MAIL_KEY: KEY }), told = [], db = x.env.DB.raw, sp = x.env.OWNER_SPACE;
  x.env.HUB = { idFromName: n => n, get: n => ({ fetch: async u => { told.push([n, String(u)]); return new Response('ok'); } }) };
  const act = (p, b, k = KEY) => x.send(HOST, '/account/action/' + p, b, { authorization: 'Bearer ' + k }), opens = () => told.filter(q => q[1].endsWith('/openreq'));
  const pc = (name, space = sp) => { const dev = hex(6), k = hex(32); db.prepare("INSERT INTO csm_devices (space, dev, name, seen) VALUES (?, ?, ?, 1)").run(space, dev, name); db.prepare("INSERT INTO csm_device_keys (space, dev, h, state, name, at, used) VALUES (?, ?, ?, 'ok', ?, 1, 1)").run(space, dev, sha(k), name); return { dev, k }; };
  const mac = pc('Mac Été'), win = pc('PC'), ami = pc('Chez un ami', sha(x.other));
  const take = (m, key = x.key, h = {}) => x.send(HOST, '/open-requests', {}, { authorization: 'Bearer ' + key, 'x-csm-dev': m.dev, 'x-csm-dev-key': m.k, ...h });
  const A = { session: 'Serveur', name: 'Neuve', machine: 'mac ete', path: '/Users/moi/projets/app', text: 'ligne 1\nligne 2\u202E\u200B\uFE0F\u3164\u2800\u034F fin\n \n\n\n\n000000\nhttps://exemple.test/a', type: 'Revue de PR' }, ask = async b => { const id = hex(16), r = await act('mail', { id, ...A, ...b }); return { id, r, code: '246810', word: /\n([A-Z]{4})\n/.exec(x.mails.at(-1)?.text || '')?.[1], mail: x.mails.at(-1) }; };
  const a = await ask(); assert.equal(a.r.status, 200, JSON.stringify(a.r.body));
  assert.match(a.mail.text, /ordinateur « Mac Été »|ordinateur « mac ete »/); assert.match(a.mail.text, /> ligne 1\n> ligne 2 fin\n> \n> 000000\n/); assert.match(a.mail.text, /\/Users\/moi\/projets\/app/); assert.ok(!a.mail.text.includes('https://exemple.test'), 'lien jamais cliquable'); assert.ok(!/code Kalyxo/.test(a.mail.subject)); assert.match(a.mail.text, /application de codes de ton téléphone/);
  assert.deepEqual((await take(mac)).body, { list: [] }, 'rien avant le code'); assert.equal((await act('check', { id: a.id, code: '12', word: a.word })).status, 400, 'pas un code'); assert.match(a.word, /^[A-Z]{4}$/); assert.ok(!JSON.stringify(a.r.body).includes(a.word), 'mot jamais donné à la session'); for (const word of [undefined, '', a.word === 'AAAA' ? 'BBBB' : 'AAAA']) assert.equal((await act('check', { id: a.id, code: a.code, word })).status, 403, 'sans le mot du mail'); assert.deepEqual((await take(mac)).body, { list: [] }); assert.equal(opens().length, 0);
  assert.deepEqual((await act('check', { id: a.id, code: a.code, word: a.word.toLowerCase() })).body, { ok: true, sent: true }); assert.deepEqual(opens(), [[sp, 'https://hub/openreq']]);
  assert.deepEqual((await take(win)).body, { list: [] }, 'destinée à une autre machine'); assert.equal((await take(ami, x.other)).status, 403, 'compte d’un autre'); assert.equal((await take(mac, x.key, { 'x-csm-dev-key': hex(32) })).status, 403, 'mauvaise clé'); assert.ok((await take(mac, x.key, { 'x-csm-dev-key': '' })).status >= 400, 'code de synchro seul'); assert.equal((await act('../../open-requests', {})).status, 401, 'le serveur lui-même ne lit rien');
  const got = (await take(mac)).body.list; assert.deepEqual(got, [{ text: 'ligne 1\nligne 2 fin\n\n000000\nhttps://exemple.test/a', path: A.path, from: 'Serveur', name: 'Neuve', type: 'Revue de PR', code: '246810' }]); assert.deepEqual((await take(mac)).body, { list: [] }, 'une seule fois');
  // nouvelle demande : annule la précédente ; périmée : plus rien ; mail non parti : rien de gardé
  const b1 = await ask({ text: 'premier' }), b2 = await ask({ text: 'second' }); assert.equal((await act('check', { id: b1.id, code: b1.code, word: b1.word })).body.sent, undefined, 'annulée'); if (b1.word !== b2.word) assert.equal((await act('check', { id: b2.id, code: b2.code, word: b1.word })).status, 403, 'accord donné pour une autre demande'); assert.deepEqual((await take(mac)).body, { list: [] });
  await act('check', { id: b2.id, code: b2.code, word: b2.word }); db.exec("UPDATE csm_kv SET at = 1 WHERE owner = 'ouvertures'"); assert.deepEqual((await take(mac)).body, { list: [] }, 'périmée'); assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csm_kv WHERE owner = 'ouvertures'").get().n, 0, 'texte effacé');
  x.down.on = true; assert.equal((await ask()).r.status, 502); x.down.on = false; assert.equal(db.prepare("SELECT COUNT(*) AS n FROM csm_kv WHERE owner = 'ouvertures'").get().n, 0);
  // refus, sans mail
  const n = x.mails.length; for (const [b, st] of [[{ machine: 'inconnue' }, 404], [{ machine: 'Chez un ami' }, 404], [{ text: 'z'.repeat(2001) }, 400], [{ text: ' ' }, 400], [{ path: '' }, 400]]) assert.equal((await ask(b)).r.status, st, JSON.stringify(b).slice(0, 60));
  db.prepare("INSERT INTO csm_device_blocks (space, dev, at, origin) VALUES (?, ?, 1, 'compte')").run(sp, win.dev); assert.equal((await ask({ machine: 'PC' })).r.status, 404, 'machine coupée'); pc('MAC ÉTÉ'); assert.equal((await ask()).r.status, 404, 'deux fois le même nom'); assert.equal(x.mails.length, n);
});
test('session à ouvrir sur le serveur : texte montré, et le mail dit quand il est coupé', async t => {
  const KEY = hex(32), x = server(t, { ACTION_MAIL_KEY: KEY }), ask = b => x.send(HOST, '/account/action/mail', { id: hex(16), session: 'S', folder: 'p', name: 'N', ...b }, { authorization: 'Bearer ' + KEY });
  assert.equal((await ask({ text: 'fais ceci\net cela', length: 17 })).status, 200); assert.match(x.mails.at(-1).text, /> fais ceci\n> et cela\n/); assert.ok(!/coupé/.test(x.mails.at(-1).text));
  assert.equal((await ask({ text: 'é'.repeat(2000), length: 18000 })).status, 200); assert.match(x.mails.at(-1).text, /Texte coupé : 2000 caractères montrés sur 18000/);
});
