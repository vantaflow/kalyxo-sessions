// « À approuver » (src/approve.js) : ce qui se montre et ce qui se fusionne, avec un faux GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { list, merge, news, publish, approveReady, autoRun, setAuto, autoConf, autoView } from '../src/approve.js';
import { ADMIN_PAGE as page } from '../src/admin-page.js';
const ADMIN_PAGE = page(true, false, true, true);
import { memoryDb } from './helpers-db.mjs';
import worker from './worker-node.mjs';

const REPO = 'moi/depot', { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }), hex = () => crypto.randomBytes(20).toString('hex');
const BODY = 'Tests verts.\n\n⚠️ **Publie la version 9.9.9 sur tes ordinateurs.**\n\n### Ce qui a été fait\n- Première chose\n- Seconde <b>chose</b>\n\n### Fichiers changés\n```\n- pas ça\n```\n';
let id = 0;
function github(t, { pulls = [], runs = {}, refs = [], refuse = 0, main = hex(), notes = {}, files = ['lib/a.js'], version = '', tags = [], log = '', deny = 0, ahead = [], busy = 0 } = {}) {
  const env = { APPROVE_REPO: REPO, APPROVE_APP_ID: String(++id), APPROVE_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64') }, merged = [], released = [], real = globalThis.fetch;
  globalThis.fetch = async (u, o) => {
    const p = new URL(u).pathname, ok = v => new Response(JSON.stringify(v)), auth = o.headers.authorization.slice(7);
    if (p.endsWith('/installation')) { const [h, b, s] = auth.split('.'); assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${b}`), publicKey, Buffer.from(s, 'base64url'))); return ok({ id: 7 }); }
    if (p.endsWith('/access_tokens')) { assert.deepEqual(JSON.parse(o.body).repositories, ['depot']); return ok({ token: 'jeton' }); }
    assert.equal(auth, 'jeton');
    if (p.includes('/compare/')) { const [x, y] = p.split('/compare/')[1].split('...'); return ok({ status: ahead.some(z => z[0] === x && z[1] === y) ? 'ahead' : 'diverged' }); }
    if (p.endsWith('/merge') && busy-- > 0) return new Response(JSON.stringify({ message: 'Base branch was modified. Review and try the merge again.' }), { status: 405 });
    if (p.endsWith('/merge')) { if (refuse) return new Response('{}', { status: refuse }); merged.push(JSON.parse(o.body)); return ok({ merged: true }); }
    if (/\/pulls\/\d+$/.test(p)) { const x = pulls.find(y => y.number === Number(p.split('/').pop())); return x ? ok(x) : new Response('{}', { status: 404 }); }
    if (/\/pulls\/\d+\/files$/.test(p)) return files ? ok(new URL(u).searchParams.get('page') === '1' ? files.map(filename => ({ filename })) : []) : new Response('{}', { status: 500 });
    if (p.endsWith('/pulls')) return ok(pulls);
    if (p.includes('/matching-refs/tags/')) return ok(tags.map(x => ({ ref: 'refs/tags/' + x })).filter(x => x.ref.startsWith('refs/tags/' + p.split('/tags/')[1])));
    if (p.includes('/contents/')) { assert.equal(new URL(u).searchParams.get('ref'), main, 'lu au commit affiché'); return version ? new Response(p.endsWith('package.json') ? JSON.stringify({ version }) : log) : new Response('{}', { status: 404 }); }
    if (p.endsWith('/releases')) { if (deny) return new Response('{}', { status: deny }); released.push(JSON.parse(o.body)); return ok({ id: 1 }); }
    if (p.includes('/matching-refs/')) return ok(refs);
    if (p.endsWith('/git/ref/heads/main')) return ok({ object: { sha: main } });
    if (p.endsWith('/annotations')) return ok(notes[p.split('/').at(-2)] || []);
    return ok({ check_runs: runs[p.split('/').at(-2)] || [] });
  };
  t.after(() => { globalThis.fetch = real; }); return { env, merged, released };
}
const run = (name, conclusion, slug = 'github-actions') => ({ name, conclusion, app: { slug } }), GREEN = [run('tests', 'success'), run('proposition', 'success')];
const pull = (n, o = {}) => ({ number: n, state: 'open', title: 'Titre', body: BODY, created_at: '2026-12-26T10:00:00Z', base: { ref: 'main', repo: { full_name: REPO } }, head: { ref: 'vps/essai', sha: hex(), repo: { full_name: REPO } }, ...o });
const headed = (n, h) => pull(n, { head: { ref: 'vps/essai', sha: hex(), repo: { full_name: REPO }, ...h } });

test('montrées : branches du serveur seulement, résumé tiré du code, brouillons à part', async t => {
  const a = pull(1), fork = headed(2, { repo: { full_name: 'pirate/depot' } }), other = headed(3, { ref: 'autre' }), dev = pull(4, { base: { ref: 'autre', repo: { full_name: REPO } } }), d = hex();
  const g = github(t, { pulls: [a, fork, other, dev], runs: { [a.head.sha]: GREEN, [d]: [run('tests', 'failure')] }, refs: [{ ref: 'refs/heads/vps/essai', object: { sha: a.head.sha } }, { ref: 'refs/heads/vps/telephone', object: { sha: d } }] });
  const r = await list(g.env); assert.deepEqual(r.pulls.map(p => p.n), [1]); assert.deepEqual(r.pulls[0].done, ['Première chose', 'Seconde <b>chose</b>']); assert.deepEqual(r.pulls[0].warn, ['Publie la version 9.9.9 sur tes ordinateurs.']); assert.equal(r.pulls[0].state, 'vert');
  assert.deepEqual(r.drafts, [{ name: 'telephone', sha: d, state: 'rouge' }]);
});
test('fichiers lus chez GitHub : sensibles d’abord, quoi que dise le texte ; liste inconnue : rien à approuver', async t => {
  const lie = pull(1, { body: '### Ce qui a été fait\n' + Array.from({ length: 15 }, (_, i) => `- Aide ${i} &lt;details&gt;`).join('\n') }), files = ['docs/aide/x.html', 'electron/updater.js', 'package.json', 'sync-worker/src/index.js', 'test/a.test.js'];
  const p = (await list(github(t, { pulls: [lie], files }).env)).pulls[0]; assert.deepEqual(p.files, { n: 5, risky: files.slice(1), others: files.slice(0, 1) }); assert.equal(p.done[0], 'Aide 0 <details>'); assert.equal(p.more, 3);
  const none = (await list(github(t, { pulls: [lie], files: null }).env)).pulls[0]; assert.equal(none.files, null);
  const a = ADMIN_PAGE.indexOf('function filesHtml('), b = ADMIN_PAGE.indexOf('function pullsDraw('), ctx = { esc: s => String(s).replace(/</g, '&lt;'), when: () => 'hier' }; vm.runInNewContext(ADMIN_PAGE.slice(a, b) + '\nthis.f = pullsHtml;', ctx);
  const h = ctx.f({ pulls: [{ ...p, state: 'vert' }], drafts: [] }); assert.match(h, /sensibles.*electron\/updater\.js/); assert.match(h, /Et 3 autres/); assert.doesNotMatch(h, /data-pull="1" disabled/); assert.match(ctx.f({ pulls: [{ ...none, state: 'vert' }], drafts: [] }), /data-pull="1" disabled/);
});
test('fusionnée : le commit affiché, tests verts ; tout le reste est refusé', async t => {
  const a = pull(1), wait = pull(2), red = pull(3), fake = pull(4), fork = headed(5, { repo: { full_name: 'pirate/depot' } }), shut = pull(6, { state: 'closed' });
  const g = github(t, { pulls: [a, wait, red, fake, fork, shut], runs: { [a.head.sha]: GREEN, [wait.head.sha]: [run('tests', null)], [red.head.sha]: [...GREEN, run('tests', 'failure')], [fake.head.sha]: [run('proposition', 'success', 'autre-application')], [fork.head.sha]: GREEN, [shut.head.sha]: GREEN } });
  for (const [n, s] of [[1, hex()], [2, wait.head.sha], [3, red.head.sha], [4, fake.head.sha], [5, fork.head.sha], [6, shut.head.sha], [0, a.head.sha], ['1', a.head.sha], [1, 'x']]) assert.ok((await merge(g.env, n, s)).error, String(n));
  assert.deepEqual(g.merged, []); assert.equal((await merge(g.env, 1, a.head.sha)).ok, true); assert.deepEqual(g.merged, [{ sha: a.head.sha, merge_method: 'merge' }]);
});
const LOG = '# Journal\n\n## [Non publié]\n- pas encore\n\n## [9.9.9] — 2026\n### Ajouté\n- Bouton <b>\n- Autre\n\n## [9.9.8] — 2026\n- ancienne\n', OUT = [run('tests', 'success'), run('publication', 'success')];
test('version à publier : celle du code officiel, sans étiquette, avec ses nouveautés ; publiée une fois verte, au commit affiché', async t => {
  const main = hex(), g = github(t, { main, version: '9.9.9', log: LOG, tags: ['v9.9.8', 'v9.9.90'], runs: { [main]: OUT } }), r = (await list(g.env)).release;
  assert.deepEqual(r, { tag: 'v9.9.9', sha: main, done: ['Bouton <b>', 'Autre'], more: 0, state: 'vert' });
  for (const [tag, sha] of [['v9.9.8', main], ['9.9.9', main], ['v9.9.9/../x', main], ['v9.9.9', hex()], ['v9.9.9', 'x'], ['', main]]) assert.ok((await publish(g.env, tag, sha)).error, tag);
  assert.deepEqual(g.released, []); assert.equal((await publish(g.env, 'v9.9.9', main)).ok, true); assert.deepEqual(g.released, [{ tag_name: 'v9.9.9', target_commitish: main, name: 'v9.9.9', prerelease: true, draft: false }]);
  assert.deepEqual((await news(g.env, async () => true)).filter(x => x.key.startsWith('version')).map(x => x.key), [`version v9.9.9 ${main}`]);
});
test('version pas prête, déjà publiée ou illisible : jamais publiée, et le reste de la page marche', async t => {
  const main = hex(), a = pull(1), one = o => github(t, { main, version: '9.9.9', log: LOG, pulls: [a], ...o });
  for (const [runs, state] of [[[run('tests', null)], 'en cours'], [[...OUT, run('tests', 'failure')], 'rouge'], [[run('publication', 'success', 'autre-application')], 'en cours'], [[run('tests', 'success'), run('publication', 'skipped')], 'en cours']]) {
    const g = one({ runs: { [main]: runs } }); assert.equal((await list(g.env)).release.state, state); assert.ok((await publish(g.env, 'v9.9.9', main)).error); assert.deepEqual(g.released, []); assert.ok(!(await news(g.env, async () => true)).some(x => x.key.startsWith('version')));
  }
  const old = one({ tags: ['v9.9.9'], runs: { [main]: OUT } }); assert.equal((await list(old.env)).release, null); assert.match((await publish(old.env, 'v9.9.9', main)).error, /déjà publiée/); assert.deepEqual(old.released, []);
  for (const version of ['', '9.9', '9.9.9-beta', '../9.9.9']) { const r = await list(one({ version }).env); assert.equal(r.release, null, version); assert.equal(r.pulls.length, 1); }
  const no = one({ deny: 403, runs: { [main]: OUT } }); assert.match((await publish(no.env, 'v9.9.9', main)).error, /GitHub refuse/);
});
test('page : carte « Publier », textes échappés, bouton fermé tant que ce n’est pas vert', () => {
  const a = ADMIN_PAGE.indexOf('function filesHtml('), b = ADMIN_PAGE.indexOf('function pullsDraw('), ctx = { esc: s => String(s).replace(/</g, '&lt;'), when: () => 'hier' }; vm.runInNewContext(ADMIN_PAGE.slice(a, b) + '\nthis.f = pullsHtml;', ctx);
  const v = { tag: 'v9.9.9', sha: 'x', done: ['<img src=x>'], more: 3, state: 'vert' }, h = ctx.f({ pulls: [], drafts: [], release: v }); assert.match(h, /Publier la version 9\.9\.9/); assert.match(h, /Ce qui change \(4\)/); assert.doesNotMatch(h, /<img|data-publish="v9\.9\.9" disabled|Rien à approuver/);
  assert.match(ctx.f({ pulls: [], drafts: [], release: { ...v, state: 'en cours' } }), /data-publish="v9\.9\.9" disabled/); assert.match(ctx.f({ pulls: [], drafts: [], release: null }), /Rien à approuver/);
});
test('plusieurs d’un coup : une proposition contenue dans une autre est signalée, jamais annoncée ni cochée ; GitHub qui recalcule entre deux fusions n’arrête rien', async t => {
  let a = headed(1, { ref: 'vps/petite' }); const b = headed(2, { ref: 'vps/grande' }), c = headed(3, { ref: 'vps/autre' }), runs = Object.fromEntries([a, b, c].map(p => [p.head.sha, GREEN])), g = github(t, { pulls: [a, b, c], runs, ahead: [[a.head.sha, b.head.sha]], busy: 2 });
  const r = await list(g.env); assert.deepEqual(r.pulls.map(p => p.inside), [2, undefined, undefined]); assert.deepEqual((await news(g.env, async () => true)).filter(x => x.key.startsWith('verte')).map(x => x.key.split(' ')[1]), ['2', '3']);
  assert.equal((await merge(g.env, 2, b.head.sha)).ok, true, 'refusée deux fois le temps du calcul, puis faite'); Object.assign(a, { state: 'closed', merged: true }); assert.equal((await merge(g.env, 1, a.head.sha)).ok, true, 'déjà arrivée avec la 2'); assert.ok((await merge(g.env, 1, hex())).error, 'fermée, autre commit'); assert.equal((await merge(g.env, 3, c.head.sha)).ok, true); assert.deepEqual(g.merged.map(m => m.sha), [b.head.sha, c.head.sha]);
  const late = github(t, { pulls: [a = headed(1, {}), c], runs: { [a.head.sha]: GREEN, [c.head.sha]: [run('tests', null)] }, ahead: [[a.head.sha, c.head.sha]] }); assert.equal((await list(late.env)).pulls[0].inside, undefined, 'l’autre n’est pas verte : celle-ci reste à approuver');
  const i = ADMIN_PAGE.indexOf('function filesHtml('), j = ADMIN_PAGE.indexOf('function pullsDraw('), ctx = { esc: s => String(s).replace(/</g, '&lt;'), when: () => 'hier', pulls: null, $: () => null }; vm.runInNewContext(ADMIN_PAGE.slice(i, j) + '\nthis.f = pullsHtml;', ctx);
  const h = ctx.f(r); assert.match(h, /2 propositions sont prêtes/); assert.match(h, /data-pulls>/); assert.match(h, /Déjà comprise dans la n° 2/); assert.match(h, /data-pull="1" disabled/); assert.doesNotMatch(h, /data-pick="1"/); assert.match(h, /data-pick="2" checked/); assert.match(h, /data-pick="3" checked/);
  const one = ctx.f({ ...r, pulls: r.pulls.slice(0, 2) }); assert.doesNotMatch(one, /data-pulls>|data-pick/, 'une seule à choisir : pas de liste');
});
test('page : « Tout mettre en ligne » : cochées seulement, dans l’ordre, une refusée n’arrête pas les suivantes ; aucune case à cocher pour les fichiers sensibles', async () => {
  const i = ADMIN_PAGE.indexOf('var pulls = null'), j = ADMIN_PAGE.indexOf('async function pullPublish()'), sent = [], said = [], x = (n, o) => ({ n, sha: 's' + n, title: 'T' + n, done: [], more: 0, warn: [], state: 'vert', files: { n: 1, risky: n === 5 ? ['package.json'] : [], others: [] }, ...o });
  const all = [x(5), x(4), x(3, { state: 'rouge' }), x(2, { inside: 5 }), x(1)], ctx = { answer: { check: true }, esc: String, when: String, meta: {}, $: () => ({ innerHTML: '', textContent: '' }), toast: m => said.push(m), ask: async o => { ctx.asked = o; return ctx.answer; }, api: async (p, b) => { if (!b) return { pulls: all, drafts: [], release: null }; if (b.n === 4) throw new Error('conflit'); sent.push(b.n); } };
  vm.runInNewContext(ADMIN_PAGE.slice(i, j) + '\nthis.o = { load: pullsLoad, go: pullMergeAll, drop: n => { dropped[n] = true; } };', ctx);
  await ctx.o.load(); ctx.answer = null; await ctx.o.go(); assert.equal(ctx.asked.check, undefined, 'choix de l’utilisateur : pas de case'); assert.deepEqual(sent, []);
  ctx.answer = {}; await ctx.o.go(); assert.deepEqual(sent, [1, 5]); assert.match(said.at(-1), /^2 sur 3 acceptées\. n° 4 : conflit$/); assert.doesNotMatch(ctx.asked.text, /n° (2|3)</);
  sent.length = 0; ctx.o.drop(4); await ctx.o.go(); assert.deepEqual(sent, [1, 5]); assert.match(said.at(-1), /Les 2 sont acceptées/);
});
test('refus de GitHub dit clairement ; réglages absents : fonction éteinte', async t => {
  const a = pull(1), g = github(t, { pulls: [a], runs: { [a.head.sha]: GREEN }, refuse: 405 }); assert.match((await merge(g.env, 1, a.head.sha)).error, /GitHub refuse/);
  assert.equal(approveReady(g.env), true); for (const k of Object.keys(g.env)) assert.equal(approveReady({ ...g.env, [k]: '' }), false);
});
test('page : textes du dépôt échappés, bouton fermé tant que les tests ne sont pas verts', () => {
  const a = ADMIN_PAGE.indexOf('function filesHtml('), b = ADMIN_PAGE.indexOf('function pullsDraw('), ctx = { esc: s => String(s).replace(/</g, '&lt;'), when: () => 'hier' }; vm.runInNewContext(ADMIN_PAGE.slice(a, b) + '\nthis.f = pullsHtml;', ctx);
  const h = ctx.f({ pulls: [{ n: 1, title: 'T', done: ['<img src=x>'], warn: [], state: 'en cours', at: 1 }], drafts: [] }); assert.doesNotMatch(h, /<img/); assert.match(h, /data-pull="1" disabled/);
  assert.match(ctx.f({ pulls: [], drafts: [] }), /Rien à approuver/);
});
test('annonces : proposition verte une fois par commit, échec expliqué, rien pour les tests en cours ou annulés', async t => {
  const a = pull(1, { title: 'Titre <b>' }), wait = headed(2, { ref: 'vps/attente' }), d = hex(), c = hex(), main = hex(), bad = { ...run('tests / app', 'failure'), id: 55 };
  const note = (title, message, annotation_level = 'failure') => ({ title, message, annotation_level });
  const g = github(t, { pulls: [a, wait], main, runs: { [a.head.sha]: GREEN, [wait.head.sha]: [run('tests', null)], [d]: [bad], [c]: [run('tests', 'cancelled')], [main]: [{ ...run('synchro', 'failure'), id: 56 }] },
    refs: [{ ref: 'refs/heads/vps/telephone', object: { sha: d } }, { ref: 'refs/heads/vps/annulee', object: { sha: c } }], notes: { 55: [note('', 'Process completed with exit code 1.'), note('Avis', 'rien', 'warning'), note('menu mobile', 'attendu 1, reçu 2\nsuite')] } });
  g.env.ACCOUNT_URL = 'https://compte.exemple.test'; const seen = new Set(), known = async k => seen.has(k), r = await news(g.env, known);
  assert.deepEqual(r.map(x => x.key), [`verte 1 ${a.head.sha}`, `rouge ${d}`, `rouge ${main}`]);
  assert.match(r[0].text, /^Proposition n° 1 à approuver : Titre ‹b›\. Tests verts\. https:\/\/compte\.exemple\.test\/\?vers=approuver$/); assert.match(r[1].text, /« telephone »\. menu mobile : attendu 1, reçu 2$/); assert.match(r[2].text, /code officiel.*« synchro »$/);
  for (const x of r) seen.add(x.key); assert.deepEqual((await news(g.env, known)).map(x => x.key), [`verte 1 ${a.head.sha}`], 'échecs connus : raison plus redemandée');
});
const MAIN = [run('tests', 'success'), run('publication', 'success')], M0 = hex();
test('approuver tout seul : éteint au départ ; annoncée, puis 15 minutes ; jamais bloquée, rouge, ou pas annoncée ; une à la fois', async t => {
  const a = pull(1), b = headed(2, { ref: 'vps/deux' }), g = github(t, { pulls: [a, b], main: M0, runs: { [M0]: MAIN, [a.head.sha]: GREEN, [b.head.sha]: GREEN } }), env = { ...g.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' }, M = 60e3; let said = {}; const since = async k => said[k] || 0, now = () => Date.now() + 16 * M;
  said = { [`verte 1 ${a.head.sha}`]: 1, [`verte 2 ${b.head.sha}`]: 1 }; assert.equal(await autoRun(env, since, now()), null); assert.deepEqual(g.merged, [], 'éteint');
  await setAuto(env, { on: true }); assert.equal(await autoRun(env, since), null, 'vieille annonce : 15 minutes depuis l’allumage'); await setAuto(env, { hold: true, sha: a.head.sha }); assert.deepEqual((await autoConf(env)).held, [a.head.sha]);
  const r = await autoRun(env, since, now()); assert.match(r.text, /n° 2 mise en ligne toute seule/); assert.deepEqual(g.merged.map(x => x.sha), [b.head.sha], 'la bloquée reste'); await setAuto(env, { hold: false, sha: a.head.sha }); await autoRun(env, since, now()); assert.equal(g.merged.length, 2); assert.equal(g.merged[1].sha, a.head.sha, 'une à la fois');
  said = {}; g.merged.length = 0; assert.equal(await autoRun(env, since, now()), null); assert.deepEqual(g.merged, [], 'jamais annoncée'); assert.equal((await setAuto(env, { on: 'oui' })).status, 400);
});
test('approuver tout seul, avec relecture : rien sans un « bon » ; le quart d’heure part de là ; arrêt dit une fois, avec sa raison', async t => {
  const a = pull(1), g = github(t, { pulls: [a], main: M0, runs: { [M0]: MAIN, [a.head.sha]: GREEN } }), DB = memoryDb(), env = { ...g.env, DB, ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet', RELECTURE_TOKEN: 'c'.repeat(64) }, later = Date.now() + 16 * 60e3; await setAuto(env, { on: true });
  const write = v => DB.prepare('INSERT INTO csm_online (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind('relecture', JSON.stringify({ [a.head.sha]: { at: 1, ...v } }), 1).run(), keys = async () => (await news(env, async () => false, true)).map(x => x.key);
  assert.deepEqual(await keys(), []); assert.equal(await autoRun(env, async () => 1, later), null, 'pas encore relue, même annoncée avant');
  const green = GREEN.find(r => r.name === 'proposition'), was = green.completed_at; green.completed_at = new Date(Date.now() - 61 * 60e3).toISOString(); try { assert.deepEqual(await keys(), [`lente 1 ${a.head.sha}`], 'une heure : service peut-être arrêté, c’est dit'); } finally { green.completed_at = was; }
  await write({ mistral: { v: 'bon' }, gemini: { v: 'bloquant', notes: [{ text: 'efface tout' }] } }); assert.deepEqual(await keys(), [`relue 1 ${a.head.sha}`]); const said = (await news(env, async () => false, true))[0].text; assert.match(said, /à l’arrêt\. Gemini a trouvé un problème grave/); assert.doesNotMatch(said, /efface tout/, 'texte d’une IA : à l’écran seulement'); assert.equal(await autoRun(env, async () => 1, later), null); assert.deepEqual(g.merged, []);
  await write({ mistral: { v: 'bon' }, gemini: { tries: 3 } }); assert.deepEqual(await keys(), [`verte 1 ${a.head.sha}`]); assert.match((await autoRun(env, async () => 1, later)).text, /n° 1 mise en ligne toute seule/);
});
test('approuver tout seul : règles de GitHub refusées, dit une fois, sans arrêter les autres ; version publiée seule', async t => {
  const a = pull(1), g = github(t, { pulls: [a], main: M0, runs: { [M0]: MAIN, [a.head.sha]: GREEN }, files: ['.github/workflows/x.yml'], refuse: 403 }), env = { ...g.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' }; await setAuto(env, { on: true }); const said = { [`verte 1 ${a.head.sha}`]: 1 }, since = async k => said[k] || 0, later = Date.now() + 16 * 60e3;
  const r = await autoRun(env, since, later); assert.match(r.text, /règles de GitHub, que seul ton compte/); said[r.key] = 1; assert.equal(await autoRun(env, since, later), null);
  const main = hex(), v = github(t, { main, version: '4.0.0', log: '# x\n\n## [4.0.0]\n- neuf\n', runs: { [main]: [run('tests', 'success'), run('publication', 'success')] } }), e2 = { ...v.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' }; await setAuto(e2, { on: true });
  assert.match((await autoRun(e2, async k => (k === `version v4.0.0 ${main}` ? 1 : 0), later)).text, /4\.0\.0 publiée toute seule/); assert.equal(v.released[0].tag_name, 'v4.0.0');
});
test('approuver tout seul : code officiel rouge, plus rien ne part, ni proposition ni version', async t => {
  const a = pull(1), main = hex(), g = github(t, { pulls: [a], main, version: '4.0.0', log: '# x\n\n## [4.0.0]\n- neuf\n', runs: { [a.head.sha]: GREEN, [main]: [run('tests', 'failure')] } }), env = { ...g.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' };
  await setAuto(env, { on: true }); assert.equal(await autoRun(env, async () => 1, Date.now() + 16 * 60e3), null); assert.deepEqual([g.merged, g.released], [[], []]);
});
test('écran : dit quand le code officiel fait attendre, ou arrête tout ; rien demandé à GitHub si c’est éteint', async t => {
  for (const [runs, want] of [[MAIN, 'vert'], [[run('tests', null)], 'en cours'], [[run('tests', 'success')], 'en cours'], [[run('tests', 'failure'), run('x', null)], 'rouge'], [[], 'en cours']]) {
    const g = github(t, { pulls: [], main: M0, runs: { [M0]: runs } }), env = { ...g.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' };
    assert.equal((await autoView(env)).main, undefined); await setAuto(env, { on: true }); assert.equal((await autoView(env)).main, want);
  }
});
test('approuver tout seul : code officiel encore en essais, ou publication ratée : on attend ; sans notifications, impossible à allumer', async t => {
  for (const runs of [[run('tests', null)], [run('tests', 'success')], [...MAIN, run('release', 'failure')], [...MAIN, run('release', null)]]) {
    const a = pull(1), main = hex(), g = github(t, { pulls: [a], main, runs: { [a.head.sha]: GREEN, [main]: runs } }), env = { ...g.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' };
    await setAuto(env, { on: true }); assert.equal(await autoRun(env, async () => 1, Date.now() + 16 * 60e3), null); assert.deepEqual(g.merged, []);
  }
  const r = await setAuto({ DB: memoryDb() }, { on: true }); assert.equal(r.status, 409); assert.match(r.error, /notifications/);
});
test('minuterie, approuver tout seul : notification en panne, rien ne part jamais ; partie, mise en ligne un quart d’heure après', async t => {
  const a = pull(1), g = github(t, { pulls: [a], main: M0, runs: { [M0]: MAIN, [a.head.sha]: GREEN } }), gh = globalThis.fetch, real = Date.now; let works = false, late = 0, sent = 0; Date.now = () => real() + late; t.after(() => { Date.now = real; });
  globalThis.fetch = async (u, o) => (String(u).startsWith('https://ntfy.') ? (works && sent++, new Response('{}', { status: works ? 200 : 500 })) : gh(u, o));
  const go = async (n, env) => { for (let i = 0; i < n; i++) { await worker.scheduled({ cron: '*/5 * * * *' }, env, {}); late += 5 * 60e3; } }, fresh = () => ({ ...g.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' });
  let env = fresh(); await setAuto(env, { on: true }); await go(20, env); assert.deepEqual(g.merged, [], 'jamais reçue'); works = true; await go(5, env); assert.deepEqual(g.merged, [], 'abandonnée : attend un clic');
  env = fresh(); await setAuto(env, { on: true }); await go(3, env); assert.deepEqual(g.merged, [], 'pas encore un quart d’heure'); assert.equal(sent, 1); await go(1, env); assert.equal(g.merged.length, 1);
});
test('minuterie : chaque annonce part une seule fois', async t => {
  const a = pull(1), g = github(t, { pulls: [a], runs: { [a.head.sha]: GREEN } }), gh = globalThis.fetch, sent = [];
  globalThis.fetch = async (u, o) => (String(u).startsWith('https://ntfy.') ? (sent.push(o), new Response('{}')) : gh(u, o));
  const env = { ...g.env, DB: memoryDb(), ALERT_WEBHOOK: 'https://ntfy.exemple.test/sujet' };
  for (let i = 0; i < 3; i++) await worker.scheduled({ cron: '*/5 * * * *' }, env, {});
  assert.equal(sent.length, 1); assert.match(sent[0].body, /n° 1 à approuver/); assert.equal(sent[0].headers.title, 'Kalyxo');
});

// place d'un compte (même page) : saisie en Go, alerte à 85 %
test('place d’un compte : Go lus avec virgule ou point, bornes, vide pour la valeur par défaut ; compte presque plein signalé', () => {
  const a = ADMIN_PAGE.indexOf('function use('), b = ADMIN_PAGE.indexOf('function detailHtml('), c = ADMIN_PAGE.indexOf('function todoHtml('), d = ADMIN_PAGE.indexOf('var drawn = [];'), G = 1073741824;
  const ctx = { meta: { defaultMax: 0.9 * G, latest: '1' }, data: [], esc: s => String(s).replace(/</g, '&lt;'), size: n => (n / G).toFixed(2) + ' Go', titleOf: s => s.name, toApprove: () => [], endSoon: () => false, pending: () => [], isOld: () => false, plural: n => String(n), day: String, places: null };
  vm.runInNewContext(ADMIN_PAGE.slice(a, b) + ADMIN_PAGE.slice(c, d) + '\nthis.o = { use, toMb, toGo, todoHtml };', ctx); const { use, toMb, toGo, todoHtml } = ctx.o;
  assert.deepEqual(['2', '1,5', '1.5', ' 10 Go', '0,001'].map(toMb), [2048, 1536, 1536, 10240, 1]); assert.equal(toMb(''), null); assert.equal(toMb('  '), null);
  for (const v of ['0', '-1', '11', '10,1', 'deux', '1e3', '1,2,3']) assert.ok(Number.isNaN(toMb(v)), v); assert.equal(toGo(1.5 * G), '1,5'); assert.equal(toMb(toGo(2 * G)), 2048);
  const s = (name, bytes, quota) => ({ name, space: 'x', bytes: bytes * G, quota: quota && quota * G, devices: [], account: {} }); assert.equal(use(s('a', 0.45)).pct, 50); assert.equal(use(s('a', 0.45, 4.5)).pct, 10, 'place réglée à la main');
  ctx.data.push(s('Large', 0.5), s('Plein <b>', 0.8), s('Agrandi', 0.8, 5)); const h = todoHtml(); assert.match(h, /Plein &lt;b> : stockage rempli à 89 %/); assert.match(h, /data-a="quota" data-i="1"/); assert.doesNotMatch(h, /Large|Agrandi/);
});
