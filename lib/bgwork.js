'use strict';
// Travail en fond d'une session : commandes lancées en arrière-plan et rappels programmés (CronCreate). Ils vivent dans le processus
// de Claude Code et meurent avec lui, sans que Claude le sache : après une mise à jour de Kalyxo, une surveillance s'arrêtait en silence.
// Claude Code en donne la liste à la fin de chaque tour (hook Stop : background_tasks, session_crons) ; elle est gardée ici, et la
// session relancée la reçoit en premier message pour reprendre ce qui est encore utile (réglage bgResume).
// Une session coupée en pleine réponse (« turn ») est retenue aussi : relancée, elle reprend ce travail d'elle-même, au plus TRIES fois
// de suite sans finir de tour (une demande qui fait tomber Kalyxo ne le relance pas en boucle).
// Gardé : la description des tâches (jamais la commande) et le texte des rappels, sur cette machine seulement (DATA/bgwork.json).
const fs = require('node:fs');
const path = require('node:path');

const MAX_AGE = 7 * 86400e3, WAIT_MS = 2500, TRIES = 3;
const CUT = 'Tu travaillais : ta réponse a été coupée avant la fin. Relis les derniers échanges, vérifie dans les fichiers et les commandes ce qui est déjà fait (une action a pu se terminer sans que tu en voies le résultat), puis reprends là où tu t\'étais arrêté. Si tu attendais une réponse ou un accord de l\'utilisateur, repose ta question au lieu de décider à sa place.';

function message({ tasks = [], crons = [], turn }) {
  const HEAD = 'Message de Kalyxo : ta session vient d\'être relancée (mise à jour ou redémarrage).';
  if (!tasks.length && !crons.length) return [HEAD, CUT].join('\n');
  const part = (title, list) => (list.length ? [title, ...list.map(x => '- ' + x)] : []);
  return [`${HEAD} Ce qu'elle avait en fond s'est arrêté.`, ...(turn ? [CUT] : []),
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

  const tries = new Map(); // id -> reprises de suite sans tour fini
  const usable = work => ctx.getSettings?.().bgResume === true && Date.now() - work.at <= MAX_AGE && !(work.turn && work.tries >= TRIES);
  const shared = s => !!(s.hookOnly || s.collabTurn || ctx.collabOf?.(s));
  // relancée au lieu de rester en veille au redémarrage (lib/sleep.js) : elle a quelque chose à reprendre
  ctx.bgPending = s => Object.hasOwn(kept, s.id) && !shared(s) && usable(kept[s.id]);
  ctx.bgForget = s => drop(s.id);
  // tour fini ou interrompu par l'utilisateur : plus rien à reprendre de ce tour
  ctx.bgTurnEnd = s => {
    tries.delete(s.id);
    const work = kept[s.id];
    if (!work?.turn) return;
    if (!work.tasks?.length && !work.crons?.length) { drop(s.id); return; }
    delete work.turn; delete work.tries; save();
  };
  // Claude travaille (à chaque outil : écrit une seule fois par tour). Partagée avec un contact : jamais repris seul
  ctx.on('working', s => {
    if (shared(s) || kept[s.id]?.turn) return;
    kept[s.id] = { tasks: [], crons: [], ...kept[s.id], turn: true, tries: tries.get(s.id) || 0, at: Date.now() }; save();
  });

  // fin d'un tour (server.js) ; work : lib/hookdata.js, absent avec un Claude Code qui ne donne pas la liste
  ctx.bgNote = (s, work) => {
    ctx.bgTurnEnd(s);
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
    if (shared(s) || !usable(work)) return;
    if (s.quotaWait || s.limitHit) delete work.turn; // coupée par la limite : reprise à la réinitialisation (lib/queue.js)
    if (!work.turn && !work.tasks.length && !work.crons.length) return;
    if (work.turn) tries.set(s.id, (work.tries || 0) + 1);
    setTimeout(() => { if (ctx.sessions.has(s.id) && s.pty) ctx.enqueue(s, message(work)); }, WAIT_MS).unref?.();
  });
  // arrêtée par l'utilisateur (pause, arrêt, /exit) : rien à reprendre. Tuée, ou Kalyxo qui s'arrête : gardé
  ctx.on('exit', s => { if (!ctx.shuttingDown && (s.paused || s.wantRun === false || Date.now() - (s.lostAt || 0) > 5000)) drop(s.id); });
  ctx.on('removed', s => drop(s.id));
};
module.exports.message = message;
