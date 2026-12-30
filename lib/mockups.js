'use strict';
// Maquettes et pages du dossier (panneau Aperçu) : une page HTML écrite par Claude dans la session s'affiche sans rien lancer, sur l'ordinateur, sur le
// Kalyxo en ligne et sur le téléphone. Rendue en un seul document (styles, scripts et images de son dossier mis dedans), à une adresse d'une minute.
// Elle vient peut-être d'un dépôt inconnu : enfermée (sandbox, sans origine), elle ne lit ni Kalyxo ni d'autres fichiers, et n'envoie rien (connect-src 'none').
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const TYPES = { css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm' };
const SKIP = new Set(['node_modules', 'bower_components', 'vendor', 'bin', 'obj', 'packages', 'coverage', 'target', '__pycache__']);
const DEPTH = 4, ENTRIES = 4000, PAGES = 12, PAGE_MAX = 5 * 1048576, ALL_MAX = 20 * 1048576, TICKET_MS = 60e3;
const CSP = ["default-src 'none'", "script-src 'unsafe-inline' 'unsafe-eval' https: data: blob:", "style-src 'unsafe-inline' https: data:", 'img-src https: data: blob:', 'font-src https: data:', 'media-src https: data: blob:',
  "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'self'", 'sandbox allow-scripts allow-forms'].join('; ');
// sans origine, localStorage est refusé et arrêterait le script de la page : remplacé par une mémoire qui dure le temps de l'affichage
const STORE = `<script>for (const k of ['localStorage', 'sessionStorage']) { try { window[k].length; } catch { const m = new Map(); Object.defineProperty(window, k, { value: { getItem: x => (m.has(String(x)) ? m.get(String(x)) : null), setItem: (x, v) => { m.set(String(x), String(v)); }, removeItem: x => { m.delete(String(x)); }, clear: () => m.clear(), key: n => [...m.keys()][n] ?? null, get length() { return m.size; } } }); } }</script>`;
const ext = f => path.extname(f).slice(1).toLowerCase();
const isPage = f => /^html?$/.test(ext(f));
const hidden = rel => rel.split(/[\\/]/).some(p => p.startsWith('.'));

// pages du dossier, les plus récentes d'abord : [{ file (relatif, avec des « / »), at }]
async function pagesIn(root) {
  const found = []; let left = ENTRIES, level = [''];
  for (let d = 0; d <= DEPTH && level.length; d++) {
    const below = [];
    for (const dir of level) {
      const list = left > 0 ? await fs.promises.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []) : [];
      left -= list.length;
      for (const e of list.filter(x => !x.name.startsWith('.'))) {
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory() && !SKIP.has(e.name)) below.push(rel);
        if (e.isFile() && isPage(e.name)) found.push(rel);
      }
    }
    level = below;
  }
  const dated = await Promise.all(found.map(async file => ({ file, at: Math.round((await fs.promises.stat(path.join(root, file)).catch(() => null))?.mtimeMs || 0) })));
  return dated.sort((a, b) => b.at - a.at).slice(0, PAGES);
}
// chemin réel d'un fichier du dossier (jamais caché, ni sorti par « .. » ou un lien), ou ''
function inside(root, rel) {
  if (!rel || rel.includes('\0') || hidden(path.normalize(rel).replace(/^(\.\.[\\/])+/, ''))) return '';
  try {
    const base = fs.realpathSync.native(root), real = fs.realpathSync.native(path.resolve(base, rel));
    return real.startsWith(base + path.sep) && !hidden(path.relative(base, real)) ? real : '';
  } catch { return ''; }
}

// la page et ce qu'elle appelle dans le dossier de la session, en un seul document
function whole(cwd, page) {
  let left = ALL_MAX;
  const local = v => !/^(?:[a-z][a-z\d+.-]*:|\/\/|#|$)/i.test(v);
  const load = (dir, v) => {
    let rel; try { rel = decodeURIComponent(v.trim().replace(/[?#].*$/s, '')); } catch { return null; }
    const from = rel.startsWith('/') ? path.dirname(page) : dir, file = inside(cwd, path.relative(cwd, path.join(from, rel)));
    if (!file || !TYPES[ext(file)]) return null;
    try { const size = fs.statSync(file).size; if (size > left) return null; left -= size; return { file, data: fs.readFileSync(file) }; } catch { return null; }
  };
  const uri = (dir, v) => { const f = local(v) && load(dir, v); return f ? `data:${TYPES[ext(f.file)]};base64,${f.data.toString('base64')}` : v; };
  const css = (dir, text) => text.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (all, q, v) => (local(v) ? `url("${uri(dir, v)}")` : all));
  const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? m[1] ?? m[2] ?? m[3] : ''; };
  const here = path.dirname(page);
  const html = fs.readFileSync(page, 'utf8')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, s => css(here, s))
    .replace(/<link\b[^>]*>/gi, tag => {
      const v = attr(tag, 'href'), f = /stylesheet/i.test(attr(tag, 'rel')) && local(v) && load(here, v);
      return f ? `<style>${css(path.dirname(f.file), f.data.toString('utf8')).replace(/<\/style/gi, String.raw`<\/style`)}</style>` : tag;
    })
    .replace(/(<script\b[^>]*>)\s*<\/script>/gi, (all, tag) => {
      const v = attr(tag, 'src'), f = v && local(v) && load(here, v); if (!f) return all;
      return `<script${/module/i.test(attr(tag, 'type')) ? ' type="module"' : ''}>${f.data.toString('utf8').replace(/<\/script/gi, String.raw`<\/script`)}</script>`;
    })
    .replace(/<(?:img|source|video|audio|image)\b[^>]*>/gi, tag => tag.replace(/(\s(?:src|poster|href)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (all, k, a, b) => `${k}"${uri(here, a ?? b)}"`));
  return /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, h => h + STORE) : STORE + html;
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
