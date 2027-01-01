'use strict';
// Sur un ordinateur, rien n'est supprimé (décision du 01/01/2027). Claude Code efface de lui-même les conversations restées 30 jours sans servir, sauf si
// son réglage cleanupPeriodDays dit autre chose. Absent : Kalyxo y met une durée sans fin. Une valeur choisie par la personne n'est jamais changée ; un
// fichier illisible n'est jamais réécrit. Sur le Kalyxo en ligne, ce réglage est posé à l'installation.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const KEY = 'cleanupPeriodDays', FOREVER = 99999;
const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// → vrai si le réglage vient d'être posé
function keepTalks(dir = claudeDir()) {
  if (!fs.existsSync(dir)) return false; // Claude Code n'a encore rien écrit : il le fera à son premier lancement
  // lien (dotfiles) : sa cible est réécrite, pas lui ; cible absente (disque pas encore branché) : rien n'est touché
  const link = path.join(dir, 'settings.json'), isLink = !!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink();
  if (isLink && !fs.existsSync(link)) return false;
  const file = isLink ? fs.realpathSync(link) : link;
  const raw = read(file), conf = raw?.trim() ? JSON.parse(raw.replace(/^\uFEFF/, '')) : {};
  if (!conf || typeof conf !== 'object' || Array.isArray(conf) || conf[KEY] !== undefined) return false;
  const tmp = `${file}.kalyxo-tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...conf, [KEY]: FOREVER }, null, 2) + '\n', { mode: raw === null ? 0o600 : fs.statSync(file).mode & 0o777 });
    if (read(file) !== raw) return false; // Claude vient d'y écrire : au prochain passage
    fs.renameSync(tmp, file); return true;
  } finally { fs.rmSync(tmp, { force: true }); }
}
module.exports = function keeptalks(ctx) {
  if (process.env.CSM_SERVER === '1') return;
  const run = () => {
    if (ctx.getSettings?.().keepTalks === false || ctx.isWiping?.()) return;
    try {
      if (keepTalks()) console.log('[conversations] gardées sans limite : Claude ne les efface plus après 30 jours');
    } catch (e) { console.error('[conversations] réglage de Claude non lu, laissé tel quel :', e.code || e.name); }
  };
  run(); setInterval(run, 3600e3).unref(); // tout de suite : Claude fait son ménage dès que la première session est relancée
};
module.exports.keepTalks = keepTalks;
