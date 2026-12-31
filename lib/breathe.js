'use strict';
// Long travail sur le fil du serveur : rend la main au moins toutes les 12 ms, sinon terminaux, saisie et téléphone attendent.
// const breathe = breather(); … await breathe(); entre deux morceaux.
const fs = require('node:fs');
const { StringDecoder } = require('node:string_decoder');
const pause = () => new Promise(r => { setImmediate(r); });
function breather(ms = 12) {
  let t = performance.now();
  return async () => { if (performance.now() - t >= ms) { await pause(); t = performance.now(); } };
}
// toutes les lignes d'un fichier, une à une, dans l'ordre
async function eachLine(file, fn) {
  const breathe = breather(), dec = new StringDecoder('utf8'), buf = Buffer.alloc(512 * 1024), fd = fs.openSync(file, 'r');
  try {
    let rest = '';
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) {
      const text = dec.write(buf.subarray(0, n));
      if (!text.includes('\n')) { rest += text; continue; } // au milieu d'une très longue ligne (image)
      const lines = (rest + text).split('\n'); rest = lines.pop();
      for (const l of lines) fn(l);
      await breathe(); // eslint-disable-line no-await-in-loop -- dans l'ordre
    }
    if (rest) fn(rest);
  } finally { fs.closeSync(fd); }
}
module.exports = { breather, pause, eachLine };
