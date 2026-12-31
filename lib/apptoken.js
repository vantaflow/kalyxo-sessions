'use strict';
// Clé de l'application (DATA/token, lisible par ce compte seul) : qui l'a commande toutes les sessions. Une neuve à chaque démarrage du serveur :
// tant qu'il est arrêté, un autre compte de l'ordinateur peut tenir le port à sa place. Écrite à part, puis mise en place une fois le port
// obtenu : un second serveur, qui ne l'obtient pas, ne change rien. Kalyxo en ligne (keep) : compte réservé, port jamais laissé à un autre ; la
// clé reste, les pages ouvertes aussi.
// « k » au début : écrite par un serveur qui sait prouver qu'il l'a (lib/pagekey.js) ; une réponse sans preuve n'est alors jamais la nôtre.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const VALID = /^k?[0-9a-f]{48}$/;
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

module.exports = function appToken(dir, { keep = false } = {}) {
  const file = path.join(dir, 'token'), mine = `${file}.${process.pid}`;
  let kept = ''; try { kept = fs.readFileSync(file, 'utf8').trim(); } catch { /* premier démarrage */ }
  if (!VALID.test(kept)) kept = ''; // vide (disque plein) ou abîmée : jamais prise
  const fresh = (keep ? '' : 'k') + crypto.randomBytes(24).toString('hex'); // en ligne, sans « k » : les applications déjà installées la lisent ainsi (lib/serverlink.js)
  let token = fresh, written = false;
  if (keep && kept) token = kept;
  else try { fs.writeFileSync(mine, fresh, { mode: 0o600 }); written = true; } catch (e) { console.error('clé de l’application :', e.message); if (kept) token = kept; } // disque plein : celle d'avant
  const drop = () => { try { fs.rmSync(mine, { force: true }); } catch { /* au prochain démarrage */ } };
  // fichier tenu un instant (antivirus, sauvegarde sous Windows) : quelques essais, puis écrite directement
  const place = () => {
    for (let i = 0; i < 6; i++) { try { fs.renameSync(mine, file); return; } catch { pause(50); } }
    fs.writeFileSync(file, token, { mode: 0o600 }); drop();
  };
  return {
    token, file,
    drop, // port déjà pris : rien ne reste
    // port obtenu. Ne lève jamais d'erreur : la suite du démarrage (sessions restaurées) n'en dépend pas
    settle() {
      try {
        if (written) place();
        fs.chmodSync(file, 0o600);
        for (const f of fs.readdirSync(dir)) if (/^token\.\d+$/.test(f)) fs.rmSync(path.join(dir, f), { force: true }); // démarrages interrompus
      } catch (e) { console.error('clé de l’application :', e.message); }
    },
  };
};
