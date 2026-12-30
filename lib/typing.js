'use strict';
// Texte écrit dans le terminal d'une session : collage de l'utilisateur, message du chat, de la file d'attente ou d'une autre session.
// Long (3.94.1) : par morceaux, dans l'ordre. Écrit d'un coup, ConPTY (Windows) perdait ou mélangeait des caractères et le terminal se figeait.
// Une coupure ne tombe jamais au milieu d'une séquence d'échappement (un ESC seul serait lu comme la touche Échap) ni d'un caractère en deux parties.
const IN_CHUNK = 512, IN_GAP_MS = 6;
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
// s : { pty, inQ (morceaux et suites en attente), inBusy } ; done : appelé quand tout est écrit, jamais si Claude a été relancé ou s'est arrêté entre-temps
function type(s, d, done) {
  if (!s.inQ?.length && d.length <= IN_CHUNK) { s.pty.write(d); done?.(); return; }
  s.inQ ||= [];
  s.inQ.push(...splitInput(d));
  if (done) s.inQ.push(done);
  if (s.inBusy) return;
  s.inBusy = true;
  const p = s.pty;
  const next = () => {
    if (s.pty !== p || !s.inQ.length) { s.inBusy = false; s.inQ = []; return; } // claude relancé ou fini : on s'arrête
    const x = s.inQ.shift();
    try { if (typeof x === 'function') x(); else p.write(x); } catch { }
    setTimeout(next, IN_GAP_MS);
  };
  next();
}
// message envoyé : collé, puis Entrée une fois tout écrit
function send(s, text) {
  const p = s.pty;
  type(s, `\x1b[200~${text}\x1b[201~`, () => setTimeout(() => { if (s.pty === p) type(s, '\r'); }, 150));
}
module.exports = { splitInput, type, send };
