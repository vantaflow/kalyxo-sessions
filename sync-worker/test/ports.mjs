// Port libre pour un serveur de test : essayé avant d'être rendu. Hors de la plage que le système donne aux connexions sortantes (32768 et
// plus sous Linux), et loin de 9229, pris par wrangler dev pour son inspecteur. Avant : tiré au hasard sans regarder, parfois déjà pris
// (« Address already in use », tests de main rouges le 29/12).
import net from 'node:net';

const LOW = 10000, HIGH = 32000;
const isFree = port => new Promise(ok => {
  const s = net.createServer();
  s.once('error', () => ok(false));
  s.listen(port, '127.0.0.1', () => { s.close(() => ok(true)); });
});
export async function freePort(tries = 50) {
  const port = LOW + Math.floor(Math.random() * (HIGH - LOW));
  if (await isFree(port)) return port;
  if (tries <= 1) throw new Error('aucun port libre');
  return freePort(tries - 1);
}
