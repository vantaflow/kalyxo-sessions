// Espace en ligne pour d'autres personnes (src/places.js) : demandé dans Mon compte, accordé à la main dans l'administration. Worker entier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { memoryDb } from './helpers-db.mjs';
import worker from './worker-node.mjs';
import { askPlace, decidePlace, hasPlace, placeOf, placesList } from '../src/places.js';
import { ADMIN_PAGE } from '../src/admin-page.js';
import { activate } from '../src/signup.js';

const hex = n => crypto.randomBytes(n).toString('hex'), sha = v => crypto.createHash('sha256').update(v).digest('hex'), DAY = 864e5, HOST = 'https://compte.exemple.test';
const base = (max = '2') => ({ DB: memoryDb(), PLACES_MAX: max }), ask = (env, space, name = 'Léa', ip = hex(4)) => askPlace(env, space, { name, ip, owner: false });

test('demande puis accord : même code des deux côtés, jamais deux demandes ; accord avec le code affiché seulement', async () => {
  const env = base(), a = hex(32), r = await ask(env, a, '  Léa <b> '); assert.equal(r.fresh, true); assert.match(r.place.code, /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/); assert.doesNotMatch(r.place.name, /[<>]/);
  const again = await ask(env, a, 'Autre'); assert.deepEqual([again.fresh, again.place.code, again.place.name], [false, r.place.code, r.place.name]); assert.equal(await hasPlace(env, a), false, 'rien avant l’accord');
  assert.equal((await placesList(env)).list[0].code, r.place.code); assert.ok((await decidePlace(env, a, 'oui', 'AAAA-AAAA')).error); assert.ok((await decidePlace(env, a, 'oui')).error); assert.ok((await decidePlace(env, hex(32), 'oui', r.place.code)).error); assert.ok((await decidePlace(env, a, 'tout', r.place.code)).error);
  assert.equal(await hasPlace(env, a), false); assert.equal((await decidePlace(env, a, 'oui', r.place.code)).ok, true); assert.equal(await hasPlace(env, a), true); assert.equal((await placeOf(env, a)).code, undefined);
  assert.equal((await decidePlace(env, a, 'retirer')).ok, true); assert.equal(await hasPlace(env, a), false); assert.match((await ask(env, a)).error, /déjà refusée/);
});
test('bornes : places, demandes en attente, par adresse, durée ; sans nom ou propriétaire : refusé', async () => {
  const env = base('1'), [a, b] = [hex(32), hex(32)], ca = (await ask(env, a)).place.code, cb = (await ask(env, b)).place.code;
  const both = await Promise.all([decidePlace(env, a, 'oui', ca), decidePlace(env, b, 'oui', cb)]); assert.equal(both.filter(x => x.ok).length, 1, 'une seule place, même ensemble'); assert.match(both.find(x => !x.ok).error, /plus de place/);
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
  assert.deepEqual((await go(env, '/account', other)).body.place, { state: '' }); assert.equal((await go(env, '/account', key)).body.place, undefined); assert.equal((await go(env, '/account/place', key, { name: 'Moi' })).status, 409);
  const r = await go(env, '/account/place', other, { name: 'Léa' }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await go(env, '/account', other)).body.place.code, r.body.place.code);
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
  const list = [{ space: 's1', name: '<img src=x>', code: 'ABCD-2345', at: 1, state: 'demande' }, { space: 's2', name: 'Léa', code: '', decided: 1, state: 'oui' }], h = ctx.f({ used: 1, max: 2, list });
  assert.doesNotMatch(h, /<img/); assert.match(h, /ABCD-2345/); assert.match(h, /data-do="oui">/); assert.match(h, /data-place="s2" data-do="retirer"/); assert.match(ctx.f({ used: 2, max: 2, list }), /data-do="oui" disabled/); assert.match(ctx.f({ used: 0, max: 2, list: [] }), /Personne n’a demandé/);
});
