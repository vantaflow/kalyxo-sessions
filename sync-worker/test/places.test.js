// Espace en ligne pour d'autres personnes (src/places.js) : demandé dans Mon compte, accordé à la main dans l'administration. Worker entier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { memoryDb } from './helpers-db.mjs';
import worker from './worker-node.mjs';
import { FULL, askPlace, decidePlace, hasPlace, placeOf, placeSeen, placesList, placesSetting, serverReport, setPlaces } from '../src/places.js';
import { ADMIN_PAGE } from '../src/admin-page.js';
import { activate } from '../src/signup.js';

const hex = n => crypto.randomBytes(n).toString('hex'), sha = v => crypto.createHash('sha256').update(v).digest('hex'), DAY = 864e5, HOST = 'https://compte.exemple.test';
// option allumée par le propriétaire (max places), serveur signalé avec assez de mémoire ; bare : comme après l'installation, éteinte
const PKEY = 'k'.repeat(40), bare = (top = '2') => ({ DB: memoryDb(), PLACES_MAX: top, PLACES_KEY: PKEY });
const base = (max = '2', top = max) => { const env = bare(top); env.DB.raw.exec(`INSERT INTO csm_online (k, v, at) VALUES ('reglage', '{"on":true,"max":${max}}', 1), ('serveur', '{"free":4000,"total":8000,"spaces":[]}', ${Date.now()})`); return env; };
const ask = (env, space, name = 'Léa', ip = hex(4)) => askPlace(env, space, { name, ip, owner: false });

// session d'administration ouverte, comme après l'entrée depuis Mon compte
async function adminCookie(env) {
  const id = hex(16), exp = Date.now() + 3600e3, mac = crypto.createHmac('sha256', `csm-admin|${undefined}|${env.ADMIN_TOTP}`).update(`admin|${exp}|${id}`).digest('hex');
  env.DB.raw.exec(`INSERT INTO csm_admin_sessions (h, created, exp) VALUES ('${sha(id)}', 1, ${exp})`); return `csm_admin=${exp}.${id}.${mac}`;
}
test('demande puis accord : même code des deux côtés, jamais deux demandes ; accord avec le code affiché seulement', async () => {
  const env = base(), a = hex(32), r = await ask(env, a, '  Léa <b> '); assert.equal(r.fresh, true); assert.match(r.place.code, /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/); assert.doesNotMatch(r.place.name, /[<>]/);
  const again = await ask(env, a, 'Autre'); assert.deepEqual([again.fresh, again.place.code, again.place.name], [false, r.place.code, r.place.name]); assert.equal(await hasPlace(env, a), false, 'rien avant l’accord');
  assert.equal((await placesList(env)).list[0].code, r.place.code); assert.ok((await decidePlace(env, a, 'oui', 'AAAA-AAAA')).error); assert.ok((await decidePlace(env, a, 'oui')).error); assert.ok((await decidePlace(env, hex(32), 'oui', r.place.code)).error); assert.ok((await decidePlace(env, a, 'tout', r.place.code)).error);
  assert.equal(await hasPlace(env, a), false); assert.equal((await decidePlace(env, a, 'oui', r.place.code)).ok, true); assert.equal(await hasPlace(env, a), true); assert.equal((await placeOf(env, a)).code, undefined);
  assert.equal((await decidePlace(env, a, 'retirer')).ok, true); assert.equal(await hasPlace(env, a), false); assert.match((await ask(env, a)).error, /déjà refusée/);
});
test('nombre de places : montré sans dire qui, complet refusé avec le même texte, dernière place jamais donnée deux fois', async () => {
  const env = base('2'), [a, b, c, d] = [hex(32), hex(32), hex(32), hex(32)], yes = async s => decidePlace(env, s, 'oui', (await placeOf(env, s)).code);
  assert.deepEqual(await placeSeen(env, a), { state: '', left: 2 }); await ask(env, a); await ask(env, b); await ask(env, c); assert.deepEqual(await placeSeen(env, d), { state: '', left: 2 }, 'une demande en attente ne prend pas de place');
  assert.ok((await yes(a)).ok); assert.deepEqual(await placeSeen(env, d), { state: '', left: 1 });
  const both = await Promise.all([yes(b), yes(c)]); assert.equal(both.filter(x => x.ok).length, 1); const kept = both[0].ok ? c : b; assert.match(both.find(x => !x.ok).error, /plus de place libre/);
  let l = await placesList(env); assert.deepEqual([l.left, l.used, l.waiting, l.max], [0, 2, 1, 2]); assert.equal(l.list.find(x => x.space === kept).state, 'demande', 'reste visible du propriétaire');
  assert.deepEqual(await placeSeen(env, d), { state: '', left: 0 }); assert.deepEqual(await ask(env, d), { status: 409, error: FULL }); assert.match(FULL, /^Places épuisées/); assert.equal((await placeOf(env, d)).state, '');
  await decidePlace(env, a, 'retirer'); assert.equal((await placeSeen(env, d)).left, 1, 'rouvert tout seul'); assert.ok((await ask(env, d)).ok); assert.ok((await yes(kept)).ok);
});
test('dernière place et demandes ensemble : la limite tient dans la base, pas seulement avant l’écriture', async () => {
  const env = base('1'), a = hex(32), late = hex(32), code = (await ask(env, a)).place.code; const prepare = env.DB.prepare.bind(env.DB); let hit = false;
  // l'accord tombe entre la vérification et l'écriture de la demande
  env.DB.prepare = sql => { if (!hit && /^INSERT INTO csm_places/.test(sql)) { hit = true; env.DB.raw.exec(`UPDATE csm_places SET state = 'oui' WHERE code = '${code}'`); } return prepare(sql); };
  assert.deepEqual(await ask(env, late), { status: 409, error: FULL }); assert.ok(hit); assert.equal((await placesList(env)).list.length, 1);
});
test('nombre augmenté ou baissé : personne n’est retiré, les nouvelles demandes suivent', async () => {
  const env = base('2', '3'), l = [hex(32), hex(32)]; for (const s of l) assert.ok((await decidePlace(env, s, 'oui', (await ask(env, s)).place.code)).ok);
  assert.ok((await setPlaces(env, { on: true, max: 1 })).ok); for (const s of l) assert.equal(await hasPlace(env, s), true); assert.equal((await serverReport(env, { free: 4000, total: 8000 })).list.length, 2); assert.equal((await ask(env, hex(32))).error, FULL); assert.equal((await placesList(env)).left, 0);
  assert.ok((await setPlaces(env, { on: true, max: 3 })).ok); assert.ok((await ask(env, hex(32))).ok); assert.equal((await setPlaces(env, { on: true, max: 4 })).status, 400, 'jamais au-dessus de la limite de l’installation');
});
test('interrupteur : éteint au départ, fermé sans programme du serveur ou sans mémoire ; éteint : plus rien de visible, places gardées', async () => {
  const env = bare(), a = hex(32); assert.deepEqual(await placesSetting(env), { on: false, max: 1 }, 'une seule personne au départ'); assert.equal(await placeSeen(env, a), undefined); assert.equal((await ask(env, a)).status, 404);
  assert.match((await setPlaces(env, { on: true, max: 2 })).error, /pas encore installés/); assert.match((await placesList(env)).why, /pas encore installés/);
  await serverReport(env, { free: 900, total: 8000 }); assert.match((await setPlaces(env, { on: true, max: 2 })).error, /900 Mo de mémoire libre/); assert.equal((await placesList(env)).server.free, 900);
  await serverReport(env, { free: 4000, total: 8000 }); env.DB.raw.exec("UPDATE csm_online SET at = at - 3600000 WHERE k = 'serveur'"); assert.match((await setPlaces(env, { on: true, max: 2 })).error, /signe de vie/);
  await serverReport(env, { free: 4000, total: 8000 }); assert.ok((await setPlaces(env, { on: true, max: 2 })).ok); await decidePlace(env, a, 'oui', (await ask(env, a)).place.code); assert.equal(await hasPlace(env, a), true);
  assert.equal((await setPlaces(env, { max: 2 })).status, 400); assert.ok((await setPlaces(env, { on: false })).ok); assert.equal(await hasPlace(env, a), false); assert.equal(await placeSeen(env, a), undefined); assert.deepEqual((await serverReport(env, { free: 1 })).list, []); assert.equal((await decidePlace(env, a, 'oui', 'x')).status, 409);
  assert.equal((await placesList(env)).used, 1, 'accord gardé'); await serverReport(env, { free: 4000 }); await setPlaces(env, { on: true }); assert.equal(await hasPlace(env, a), true); assert.equal((await placesSetting({ ...env, PLACES_MAX: '' })).on, false, 'sans limite d’installation : éteint');
});
test('programme du serveur : reconnu à sa clé seulement, reçoit un repère stable et l’empreinte ; son état passe chez la personne et le propriétaire', async () => {
  const env = base(), a = hex(32), go = async (key, body, e = env) => { const r = await worker.fetch(new Request(HOST + '/porte/espaces', { method: 'POST', headers: key ? { authorization: 'Bearer ' + key } : {}, body: JSON.stringify(body) }), e, { waitUntil() { } }); return { status: r.status, body: await r.json() }; };
  await decidePlace(env, a, 'oui', (await ask(env, a)).place.code);
  for (const [k, e] of [['', env], ['x'.repeat(40), env], [PKEY, { ...env, PLACES_KEY: '' }], ['', { ...env, PLACES_KEY: '' }], ['court', { ...env, PLACES_KEY: 'court' }]]) assert.equal((await go(k, {}, e)).status, 404);
  const r = await go(PKEY, { free: 4000, total: 8000 }); assert.equal(r.status, 200); assert.equal(r.body.on, true); assert.equal(r.body.list.length, 1); assert.deepEqual(Object.keys(r.body.list[0]).sort(), ['ref', 'space'], 'ni nom ni code'); const { ref } = r.body.list[0]; assert.match(ref, /^[0-9a-f]{24}$/);
  assert.equal((await placeOf(env, a)).ready, false); await go(PKEY, { free: 4000, spaces: [{ ref, state: 'pret' }] }); assert.equal((await placeOf(env, a)).ready, true);
  await go(PKEY, { free: 4000, spaces: [{ ref, state: 'erreur', error: '<b>disque' }, { ref: '../x', state: 'pret' }] }); const x = (await placesList(env)).list[0]; assert.deepEqual([x.space_state, x.error], ['erreur', '‹b›disque']); assert.equal((await placeOf(env, a)).ready, false);
  await go(PKEY, { free: 4000, kept: [{ n: 2, since: 5, stuck: true }, { n: 'x', since: 1 }, null] }); assert.deepEqual((await placesList(env)).server.kept, [{ n: 2, since: 5, stuck: true }]);
  const b = hex(32); env.DB.raw.exec(`UPDATE csm_places SET space = '${b}'`); assert.deepEqual((await go(PKEY, { free: 4000 })).body.list, [{ space: b, ref }], 'code changé : même repère');
});
test('bornes : places, demandes en attente, par adresse, durée ; sans nom ou propriétaire : refusé', async () => {
  const env = base('1'), [a, b] = [hex(32), hex(32)], ca = (await ask(env, a)).place.code, cb = (await ask(env, b)).place.code;
  const both = await Promise.all([decidePlace(env, a, 'oui', ca), decidePlace(env, b, 'oui', cb)]); assert.equal(both.filter(x => x.ok).length, 1, 'une seule place, même ensemble'); assert.match(both.find(x => !x.ok).error, /plus de place/); assert.equal((await ask(env, hex(32))).error, FULL); env.PLACES_MAX = '3'; env.DB.raw.exec(`UPDATE csm_online SET v = '{"on":true,"max":3}' WHERE k = 'reglage'`);
  assert.equal((await ask(env, hex(32), '   ')).status, 400); assert.equal((await askPlace(env, hex(32), { name: 'x', ip: 'q', owner: true })).status, 409);
  for (let i = 0; i < 3; i++) assert.ok((await ask(env, hex(32), 'x', 'même')).ok); assert.equal((await ask(env, hex(32), 'x', 'même')).status, 429);
  const many = await Promise.all(Array.from({ length: 30 }, () => ask(env, hex(32)))); assert.ok(many.some(x => x.status === 503)); assert.equal((await placesList(env)).list.filter(x => x.state === 'demande').length, 20);
  env.DB.raw.exec(`UPDATE csm_places SET at = ${Date.now() - 15 * DAY} WHERE state = 'demande'`); assert.equal((await placesList(env)).list.length, 1, 'sans réponse : effacée, l’accord reste');
  const c = hex(32); await ask(env, c); await decidePlace(env, c, 'non'); assert.ok((await ask(env, c)).error); env.DB.raw.exec(`UPDATE csm_places SET decided = ${Date.now() - 31 * DAY} WHERE state = 'non'`); assert.ok((await ask(env, c)).ok, 'de nouveau possible après 30 jours');
});
test('par le Worker : éteint sans réglage ; le propriétaire n’en a pas besoin ; administration fermée sans session ; la porte apprend la réponse', async t => {
  const key = hex(32), other = hex(32), real = globalThis.fetch; globalThis.fetch = async () => new Response('{}'); t.after(() => { globalThis.fetch = real; });
  const env = { ...base(), STORE: 's3', S3_ENDPOINT: 'https://s3.test', S3_BUCKET: 'b', S3_REGION: 'r', S3_KEY_ID: 'x', S3_SECRET: 'y', ADMIN_TOTP: 'JBSWY3DPEHPK3PXP', SIGNUP: 'invite', OWNER_SPACE: sha(key) };
  for (const k of [key, other]) env.DB.raw.exec(`INSERT INTO csm_spaces (space, createdAt, ipHash) VALUES ('${sha(k)}', 1, '')`);
  const go = async (e, p, k, body, method = body ? 'POST' : 'GET') => { const r = await worker.fetch(new Request(HOST + p, { method, headers: { 'content-type': 'application/json', origin: HOST, 'cf-connecting-ip': '192.0.2.1', ...(k ? { authorization: 'Bearer ' + k } : {}) }, body: body && JSON.stringify(body) }), e, { waitUntil() { } }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const off = { ...env, PLACES_MAX: '' }; assert.equal((await go(off, '/account', other)).body.place, undefined); assert.equal((await go(off, '/account/place', other, { name: 'x' })).status, 404);
  { const idle = { ...env, DB: env.DB }; env.DB.raw.exec("UPDATE csm_online SET v = '{}' WHERE k = 'reglage'"); const seen = (await go(idle, '/account', other)).body; assert.equal(seen.place, undefined, 'option éteinte : aucun nombre'); assert.equal((await go(idle, '/account/place', other, { name: 'x' })).status, 404); env.DB.raw.exec(`UPDATE csm_online SET v = '{"on":true,"max":2}' WHERE k = 'reglage'`); }
  assert.deepEqual((await go(env, '/account', other)).body.place, { state: '', left: 2 }); assert.equal((await go(env, '/account', key)).body.place, undefined); assert.equal((await go(env, '/account/place', key, { name: 'Moi' })).status, 409);
  const r = await go(env, '/account/place', other, { name: 'Léa' }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await go(env, '/account', other)).body.place.code, r.body.place.code);
  assert.equal((await go(env, '/admin/api/places', other, { on: false })).status, 401, 'interrupteur : propriétaire seulement'); assert.equal((await placesSetting(env)).on, true);
  for (const p of ['/admin/api/places', '/admin/api/place']) assert.equal((await go(env, p, other, p.endsWith('place') ? { space: sha(other), action: 'oui', code: r.body.place.code } : undefined)).status, 401, p); assert.equal(await hasPlace(env, sha(other)), false);
  assert.equal((await go(env, '/account/place', other, { cancel: true })).body.place.state, ''); assert.ok((await go(env, '/account/place', other, { name: 'Léa' })).body.ok);
});
test('changement de code : la place suit le compte ; compte supprimé : plus rien', async () => {
  const env = { ...base(), SIGNUP: 'open' }, a = hex(32), b = hex(32), c = (await ask(env, a)).place.code; await decidePlace(env, a, 'oui', c);
  for (const s of [a, b]) env.DB.raw.exec(`INSERT INTO csm_spaces (space, createdAt, ipHash) VALUES ('${s}', 1, '')`);
  env.DB.raw.exec(`INSERT INTO csm_accounts (space, prev, hold, at) VALUES ('${b}', '${a}', ${Date.now() + DAY}, 1)`);
  const why = await activate(new Request(HOST), env, { waitUntil() { } }, b, a); assert.equal(why, ''); assert.deepEqual([await hasPlace(env, a), await hasPlace(env, b)], [false, true]);
});
test('page d’administration : nom échappé, code montré, « Accepter » fermé quand c’est complet', () => {
  const P = ADMIN_PAGE(true, false, true, true), i = P.indexOf('function placesHtml('), j = P.indexOf('function render()', i), ctx = { esc: s => String(s).replace(/</g, '&lt;'), day: () => 'hier' }; vm.runInNewContext(P.slice(i, j) + '\nthis.f = placesHtml;', ctx);
  const list = [{ space: 's1', name: '<img src=x>', code: 'ABCD-2345', at: 1, state: 'demande' }, { space: 's2', name: 'Léa', code: '', decided: 1, state: 'oui' }], h = ctx.f({ on: true, used: 1, max: 2, list });
  assert.doesNotMatch(h, /<img/); assert.match(h, /ABCD-2345/); assert.match(h, /data-do="oui">/); assert.match(h, /data-place="s2" data-do="retirer"/); assert.match(ctx.f({ on: true, used: 2, max: 2, list }), /plus de place libre.*data-do="oui" disabled/); assert.match(ctx.f({ used: 0, max: 2, list: [] }), /Personne n’a demandé/);
});
test('page d’administration : places libres, demandes en attente, mémoire, raison du blocage, mode d’emploi', () => {
  const P = ADMIN_PAGE(true, false, true, true), i = P.indexOf('function placesHtml('), j = P.indexOf('function render()', i), ctx = { esc: s => String(s).replace(/</g, '&lt;'), day: () => 'hier', DAY }; vm.runInNewContext(P.slice(i, j) + '\nthis.f = placesSetHtml; this.g = placesLeft;', ctx);
  const p = { on: true, max: 2, top: 2, used: 1, left: 1, waiting: 3, why: '', need: 1300, server: { free: 5000, total: 8000, kept: [] }, list: [] };
  assert.equal(ctx.g(p), '1 place libre sur 2 · 3 demandes en attente'); assert.equal(ctx.g({ ...p, left: 0, waiting: 0 }), 'Places épuisées sur 2'); assert.match(ctx.f(p), /1 place libre sur 2/); assert.match(ctx.f(p), /4,9 Go/); assert.match(ctx.f(p), /environ 2 sessions/); assert.match(ctx.f(p), /data-places="eteindre"/);
  const kept = (since, o) => ctx.f({ ...p, server: { ...p.server, kept: [{ n: 3, since, ...o }] } }); assert.match(kept(Date.now() - 31 * DAY), /Données encore gardées.*n° 3/); assert.doesNotMatch(kept(Date.now() - 2 * DAY), /encore gardées/); assert.match(kept(1, { stuck: true }), /ne s’arrête pas/);
  const off = ctx.f({ ...p, on: false, why: 'Pas <assez> de mémoire' }); assert.match(off, /data-places="allumer" disabled/); assert.match(off, /Pas &lt;assez/); assert.doesNotMatch(off, /place libre/);
  for (const t of ['Comment ça marche', 'lit le même code court', 'Une demande ne prend pas de place', 'peut techniquement lire']) assert.ok(P.includes(t), t);
});
test('Mon compte : places restantes, « Places épuisées » sans bouton, espace prêt', async () => {
  const { ACCOUNT_PAGE } = await import('../src/account-page.js'), i = ACCOUNT_PAGE.indexOf('function placeHtml('), j = ACCOUNT_PAGE.indexOf('var ACTOR', i), ctx = { esc: String, when: () => 'hier' }; vm.runInNewContext(ACCOUNT_PAGE.slice(i, j) + '\nthis.f = placeHtml;', ctx);
  assert.match(ctx.f({ state: '', left: 2 }), /Il reste 2 places.*placeask/); assert.match(ctx.f({ state: '', left: 1 }), /Il reste 1 place\./); const full = ctx.f({ state: '', left: 0 }); assert.match(full, /Places épuisées/); assert.doesNotMatch(full, /<button/);
  assert.match(ctx.f({ state: 'oui', ready: true }), /placeopen/); assert.doesNotMatch(ctx.f({ state: 'oui', ready: false }), /placeopen/);
  const k = ACCOUNT_PAGE.indexOf('function ours('), l = ACCOUNT_PAGE.indexOf('// entrée demandée à la porte', k), c2 = { URL, files: { app: 'https://app.exemple.test' } }; vm.runInNewContext(ACCOUNT_PAGE.slice(k, l) + '\nthis.f = ours;', c2);
  for (const u of ['https://app.exemple.test/__porte?t=1', 'https://app2.exemple.test/__porte?t=1']) assert.ok(c2.f(u), u); for (const u of ['https://pirate.test/__porte?t=1', 'https://a.app2.exemple.test/__porte', 'http://app2.exemple.test/__porte', 'https://app2.exemple.test/autre', '']) assert.ok(!c2.f(u), u);
});
test('interrupteur par l’administration ouverte : allumé, éteint, refusé avec la raison ; jamais depuis une autre page', async t => {
  const real = globalThis.fetch; globalThis.fetch = async () => new Response('{}'); t.after(() => { globalThis.fetch = real; });
  const env = { ...bare(), ADMIN_TOTP: 'JBSWY3DPEHPK3PXP', SIGNUP: 'invite', STORE: 's3', S3_ENDPOINT: 'https://s3.test', S3_BUCKET: 'b', S3_REGION: 'r', S3_KEY_ID: 'x', S3_SECRET: 'y' }, cookie = await adminCookie(env);
  const go = async (body, origin = HOST) => { const r = await worker.fetch(new Request(HOST + '/admin/api/places', { method: body ? 'POST' : 'GET', headers: { cookie, origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), env, { waitUntil() { } }); return { status: r.status, body: await r.json() }; };
  const seen = await go(); assert.equal(seen.status, 200, JSON.stringify(seen)); assert.equal(seen.body.on, false); const no = await go({ on: true, max: 2 }); assert.equal(no.status, 409, JSON.stringify(no)); assert.match(no.body.error, /pas encore installés/);
  await serverReport(env, { free: 4000, total: 8000 }); assert.deepEqual((await go({ on: true, max: 2 })).body, { ok: true, on: true, max: 2 }); assert.equal((await go({ on: false }, 'https://app2.exemple.test')).status, 403); assert.equal((await go()).body.on, true); assert.equal((await go({ on: false })).body.on, false);
});
test('accepter un espace ne crée aucun contact ni aucun salon', async () => {
  const env = base(), a = hex(32), n = () => ['csm_salons', 'csm_invites', 'csm_salon_msgs'].map(t => env.DB.raw.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c); const before = n(); assert.ok((await decidePlace(env, a, 'oui', (await ask(env, a)).place.code)).ok); assert.deepEqual(n(), before); assert.deepEqual(before, [0, 0, 0]);
});
test('limite réelle : l’administration ne dépasse jamais ce que le serveur sait tenir', async () => {
  const env = bare('50'); await serverReport(env, { top: 2, free: 4000, total: 8000 }); assert.equal((await placesList(env)).top, 2); assert.equal((await setPlaces(env, { on: true, max: 3 })).status, 400); assert.ok((await setPlaces(env, { on: true, max: 2 })).ok);
  await serverReport(env, { top: 1, free: 4000 }); assert.equal((await placesSetting(env)).max, 1, 'une adresse retirée : une place de moins proposée'); const a = hex(32), b = hex(32); assert.ok((await decidePlace(env, a, 'oui', (await ask(env, a)).place.code)).ok); assert.equal((await ask(env, b)).error, FULL);
});
test('changement de code : la place suit même si le nouveau code en avait demandé une ; jamais deux lignes, jamais une place bloquée', async () => {
  const env = { ...base(), SIGNUP: 'open' }, a = hex(32), b = hex(32); await decidePlace(env, a, 'oui', (await ask(env, a)).place.code); await ask(env, b); for (const s of [a, b]) env.DB.raw.exec(`INSERT INTO csm_spaces (space, createdAt, ipHash) VALUES ('${s}', 1, '')`);
  env.DB.raw.exec(`INSERT INTO csm_accounts (space, prev, hold, at) VALUES ('${b}', '${a}', ${Date.now() + DAY}, 1)`); assert.equal(await activate(new Request(HOST), env, { waitUntil() { } }, b, a), ''); assert.deepEqual([await hasPlace(env, a), await hasPlace(env, b)], [false, true]); assert.equal((await placesList(env)).list.length, 1);
});
test('porte : un visiteur est limité avant la base ; la porte elle-même, jamais', async () => {
  const env = base(), go = ip => worker.fetch(new Request(HOST + '/porte/compte', { method: 'POST', headers: ip ? { 'cf-connecting-ip': ip } : {}, body: JSON.stringify({ space: hex(32) }) }), env, { waitUntil() { } }).then(r => r.status); let asked = 0; const prepare = env.DB.prepare.bind(env.DB); env.DB.prepare = q => { asked++; return prepare(q); };
  const out = []; for (let i = 0; i < 40; i++) out.push(await go('198.51.100.77')); assert.deepEqual([out.filter(x => x === 200).length, out.filter(x => x === 429).length], [30, 10]); const n = asked; await go('198.51.100.77'); assert.equal(asked, n, 'refusé sans lire la base'); for (let i = 0; i < 60; i++) assert.equal(await go(''), 200); assert.equal(await go('198.51.100.78'), 200);
});
