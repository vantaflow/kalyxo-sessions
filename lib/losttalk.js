'use strict';
// Reprise jamais vide : une session qui a déjà eu une conversation, mais dont le fichier n'est plus là (effacé, disque changé, pas encore reçu d'une autre
// machine), ne démarre plus à neuf sans rien dire. Elle s'arrête et le dit ; seul le choix « Nouvelle conversation » (public/losttalk.js) en commence
// une autre. Une session jamais utilisée n'a pas encore de fichier : elle démarre comme toujours.
// s.seenTalk : conversation dont le fichier a été vu ici ; s.lostTalk : celle dont l'absence a été dite ; s.farTalk : celle qu'une autre machine a, pas encore
// reçue ici (lib/sync.js) ; s.freshTalk : celle que l'utilisateur a choisi de ne pas attendre
const fs = require('node:fs');
const GONE = 'conversation introuvable sur cette machine', CAME = 'conversation arrivée';
const ASKED_MS = 15 * 60e3; // demandée depuis moins longtemps : repart toute seule à l'arrivée de sa conversation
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
  // conversation qui a existé et n'est plus là, ou qu'une autre machine a ; '' : rien ne manque
  // (son nom écrit dedans, ou son envoi à la synchro, prouvent qu'elle a existé ici avant que « vue » soit noté)
  const missing = (s, id) => {
    if (id && there(id)) return '';
    const far = s.farTalk && s.farTalk !== s.freshTalk && !there(s.farTalk) ? s.farTalk : '';
    return far || (id && (s.seenTalk === id || s.titleFor === id || ctx.talkSent?.(s)) ? id : '');
  };
  const asked = new Map(); // id de session → dernière demande refusée
  // avant de démarrer : vrai, et c'est dit, si sa conversation manque
  ctx.talkGone = (s, id) => {
    if (id ? id !== s.claudeSessionId : s.claudeSessionId) return false; // neuve, ou copie d'une autre
    note(s);
    const lost = missing(s, id);
    if (!lost) { delete s.lostTalk; return false; }
    if (s.lostTalk !== lost) { s.lostTalk = lost; ctx.sessionOut(s, SAY); }
    asked.set(s.id, Date.now());
    ctx.setStatus(s, 'exited', GONE); ctx.persist();
    return true;
  };
  ctx.talkLost = s => !!s.lostTalk && (s.lostTalk === s.claudeSessionId || s.lostTalk === s.farTalk);
  // « Nouvelle conversation » choisie : rien d'autre n'est oublié, et l'ancienne, si elle revient, est dans l'Historique
  ctx.talkAgain = s => {
    if (!ctx.talkLost(s) || there(s.lostTalk)) return;
    s.freshTalk = s.lostTalk; s.claudeSessionId = null; delete s.seenTalk; delete s.lostTalk;
  };
  // sa conversation vient d'arriver (lib/sync.js) : un message l'attend, ou elle vient d'être demandée, elle repart toute seule.
  // starting : arrivée pendant « Reprendre », qui la démarre lui-même
  ctx.talkCame = (s, starting = false) => {
    if (!there(s.claudeSessionId) || !(s.farTalk || s.lostTalk)) return;
    const waited = !!s.lostTalk, go = waited && !starting && !s.pty && (s.queue?.length > 0 || Date.now() - (asked.get(s.id) || 0) < ASKED_MS);
    asked.delete(s.id); delete s.farTalk; delete s.lostTalk;
    if (waited && !starting && !s.pty && s.message === GONE) ctx.setStatus(s, 'exited', CAME);
    ctx.persist();
    if (go) ctx.restartSession(s).catch(e => console.error('[conversation arrivée]', s.name, e.message));
  };
};
module.exports.GONE = GONE;
