'use strict';
// Maquettes et pages du dossier (panneau Aperçu) : une page HTML écrite par Claude dans la session s'affiche sans rien lancer, sur l'ordinateur, sur le
// Kalyxo en ligne et sur le téléphone. Rendue en un seul document (styles, scripts et images de son dossier mis dedans), à une adresse d'une minute.
// Elle vient peut-être d'un dépôt inconnu : enfermée (sandbox, sans origine), elle ne lit ni Kalyxo ni d'autres fichiers, et ne joint aucun serveur
// (connect-src 'none', pas d'image du web : son adresse emporterait des données), sauf les bibliothèques et polices publiques de CDN.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const TYPES = { css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm' };
const SKIP = new Set(['node_modules', 'bower_components', 'vendor', 'bin', 'obj', 'packages', 'coverage', 'target', '__pycache__']);
const DEPTH = 4, ENTRIES = 4000, PAGES = 12, PAGE_MAX = 5 * 1048576, ALL_MAX = 20 * 1048576, TICKET_MS = 60e3;
const CDN = 'https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://cdn.tailwindcss.com';
const CSP = ["default-src 'none'", `script-src 'unsafe-inline' 'unsafe-eval' ${CDN} data: blob:`, `style-src 'unsafe-inline' ${CDN} https://fonts.googleapis.com data:`, 'img-src data: blob:', `font-src ${CDN} https://fonts.gstatic.com data:`, 'media-src data: blob:',
  "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'self'", 'sandbox allow-scripts allow-forms'].join('; ');
// sans origine, localStorage est refusé et arrêterait le script de la page : remplacé par une mémoire qui dure le temps de l'affichage
const STORE = `<script>for (const k of ['localStorage', 'sessionStorage']) { try { window[k].length; } catch { const m = new Map(); Object.defineProperty(window, k, { value: { getItem: x => (m.has(String(x)) ? m.get(String(x)) : null), setItem: (x, v) => { m.set(String(x), String(v)); }, removeItem: x => { m.delete(String(x)); }, clear: () => m.clear(), key: n => [...m.keys()][n] ?? null, get length() { return m.size; } } }); } }</script>`;
const ext = f => path.extname(f).slice(1).toLowerCase();
const isPage = f => /^html?$/.test(ext(f));
const hidden = rel => rel.split(/[\\/]/).some(p => p.startsWith('.'));

// pages du dossier, les plus récentes d'abord : [{ file (relatif, avec des « / »), at }]
async function walk(root, level, depth, left) {
  const lists = await Promise.all(level.map(async dir => ({ dir, list: await fs.promises.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []) })));
  const all = lists.flatMap(({ dir, list }) => list.filter(e => !e.name.startsWith('.')).map(e => ({ e, rel: dir ? `${dir}/${e.name}` : e.name }))).slice(0, left);
  const pages = all.filter(({ e }) => e.isFile() && isPage(e.name)).map(x => x.rel), below = all.filter(({ e }) => e.isDirectory() && !SKIP.has(e.name)).map(x => x.rel);
  const rest = left - all.length;
  return below.length && depth < DEPTH && rest > 0 ? [...pages, ...await walk(root, below.slice(0, 500), depth + 1, rest)] : pages;
}
async function pagesIn(root) {
  const found = await walk(root, [''], 0, ENTRIES);
  const dated = await Promise.all(found.map(async file => ({ file, at: Math.round((await fs.promises.stat(path.join(root, file)).catch(() => null))?.mtimeMs || 0) })));
  dated.sort((a, b) => b.at - a.at);
  return dated.slice(0, PAGES);
}
// chemin réel d'un fichier du dossier (jamais caché, ni sorti par « .. » ou un lien), ou ''
function inside(root, rel) {
  if (!rel || rel.includes('\0') || hidden(path.normalize(rel).replace(/^(\.\.[\\/])+/, ''))) return '';
  try {
    const base = fs.realpathSync.native(root), real = fs.realpathSync.native(path.resolve(base, rel));
    return real.startsWith(base + path.sep) && !hidden(path.relative(base, real)) ? real : '';
  } catch { return ''; }
}

// Lecture de la page en un seul passage, sans expression régulière à retour en arrière : une page faite exprès figerait Kalyxo.
// valeur d'un attribut dans une balise → [début, fin] ou null
function attrAt(tag, name) {
  const low = tag.toLowerCase();
  for (let i = low.indexOf(name); i >= 0; i = low.indexOf(name, i + 1)) {
    let k = i + name.length;
    while (tag[k] === ' ') k++;
    if (tag[k] !== '=' || !/\s/.test(tag[i - 1])) continue;
    k++;
    while (tag[k] === ' ') k++;
    if (tag[k] !== '"' && tag[k] !== "'") return [k, k + tag.slice(k).split(/[\s>]/, 1)[0].length];
    const end = tag.indexOf(tag[k], k + 1);
    return end < 0 ? null : [k + 1, end];
  }
  return null;
}
const attr = (tag, name) => { const at = attrAt(tag, name); return at ? tag.slice(...at) : ''; };
// chaque <nom …>contenu</nom> remplacé par make(balise, contenu, fin)
function eachBlock(html, name, make) {
  const low = html.replace(/[A-Z]+/g, m => m.toLowerCase()); // même longueur que html
  let out = '', at = 0;
  for (;;) {
    const a = low.indexOf('<' + name, at), b = a < 0 ? -1 : low.indexOf('>', a), c = b < 0 ? -1 : low.indexOf('</' + name, b), d = c < 0 ? -1 : low.indexOf('>', c);
    if (d < 0) return out + html.slice(at);
    out += html.slice(at, a) + make(html.slice(a, b + 1), html.slice(b + 1, c), html.slice(c, d + 1));
    at = d + 1;
  }
}
const local = v => !!v && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(v);
const closed = (text, name) => text.replace(new RegExp('</(?=' + name + ')', 'gi'), String.raw`<\/`);

// la page et ce qu'elle appelle dans le dossier de la session, en un seul document
function whole(cwd, page) {
  const here = path.dirname(page);
  let left = ALL_MAX;
  const load = (dir, v) => {
    try {
      const rel = decodeURIComponent(v.trim().split(/[?#]/, 1)[0]), file = inside(cwd, path.relative(cwd, path.join(rel.startsWith('/') ? here : dir, rel)));
      const size = file && TYPES[ext(file)] ? fs.statSync(file).size : Infinity;
      if (size > left) return null;
      left -= size;
      return { file, data: fs.readFileSync(file) };
    } catch { return null; }
  };
  const uri = (dir, v) => { const f = local(v) && load(dir, v); return f ? `data:${TYPES[ext(f.file)]};base64,${f.data.toString('base64')}` : v; };
  const css = (dir, text) => text.replace(/url\(([^()]{1,2000})\)/gi, (all, inner) => {
    const v = inner.trim().replace(/^["']|["']$/g, '');
    return local(v) ? `url("${uri(dir, v)}")` : all;
  });
  const link = tag => {
    const v = attr(tag, 'href'), f = /stylesheet/i.test(attr(tag, 'rel')) && local(v) ? load(here, v) : null;
    if (!f) return tag;
    const text = closed(css(path.dirname(f.file), f.data.toString('utf8')), 'style');
    return `<style>${text}</style>`;
  };
  const script = (tag, body, end) => {
    const v = attr(tag, 'src'), f = local(v) ? load(here, v) : null;
    if (!f) return tag + body + end;
    const kind = /module/i.test(attr(tag, 'type')) ? ' type="module"' : '', text = closed(f.data.toString('utf8'), 'script');
    return `<script${kind}>${text}</script>`;
  };
  const media = tag => ['src', 'poster', 'href'].reduce((x, name) => {
    const at = attrAt(x, name);
    return at ? x.slice(0, at[0]) + uri(here, x.slice(...at)) + x.slice(at[1]) : x;
  }, tag);
  let html = eachBlock(fs.readFileSync(page, 'utf8'), 'style', (tag, body, end) => tag + css(here, body) + end);
  html = eachBlock(html.replace(/<link\s[^<>]{1,4000}>/gi, link), 'script', script);
  html = html.replace(/<(?:img|source|video|audio|image)\s[^<>]{1,4000}>/gi, media);
  const head = /<head(?:\s[^<>]{0,1000})?>/i.exec(html), cut = head ? head.index + head[0].length : 0;
  return html.slice(0, cut) + STORE + html.slice(cut);
}

const tickets = new Map(); // secret → { cwd, page, until }
// adresse de la page pour une minute, ou '' si elle n'est pas dans le dossier
function open(cwd, rel) {
  const page = isPage(String(rel || '')) ? inside(cwd, String(rel)) : ''; if (!page || !isPage(page)) return '';
  for (const [k, v] of tickets) if (v.until < Date.now()) tickets.delete(k);
  const key = crypto.randomBytes(24).toString('hex'); tickets.set(key, { cwd: fs.realpathSync.native(cwd), page, until: Date.now() + TICKET_MS });
  return `/maquette/${key}`;
}
// GET /maquette/<secret> (server.js, avant le contrôle du jeton : un cadre ne peut pas l'envoyer) → true si la demande était pour ici
function handle(req, res, p) {
  const key = req.method === 'GET' && /^\/maquette\/([0-9a-f]{48})$/.exec(p)?.[1]; if (!key) return false;
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP };
  const t = tickets.get(key);
  try {
    if (!t || t.until < Date.now() || fs.statSync(t.page).size > PAGE_MAX) { res.writeHead(404, headers); res.end(); return true; }
    const body = whole(t.cwd, t.page); res.writeHead(200, headers); res.end(body);
  } catch { res.writeHead(404, headers); res.end(); }
  return true;
}
module.exports = { pagesIn, inside, whole, open, handle };
