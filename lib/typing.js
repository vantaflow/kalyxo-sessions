'use strict';
// Texte écrit dans le terminal d'une session : collage de l'utilisateur, message du chat, de la file d'attente ou d'une autre session.
// Long (3.94.1) : par morceaux, dans l'ordre. Écrit d'un coup, ConPTY (Windows) perdait ou mélangeait des caractères et le terminal se figeait.
// Une coupure ne tombe jamais au milieu d'une séquence d'échappement (un ESC seul serait lu comme la touche Échap) ni d'un caractère en deux parties.
const IN_CHUNK = 512, IN_GAP_MS = 6, ENTER_MS = 150;
function splitInput(d) {
  const out = [];
  for (let i = 0; i < d.length;) {
    let j = Math.min(d.length, i + IN_CHUNK);
    if (j < d.length) {
      const esc = d.lastIndexOf('\x1b', j - 1);
      if (esc > i && j - esc < 16) j = esc;
      if (d.codePointAt(j - 1) > 0xffff) j--; // caractère en deux parties (emoji), dont la seconde serait dans le morceau suivant
    }
    out.push(d.slice(i, j));
    i = j;
  }
  return out;
}
// s : { pty, inQ (morceaux, attentes en ms et suites), inBusy } ; done : appelé quand tout est écrit, jamais si Claude a été relancé ou s'est arrêté entre-temps
function type(s, d, done) {
  if ((s.inFor !== s.pty || !s.inQ?.length) && d.length <= IN_CHUNK) { s.pty.write(d); done?.(); return; }
  put(s, [...splitInput(d), ...(done ? [done] : [])]);
}
function put(s, items) {
  const p = s.pty;
  if (s.inFor !== p) { s.inQ = []; s.inBusy = false; s.inFor = p; } // file d'un Claude précédent : oubliée
  s.inQ ||= [];
  s.inQ.push(...items);
  if (s.inBusy) return;
  s.inBusy = true;
  const next = () => {
    if (s.inFor !== p) return; // un autre Claude écrit déjà avec sa propre file
    if (s.pty !== p || !s.inQ.length) { s.inBusy = false; s.inQ = []; return; } // claude relancé ou fini : on s'arrête
    const x = s.inQ.shift();
    if (x === 0) { next(); return; } // rien à attendre
    try { if (typeof x === 'function') x(); else if (typeof x === 'string') p.write(x); } catch { }
    setTimeout(next, typeof x === 'number' ? x : IN_GAP_MS);
  };
  next();
}
// message envoyé : collé, puis Entrée une fois tout écrit. Entrée fait partie du message : un second envoyé aussitôt attend, sinon les deux n'en feraient qu'un
// s.readyAt : Claude vient de démarrer (lib/queue.js). Avant, il ne lit pas encore ses touches et le terminal coupe un long texte
function send(s, text) { put(s, [Math.max(0, (s.readyAt || 0) - Date.now()), ...splitInput(`\x1b[200~${text}\x1b[201~`), ENTER_MS, '\r']); }
module.exports = { splitInput, type, send };
