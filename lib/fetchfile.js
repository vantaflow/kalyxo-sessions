'use strict';
// Télécharger un gros fichier vérifié par son empreinte (moteur Sonar, modèle de la recherche par le sens).
// Disque plein, réseau coupé, serveur qui ne dit plus rien ou arrêt demandé : erreur tout de suite, et rien ne reste sur le disque.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const MARGIN = 200 * 1024 * 1024; // laissés libres après le téléchargement

function freeSpace(dir) {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return Infinity; } // inconnu : on essaie
}
async function fetchFile(url, file, sha256, { signal, onProgress, quiet = 60e3, free = freeSpace } = {}) {
  const part = `${file}.part`, ctl = new AbortController(), hash = crypto.createHash('sha256');
  const stop = () => ctl.abort(new Error('téléchargement arrêté'));
  let timer = null, got = 0;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new Error('téléchargement interrompu : plus rien ne vient du serveur')), quiet); };
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop);
  try {
    alive();
    const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'claude-sessions-manager' }, signal: ctl.signal });
    if (!r.ok || !r.body) throw new Error(`téléchargement impossible (${r.status})`);
    const total = Number(r.headers.get('content-length')) || 0;
    if (total && free(path.dirname(file)) < total + MARGIN) throw new Error('pas assez de place sur le disque');
    await pipeline(r.body, async function* check(source) {
      for await (const chunk of source) {
        alive(); hash.update(chunk); got += chunk.length;
        if (total) onProgress?.(got / total);
        yield chunk;
      }
    }, fs.createWriteStream(part), { signal: ctl.signal });
    if (hash.digest('hex') !== sha256) throw new Error('fichier téléchargé altéré (empreinte différente)');
    fs.renameSync(part, file);
  } catch (e) {
    fs.rmSync(part, { force: true });
    if (ctl.signal.aborted) throw ctl.signal.reason;
    throw e.code === 'ENOSPC' ? new Error('pas assez de place sur le disque') : e;
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', stop);
    ctl.abort(); // réponse refusée sans être lue : connexion rendue
  }
}
module.exports = { fetchFile };
