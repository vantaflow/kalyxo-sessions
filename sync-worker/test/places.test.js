// Espace en ligne pour d'autres personnes (src/places.js) : demandé dans Mon compte, accordé à la main dans l'administration. Worker entier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { memoryDb } from './helpers-db.mjs';
import worker from './worker-node.mjs';
import { FULL, askPlace, decidePlace, hasPlace, placeOf, placeSeen, placesList, placesSetting, serverReport as report, setPlaces, badHost, askMail, confirmMail, mailPlaces, hostFree, setNames, letter, CLOSED } from '../src/places.js';
import { ADMIN_PAGE } from '../src/admin-page.js';
import { activate } from '../src/signup.js';

const hex = n => crypto.randomBytes(n).toString('hex'), sha = v => crypto.createHash('sha256').update(v).digest('hex'), DAY = 864e5, HOST = 'https://compte.exemple.test';
// option allumée par le propriétaire (max places), serveur signalé avec assez de mémoire ; bare : comme après l'installation, éteinte
const PKEY = 'k'.repeat(40), DOM = 'exemple.test', bare = (top = '2') => ({ DB: memoryDb(), PLACES_MAX: top, PLACES_KEY: PKEY });
const base = (max = '2', top = max) => { const env = bare(top); env.DB.raw.exec(`INSERT INTO csm_online (k, v, at) VALUES ('reglage', '{"on":true,"max":${max}}', 1), ('serveur', '{"free":4000,"total":8000,"spaces":[],"domain":"${DOM}","wild":"","clear":[]}', ${Date.now()})`); return env; };
// le programme du serveur a vérifié chaque nom demandé (clear), sauf quand un essai dit le contraire
const serverReport = (env, b) => report(env, { domain: DOM, wild: '', clear: env.DB.raw.prepare("SELECT name FROM csm_place_names WHERE state = 'demande'").all().map(r => r.name), ...b });
const verified = env => env.DB.raw.exec(`UPDATE csm_online SET v = json_set(v, '$.clear', (SELECT json_group_array(name) FROM csm_place_names WHERE state = 'demande')) WHERE k = 'serveur'`);
const ask = async (env, space, name = 'Léa', ip = hex(4), host = 'p' + hex(5)) => { const r = await askPlace(env, space, { name, ip, owner: false, host }); verified(env); return r; };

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
  assert.deepEqual(await placeSeen(env, a), { state: '', left: 2, domain: DOM }); await ask(env, a); await ask(env, b); await ask(env, c); assert.deepEqual(await placeSeen(env, d), { state: '', left: 2, domain: DOM }, 'une demande en attente ne prend pas de place');
  assert.ok((await yes(a)).ok); assert.deepEqual(await placeSeen(env, d), { state: '', left: 1, domain: DOM });
  const both = await Promise.all([yes(b), yes(c)]); assert.equal(both.filter(x => x.ok).length, 1); const kept = both[0].ok ? c : b; assert.match(both.find(x => !x.ok).error, /plus de place libre/);
  let l = await placesList(env); assert.deepEqual([l.left, l.used, l.waiting, l.max], [0, 2, 1, 2]); assert.equal(l.list.find(x => x.space === kept).state, 'demande', 'reste visible du propriétaire');
  assert.deepEqual(await placeSeen(env, d), { state: '', left: 0, domain: DOM }); assert.deepEqual(await ask(env, d), { status: 409, error: FULL }); assert.match(FULL, /^Places épuisées/); assert.equal((await placeOf(env, d)).state, '');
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
test('interrupteur : éteint au départ, fermé sans programme du serveur ou sans mémoire ; éteint : « Indisponible », places gardées', async () => {
  const env = bare(), a = hex(32); assert.deepEqual(await placesSetting(env), { on: false, max: 1 }, 'une seule personne au départ'); assert.deepEqual(await placeSeen(env, a), { state: 'indisponible' }); assert.deepEqual(await ask(env, a), { status: 409, error: CLOSED }, 'refusé aussi par le serveur, même texte'); assert.equal(await placeSeen({ ...env, PLACES_MAX: '' }, a), undefined, 'jamais installée : pas de carte');
  assert.match((await setPlaces(env, { on: true, max: 2 })).error, /pas encore installés/); assert.match((await placesList(env)).why, /pas encore installés/);
  await serverReport(env, { free: 900, total: 8000 }); assert.match((await setPlaces(env, { on: true, max: 2 })).error, /900 Mo de mémoire libre/); assert.equal((await placesList(env)).server.free, 900);
  await serverReport(env, { free: 4000, total: 8000 }); env.DB.raw.exec("UPDATE csm_online SET at = at - 3600000 WHERE k = 'serveur'"); assert.match((await setPlaces(env, { on: true, max: 2 })).error, /signe de vie/);
  await serverReport(env, { free: 4000, total: 8000 }); assert.ok((await setPlaces(env, { on: true, max: 2 })).ok); await decidePlace(env, a, 'oui', (await ask(env, a)).place.code); assert.equal(await hasPlace(env, a), true);
  assert.equal((await setPlaces(env, { max: 2 })).status, 400); assert.ok((await setPlaces(env, { on: false })).ok); assert.equal(await hasPlace(env, a), false); assert.equal((await placeSeen(env, a)).state, 'ferme'); assert.deepEqual((await serverReport(env, { free: 1 })).list, []); assert.equal((await decidePlace(env, a, 'oui', 'x')).status, 409);
  assert.equal((await placesList(env)).used, 1, 'accord gardé'); await serverReport(env, { free: 4000 }); await setPlaces(env, { on: true }); assert.equal(await hasPlace(env, a), true); assert.equal((await placesSetting({ ...env, PLACES_MAX: '' })).on, false, 'sans limite d’installation : éteint');
});
test('programme du serveur : reconnu à sa clé seulement, reçoit un repère stable et l’empreinte ; son état passe chez la personne et le propriétaire', async () => {
  const env = base(), a = hex(32), go = async (key, body, e = env) => { const r = await worker.fetch(new Request(HOST + '/porte/espaces', { method: 'POST', headers: key ? { authorization: 'Bearer ' + key } : {}, body: JSON.stringify(body) }), e, { waitUntil() { } }); return { status: r.status, body: await r.json() }; };
  await decidePlace(env, a, 'oui', (await ask(env, a)).place.code);
  for (const [k, e] of [['', env], ['x'.repeat(40), env], [PKEY, { ...env, PLACES_KEY: '' }], ['', { ...env, PLACES_KEY: '' }], ['court', { ...env, PLACES_KEY: 'court' }]]) assert.equal((await go(k, {}, e)).status, 404);
  const r = await go(PKEY, { free: 4000, total: 8000 }); assert.equal(r.status, 200); assert.equal(r.body.on, true); assert.equal(r.body.list.length, 1); assert.deepEqual(Object.keys(r.body.list[0]).sort(), ['host', 'ref', 'space'], 'ni nom ni code'); const { ref, host } = r.body.list[0]; assert.match(ref, /^[0-9a-f]{24}$/);
  assert.equal((await placeOf(env, a)).ready, false); await go(PKEY, { free: 4000, spaces: [{ ref, state: 'pret', host: 'autre' }] }); assert.equal((await placeOf(env, a)).ready, false, 'prêt à une autre adresse : pas encore'); await go(PKEY, { free: 4000, spaces: [{ ref, state: 'pret', host }] }); assert.equal((await placeOf(env, a)).ready, true);
  await go(PKEY, { free: 4000, spaces: [{ ref, state: 'erreur', error: '<b>disque' }, { ref: '../x', state: 'pret' }] }); const x = (await placesList(env)).list[0]; assert.deepEqual([x.space_state, x.error], ['erreur', '‹b›disque']); assert.equal((await placeOf(env, a)).ready, false);
  await go(PKEY, { free: 4000, kept: [{ n: 2, since: 5, stuck: true }, { n: 'x', since: 1 }, null] }); assert.deepEqual((await placesList(env)).server.kept, [{ n: 2, since: 5, stuck: true }]);
  const b = hex(32); env.DB.raw.exec(`UPDATE csm_places SET space = '${b}'; UPDATE csm_place_names SET space = '${b}'`); assert.deepEqual((await go(PKEY, { free: 4000 })).body.list, [{ space: b, ref, host }], 'code changé : même repère');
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
  { const idle = { ...env, DB: env.DB }; env.DB.raw.exec("UPDATE csm_online SET v = '{}' WHERE k = 'reglage'"); const seen = (await go(idle, '/account', other)).body; assert.deepEqual(seen.place, { state: 'indisponible' }, 'option éteinte : ni nombre ni raison'); const no = await go(idle, '/account/place', other, { name: 'x', host: 'lea' }); assert.deepEqual([no.status, no.body.error], [409, CLOSED]); env.DB.raw.exec(`UPDATE csm_online SET v = '{"on":true,"max":2}' WHERE k = 'reglage'`); }
  assert.deepEqual((await go(env, '/account', other)).body.place, { state: '', left: 2, domain: DOM }); assert.equal((await go(env, '/account', key)).body.place, undefined); assert.equal((await go(env, '/account/place', key, { name: 'Moi', host: 'moi' })).status, 404);
  const r = await go(env, '/account/place', other, { name: 'Léa', host: 'lea' }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await go(env, '/account', other)).body.place.code, r.body.place.code);
  assert.equal((await go(env, '/admin/api/places', other, { on: false })).status, 401, 'interrupteur : propriétaire seulement'); assert.equal((await placesSetting(env)).on, true);
  for (const p of ['/admin/api/places', '/admin/api/place']) assert.equal((await go(env, p, other, p.endsWith('place') ? { space: sha(other), action: 'oui', code: r.body.place.code } : undefined)).status, 401, p); assert.equal(await hasPlace(env, sha(other)), false);
  assert.equal((await go(env, '/account/place', other, { cancel: true })).body.place.state, ''); assert.ok((await go(env, '/account/place', other, { name: 'Léa', host: 'lea' })).body.ok);
});
test('changement de code : la place suit le compte ; compte supprimé : plus rien', async () => {
  const env = { ...base(), SIGNUP: 'open' }, a = hex(32), b = hex(32), c = (await ask(env, a)).place.code; await decidePlace(env, a, 'oui', c);
  for (const s of [a, b]) env.DB.raw.exec(`INSERT INTO csm_spaces (space, createdAt, ipHash) VALUES ('${s}', 1, '')`);
  env.DB.raw.exec(`INSERT INTO csm_accounts (space, prev, hold, at) VALUES ('${b}', '${a}', ${Date.now() + DAY}, 1)`);
  const why = await activate(new Request(HOST), env, { waitUntil() { } }, b, a); assert.equal(why, ''); assert.deepEqual([await hasPlace(env, a), await hasPlace(env, b)], [false, true]);
});
test('page d’administration : nom échappé, code montré, « Accepter » fermé quand c’est complet', () => {
  const P = ADMIN_PAGE(true, false, true, true), i = P.indexOf('function placesHtml('), j = P.indexOf('function render()', i), ctx = { esc: s => String(s).replace(/</g, '&lt;'), day: () => 'hier' }; vm.runInNewContext(P.slice(i, j) + '\nthis.f = placesHtml;', ctx);
  const list = [{ space: 's1', name: '<img src=x>', code: 'ABCD-2345', at: 1, state: 'demande', host: 'lea', dns: 'ok' }, { space: 's2', name: 'Léa', code: '', decided: 1, state: 'oui' }], h = ctx.f({ on: true, used: 1, max: 2, list });
  assert.doesNotMatch(h, /<img/); assert.match(h, /ABCD-2345/); assert.match(h, /data-do="oui">/); assert.match(h, /data-place="s2" data-do="retirer"/); assert.match(ctx.f({ on: true, used: 2, max: 2, list }), /plus de place libre.*data-do="oui" disabled/); assert.match(ctx.f({ used: 0, max: 2, list: [] }), /Personne n’a fait de demande/); const say = more => ctx.f({ on: true, used: 0, max: 2, domain: DOM, list: [{ ...list[0], ...more }] }); assert.match(say({}), /lea\.exemple\.test/); assert.match(say({ dns: 'ailleurs' }), /mène déjà ailleurs.*data-do="oui" disabled/); assert.match(say({ dns: 'attente' }), /vérification.*data-do="oui" disabled/);
  const own = more => ctx.f({ on: true, used: 1, max: 2, domain: DOM, list: [{ ...list[1], host: 'lea', space_state: 'pret', ...more }] }); assert.match(own({ news: { kind: 'pret', state: 'échec' } }), /non parti.*data-do="mail"/); assert.doesNotMatch(own({ news: { kind: 'pret', state: 'parti' } }), /data-do="mail"/); assert.match(own({ next: 'louise', dns: 'ok' }), /louise\.exemple\.test.*data-do="nom-oui">/);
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
  assert.match(ctx.f({ state: '', left: 2 }), /Il reste 2 places.*data-a="placeform">Activer/); assert.match(ctx.f({ state: '', left: 1 }), /Il reste 1 place\./);
  for (const [p, re] of [[{ state: '', left: 0 }, /Places épuisées/], [{ state: 'indisponible' }, /^<p[^>]*><b>Indisponible pour le moment\.<\/b><\/p>$/], [{ state: 'ferme' }, /Indisponible pour le moment\..*Tes données sont gardées/], [{ state: 'preparation', host: 'lea.x.fr' }, /se prépare.*lea\.x\.fr/], [{ state: 'erreur' }, /pas encore prêt/], [{ state: 'non' }, /pas été acceptée/], [{ state: 'non', was: true }, /fermé/]]) { const h = ctx.f(p); assert.match(h, re); assert.doesNotMatch(h, /<button/, p.state); }
  assert.match(ctx.f({ state: 'pret', host: 'lea.x.fr' }), /lea\.x\.fr.*placeopen">Ouvrir/); assert.match(ctx.f({ state: 'demande', code: 'ABCD-2345', host: 'lea.x.fr' }), /ABCD-2345.*placecancel/); const form = (p, f) => ctx.f({ state: '', left: 1, domain: 'x.fr', ...p }, { name: '', host: '', mail: '', code: '', ...f });
  assert.match(form({ mail: '' }), /pfMail.*effacée avec ton compte.*Recevoir le code/); assert.match(form({ mail: '' }, { sent: true }), /pfCode.*Envoyer ma demande/); assert.doesNotMatch(form({ mail: 'l•••@x.fr' }), /id="pfMail"/); assert.doesNotMatch(form({}), /mail/i, 'serveur sans mail : rien à demander');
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
test('administration déjà ouverte : la rubrique « Personnes » se remplit dès l’arrivée, sans attendre un rafraîchissement', () => {
  const P = ADMIN_PAGE(true, false, true, true); assert.match(P, /show\(first\); load\(\); \}\)/); assert.match(P, /data-v="personnes"/); assert.match(P, /\^#\(accueil\|personnes\|/); assert.match(P, /'personnes', 'comptes', 'machines'\]\.indexOf/);
});
// ---------------------------------------------------------------- adresse choisie
test('adresse : règles, noms réservés ou trompeurs, liste du serveur et du propriétaire ; pris et réservé répondent pareil', async () => {
  for (const n of ['lea', 'lea-martin', 'lea2', 'abc', 'a'.repeat(30), 'claudine', 'badminton', 'supporter', 'leo-75']) assert.equal(badHost(n), '', n);
  for (const n of ['', 'le', 'a'.repeat(31), '-lea', 'lea-', 'le--a', 'xn--lea', 'Lea', 'léa', 'le_a', 'le.a', '123', '1-2-3', 'app', 'app2', 'admin', 'adm1n', 'l0gin', 'mon-login', 'kalyxo', 'ka1yxo', 'mon-kalyxo-pro', 'k-a-l-y-x-o', 'anthropic-fr', 'claude', 'claude-code', 'support', 'supp0rt', 'api', 'www', 'mail', 'dns', 'secours']) assert.notEqual(badHost(n), '', n);
  const env = base(), a = hex(32), b = hex(32); await report(env, { free: 4000, domain: DOM, wild: '', taken: ['vitrine'] }); assert.ok((await setNames(env, 'Blog, boutique-2')).ok); assert.equal((await setNames(env, 'a.b')).status, 400); await ask(env, a, 'Léa', '1', 'lea');
  const said = await Promise.all(['vitrine', 'blog', 'admin', 'lea'].map(n => hostFree(env, b, n))); assert.equal(new Set(said).size, 1); assert.match(said[0], /pas disponible/); assert.equal(await hostFree(env, b, ' ZOE '), '');
});
test('adresse : réservée avec la demande, jamais deux fois, rendue si la demande tombe ; acceptée seulement une fois vérifiée', async () => {
  const env = base('2'), [a, b] = [hex(32), hex(32)], both = await Promise.all([ask(env, a, 'A', '1', 'lea'), ask(env, b, 'B', '2', 'lea')]); assert.equal(both.filter(x => x.ok).length, 1); const [w, l] = both[0].ok ? [a, b] : [b, a]; assert.equal((await placeOf(env, l)).state, '', 'ni demande à moitié faite'); assert.match(both.find(x => !x.ok).error, /pas disponible/);
  await cancelPlaceOf(env, w); const r = await askPlace(env, l, { name: 'L', host: 'lea', ip: '3', owner: false }); assert.ok(r.ok); const code = r.place.code; assert.equal(r.place.host, 'lea.' + DOM);
  const say = async v => { await report(env, { free: 4000, domain: DOM, wild: '', ...v }); return decidePlace(env, l, 'oui', code); }; assert.match((await say({})).error, /vérifie encore/); assert.match((await say({ away: ['lea'] })).error, /mène déjà ailleurs/); assert.ok((await say({ clear: ['lea'] })).ok);
  await decidePlace(env, l, 'retirer'); assert.match(await hostFree(env, w, 'lea'), /pas disponible/, 'réservée 90 jours'); env.DB.raw.exec(`UPDATE csm_place_names SET freed = ${Date.now() - 89 * DAY}`); await placesList(env); assert.match(await hostFree(env, w, 'lea'), /pas disponible/); env.DB.raw.exec(`UPDATE csm_place_names SET freed = ${Date.now() - 91 * DAY}`); await placesList(env); assert.equal(await hostFree(env, w, 'lea'), '');
});
const cancelPlaceOf = async (env, s) => (await import('../src/places.js')).cancelPlace(env, s);
test('changer d’adresse : nouvel accord ; l’ancienne marche jusque-là, puis reste réservée à la même personne', async () => {
  const env = base(), a = hex(32), b = hex(32); await decidePlace(env, a, 'oui', (await ask(env, a, 'Léa', '1', 'lea')).place.code); const list = async () => (await serverReport(env, { free: 4000 })).list.map(x => x.host);
  const r = await ask(env, a, '', '1', 'louise'); assert.ok(r.change && r.ok); assert.deepEqual(await list(), ['lea']); let p = await placeOf(env, a); assert.deepEqual([p.host, p.next], ['lea.' + DOM, 'louise.' + DOM]); assert.equal((await placesList(env)).waiting, 1); assert.ok((await ask(env, a, '', '1', 'lucie')).place.next.startsWith('louise'), 'une à la fois');
  assert.equal((await decidePlace(env, a, 'nom-oui', '', 'autre')).status, 409, 'le nom affiché, pas un autre'); assert.ok((await decidePlace(env, a, 'nom-non')).ok); assert.equal(await hostFree(env, b, 'louise'), '', 'refusé : rendu'); await ask(env, a, '', '1', 'louise'); assert.ok((await decidePlace(env, a, 'nom-oui', '', 'louise')).ok); assert.deepEqual(await list(), ['louise']);
  assert.match(await hostFree(env, b, 'lea'), /pas disponible/); assert.equal(await hostFree(env, a, 'lea'), '', 'elle peut la reprendre'); p = await placeOf(env, a); assert.equal(p.next, '');
});
test('allumer : refusé tant que l’adresse générique ou le serveur web manque, avec la marche à suivre ; la personne ne voit que « Indisponible »', async () => {
  const env = bare(), a = hex(32), up = v => report(env, { free: 4000, total: 8000, domain: DOM, ip: '203.0.113.9', ...v }), on = () => setPlaces(env, { on: true, max: 1 }); await up({ wild: 'dns' }); assert.match((await on()).error, /type A, nom « \* », valeur 203\.0\.113\.9/); await up({ wild: 'web' }); assert.match((await on()).error, /serveur web/); await up({ wild: '' }); assert.ok((await on()).ok); assert.equal((await placeSeen(env, a)).state, '');
  await up({ wild: 'dns' }); assert.deepEqual(await placeSeen(env, a), { state: 'indisponible' }); assert.equal((await placesSetting(env)).on, true, 'rien ne se ferme');
});
// ---------------------------------------------------------------- mails (faux service : rien ne sort)
const post = (t, answer = () => 200) => { const sent = []; t.mock.method(globalThis, 'fetch', async (u, o) => { assert.equal(String(u), 'https://api.resend.com/emails'); const m = { ...JSON.parse(o.body), key: o.headers['idempotency-key'] }; const s = answer(m, sent.length); sent.push({ ...m, s }); if (!s) throw new Error('coupé'); return new Response('{}', { status: s }); }); return sent; };
const mailed = (max = '2') => Object.assign(base(max), { RESEND_API_KEY: 'faux', MAIL_FROM: 'Kalyxo <bonjour@exemple.test>' }), codeOf = m => /^(\d{6}) /.exec(m.subject)[1];
const joined = async (env, sent, a, host = 'lea') => { await askMail(env, a, `${host}@exemple.test`, hex(4)); await confirmMail(env, a, codeOf(sent.at(-1))); const r = await ask(env, a, 'Léa', hex(4), host); assert.ok(r.ok, r.error); return r.place.code; };
test('adresse mail : confirmée par un code avant toute demande ; jamais un mail à une adresse non confirmée ; envois et essais bornés', async t => {
  const env = mailed(), sent = post(t), a = hex(32); assert.match((await ask(env, a, 'Léa', '1', 'lea')).error, /confirme/); assert.equal((await askMail(env, a, 'pas-un-mail', '1')).status, 400); assert.equal((await askMail(env, a, 'lea@exemple.test', '1')).mail, 'l•••@exemple.test'); const c = codeOf(sent[0]); assert.deepEqual(sent[0].to, ['lea@exemple.test']); assert.doesNotMatch(env.DB.raw.prepare('SELECT * FROM csm_place_mail').all().map(x => JSON.stringify(x)).join(), new RegExp(c), 'seulement son empreinte');
  assert.equal((await ask(env, a, 'Léa', '1', 'lea')).ok, undefined, 'code envoyé, pas confirmé'); for (let i = 0; i < 5; i++) assert.equal((await confirmMail(env, a, c === '000000' ? '1' : '000000')).status, 403); assert.equal((await confirmMail(env, a, c)).status, 429, 'cinq essais'); await askMail(env, a, 'lea@exemple.test', '1'); assert.ok((await confirmMail(env, a, codeOf(sent.at(-1)))).ok); assert.equal((await confirmMail(env, a, codeOf(sent.at(-1)))).status, 403, 'une seule fois');
  const n = sent.length; for (let i = 0; i < 12; i++) await askMail(env, hex(32), 'victime@exemple.test', hex(4)); assert.equal(sent.length - n, 5, 'une même boîte : cinq par jour, tous comptes confondus'); const m = sent.length; for (let i = 0; i < 9; i++) await askMail(env, a, `x${i}@exemple.test`, hex(4)); assert.ok(sent.length - m <= 5); assert.ok((await ask(env, a, 'Léa', '1', 'lea')).ok, 'l’adresse confirmée reste tant que la nouvelle ne l’est pas');
});
test('parcours : accord sans mail ; un seul mail quand l’adresse répond ; raté puis rejoué avec la même clé ; abandonné, dit et renvoyé à la main', async t => {
  let answer = 200; const env = mailed(), sent = post(t, () => answer), a = hex(32), code = await joined(env, sent, a), first = sent.length, told = [], run = () => mailPlaces(env, { alert: x => told.push(x) }), due = () => env.DB.raw.exec('UPDATE csm_place_news SET due = 0'); await decidePlace(env, a, 'oui', code); await run(); assert.equal(sent.length, first, 'jamais à l’accord');
  const { list: [x] } = await serverReport(env, { free: 4000 }), say = state => serverReport(env, { free: 4000, spaces: [{ ref: x.ref, host: x.host, state }] }); await say('certificat'); await run(); assert.equal(sent.length, first); assert.equal((await placeSeen(env, a)).state, 'preparation'); answer = 500; await say('pret'); assert.equal((await placeSeen(env, a)).state, 'pret', 'un mail raté ne retient rien'); await run(); await run(); assert.equal(sent.length, first + 1, 'pas de nouvel essai aussitôt'); assert.equal((await placesList(env)).list[0].news.state, 'reprise');
  due(); answer = 0; await run(); due(); answer = 200; await Promise.all([run(), run()]); assert.equal(sent.length, first + 3); assert.equal(new Set(sent.slice(first).map(m => m.key)).size, 1); await say('pret'); due(); await run(); assert.equal(sent.length, first + 3, 'une seule fois'); assert.equal((await placesList(env)).list[0].news.state, 'parti');
  const m = sent.at(-1); assert.deepEqual(m.to, ['lea@exemple.test']); assert.match(m.text, /https:\/\/lea\.exemple\.test/); assert.match(m.text, /code de synchro/); assert.match(m.text, /compte Claude/); assert.match(m.text, /10 Go/); assert.match(m.text, /géré par/); assert.doesNotMatch(m.text + m.html, /__porte|[?&]t=|[0-9a-f]{32}/);
  answer = 422; await decidePlace(env, a, 'retirer'); await run(); assert.equal(told.length, 1); assert.equal((await placesList(env)).lost.length, 1); answer = 200; assert.ok((await decidePlace(env, a, 'mail')).ok); await run(); assert.match(sent.at(-1).subject, /fermé/); assert.equal((await placesList(env)).lost.length, 0); assert.equal((await placeSeen(env, a)).was, true);
});
test('refus : mail court ; adresse mail effacée après ; compte supprimé : tout part, le nom reste réservé ; nom du compte échappé', async t => {
  const env = mailed(), sent = post(t), a = hex(32), b = hex(32), { forgetPlace } = await import('../src/places.js'), rows = s => env.DB.raw.prepare(`SELECT (SELECT COUNT(*) FROM csm_places WHERE space = '${s}') + (SELECT COUNT(*) FROM csm_place_mail WHERE space = '${s}') + (SELECT COUNT(*) FROM csm_place_news WHERE space = '${s}') AS n`).get().n;
  await joined(env, sent, a); await decidePlace(env, a, 'non'); await mailPlaces(env); assert.match(sent.at(-1).text, /pas accepté/); assert.equal(await hostFree(env, b, 'lea'), '', 'jamais servi : rendu'); env.DB.raw.exec(`UPDATE csm_places SET decided = ${Date.now() - 31 * DAY}; UPDATE csm_place_mail SET at = 1; UPDATE csm_place_news SET at = 1`); await placesList(env); await placesList(env); assert.equal(rows(a), 0);
  await decidePlace(env, b, 'oui', await joined(env, sent, b, 'zoe')); await env.DB.batch(forgetPlace(env, b)); assert.equal(rows(b), 0); assert.match(await hostFree(env, a, 'zoe'), /pas disponible/); assert.doesNotMatch(letter(env, { domain: DOM }, { kind: 'pret', host: 'x', name: '<img>' }).inner, /<img>/);
});
test('adresse de l’abonnement : reprise sans la redemander, seulement si le code du compte y est bien arrivé', async t => {
  const env = mailed(), a = hex(32); post(t); env.DB.raw.exec(`INSERT INTO csm_invitations (id, h, person, kind, created, exp, used, space) VALUES ('i', 'h', 'P', 'payant', 1, 9, 2, '${a}'); INSERT INTO csm_billing (sub, product, machines, email, status, until, invite, at) VALUES ('s', 'p', 1, 'pat@exemple.test', 'actif', 9, 'i', 1)`);
  assert.equal((await placeSeen(env, a)).mail, ''); env.DB.raw.exec("INSERT INTO csm_billing_mail (sub, due, tries, sent) VALUES ('s', 0, 1, 5)"); assert.equal((await placeSeen(env, a)).mail, 'p•••@exemple.test'); assert.equal((await placeSeen(env, hex(32))).mail, ''); assert.ok((await ask(env, a, 'Pat', '1', 'pat')).ok);
});
test('mise à jour du schéma : rejouable, sans toucher aux tables en service', async () => {
  const fs = await import('node:fs'), { DatabaseSync } = await import('node:sqlite'), sql = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), db = new DatabaseSync(':memory:'); db.exec(sql('migrations/2026-12-30-places.sql') + "CREATE TABLE IF NOT EXISTS csm_online (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL); INSERT INTO csm_online VALUES ('serveur', '{}', 1)");
  for (let i = 0; i < 2; i++) { db.exec(sql('migrations/2026-12-31-adresses.sql')); db.exec(sql('schema.sql')); } assert.equal(db.prepare('SELECT COUNT(*) AS n FROM csm_online').get().n, 1); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM csm_place_names').get().n, 0);
});
