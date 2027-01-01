'use strict';
// Aperçu de l'application en développement (panneau latéral, 3.113) : les adresses locales que la session affiche
// (« Local: http://localhost:5173/ » de Vite, Next, dotnet run…) sont retenues par session ; l'interface les ouvre
// dans un cadre isolé (sandbox, autre origine que CSM : aucun accès à CSM). Le port de CSM lui-même est ignoré.
// État « joignable » : simple connexion TCP au port, à la demande.
const net = require('node:net'), fs = require('node:fs'), path = require('node:path');
const { pagesIn, open } = require('./mockups');

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g; // NOSONAR codes de contrôle du terminal retirés avant la recherche : voulus
const MAX = 8, MOCKUPS = 'maquettes';

function alive(port, ms = 600) {
  return new Promise(resolve => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve(true); });
    sock.setTimeout(ms, () => { sock.destroy(); resolve(false); });
    sock.on('error', () => resolve(false));
  });
}
// adresses trouvées dans un morceau de sortie → [{ port, url }] : « http(s)://hôte local:port/chemin »
const HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'];
const STOP = new Set([' ', '\t', '\n', '\r', '"', "'", '<', '>', '`', ')', ']']);
// adresse commençant à t[i] (après « :// ») → { port, url } ou null
function readUrl(t, i, ownPort) {
  const scheme = t.slice(Math.max(0, i - 5), i);
  if (!scheme.endsWith('http') && !scheme.endsWith('https')) return null;
  let j = i + 3;
  const host = HOSTS.find(h => t.startsWith(h + ':', j));
  if (!host) return null;
  j += host.length + 1;
  let digits = '';
  while (j < t.length && digits.length < 6 && t[j] >= '0' && t[j] <= '9') digits += t[j++];
  const port = Number(digits);
  if (digits.length < 2 || digits.length > 5 || port > 65535 || port === Number(ownPort)) return null;
  let rest = '';
  if (t[j] === '/') while (j < t.length && !STOP.has(t[j])) rest += t[j++];
  while (/[.,;:]$/.test(rest)) rest = rest.slice(0, -1);
  return { port, url: `${scheme.endsWith('https') ? 'https' : 'http'}://localhost:${port}${rest || '/'}` }; // https gardé (IIS Express 443xx…)
}
function urlsIn(text, ownPort) {
  const out = [], t = String(text).replace(ANSI, '');
  for (let i = t.indexOf('://'); i >= 0; i = t.indexOf('://', i + 3)) {
    const u = readUrl(t, i, ownPort);
    if (u) out.push(u);
  }
  return out;
}

module.exports = function preview(ctx) {
  const { route, json, sessions, PORT } = ctx, watched = new Map(); // session dont les maquettes sont affichées → date de la plus récente
  const seen = new Map(); // session → Map(port → { url, at })
  const tails = new Map(); // session → fin du morceau précédent (adresse coupée entre deux morceaux)
  ctx.on?.('data', (s, d) => {
    const prev = tails.get(s.id) || '', text = prev + d;
    tails.set(s.id, text.slice(-200));
    const found = urlsIn(text, PORT);
    if (!found.length) return;
    const m = seen.get(s.id) || seen.set(s.id, new Map()).get(s.id);
    let added = false;
    for (const f of found) {
      if (!m.has(f.port)) added = true;
      m.set(f.port, { url: f.url, at: Date.now() });
    }
    while (m.size > MAX) m.delete(m.keys().next().value);
    if (added) ctx.broadcast?.({ t: 'preview', id: s.id });
  });
  ctx.on?.('removed', s => { seen.delete(s.id); tails.delete(s.id); watched.delete(s.id); });
  // maquettes et pages du dossier (lib/mockups.js) ; jamais celles d'une session partagée : ses fichiers viennent d'une autre personne
  const shared = s => s.hookOnly || !!ctx.collabOf?.(s);
  // maquette créée pendant que Claude travaille : annoncée une fois, l'aperçu s'ouvre seul (public/panel.js). Celles d'avant le lancement ne comptent pas
  const drawn = new Map(); // session → noms déjà vus
  const mockups = s => { try { return fs.readdirSync(path.join(s.cwd, MOCKUPS), { withFileTypes: true }).filter(e => e.isFile() && /\.html?$/i.test(e.name) && !e.name.startsWith('.')).map(e => e.name); } catch { return []; } };
  const age = (s, n) => { try { return fs.statSync(path.join(s.cwd, MOCKUPS, n)).birthtimeMs; } catch { return 0; } };
  function findMockups(s) {
    if (!s.cwd || shared(s)) return;
    const all = mockups(s), known = drawn.get(s.id) || new Set(all.filter(n => age(s, n) < (s.spawnAt || 0)));
    const born = all.filter(n => !known.has(n)).sort((a, b) => age(s, b) - age(s, a));
    drawn.set(s.id, new Set(all));
    if (born.length) ctx.broadcast?.({ t: 'mockup', id: s.id, file: `${MOCKUPS}/${born[0]}` });
  }
  for (const ev of ['start', 'working', 'idle']) ctx.on?.(ev, findMockups);
  // raccourci de la barre : maquettes de la session, la dernière retouchée d'abord
  route('GET', /^\/api\/sessions\/(\w+)\/mockups$/, async ({ res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const at = n => { try { return Math.round(fs.statSync(path.join(s.cwd, MOCKUPS, n)).mtimeMs); } catch { return 0; } };
    json(res, 200, (shared(s) ? [] : mockups(s)).map(n => ({ file: `${MOCKUPS}/${n}`, at: at(n) })).sort((a, b) => b.at - a.at));
  });
  ctx.on?.('removed', s => drawn.delete(s.id));
  ctx.on?.('idle', s => {
    if (!watched.has(s.id) || shared(s)) return;
    pagesIn(s.cwd).then(l => { if ((l[0]?.at || 0) !== watched.get(s.id)) ctx.broadcast?.({ t: 'preview', id: s.id }); }).catch(() => { });
  });
  route('GET', /^\/api\/sessions\/(\w+)\/preview\/pages$/, async ({ res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const list = shared(s) ? [] : await pagesIn(s.cwd); watched.set(s.id, list[0]?.at || 0);
    json(res, 200, list);
  });
  route('POST', /^\/api\/sessions\/(\w+)\/preview\/page$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    if (shared(s)) return json(res, 403, { error: 'indisponible dans une session partagée avec un contact' });
    const url = open(s.cwd, (await ctx.readBody(req))?.file);
    return url ? json(res, 200, { url }) : json(res, 404, { error: 'page introuvable dans le dossier de la session' });
  });

  route('GET', /^\/api\/sessions\/(\w+)\/preview$/, async ({ res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const list = [...(seen.get(s.id) || new Map()).entries()].map(([port, v]) => ({ port, url: v.url, at: v.at }));
    await Promise.all(list.map(async x => { x.alive = await alive(x.port); }));
    list.sort((a, b) => Number(b.alive) - Number(a.alive) || b.at - a.at); // joignables d'abord, puis les plus récentes
    json(res, 200, list);
  });
};
module.exports.urlsIn = urlsIn;
