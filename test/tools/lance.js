'use strict';
// Lance les fichiers de tests donnés, l'un après l'autre (« npm test », « npm run test:app »). Sur GitHub, tests.yml relance la commande après un échec :
// ce second passage ne rejoue que les fichiers en échec, ou jamais finis. Tout rejouer donnait aux autres l'occasion de rater sur ces machines lentes.
// Un fichier est rejoué en entier : un défaut peut venir des essais d'avant. Il est bon si chaque essai y a réussi au moins une fois sur les deux
// passages ; un vrai défaut rate les deux fois. Un fichier planté doit ensuite réussir sans aucun échec.
const { spawnSync } = require('node:child_process'), crypto = require('node:crypto'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.join(__dirname, '..', '..'), files = process.argv.slice(2), temp = process.env.GITHUB_ACTIONS === 'true' ? process.env.RUNNER_TEMP : '';
const note = temp ? path.join(temp, `essais-${crypto.createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12)}.jsonl`) : '';
const oneLine = s => String(s).replaceAll('%', '%25').replace(/[\r\n]+/g, ' ');
const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

// joue un fichier → { file, good, whole : allé au bout, bad : essais ratés, fine : essais réussis }
function play(file) {
  const to = path.join(temp || os.tmpdir(), `essais-${process.pid}.releve`); fs.rmSync(to, { force: true });
  // chemins relatifs : sous Windows, Node refuse un rapporteur donné par « D:\… »
  const out = ['spec', './test/tools/annonce.js', './test/tools/releve.js'].flatMap(r => [`--test-reporter=${r}`, '--test-reporter-destination=stdout']);
  const { status } = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-force-exit', ...out, file], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CSM_TEST_RELEVE: to } });
  const done = lines(to), bad = [...new Set(done.filter(x => !x[1]).map(x => x[0]))]; fs.rmSync(to, { force: true });
  const crashed = bad.some(n => path.resolve(ROOT, n) === path.resolve(ROOT, file)); // fichier planté : Node le nomme par son chemin
  return { file, good: status === 0, whole: status !== null && !crashed && (status === 0 || bad.length > 0), bad, fine: [...new Set(done.map(x => x[0]))].filter(n => !bad.includes(n)) };
}
// les deux passages d'un fichier réunis : rend les essais instables, ou null s'il y a un défaut
function joined(was, now) {
  if (!was?.whole) return now.good ? [path.basename(now.file)] : null;
  const good = now.whole && was.bad.every(n => now.fine.includes(n)) && now.bad.every(n => was.fine.includes(n));
  return good ? [...was.bad, ...now.bad] : null;
}
function again(before) {
  return files.filter(f => !before.get(f)?.good).map(file => {
    console.log(`\nSecond passage : ${file}`);
    const was = before.get(file), odd = joined(was, play(file));
    for (const n of (was && odd) || []) console.log(`::warning title=essai instable::${path.basename(file)} : ${oneLine(n)}`);
    return { file, good: !!odd };
  });
}
function first() {
  return files.map(file => {
    const r = play(file);
    if (note) fs.appendFileSync(note, JSON.stringify(r) + '\n');
    return r;
  });
}

const before = new Map((note ? lines(note) : []).map(r => [r.file, r])), second = before.size > 0;
if (note) fs.rmSync(note, { force: true });
const bad = (second ? again(before) : first()).filter(r => !r.good).map(r => r.file);
if (bad.length) console.log(`\n${bad.length} fichier(s) en échec sur ${files.length} : ${bad.join(', ')}`);
else if (note) fs.rmSync(note, { force: true });
process.exit(bad.length ? 1 : 0);
