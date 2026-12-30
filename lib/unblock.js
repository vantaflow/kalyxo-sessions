'use strict';
// Une session en débloque une autre qui attend l'utilisateur (outil `reveiller`, debloquer : true ; lib/peers.js), quand il le lui a demandé :
// « active la session pour lui parler ». La demande en attente est refusée par Échap, jamais acceptée ; le message n'est donné qu'ensuite, une fois
// la question partie de l'écran : tapé pendant qu'elle y est encore, il y répondrait à la place de l'utilisateur.
const { stripAnsi } = require('./ansi');
const WAIT = Number(process.env.CSM_UNBLOCK_MS) || 12000, AGAIN = 60000;
const QUESTION = /do\s*you\s*want\s*to\s*proceed|❯\s*1\./i;
const NOTE = '(Une demande attendait la réponse de l’utilisateur : Kalyxo l’a refusée pour te donner ce message. Rien n’a été fait ; refais-la si elle reste utile, il décidera.)';

module.exports = function unblocker({ asking, escape, setStatus }) {
  const last = new WeakMap(); // une session ne peut pas refuser sans fin les demandes d'une autre
  // demande d'accord ou question de Claude pendant son travail ; pas une question de lancement : Échap y arrêterait Claude
  const waiting = s => !!s.pty && asking(s) && (!!s.ask || /permission|input/i.test(s.message || ''));
  // → '' : débloquée ; sinon la raison
  async function unblock(s) {
    if (!waiting(s)) return 'sa question ne peut être fermée que par l’utilisateur';
    if (Date.now() - (last.get(s) || 0) < AGAIN) return 'déjà débloquée il y a moins d’une minute : laisse l’utilisateur répondre';
    last.set(s, Date.now());
    const pty = s.pty, cut = s.bufCut || 0, from = s.buf.length;
    escape(s);
    for (const end = Date.now() + WAIT; Date.now() < end;) {
      await new Promise(r => setTimeout(r, 200));
      if (s.pty !== pty) return 'elle s’est arrêtée';
      if (asking(s)) continue;
      const shown = stripAnsi(s.buf.slice(Math.max(0, from - ((s.bufCut || 0) - cut))));
      if (!QUESTION.test(shown)) return '';
      setStatus(s, 'attention', 'Claude needs your permission'); // une seconde demande suivait : la file attend, son texte y répondrait
      return 'une autre demande attend l’utilisateur';
    }
    return 'sa question est encore à l’écran';
  }
  return { waiting, unblock, NOTE };
};
