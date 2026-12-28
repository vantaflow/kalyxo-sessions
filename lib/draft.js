'use strict';
// Longueur approchée du texte en cours de saisie dans l'invite de Claude : Entrée, Ctrl+C ou Ctrl+U la remettent à
// zéro, Retour arrière la réduit, une séquence d'échappement (flèches…) ne compte pas, un collage compte.
const ESC_CHAR = String.fromCodePoint(27);
const PASTE_MARKS = new RegExp(String.raw`${ESC_CHAR}\[20[01]~`, 'g'); // début / fin de collage
// flèches, souris (« [<35;10;20M »), et réponses du terminal à Claude (couleurs, version : « ]11;rgb:… », « P>|… ») : jamais du texte tapé
const ESC_SEQ = new RegExp(String.raw`${ESC_CHAR}(?:[\]P^_X][^\x07${ESC_CHAR}]*(?:\x07|${ESC_CHAR}\\)?|\[[0-9;:?<>=]*[ -/]*[@-~]|O.|.)?`, 'g');
function draftAfter(len, d) {
  const sub = d.replace(PASTE_MARKS, '');
  const cut = Math.max(sub.lastIndexOf('\r'), sub.lastIndexOf('\x03'), sub.lastIndexOf('\x15'));
  if (cut >= 0) { len = 0; d = sub.slice(cut + 1); } else d = sub;
  d = d.replace(ESC_SEQ, '');
  for (const ch of d) {
    if (ch === '\x7f' || ch === '\b') len = Math.max(0, len - 1);
    else if (ch >= ' ' || ch === '\n') len++;
  }
  return len;
}
module.exports = { draftAfter };

// Texte en cours de saisie, lettre par lettre, pour le passer du terminal au chat (lib/chat.js) : mêmes touches que l'invite de Claude Code.
// sure : false dès qu'une touche peut avoir changé le texte sans qu'on sache comment (historique, complétion, image collée) ; remis à l'envoi.
const START = `${ESC_CHAR}[200~`, STOP = `${ESC_CHAR}[201~`;
const emptyDraft = () => ({ text: '', at: 0, sure: true, paste: false });
const LETTERS = new Intl.Segmenter('fr', { granularity: 'grapheme' });
const lastOf = v => [...LETTERS.segment(v.slice(-64))].at(-1)?.segment.length || 0;
const firstOf = v => [...LETTERS.segment(v.slice(0, 64))][0]?.segment.length || 0;
const lineStart = d => d.text.lastIndexOf('\n', d.at - 1) + 1;
function lineEnd(d) { const i = d.text.indexOf('\n', d.at); return i < 0 ? d.text.length : i; }
function cut(d, from, to) { d.text = d.text.slice(0, from) + d.text.slice(to); d.at = from; }
function insert(d, v) { d.text = d.text.slice(0, d.at) + v + d.text.slice(d.at); d.at += v.length; }
function enter(d) {
  if (d.text[d.at - 1] === '\\') { cut(d, d.at - 1, d.at); insert(d, '\n'); } else Object.assign(d, emptyDraft()); // « \ » puis Entrée : à la ligne
}
const back = d => cut(d, d.at - lastOf(d.text.slice(0, d.at)), d.at), ahead = d => { const at = d.at; cut(d, at, at + firstOf(d.text.slice(at))); };
const home = d => { d.at = lineStart(d); }, end = d => { d.at = lineEnd(d); }, doubt = d => { d.sure = false; };
const KEYS = {
  '\r': enter, '\n': d => insert(d, '\n'), '\x03': d => Object.assign(d, emptyDraft()), '\x15': d => cut(d, lineStart(d), d.at), '\x0b': d => { const at = d.at; cut(d, at, lineEnd(d)); },
  '\x7f': back, '\b': back, '\x01': home, '\x05': end, '\t': d => { if (d.text) d.sure = false; }, '\x16': doubt, '\x12': doubt, '\x17': doubt, '\x19': doubt, '\x1f': doubt, '\x10': doubt, '\x0e': doubt,
  [`${ESC_CHAR}\r`]: d => insert(d, '\n'), [`${ESC_CHAR}\n`]: d => insert(d, '\n'), [`${ESC_CHAR}[3~`]: ahead,
  [`${ESC_CHAR}[D`]: d => { d.at -= lastOf(d.text.slice(0, d.at)); }, [`${ESC_CHAR}[C`]: d => { d.at += firstOf(d.text.slice(d.at)); },
  [`${ESC_CHAR}[A`]: doubt, [`${ESC_CHAR}[B`]: doubt, [`${ESC_CHAR}OA`]: doubt, [`${ESC_CHAR}OB`]: doubt,
  [`${ESC_CHAR}[H`]: home, [`${ESC_CHAR}[F`]: end, [`${ESC_CHAR}[1~`]: home, [`${ESC_CHAR}[4~`]: end,
};
KEYS[`${ESC_CHAR}OD`] = KEYS[`${ESC_CHAR}[D`]; KEYS[`${ESC_CHAR}OC`] = KEYS[`${ESC_CHAR}[C`];
// une séquence d'échappement : connue, sans effet sur le texte (souris, réponses du terminal, Échap seul), ou douteuse (mot par mot…)
const SILENT = new RegExp(String.raw`^${ESC_CHAR}(?:$|[\]P^_X]|\[[<?>=]|\[[IOZ]$|\[\d*(?:;\d*)*[RcnMm]$)`);
function escape(d, seq) {
  if (KEYS[seq]) KEYS[seq](d);
  else if (d.text && !SILENT.test(seq)) d.sure = false;
}
// chaque lecture traite le début de « rest » et rend la suite
function readPaste(d, rest) {
  const body = d.paste ? rest : rest.slice(START.length), i = body.indexOf(STOP);
  d.paste = i < 0;
  insert(d, (i < 0 ? body : body.slice(0, i)).replace(/\r\n?/g, '\n'));
  return i < 0 ? '' : body.slice(i + STOP.length);
}
function readEscape(d, rest) {
  ESC_SEQ.lastIndex = 0;
  const seq = rest[1] === '\r' || rest[1] === '\n' ? rest.slice(0, 2) : ESC_SEQ.exec(rest)[0];
  escape(d, seq);
  return rest.slice(seq.length || 1);
}
function readText(d, rest) {
  const text = /^[^\x00-\x1f\x7f]+/.exec(rest)?.[0]; // eslint-disable-line no-control-regex -- touches du terminal
  if (text) insert(d, text); else KEYS[rest[0]]?.(d);
  return rest.slice(text ? text.length : 1);
}
function readerOf(d, rest) {
  if (d.paste || rest.startsWith(START)) return readPaste;
  return rest[0] === ESC_CHAR ? readEscape : readText;
}
function draftEdit(before, data) {
  const d = { ...before };
  let rest = data;
  while (rest) rest = readerOf(d, rest)(d, rest);
  return d;
}
Object.assign(module.exports, { draftEdit, emptyDraft });
