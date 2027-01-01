'use strict';
// Reprise jamais vide : une session qui a déjà eu une conversation, mais dont le fichier n'est plus là (effacé, disque changé, pas encore reçu d'une autre
// machine), ne démarre plus à neuf sans rien dire. Elle s'arrête et le dit ; seul le choix « Nouvelle conversation » (public/losttalk.js) en commence
// une autre. Une session jamais utilisée n'a pas encore de fichier : elle démarre comme toujours.
// s.seenTalk : conversation dont le fichier a été vu ici ; s.lostTalk : celle dont l'absence a été dite
const fs = require('node:fs');
const GONE = 'conversation introuvable sur cette machine';
const SAY = '\r\n\x1b[33m[Kalyxo] La conversation de cette session est introuvable sur cette machine : rien n’est relancé, pour ne pas repartir de zéro sans te le dire.\x1b[0m\r\n'
  + 'Si elle existe sur un autre ordinateur, ouvre-la là-bas ou attends la synchronisation. « Reprendre » te laisse choisir : réessayer, ou commencer une nouvelle conversation.\r\n';

module.exports = function losttalk(ctx) {
  const there = id => { const f = ctx.transcriptPath(id); try { return !!f && fs.statSync(f).size > 0; } catch { return false; } };
  // vrai : retenu à l'instant
  const note = s => {
    if (!s.claudeSessionId || s.seenTalk === s.claudeSessionId || !there(s.claudeSessionId)) return false;
    s.seenTalk = s.claudeSessionId;
    return true;
  };
  const look = () => {
    if (ctx.isWiping?.()) return;
    if ([...ctx.sessions.values()].filter(note).length) ctx.persist();
  };
  setTimeout(look, 1000).unref(); setInterval(look, Number(process.env.CSM_SEEN_MS) || 30e3).unref();
  ctx.talkSeen = note;
  // avant de démarrer : vrai, et c'est dit, si sa conversation a disparu
  ctx.talkGone = (s, id) => {
    if (!id || id !== s.claudeSessionId) return false; // neuve, ou copie d'une autre
    note(s);
    if (s.seenTalk !== id || there(id)) { delete s.lostTalk; return false; }
    if (s.lostTalk !== id) { s.lostTalk = id; ctx.sessionOut(s, SAY); }
    ctx.setStatus(s, 'exited', GONE); ctx.persist();
    return true;
  };
  ctx.talkLost = s => !!s.lostTalk && s.lostTalk === s.claudeSessionId;
  // « Nouvelle conversation » choisie : rien d'autre n'est oublié, et l'ancienne, si elle revient, est dans l'Historique
  ctx.talkAgain = s => { if (ctx.talkLost(s) && !there(s.lostTalk)) { s.claudeSessionId = null; delete s.seenTalk; delete s.lostTalk; } };
};
module.exports.GONE = GONE;
