'use strict';
// Lance les fichiers de tests donnés, l'un après l'autre (« npm test », « npm run test:app »). Sur GitHub, tests.yml relance la commande après un échec :
// ce second passage ne rejoue que les essais ratés. Tout rejouer donnait à d'autres essais d'attente l'occasion de rater sur ces machines lentes.
// Un vrai défaut échoue encore : l'essai est rejoué avec le premier de son fichier, puis, s'il rate, avec tout son fichier.
const { spawnSync } = require('node:child_process'), crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const ROOT = path.join(__dirname, '..', '..'), MANY = 8; // plus d'essais ratés dans un fichier : rejoué en entier
const files = process.argv.slice(2), temp = process.env.GITHUB_ACTIONS === 'true' ? process.env.RUNNER_TEMP : '';
const note = temp ? path.join(temp, `essais-${crypto.createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12)}.jsonl`) : '';
const exact = s => s.replace(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`); // nom d'essai pris à la lettre dans une expression régulière
const oneLine = s => String(s).replaceAll('%', '%25').replace(/[\r\n]+/g, ' ');

function play(list, to, names = []) {
  // chemins relatifs : sous Windows, Node refuse un rapporteur donné par « D:\… »
  const out = ['spec', './test/tools/annonce.js', ...(to ? ['./test/tools/releve.js'] : [])].flatMap(r => [`--test-reporter=${r}`, '--test-reporter-destination=stdout']);
  const only = names.map(n => `--test-name-pattern=^${exact(n)}$`);
  return spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-force-exit', ...out, ...only, ...list], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CSM_TEST_RELEVE: to } }).status === 0;
}
const read = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

// fichier → { names : essais ratés, first : premier essai du fichier, whole : à rejouer en entier }
function failures(all) {
  const by = new Map();
  for (const x of all.filter(r => r.bad)) {
    const e = by.get(x.file) || { names: new Set(), first: all.find(r => r.file === x.file && !r.deep)?.name, whole: false };
    e.names.add(x.name); e.whole ||= x.deep || x.name.endsWith(path.basename(x.file)) || /* fichier planté : nommé par son chemin, relatif ou non */ e.names.size > MANY;
    by.set(x.file, e);
  }
  return by;
}
// rejoués seuls, et vraiment joués : un nom que Node ne retrouve pas ne compte pas comme réussi
function alone(file, { names, first }) {
  const to = `${note}.seuls`; fs.rmSync(to, { force: true });
  const ok = play([file], to, [...new Set([first, ...names])]), done = read(to); fs.rmSync(to, { force: true });
  return ok && [...names].every(n => done.some(r => r.ok && r.name === n));
}
function again(by) {
  let good = true;
  for (const [file, e] of by) {
    console.log(`\nSecond passage : ${path.basename(file)}, ${e.whole ? 'en entier' : [...e.names].join(' ; ')}`);
    if ((!e.whole && alone(file, e)) || play([file], '')) for (const n of e.names) console.log(`::warning title=essai instable::${oneLine(n)}`);
    else good = false;
  }
  return good;
}

const before = note ? failures(read(note)) : new Map();
if (note) fs.rmSync(note, { force: true });
const good = before.size ? again(before) : play(files, note);
if (good && note) fs.rmSync(note, { force: true });
process.exit(good ? 0 : 1);
