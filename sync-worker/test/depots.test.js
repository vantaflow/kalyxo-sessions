// Droits du Kalyxo en ligne sur les dépôts (src/depots.js) : faux GitHub, vraie base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { depotsReady, depotsList, setDepot, depotsGate } from '../src/depots.js';
import { ACCOUNT_PAGE } from '../src/account-page.js';
import { memoryDb } from './helpers-db.mjs';

const KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), TOKEN = 'a'.repeat(64);
function world(t) {
  const asked = [], real = globalThis.fetch, env = { DB: memoryDb(), DEPOTS_APP_ID: '12', DEPOTS_KEY: KEY, DEPOTS_TOKEN: TOKEN, APPROVE_REPO: 'moi/Kalyxo' }; let list = [{ id: 11, full_name: 'moi/Site', private: true }, { id: 12, full_name: 'moi/blog', private: false }, { id: 13, full_name: 'moi/kalyxo', private: false }];
  globalThis.fetch = async (u, o) => {
    const p = new URL(u).pathname, ok = v => new Response(JSON.stringify(v)); asked.push([o.method, p, o.body && JSON.parse(o.body)]);
    if (p === '/app/installations') return ok([{ id: 1 }, { id: 2, suspended_at: 'hier' }]);
    if (p === '/installation/repositories') return ok({ repositories: list });
    if (/^\/repos\/moi\/\w+\/installation$/i.test(p)) return ok({ id: 1 });
    if (p === '/app/installations/1/access_tokens') return ok({ token: 'acces' });
    return new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = real; }); return { env, asked, set: v => { list = v; } };
}
const gate = (env, b, token = TOKEN) => depotsGate(new Request('https://x.test/', { headers: { authorization: 'Bearer ' + token } }), env, b), level = async env => (await depotsList(env, true)).repos.filter(r => !r.kalyxo).map(r => [r.repo, r.level]);

test('départ : aucun droit ; augmenter exige un navigateur confirmé, baisser non ; dépôt pas ouvert sur GitHub refusé', async t => {
  const { env } = world(t); assert.ok(depotsReady(env)); assert.equal(depotsReady({ ...env, DEPOTS_TOKEN: 'court' }), false); assert.deepEqual(await level(env), [['moi/blog', 0], ['moi/Site', 0]]);
  assert.equal((await setDepot(env, { repo: 'moi/Site', level: 2 }, false)).need, 'navigateur'); assert.ok((await setDepot(env, { repo: 'moi/Site', level: 2 }, true)).ok); assert.deepEqual(await level(env), [['moi/blog', 0], ['moi/Site', 2]]);
  assert.equal((await setDepot(env, { repo: 'moi/Site', level: 3, main: true }, false)).status, 403); await setDepot(env, { repo: 'moi/Site', level: 3 }, true); assert.equal((await setDepot(env, { repo: 'moi/Site', level: 3, force: true }, false)).need, 'navigateur', 'une case de plus compte aussi');
  assert.ok((await setDepot(env, { repo: 'moi/site', level: 1 }, false)).ok, 'baisser : tout de suite'); assert.equal((await setDepot(env, { repo: 'autre/x', level: 1 }, true)).status, 404); for (const b of [{}, { repo: 'moi/Site' }, { repo: 'moi/Site', level: '3' }, { repo: 'a/b/c', level: 1 }]) assert.equal((await setDepot(env, b, true)).status, 400);
});
test('guichet : jeton exigé ; accès d’une heure à ce seul dépôt, jamais plus que le droit', async t => {
  const { env, asked } = world(t); assert.equal((await gate(env, { list: true }, 'b'.repeat(64))).status, 401); await setDepot(env, { repo: 'moi/Site', level: 1, main: true }, true); asked.length = 0;
  assert.deepEqual(await gate(env, { repo: 'moi/site' }), { ok: true, level: 1, main: false, force: false, del: false }); assert.deepEqual(asked, [], 'le droit seul : GitHub pas demandé'); assert.equal((await gate(env, { repo: 'moi/Site', write: true, token: true })).status, 403); assert.equal((await gate(env, { repo: 'moi/blog', token: true })).status, 403); assert.deepEqual(asked, []);
  assert.equal((await gate(env, { repo: 'moi/Site', token: true })).token, 'acces'); assert.deepEqual(asked.at(-1)[2], { repository_ids: [11], permissions: { contents: 'read' } }); await setDepot(env, { repo: 'moi/Site', level: 2 }, true); await gate(env, { repo: 'moi/Site', write: true, token: true }); assert.deepEqual(asked.at(-1)[2].permissions, { contents: 'write' });
  assert.deepEqual((await gate(env, { list: true })).repos, [{ repo: 'moi/Site', level: 2 }]);
});
test('dépôt de Kalyxo : lecture au plus, même rangé autrement ; liste cachée sans navigateur confirmé', async t => {
  const { env } = world(t); assert.equal((await depotsList(env, false)).need, 'navigateur'); for (const level of [2, 3]) assert.equal((await setDepot(env, { repo: 'moi/KALYXO', level }, true)).status, 409); assert.ok((await setDepot(env, { repo: 'moi/kalyxo', level: 1 }, true)).ok);
  await env.DB.prepare('UPDATE csm_online SET v = ? WHERE k = ?').bind(JSON.stringify({ 13: { repo: 'moi/kalyxo', level: 3, main: true } }), 'depots').run(); assert.deepEqual(await gate(env, { repo: 'moi/kalyxo' }), { ok: true, level: 1, main: false, force: false, del: false }); assert.equal((await gate(env, { repo: 'moi/kalyxo', write: true, token: true })).status, 403);
});
test('nom repris par un autre dépôt : il n’hérite de rien ; deux réglages en même temps : aucun perdu', async t => {
  const { env, asked, set } = world(t); await setDepot(env, { repo: 'moi/Site', level: 3 }, true); set([{ id: 99, full_name: 'moi/Site', private: true }, { id: 12, full_name: 'moi/blog', private: false }]); assert.deepEqual(await level(env), [['moi/blog', 0], ['moi/Site', 0]]);
  await gate(env, { repo: 'moi/Site', token: true }); assert.deepEqual(asked.at(-1)[2].repository_ids, [11], 'l’ancien seulement'); await setDepot(env, { repo: 'moi/blog', level: 1 }, true); assert.equal((await gate(env, { repo: 'moi/Site' })).level, 0, 'oublié');
  const both = await Promise.all([setDepot(env, { repo: 'moi/Site', level: 2 }, true), setDepot(env, { repo: 'moi/blog', level: 2 }, true)]); assert.ok(both.every(x => x.ok)); assert.deepEqual(await level(env), [['moi/blog', 2], ['moi/Site', 2]]);
});
test('page : un bouton par droit, le bon enfoncé ; cases seulement avec « Écrire » ; noms échappés', () => {
  const a = ACCOUNT_PAGE.indexOf('/* ---- droits du Kalyxo en ligne'), b = ACCOUNT_PAGE.indexOf('/* ---- fin droits ---- */'), ctx = {}; assert.ok(a > 0 && b > a); vm.runInNewContext(/^var esc = .*$/m.exec(ACCOUNT_PAGE)[0] + '\n' + ACCOUNT_PAGE.slice(a, b) + '\nthis.html = depotsHtml;', ctx);
  const h = ctx.html([{ repo: 'moi/<b>', level: 2 }, { repo: 'moi/x', level: 3, del: true }]); assert.equal(h.includes('<b>"'), false); assert.ok(h.includes('moi/&lt;b&gt;')); assert.match(h, /aria-pressed="true" data-depot="0" data-level="2">Proposer/); assert.equal((h.match(/data-more=/g) || []).length, 3); assert.match(h, /data-more="del" checked/); assert.match(ctx.html([]), /Aucun dépôt ouvert/);
});
