'use strict';
// Le port est-il tenu par ce processus-là, qui est à nous ? Demandé au système quand la preuve habituelle manque (lib/pagekey.js) : serveur d'avant
// la mise à jour encore lancé, antivirus qui se place sur les connexions, serveur figé. Son numéro (server.pid) ne suffit pas : après un redémarrage
// de l'ordinateur, il peut désigner autre chose.
const { execFile } = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const run = (exe, args) => new Promise(r => { execFile(exe, args, { timeout: 6000, windowsHide: true, maxBuffer: 8 << 20 }, (e, out) => r(String(out || ''))); });
// lignes de netstat -ano : « TCP 127.0.0.1:7890 0.0.0.0:0 LISTENING 1234 » (LISTENING traduit selon la langue : on lit l'adresse d'en face, à 0)
const fromNetstat = (out, port) => out.split(/\r?\n/).map(l => l.trim().split(/\s+/)).filter(c => c[0] === 'TCP' && c[1] === `127.0.0.1:${port}` && !!c[2]?.endsWith(':0')).map(c => Number(c.at(-1)));
// /proc/net/tcp (Linux) : adresse locale en hexadécimal, 0A = en écoute, 8e colonne = compte
const fromProc = (out, port) => out.split('\n').map(l => l.trim().split(/\s+/)).filter(c => c[1] === `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}` && c[3] === '0A').map(c => Number(c[7]));

module.exports = async function ownsPort(pid, port) {
  if (!Number.isInteger(pid) || pid <= 0) return false; // fichier absent ou illisible
  try { process.kill(pid, 0); } catch { return false; } // arrêté, ou à un autre compte
  if (process.platform === 'win32') return fromNetstat(await run(path.join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32', 'netstat.exe'), ['-ano', '-p', 'tcp']), port).includes(pid);
  if (process.platform === 'darwin') return (await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])).split('\n').map(Number).includes(pid);
  try { return fromProc(fs.readFileSync('/proc/net/tcp', 'utf8'), port).includes(process.getuid()); } catch { return false; }
};
Object.assign(module.exports, { fromNetstat, fromProc });
