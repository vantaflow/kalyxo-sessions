'use strict';
// test/tools/lance.js : sur GitHub, le second passage ne rejoue que ce qui a raté ; un vrai défaut échoue toujours
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');

// deux fichiers ; chaque essai note son passage. Plans : nom → liste de résultats, un par passage (le dernier se répète)
function bench(t, plans, crash = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lance-')), log = path.join(dir, 'journal'), temp = path.join(dir, 'temp'); fs.mkdirSync(temp); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = Object.entries(plans).map(([name, tests]) => {
    const f = path.join(dir, `${name}.test.js`);
    fs.writeFileSync(f, `const { test } = require('node:test'), fs = require('fs'), log = ${JSON.stringify(log)};
const seen = n => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\\n').filter(x => x === n).length;
const go = (n, plan) => { const i = seen(n); fs.appendFileSync(log, n + '\\n'); if (!plan[Math.min(i, plan.length - 1)]) throw new Error('raté ' + n); };
${name === crash ? "go('plantage', [true]); if (seen('plantage') === 1) process.exit(3);" : ''}
for (const [n, plan] of ${JSON.stringify(Object.entries(tests))}) test(n, async t => { if (n.startsWith('groupe')) await t.test('dedans', () => go(n, plan)); else go(n, plan); });`);
    return path.relative(path.join(__dirname, '..'), f); // comme dans package.json
  });
  const run = (env = { GITHUB_ACTIONS: 'true', RUNNER_TEMP: temp }) => {
    const all = { ...process.env, GITHUB_ACTIONS: '', RUNNER_TEMP: '', ...env }; delete all.NODE_TEST_CONTEXT; // sinon Node se croit dans un test
    const from = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').length : 0, r = spawnSync(process.execPath, ['test/tools/lance.js', ...files], { cwd: path.join(__dirname, '..'), env: all, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr, played: fs.readFileSync(log, 'utf8').slice(from).split('\n').filter(Boolean) };
  };
  return run;
}
const OK = [true], ONCE = [false, true], NEVER = [false];

test('second passage : seuls l’essai raté et le premier de son fichier sont rejoués ; les autres fichiers, non', t => {
  const run = bench(t, { a: { debut: OK, 'instable (x) [y] ?': ONCE, fin: OK }, b: { autre: OK } });
  const one = run(); assert.equal(one.code, 1); assert.deepEqual(one.played, ['debut', 'instable (x) [y] ?', 'fin', 'autre']); assert.match(one.out, /::error title=instable/);
  const two = run(); assert.equal(two.code, 0, two.out); assert.deepEqual(two.played, ['debut', 'instable (x) [y] ?']); assert.match(two.out, /::warning title=essai instable::instable \(x\) \[y\] \?/);
});
test('second passage : un vrai défaut échoue, seul puis avec tout son fichier', t => {
  const run = bench(t, { a: { debut: OK, casse: NEVER } }); run(); const two = run(); assert.equal(two.code, 1); assert.deepEqual(two.played, ['debut', 'casse', 'debut', 'casse']); assert.doesNotMatch(two.out, /essai instable/);
});
test('second passage : essai imbriqué ou fichier planté, tout le fichier est rejoué', t => {
  const run = bench(t, { a: { debut: OK, 'groupe 1': ONCE, fin: OK } }); run(); const two = run(); assert.equal(two.code, 0, two.out); assert.deepEqual(two.played, ['debut', 'groupe 1', 'fin']);
  const crash = bench(t, { a: { debut: OK } }, 'a'); assert.equal(crash().code, 1); const again = crash(); assert.equal(again.code, 0, again.out); assert.deepEqual(again.played, ['plantage', 'debut']);
});
test('tout bon : rien à rejouer, et le passage suivant joue tout ; hors de GitHub : toujours tout', t => {
  const run = bench(t, { a: { debut: OK, fin: OK } }); for (let i = 0; i < 2; i++) { const r = run(); assert.equal(r.code, 0); assert.deepEqual(r.played, ['debut', 'fin']); }
  const here = bench(t, { a: { debut: OK, instable: ONCE, fin: OK } }); assert.equal(here({}).code, 1); assert.deepEqual(here({}).played, ['debut', 'instable', 'fin']);
});
