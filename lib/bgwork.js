'use strict';
// Travail en fond d'une session : commandes lancées en arrière-plan et rappels programmés (CronCreate). Ils vivent dans le processus
// de Claude Code et meurent avec lui, sans que Claude le sache : après une mise à jour de Kalyxo, une surveillance s'arrêtait en silence.
// Claude Code en donne la liste à la fin de chaque tour (hook Stop : background_tasks, session_crons) ; elle est gardée ici, et la
// session relancée la reçoit en premier message pour reprendre ce qui est encore utile (réglage bgResume).
// Gardé : la description des tâches (jamais la commande) et le texte des rappels, sur cette machine seulement (DATA/bgwork.json).
const fs = require('node:fs');
const path = require('node:path');

const MAX_AGE = 7 * 86400e3, WAIT_MS = 2500;

function message({ tasks, crons }) {
  const part = (title, list) => (list.length ? [title, ...list.map(x => '- ' + x)] : []);
  return ['Message de Kalyxo : ta session vient d\'être relancée (mise à jour ou redémarrage). Ce qu\'elle avait en fond s\'est arrêté.',
    ...part('Tâches de fond :', tasks), ...part('Rappels programmés :', crons.map(c => `${c.schedule}${c.recurring ? ' (répété)' : ' (une fois)'} : ${c.prompt}`)),
    ...(crons.length ? ['Un rappel a pu être gardé par Claude Code : regarde d\'abord la liste (CronList) et ne recrée que ceux qui manquent.'] : []),
    '', 'Relance ce qui est encore utile au travail demandé par l\'utilisateur, sans refaire ce qui est déjà fini, puis continue. S\'il ne reste rien d\'utile, dis-le en une ligne.'].join('\n');
}

module.exports = function bgwork(ctx) {
  const FILE = path.join(ctx.DATA, 'bgwork.json');
  let kept = {};
  try { kept = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { /* rien en fond */ }
  function save() {
    if (ctx.isWiping?.()) return;
    try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(kept), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('[Kalyxo] tâches de fond :', e.message); }
  }
  const drop = id => { if (Object.hasOwn(kept, id)) { delete kept[id]; save(); } };

  // fin d'un tour (server.js) ; work : lib/hookdata.js, absent avec un Claude Code qui ne donne pas la liste
  ctx.bgNote = (s, work) => {
    if (!work) return;
    // partagée avec un contact : ses rappels ont pu être écrits par une autre personne, jamais redits plus tard comme un message de Kalyxo
    if (s.hookOnly || ctx.collabOf?.(s)) { drop(s.id); return; }
    s.bgListed = true; // liste sûre : l'écran n'est plus lu (server.js shellsSoon)
    s.bgShells = work.tasks.length || undefined;
    if (!work.tasks.length && !work.crons.length) { drop(s.id); return; }
    const now = JSON.stringify([work.tasks, work.crons]), old = kept[s.id];
    if (old && JSON.stringify([old.tasks, old.crons]) === now && Date.now() - old.at < 3600e3) return;
    kept[s.id] = { ...work, at: Date.now() }; save();
  };
  // nouveau claude (pas un compactage ni un /clear) : ce que l'ancien avait en fond est perdu
  ctx.on('start', (s, d) => {
    if (['compact', 'clear'].includes(d?.source)) return;
    delete s.bgListed; delete s.bgShells;
    const work = kept[s.id];
    if (!work) return;
    drop(s.id);
    if (ctx.getSettings?.().bgResume !== true || Date.now() - work.at > MAX_AGE) return;
    setTimeout(() => { if (ctx.sessions.has(s.id) && s.pty) ctx.enqueue(s, message(work)); }, WAIT_MS).unref?.();
  });
  // arrêtée par l'utilisateur (pause, arrêt, /exit) : rien à reprendre. Tuée, ou Kalyxo qui s'arrête : gardé
  ctx.on('exit', s => { if (!ctx.shuttingDown && (s.paused || s.wantRun === false || Date.now() - (s.lostAt || 0) > 5000)) drop(s.id); });
  ctx.on('removed', s => drop(s.id));
};
module.exports.message = message;
