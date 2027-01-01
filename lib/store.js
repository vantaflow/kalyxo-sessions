'use strict';
// Fichiers de données de Kalyxo (JSON). Une lecture ou une écriture ratée n'est jamais prise pour « rien » :
// - absent : valeur par défaut ;
// - abîmé (coupure pendant l'écriture) : mis de côté (.bad-<date>), puis valeur par défaut ;
// - refusé (tenu par un antivirus ou une sauvegarde, surtout sous Windows) : quelques essais, puis valeur par défaut, et plus rien n'y est écrit
//   tant qu'il n'a pas été relu : les valeurs par défaut prendraient la place des vraies ;
// - écriture : fichier temporaire puis renommage. Disque plein : l'ancien fichier reste entier.
const fs = require('node:fs');

const TRIES = 4, WAIT_MS = 250, held = new Set();
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function aside(file) {
  try { fs.renameSync(file, `${file}.bad-${new Date().toISOString().replace(/[:.]/g, '-')}`); } catch { /* déjà parti */ }
}
// fichiers lus une seule fois (coffre, contacts…) : back(valeur) est appelé dès que le fichier refusé redevient lisible
const waiting = new Map(); // fichier → back
let timer = null;
function watch() {
  timer ||= setInterval(() => {
    for (const [file, back] of waiting) {
      const none = {}, v = load(file, none);
      if (held.has(file)) continue;
      waiting.delete(file);
      if (v !== none) try { back(v); } catch (e) { console.error('[Kalyxo] relecture de', file, ':', e.message); }
    }
    if (!waiting.size) { clearInterval(timer); timer = null; }
  }, Number(process.env.CSM_STORE_RETRY_MS) || 5000);
  timer.unref?.();
}
// lost(raison) : valeur par défaut rendue alors qu'un fichier existe ('bad' : abîmé, 'held' : refusé)
function load(file, def, lost = () => { }, back = null) {
  for (let left = held.has(file) ? 1 : TRIES; left > 0; left--) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') { held.delete(file); return def; }
      if (left > 1) pause(WAIT_MS);
      continue;
    }
    held.delete(file);
    try { return JSON.parse(raw); } catch { lost('bad'); aside(file); return def; }
  }
  held.add(file); lost('held');
  if (back) { waiting.set(file, back); watch(); }
  return def;
}
function write(file, body, { flush = false } = {}) {
  if (held.has(file)) throw Object.assign(new Error('fichier de Kalyxo tenu par un autre programme : rien n’est enregistré, réessaie dans un instant'), { code: 409 });
  const tmp = file + '.tmp';
  try { fs.writeFileSync(tmp, body, { mode: 0o600, flush }); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; } // disque plein : l'ancien reste
  try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, body, { mode: 0o600 }); fs.rmSync(tmp, { force: true }); } // renommage refusé (antivirus)
}
module.exports = { load, write, isHeld: file => held.has(file) };
