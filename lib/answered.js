'use strict';
// Demande d'accord déjà traitée ? Quand l'action autorisée se termine, Claude Code n'appelle aucun hook : la session restait « attend une réponse »
// jusqu'à l'action suivante, et le chat montrait une seconde carte, vide. La conversation, elle, le dit : le résultat est arrivé, et plus rien n'attend.
const fs = require('node:fs');
const TAIL = 1048576, LAG = 2500, EARLY = 8000; // la demande est annoncée jusqu'à 6 s après son affichage ; l'action s'écrit parfois un peu après

// text : fin de la conversation ; since : début de l'attente
function settled(text, since) {
  const waiting = new Set(); let done = false;
  for (const l of text.split('\n')) {
    if (!l.includes('"tool_')) continue;
    let o; try { o = JSON.parse(l); } catch { continue; } // première ligne coupée, ou dernière en cours d'écriture
    if (o.isSidechain || !Array.isArray(o.message?.content)) continue;
    for (const x of o.message.content) {
      if (x?.type === 'tool_use') waiting.add(x.id);
      if (x?.type === 'tool_result') { waiting.delete(x.tool_use_id); done ||= Date.parse(o.timestamp) >= since - EARLY; }
    }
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
    const mark = `${s.statusSince} ${fs.statSync(file).size}`;
    if (seen.get(s) === mark) return false;
    const ok = settled(tailOf(file), s.statusSince);
    seen.set(s, mark);
    return ok;
  } catch { return false; }
}
module.exports = { settled, answered };
