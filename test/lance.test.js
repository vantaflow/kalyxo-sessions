'use strict';
// test/tools/lance.js : sur GitHub, le second passage ne rejoue que les fichiers en échec ; un vrai défaut échoue toujours
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..'), PART = path.join(__dirname, 'tools', 'part.js');

// chaque essai note son passage. plans : fichier → { nom → résultats, un par passage (le dernier se répète) } ; first : code ajouté en tête d'un fichier
function bench(t, plans, { first = {}, from = 'node:test' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lance-')), log = path.join(dir, 'journal'), temp = path.join(dir, 'temp'); fs.mkdirSync(temp); fs.writeFileSync(log, ''); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = Object.entries(plans).map(([name, tests]) => {
    const f = path.join(dir, `${name}.test.js`);
    fs.writeFileSync(f, `const { test } = require(${JSON.stringify(from)}), fs = require('fs'), log = ${JSON.stringify(log)}, here = []; // here : essais déjà joués dans ce processus
const seen = n => fs.readFileSync(log, 'utf8').split('\\n').filter(x => x === n).length;
const go = (n, plan) => { const i = seen(n); fs.appendFileSync(log, n + '\\n'); here.push(n); if (!plan[Math.min(i, plan.length - 1)]) throw new Error('raté ' + n); };
${first[name] || ''}
for (const [n, plan] of ${JSON.stringify(Object.entries(tests))}) test(n, async t => { if (n.startsWith('groupe')) await t.test('dedans', () => go(n, plan)); else go(n, plan); });`);
    return path.relative(ROOT, f); // comme dans package.json
  });
  const run = (env = { GITHUB_ACTIONS: 'true', RUNNER_TEMP: temp }) => {
    const all = { ...process.env, GITHUB_ACTIONS: '', RUNNER_TEMP: '', ...env }; delete all.NODE_TEST_CONTEXT; // sinon Node se croit dans un test
    const at = fs.readFileSync(log, 'utf8').length, r = spawnSync(process.execPath, ['test/tools/lance.js', ...files], { cwd: ROOT, env: all, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr, played: fs.readFileSync(log, 'utf8').slice(at).split('\n').filter(Boolean) };
  };
  return Object.assign(run, { temp });
}
const OK = [true], ONCE = [false, true], NEVER = [false];

test('second passage : le fichier de l’essai raté est rejoué en entier ; les autres fichiers, non', t => {
  const run = bench(t, { a: { debut: OK, 'instable (x) [y] ?': ONCE, fin: OK }, b: { autre: OK } });
  const one = run(); assert.equal(one.code, 1); assert.deepEqual(one.played, ['debut', 'instable (x) [y] ?', 'fin', 'autre']); assert.match(one.out, /::error title=instable/);
  const two = run(); assert.equal(two.code, 0, two.out); assert.deepEqual(two.played, ['debut', 'instable (x) [y] ?', 'fin']); assert.match(two.out, /::warning title=essai instable::a\.test\.js : instable \(x\) \[y\] \?/);
});
// server.test.js et app.test.js prennent « test » dans tools/part.js : Node donne alors part.js comme fichier de chaque essai
test('second passage : un vrai défaut échoue, aussi quand « test » vient de tools/part.js', t => {
  for (const from of ['node:test', PART]) {
    const run = bench(t, { a: { debut: OK, casse: NEVER } }, { from }); assert.equal(run().code, 1); const two = run(); assert.equal(two.code, 1, from); assert.deepEqual(two.played, ['debut', 'casse']); assert.doesNotMatch(two.out, /essai instable/);
    const flaky = bench(t, { a: { debut: OK, hop: ONCE } }, { from }); assert.equal(flaky().code, 1); assert.equal(flaky().code, 0, from);
  }
});
test('second passage : un défaut qui ne se voit qu’après d’autres essais échoue encore', t => {
  const run = bench(t, { a: { debut: OK } }, { first: { a: "test('avant', () => go('avant', [true])); test('après', () => { if (here.includes('avant')) throw new Error('abîmé par l’essai d’avant'); });" } }); assert.equal(run().code, 1); assert.equal(run().code, 1);
});
test('second passage : deux essais instables à tour de rôle, chacun a réussi une fois : bon, et les deux sont signalés', t => {
  const run = bench(t, { a: { un: ONCE, deux: [true, false], fin: OK } }); assert.equal(run().code, 1); const two = run(); assert.equal(two.code, 0, two.out); for (const n of ['un', 'deux']) assert.match(two.out, new RegExp(`essai instable::a\\.test\\.js : ${n}\\n`));
});
test('second passage : fichier planté une fois, bon s’il va au bout ; planté deux fois, échec ; essai imbriqué compris', t => {
  const crash = n => ({ first: { a: `go('plantage', [true]); if (seen('plantage') <= ${n}) process.exit(3);` } });
  const once = bench(t, { a: { debut: OK } }, crash(1)); assert.equal(once().code, 1); assert.equal(once().code, 0);
  const twice = bench(t, { a: { debut: OK } }, crash(2)); assert.equal(twice().code, 1); assert.equal(twice().code, 1);
  const deep = bench(t, { a: { debut: OK, 'groupe 1': ONCE, 'groupe 2': OK } }); assert.equal(deep().code, 1); assert.equal(deep().code, 0); const bad = bench(t, { a: { 'groupe 1': NEVER } }); assert.equal(bad().code, 1); assert.equal(bad().code, 1);
});
test('premier passage interrompu : les fichiers jamais joués le sont au second, et doivent réussir', t => {
  for (const [plan, code] of [[OK, 0], [NEVER, 1]]) {
    const run = bench(t, { a: { hop: ONCE }, b: { autre: plan } }); run(); const [note] = fs.readdirSync(run.temp), f = path.join(run.temp, note); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split('\n').filter(l => !l.includes('b.test.js')).join('\n'));
    const two = run(); assert.equal(two.code, code, two.out); assert.deepEqual(two.played, ['hop', 'autre']);
  }
});
test('tout bon : rien à rejouer, et le passage suivant joue tout ; hors de GitHub : toujours tout', t => {
  const run = bench(t, { a: { debut: OK, fin: OK } }); for (let i = 0; i < 2; i++) { const r = run(); assert.equal(r.code, 0); assert.deepEqual(r.played, ['debut', 'fin']); }
  const here = bench(t, { a: { debut: OK, instable: ONCE, fin: OK } }); assert.equal(here({}).code, 1); assert.deepEqual(here({}).played, ['debut', 'instable', 'fin']);
});
// à part : sonar-real demande un vrai moteur Sonar
test('aucun fichier d’essais oublié : chacun est dans une commande de package.json, ou de la synchro', () => {
  const said = Object.values(require('../package.json').scripts).join(' '), sync = fs.readFileSync(path.join(ROOT, 'sync-worker', 'test', 'run-all.mjs'), 'utf8'), list = dir => fs.readdirSync(path.join(ROOT, dir)).filter(f => /\.test\.m?js$/.test(f));
  assert.deepEqual(list('test').filter(f => !said.includes(`test/${f}`) && !sync.includes(`../test/${f}`)), ['sonar-real.test.js']); assert.deepEqual(list('sync-worker/test').filter(f => !sync.includes(`test/${f}`)), []);
});
