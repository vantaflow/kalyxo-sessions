'use strict';
// Demande d'accord déjà traitée ? Quand l'action autorisée se termine, Claude Code n'appelle aucun hook : la session restait « attend une réponse »
// jusqu'à l'action suivante, et le chat montrait une seconde carte, vide. La conversation, elle, le dit : le résultat est arrivé, et plus rien n'attend.
const fs = require('node:fs');
// la demande est annoncée jusqu'à 6 s après son affichage : un résultat arrivé juste avant peut être le sien (accord donné très vite)… ou celui de
// l'action d'avant, si la nouvelle n'est pas encore écrite. Dans ce doute, DOUBT avant de conclure : une vraie demande ne doit jamais disparaître
const TAIL = 1048576, LAG = 2500, EARLY = 8000, DOUBT = 15000;

// actions et résultats écrits dans la conversation, dans l'ordre : { x, at }
function steps(text) {
  return text.split('\n').filter(l => l.includes('"tool_')).flatMap(l => {
    let o; try { o = JSON.parse(l); } catch { return []; } // première ligne coupée, ou dernière en cours d'écriture
    return o.isSidechain || !Array.isArray(o.message?.content) ? [] : o.message.content.map(x => ({ x, at: Date.parse(o.timestamp) }));
  });
}
// text : fin de la conversation ; since : début de l'attente ; early : un résultat arrivé juste avant compte aussi
function settled(text, since, early = EARLY) {
  const waiting = new Set(); let done = false;
  for (const { x, at } of steps(text)) {
    if (x?.type === 'tool_use') waiting.add(x.id);
    if (x?.type === 'tool_result') { waiting.delete(x.tool_use_id); done ||= at >= since - early; }
  }
  return done && !waiting.size;
}
function tailOf(file) {
  const size = fs.statSync(file).size, len = Math.min(size, TAIL), buf = Buffer.alloc(len), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
  return buf.toString('utf8');
}
// session qui attend un accord : relue seulement quand sa conversation a changé
const seen = new WeakMap();
function answered(s, file, now = Date.now()) {
  if (!file || now - s.statusSince < LAG) return false;
  try {
    const fresh = now - s.statusSince < DOUBT, mark = `${s.statusSince} ${fs.statSync(file).size} ${fresh}`;
    if (seen.get(s) === mark) return false;
    const ok = settled(tailOf(file), s.statusSince, fresh ? 0 : EARLY);
    seen.set(s, mark);
    return ok;
  } catch { return false; }
}
module.exports = { settled, answered };
