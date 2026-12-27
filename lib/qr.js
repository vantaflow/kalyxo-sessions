'use strict';
// QR code d'une courte adresse (106 octets au plus) : version 5, correction L, un seul bloc. Assez pour le secret d'une application de codes ;
// dessiné ici, donc rien à installer et rien n'est envoyé à un site.
const SIZE = 37, DATA = 108, ECC = 26, MAX = 106;
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x > 255) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);
function correction(data) { // reste de la division par le polynôme générateur (Reed-Solomon)
  let gen = [1];
  for (let i = 0; i < ECC; i++) gen = [...gen, 0].map((c, j) => c ^ mul(gen[j - 1] || 0, EXP[i]));
  const rest = [...data, ...new Array(ECC).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = rest[i]; if (f) gen.forEach((g, j) => { rest[i + j] ^= mul(g, f); }); }
  return rest.slice(data.length);
}
function codewords(bytes) {
  let bits = '0100' + bytes.length.toString(2).padStart(8, '0') + [...bytes].map(b => b.toString(2).padStart(8, '0')).join('') + '0000';
  bits = bits.slice(0, DATA * 8); bits += '0'.repeat((8 - bits.length % 8) % 8);
  const out = bits.match(/.{8}/g).map(b => Number.parseInt(b, 2));
  const used = out.length;
  for (let i = used; i < DATA; i++) out.push((i - used) % 2 ? 0x11 : 0xec);
  return [...out, ...correction(out)];
}
// motifs fixes : m[ligne][colonne] = 0 ou 1 ; undefined : à remplir
function frame() {
  const m = Array.from({ length: SIZE }, () => new Array(SIZE).fill(undefined)), set = (r, c, v) => { if (r >= 0 && c >= 0 && r < SIZE && c < SIZE) m[r][c] = v ? 1 : 0; };
  const square = (r0, c0, reach, dark) => { for (let r = -reach; r <= reach; r++) for (let c = -reach; c <= reach; c++) set(r0 + r, c0 + c, dark(Math.max(Math.abs(r), Math.abs(c)))); };
  for (const [r, c] of [[3, 3], [3, SIZE - 4], [SIZE - 4, 3]]) square(r, c, 4, d => d !== 2 && d !== 4);
  square(30, 30, 2, d => d !== 1);
  for (let i = 8; i < SIZE - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  format(m, 0);
  return m;
}
function format(m, mask) { // correction L et masque, écrits deux fois
  const data = 8 | mask; let rem = data << 10;
  for (let i = 14; i >= 10; i--) if (rem >> i & 1) rem ^= 0x537 << (i - 10);
  const v = (data << 10 | rem) ^ 0x5412, bit = i => v >> i & 1;
  for (let i = 0; i < 15; i++) {
    let row = SIZE - 15 + i; if (i < 6) row = i; else if (i < 8) row = i + 1;
    let col = 14 - i; if (i < 8) col = SIZE - 1 - i; else if (i === 8) col = 7;
    m[row][8] = bit(i); m[8][col] = bit(i);
  }
  m[SIZE - 8][8] = 1;
}
const MASKS = [(r, c) => (r + c) % 2, r => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];
// ordre de remplissage : deux colonnes à la fois, de droite à gauche, en montant puis en descendant ; la colonne 6 est sautée
const RIGHTS = Array.from({ length: SIZE - 1 >> 1 }, (_, i) => SIZE - 1 - 2 * i).map(c => (c <= 6 ? c - 1 : c));
const PATH = RIGHTS.flatMap((right, k) => Array.from({ length: SIZE }, (_, i) => (k % 2 ? i : SIZE - 1 - i)).flatMap(r => [[r, right], [r, right - 1]]));
function fill(m, words, mask) {
  const bits = words.flatMap(w => [7, 6, 5, 4, 3, 2, 1, 0].map(i => w >> i & 1)), flip = MASKS[mask];
  PATH.filter(([r, c]) => m[r][c] === undefined).forEach(([r, c], n) => { m[r][c] = (bits[n] || 0) ^ (flip(r, c) === 0 ? 1 : 0); });
}
function penalty(m) { // règles de lisibilité de la norme : le masque le plus lisible est gardé
  const lines = [...m.map(r => r.join('')), ...m.map((_, c) => m.map(r => r[c]).join(''))]; let p = 0;
  for (const l of lines) {
    for (const run of l.match(/0{5,}|1{5,}/g) || []) p += run.length - 2;
    for (let i = 0; i + 11 <= SIZE; i++) if (['10111010000', '00001011101'].includes(l.slice(i, i + 11))) p += 40;
  }
  for (let r = 1; r < SIZE; r++) for (let c = 1; c < SIZE; c++) if (m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) p += 3;
  return p + 10 * Math.floor(Math.abs(m.flat().filter(Boolean).length * 20 / SIZE ** 2 - 10));
}
function matrix(text, only) {
  const bytes = Buffer.from(String(text), 'utf8'); if (bytes.length > MAX) throw new Error('texte trop long pour ce QR code');
  const words = codewords(bytes), all = (only === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [only]).map(mask => { const m = frame(); fill(m, words, mask); format(m, mask); return m; });
  return all.reduce((best, m) => (penalty(m) < penalty(best) ? m : best), all[0]);
}
// dessin SVG, marge blanche comprise, toujours noir sur blanc (thème sombre : sinon illisible par certains téléphones)
function svg(text) {
  const m = matrix(text), full = SIZE + 8, d = m.flatMap((row, r) => row.map((v, c) => (v ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${full}v${full}H0z"/><path fill="#000" d="${d}"/></svg>`;
}
module.exports = { matrix, svg, MAX };
