'use strict';
// « Continuer sur le serveur » / « Reprendre ici » : une session choisie continue sur le Kalyxo hébergé de l'utilisateur
// (session-server/, lib/serverwork.js), ordinateur éteint. Partent : les dépôts choisis (dernier commit et travail non
// commité, sans l'historique) et la discussion, au choix : copie nettoyée (demandes et réponses, sans les passages interdits du
// Savoir ni les secrets) ou conversation complète, reprise telle quelle là-bas. Dépôt d'entreprise, mot interdit ou fichier
// secret : signalé, et envoyé seulement si l'utilisateur le confirme (accept). Une session verrouillée ne part jamais. La session d'ici est mise en pause, intacte ; au retour, elle reçoit le code (une branche) et la suite.
// Entrée : la même que l'utilisateur (porte, clé d'accès tirée du code de synchro) ; aucun autre secret.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const readline = require('node:readline');
const { pipeline } = require('node:stream/promises');
const { git } = require('./git');
const { tar } = require('./tar');
const { companyRepo, COMPANY } = require('./hub/online');
const F = require('./serverfiles');
const { maskAll } = require('./hub/mask');
const { readArchive } = require('./transfer');
const T = require('./servertext');
const { tailHash } = F;
const { keepOnPc, justAsked, wrote } = require('./serverpc');
const { followAll } = require('./serverfollow');
const cards = require('./servercards');
const { sendParts } = require('./serverparts');
const { renderEntry } = require('./history-render');
const { talkText } = require('./serverwork');
const { NAME: BORN } = require('./serverborn');

const CID = /^[0-9a-f-]{36}$/;
const ANSWER = 32 * 1048576, TALK = 360 * 1048576, TALK_ALL = 2 * 1024 ** 3; // réponses du serveur : ordinaire, un morceau de conversation, une conversation entière
const MAX = 10 * 1024 ** 3, ONE_GO = 1024 ** 3, RETURN = 'refs/heads/kalyxo-retour', OTHERS = 'autres-fichiers';
// noms de fichiers secrets, puis jetons reconnaissables dans un texte : une expression courte par famille
const SECRET_NAMES = [
  /^\.env(rc)?$/, /^\.env\.(?!example|exemple|sample)/, /^\.(npmrc|netrc|pypirc|git-credentials)$/, /^\.dev\.vars$/, /^id_(rsa|ed25519|ecdsa)/,
  /^credentials(\.(json|ya?ml|ini|txt|csv))?$/, /^secrets?\.(json|ya?ml|toml|ini)$/, /^service-account.*\.json$/, /\.(pem|key|p12|pfx|ppk)$/, /\.(keystore|jks|tfvars)$/,
];
const SECRET_TEXTS = [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_\w{36}/, /\bgithub_pat_\w{40}/, /\bsk-(?:ant|proj)-[\w-]{20}/, /\bxox[abp]-[\w-]{20}/, /\bAIza[\w-]{35}/];
const secretFile = f => { const name = f.slice(f.lastIndexOf('/') + 1).toLowerCase(); return SECRET_NAMES.some(r => r.test(name)); };
const secretText = t => SECRET_TEXTS.some(r => r.test(t));
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
// Adresse de l'espace de ce compte, rendue par l'entrée du serveur : celle qu'il annonce à tous, ou une sœur (plusieurs personnes sur un même
// serveur ont chacune la leur). Jamais ailleurs : c'est là que partent les projets et les conversations. '' : refusée
function spaceOf(announced, url) {
  const own = okOrigin(url);
  if (!own || own === announced) return own;
  const a = new URL(announced), b = new URL(own), parent = h => h.slice(h.indexOf('.') + 1);
  const sisters = a.protocol === 'https:' && b.protocol === 'https:' && a.port === b.port && parent(a.hostname) === parent(b.hostname) && parent(a.hostname).includes('.');
  return sisters ? own : '';
}
const okOrigin = u => { try { const o = new URL(u).origin; return o.startsWith('https://') || LOCAL.test(o) ? o : ''; } catch { return ''; } };

const isRepo = d => path.isAbsolute(d) && fs.existsSync(path.join(d, '.git'));
const REST = /^(?:[\\/]+[\p{L}\p{N}\p{M}_.@ -]+){1,4}/u;
// chemins du dossier personnel cités dans un texte, chaque dossier parent compris : ajoutés au compte
function countPaths(text, head, count) {
  for (let i = text.indexOf(head); i >= 0; i = text.indexOf(head, i + head.length)) {
    const parts = (REST.exec(text.slice(i + head.length, i + head.length + 200))?.[0] || '').split(/[\\/]+/).filter(Boolean);
    for (const n of parts.keys()) { const k = parts.slice(0, n + 1).join('/'); count.set(k, (count.get(k) || 0) + 1); }
  }
}
async function citedPaths(file, home) {
  const count = new Map(), heads = new Set([JSON.stringify(home).slice(1, -1), home.replaceAll('\\', '/')]);
  let rest = '';
  for await (const chunk of fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 4 << 20 })) {
    const text = rest + chunk;
    for (const head of heads) countPaths(text, head, count);
    rest = text.slice(-400);
  }
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, 3000).map(([rel]) => path.join(home, ...rel.split('/')));
}
// dépôt du dossier de la session, puis ceux cités dans la conversation (les plus cités d'abord)
async function reposOf(file, cwd, home) {
  const out = new Set(), cited = file ? await citedPaths(file, home) : [];
  for (let d = cwd; d && d !== home && path.dirname(d) !== d; d = path.dirname(d)) if (isRepo(d)) { out.add(d); break; }
  for (const d of cited) if (out.size < 12 && isRepo(d)) out.add(d);
  return [...[...out].map(dir => ({ dir })), ...F.foldersOf(cited, cwd, home, isRepo).map(dir => ({ dir, plain: true }))];
}

// texte d'un fichier (UTF-16 de Windows compris) ; binaire : ''
function text(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le');
  return b.includes(0) ? '' : b.toString('utf8');
}
const clear = dir => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* antivirus : repris au démarrage */ } };

const NO_HOOKS = ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'user.name=Kalyxo', '-c', 'user.email=kalyxo@localhost', '-c', 'commit.gpgsign=false'];
const inCopy = to => (args, o) => git(to, [...NO_HOOKS, ...args], { ...o, env: { GIT_LFS_SKIP_SMUDGE: '1' } });
const names = async (dir, args) => (await git(dir, args)).out.split('\0').filter(Boolean);

// un fichier du travail en cours, reporté dans la copie ; false : laissé ici (secret, trop gros, lien, sortie du dossier)
function carry(root, to, real, f) {
  const src = path.join(root, f), dst = path.join(to, f);
  let st = null; try { st = fs.lstatSync(src); } catch { /* supprimé ici */ }
  if (st && (secretFile(f) || !st.isFile() || st.size > 50e6)) return false;
  fs.rmSync(dst, { recursive: true, force: true }); // l'entrée d'avant (lien compris) : jamais écrire à travers elle
  if (!st) return true;
  let up = path.dirname(dst); while (!fs.existsSync(up)) up = path.dirname(up);
  const inside = fs.realpathSync(up);
  if (inside !== real && !inside.startsWith(real + path.sep)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst);
  return true;
}
const readSmall = p => { try { const st = fs.lstatSync(p); return st.isFile() && st.size < 20e6 ? text(fs.readFileSync(p)) : ''; } catch { return ''; } }; // sous-module : ''

// tout ce qui part : fichiers d'aujourd'hui, et versions du commit de départ changées ou retirées depuis
async function inspect(root, to, { base, branch, words }) {
  const g = inCopy(to), secret = new Set(), banned = new Set(), filtered = new Set();
  const look = (f, body) => {
    if (secretFile(f) || secretText(body)) secret.add(f);
    if (T.banned(f, words) || T.banned(body, words)) banned.add(f);
    if (/(^|\/)\.gitattributes$/.test(f) && /\bfilter=(?!lfs\b)\S/.test(body)) filtered.add(f);
  };
  for (const f of await names(to, ['ls-files', '-z'])) look(f, readSmall(path.join(to, f)));
  for (const f of await names(to, ['diff', '--name-only', '--no-renames', '--diff-filter=MDT', '-z', base, 'HEAD'])) look(f, (await g(['show', `${base}:${f}`], { allowFail: true })).out);
  if (T.banned([(await g(['log', '--format=%an %ae %cn %ce %B'])).out, branch, path.basename(root)].join(' '), words)) banned.add('nom du projet, branche, auteur ou message du dernier commit');
  return [['fichiers secrets', secret], ['mot interdit', banned], ['fichiers déchiffrés par git', filtered]].filter(x => x[1].size).map(([what, files]) => ({ what, files: [...files] }));
}

// dossier ordinaire : mêmes contrôles qu'un projet
async function copyPlain(root, to, words) {
  const { head, skipped } = await F.packFolder(root, to, secretFile);
  return { base: head, head, skipped, warn: await inspect(root, to, { base: head, branch: '', words }) };
}
// copie d'un dépôt : dernier commit seulement, puis le travail non commité (indexé ou non) en un commit. Rend { base, branch, head,
// skipped, warn } ; warn : ce que l'utilisateur doit confirmer (fichiers secrets, mots interdits, contenu déchiffré)
async function copyRepo(root, to, words) {
  const g = inCopy(to), at = await git(root, ['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true });
  if (at.code) throw Object.assign(new Error(`« ${path.basename(root)} » n’a encore aucun commit`), { code: 409 });
  const base = at.out.trim(), br = await git(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true }), branch = br.code ? 'travail' : br.out.trim();
  const crlf = (await git(root, ['config', 'core.autocrlf'], { allowFail: true })).out.trim() === 'true';
  fs.mkdirSync(to, { recursive: true });
  await g(['init', '-q', '--template=']); await g(['config', 'core.autocrlf', 'false']);
  await g(['fetch', '-q', '--no-tags', '--depth', '1', root, 'HEAD']);
  await g(['checkout', '-q', '-B', branch, 'FETCH_HEAD']);
  const changed = new Set([...await names(root, ['diff', '--name-only', '--no-renames', '--ignore-submodules', '-z', 'HEAD']), ...await names(root, ['ls-files', '-o', '--exclude-standard', '-z'])]), real = fs.realpathSync(to);
  const skipped = [...changed].filter(f => !carry(root, to, real, f));
  await g([...(crlf ? ['-c', 'core.autocrlf=input'] : []), 'add', '-A']);
  if ((await g(['diff', '--cached', '--quiet'], { allowFail: true })).code) await g(['commit', '-q', '--no-verify', '-m', 'Travail en cours au départ vers le serveur']);
  const warn = await inspect(root, to, { base, branch, words });
  fs.rmSync(path.join(to, '.git', 'FETCH_HEAD'), { force: true }); fs.rmSync(path.join(to, '.git', 'logs'), { recursive: true, force: true }); // chemin d'ici
  return { base, branch, skipped, warn, head: (await g(['rev-parse', 'HEAD'])).out.trim() };
}

// retour écrit par un serveur qu'on ne croit pas sur parole : types connus seulement, une fois par nom, tailles bornées, sur disque
async function readReturn(file, tmp, known) {
  const seen = new Set(), out = { bundles: new Map(), talk: '', rest: [] }; let total = 0;
  const check = (h, len) => {
    const id = h.k === 'code' ? `code ${h.name}` : h.k;
    total += len;
    const odd = !['suite', 'code', 'end'].includes(h.k) || seen.has(id) || (h.k === 'code' ? !known.includes(h.name) : len > 4e6);
    if (odd || total > MAX) throw new Error('retour du serveur refusé : contenu inattendu');
    seen.add(id);
  };
  const sink = f => {
    const fd = fs.openSync(f, 'w', 0o600); let open = true;
    const close = () => { if (open) { open = false; fs.closeSync(fd); } };
    return { file: f, close, abort: close, write: b => { for (let o = 0; o < b.length;) o += fs.writeSync(fd, b, o, b.length - o); } };
  };
  const NONE = { file: '', close() { /* rien d'ouvert */ }, abort() { /* rien d'ouvert */ }, write() { /* enregistrement vide */ } };
  await readArchive(file, '', (h, data) => {
    if (h.k === 'suite') {
      out.talk = data?.file ? fs.readFileSync(data.file, 'utf8') : '';
      out.rest = (Array.isArray(h.rest) ? h.rest : []).slice(0, 20).map(x => String(x).replace(/[^\p{L}\p{N}_./ -]/gu, '').slice(0, 100));
    } else if (h.k === 'code' && data?.file) out.bundles.set(h.name, data.file);
  }, h => {
    const len = Number(h.len) || 0;
    check(h, len);
    return len ? sink(path.join(tmp, `recu-${seen.size}`)) : NONE;
  });
  return out;
}

// code revenu d'un dépôt : des branches à part (serveur/…), jamais mêlées au travail d'ici ; fichiers de configuration touchés signalés
const { CONFIG } = require('./serverfiles');
async function fetchBack(repo, bundle, stamp) {
  const heads = (await git(repo.dir, ['bundle', 'list-heads', bundle])).out.split('\n').map(l => l.split(' ')[1]).filter(x => /^refs\/heads\/kalyxo-retour(-\d{1,2})?$/.test(x || '')).slice(0, 30), out = [];
  for (const ref of heads) {
    const branch = `serveur/${stamp}-${repo.name}${ref.slice(RETURN.length)}`;
    await git(repo.dir, ['-c', 'fetch.fsckObjects=true', 'fetch', '-q', '--no-tags', '--no-recurse-submodules', bundle, `${ref}:refs/heads/${branch}`]);
    const touched = (await names(repo.dir, ['diff', '--name-only', '--no-renames', '-z', repo.base, `refs/heads/${branch}`])).filter(f => CONFIG.some(r => r.test(f)));
    out.push({ dir: repo.dir, branch, touched: touched.slice(0, 10), touchedAll: touched.length });
  }
  return out;
}

// conversation complète : elle part telle quelle, les passages en cause sont comptés et montrés
async function inConversation(file, list) {
  let n = 0;
  if (list.length) for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) if (T.banned(line, list)) n++;
  return n ? [{ what: 'mot interdit', repo: '', files: ['conversation complète'], lines: n }] : [];
}

// dossier ordinaire : les dépôts qu'il contient partiraient comme de simples fichiers. Un seul d'entreprise suffit ; trop grand pour tout voir : oui
const entries = at => { try { return fs.readdirSync(at, { withFileTypes: true }); } catch { return []; } };
function holdsCompany(dir, company) {
  let real; try { real = fs.realpathSync(dir); } catch { return true; }
  if (company(real)) return true;
  const todo = [real];
  let seen = 0;
  while (todo.length) {
    seen++;
    const at = todo.pop(), list = entries(at);
    if (seen > 20000 || (list.some(e => e.name === '.git') && company(at))) return true;
    todo.push(...list.filter(e => e.isDirectory() && !F.SKIP.has(e.name)).map(e => path.join(at, e.name)));
  }
  return false;
}
// une ligne de la conversation cite-t-elle un dépôt d'entreprise ?
async function citesCompany(file) {
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) if (COMPANY.test(line)) return true;
  return false;
}

// vrai refus d'une demande au serveur, ou panne passagère ? code : aussi celui d'un délai dépassé (DOMException, 23), qui n'en est pas un
function isRefusal(e) {
  const code = e.http || e.code;
  return e.refused === true || (Number.isInteger(code) && code >= 400 && code < 500 && ![401, 408, 429].includes(code));
}
module.exports = function serverlink(ctx) {
  if (process.env.CSM_SERVER === '1') return;
  const { route, json, readBody, sessions, publicView, persist, broadcast, DATA } = ctx;
  const home = os.homedir(), DIR = path.join(DATA, 'serveur');
  const busy = new Set();
  let link = null; // { base, app, cookie, token, until } : entrée ouverte, en mémoire seulement
  let known = { base: '', at: 0, app: '' };
  const error = (code, message, more) => Object.assign(new Error(message), { code, more });

  // adresse du Kalyxo hébergé, donnée par la porte ; '' : ce serveur de synchro n'en a pas
  async function appOf(base) {
    const unsure = known.mute ? 2e3 : 300e3, keep = known.app ? 3600e3 : unsure;
    if (known.base === base && Date.now() - known.at < keep) return known.app;
    let app = '', mute = true; // mute : pas de réponse (réveil, coupure) ; une réponse sans adresse veut dire qu'il n'en a pas
    try { const r = await fetch(`${base}/serveur/info`, { redirect: 'error', signal: AbortSignal.timeout(6000) }); mute = r.status >= 500;
      if (r.ok) app = okOrigin((await r.json()).app); } catch { /* hors ligne ou pas de porte */ }
    known = { base, at: Date.now(), app, mute: mute && !app };
    return app;
  }
  // une entrée à la fois ; un refus est retenu (même code de synchro) : un ordinateur resté sur l'ancien code, qui réessayait sans
  // cesse, épuisait les essais de toute la maison
  let entering = null, denied = null; // denied : { key, base, until, error }
  const hold = (key, base, ms, e) => { denied = { key, base, until: Date.now() + ms, error: e }; return e; };
  const askedByHand = () => { if (denied?.error.refused) denied = null; }; // l'accès vient peut-être d'être ouvert : essayé tout de suite
  function enter() {
    entering ||= openDoor().finally(() => { entering = null; });
    return entering;
  }
  async function openDoor() {
    const a = ctx.syncAccess?.();
    if (!a || !okOrigin(a.url)) throw error(409, 'active d’abord la synchronisation');
    const base = okOrigin(a.url), app = await appOf(base);
    if (!app) throw error(known.mute ? 503 : 409, 'ton serveur ne propose pas les sessions en ligne, ou ne répond pas');
    if (link?.base === base && link.until > Date.now()) return link;
    if (denied?.key === a.auth && denied.base === base && denied.until > Date.now()) throw denied.error;
    const r = await fetch(`${base}/serveur/entrer`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: a.auth }), redirect: 'error', signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    const own = r.ok ? spaceOf(app, j.url) : '';
    if (r.status === 409 && j.error === 'machine') throw hold(a.auth, base, 60e3, Object.assign(error(502, 'une machine de ton compte est coupée : change ton code de synchro, puis reviens'), { refused: true }));
    if (r.status === 503) throw hold(a.auth, base, 3 * 60e3, error(502, 'le serveur de synchro ne répond pas : réessaie dans quelques minutes'));
    if (r.status === 409) throw hold(a.auth, base, 60e3, Object.assign(error(502, 'ton espace en ligne est en préparation : réessaie dans quelques minutes'), { refused: true }));
    if (r.status === 403) throw hold(a.auth, base, 10 * 60e3, Object.assign(error(502, 'ce compte n’a pas d’espace en ligne sur ce serveur'), { refused: true }));
    if (r.status === 401) throw hold(a.auth, base, 10 * 60e3, Object.assign(error(502, 'le serveur refuse l’entrée de ce compte'), { refused: true }));
    if (r.status === 429) throw hold(a.auth, base, 15 * 60e3, error(502, 'trop d’essais : réessaie dans 15 minutes'));
    if (!own) throw error(502, 'le serveur refuse l’entrée de ce compte');
    const e = await fetch(j.url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const cookie = (e.headers.getSetCookie()[0] || '').split(';')[0];
    const page = await (await fetch(own + '/', { headers: { Cookie: cookie }, redirect: 'manual', signal: AbortSignal.timeout(15000) })).text();
    const token = /\b[0-9a-f]{48}\b/.exec(page)?.[0];
    if (!cookie || !token) throw error(502, 'le serveur n’a pas ouvert les sessions');
    link = { base, app: own, cookie, token, until: Date.now() + 6 * 3600e3 };
    return link;
  }
  // réponse lue jusqu'à max octets : un serveur piraté ne remplit pas la mémoire
  const readMax = (r, max) => (ctx.readJson ? ctx.readJson(r, max) : r.json());
  async function call(method, p, { body, type, raw, timeout = 30000, max = ANSWER } = {}, again = true) {
    const l = await enter();
    const r = await fetch(l.app + p, { method, headers: { Origin: l.app, Cookie: l.cookie, 'X-CSM-Token': l.token, ...(body ? { 'Content-Type': type || 'application/json' } : {}) }, body: typeof body === 'function' ? body() : body, duplex: 'half', redirect: 'error', signal: AbortSignal.timeout(timeout) });
    if (r.status === 401 && again) { link = null; await r.body?.cancel().catch(() => { }); return call(method, p, { body, type, raw, timeout, max }, false); }
    if (!r.ok) throw Object.assign(error(r.status === 404 ? 404 : 502, (await readMax(r, 65536).catch(() => ({}))).error || `serveur : ${r.status}`), { http: r.status });
    return raw ? r : readMax(r, max);
  }

  // « Kalyxo Drive/Serveur » (lib/serversync.js) ; serverReady : ce compte a un Kalyxo en ligne, sans ouvrir d'entrée
  ctx.serverCall = call;
  ctx.serverApp = () => link?.app || known.app;
  ctx.serverReady = async () => { const a = ctx.syncAccess?.(), base = a ? okOrigin(a.url) : ''; return !!base && !!(await appOf(base)); };

  // mots de l'envoi : au départ ceux du Savoir, puis les leurs (les changer ici ne retire aucune protection au Savoir)
  const WORDS = path.join(DIR, 'mots.json');
  const words = () => {
    try { return JSON.parse(fs.readFileSync(WORDS, 'utf8')).filter(w => typeof w === 'string'); } catch { return ctx.hubNever?.() || []; }
  };
  const setWords = list => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(WORDS, JSON.stringify([...new Set(list.map(w => w.trim().slice(0, 60)).filter(w => w.length > 1))].slice(0, 100)), { mode: 0o600 }); };
  const mine = id => {
    const s = sessions.get(id);
    if (!s) throw error(404, 'session inconnue');
    if (s.lock) throw error(423, 'session verrouillée : elle ne quitte pas cet ordinateur');
    return s;
  };
  const transcript = s => (s.claudeSessionId && ctx.transcriptPath(s.claudeSessionId)) || '';
  const show = s => { persist(); broadcast({ t: 'session', s: publicView(s) }); };
  const guard = fn => async a => {
    try { await fn(a); } catch (e) { if (!e.code || typeof e.code !== 'number') console.error('[serveur]', e.message); json(a.res, typeof e.code === 'number' ? e.code : 500, { error: e.message, ...e.more }); }
  };

  // page à ouvrir dans le navigateur : ses sessions en ligne ; pas encore connecté là-bas, elle demande le compte puis y revient
  const pageOf = base => (ctx.serverApp() ? `${ctx.serverApp()}/` : `${base}/serveur`);
  route('GET', /^\/api\/serverlink$/, async ({ res }) => {
    const a = ctx.syncAccess?.(), base = a ? okOrigin(a.url) : '';
    json(res, 200, { app: base ? await appOf(base) : '', login: base ? pageOf(base) : '' });
  });
  // le Kalyxo en ligne dans la liste des machines (Réglages › Synchronisation) : sa version, et les sessions d'ici qui y continuent.
  // off : ce compte n'en a pas ; on false : il en a un, qui ne répond pas
  route('GET', /^\/api\/serverlink\/machine$/, async ({ res }) => {
    if (!await ctx.serverReady()) { json(res, 200, { off: true }); return; }
    const shared = [...sessions.values()].filter(s => s.onServer).length, page = () => pageOf(okOrigin(ctx.syncAccess().url));
    try {
      const st = await call('GET', '/api/server/state', { timeout: 10000 });
      json(res, 200, { on: true, login: page(), shared, version: String(st.version || '').slice(0, 20) });
    } catch (e) { json(res, 200, e.refused ? { off: true } : { on: false, login: page(), shared }); }
  });
  // computer : déclaré plus bas ; appelé seulement au premier passage
  const copies = require('./talkkeep')(ctx, { call, computer: () => computer(), name: () => String(ctx.getSettings?.().syncMachine || '').trim() || os.hostname(), ready: () => ctx.serverReady() });
  // conversation entière ici ? La copie d'un retour pas fini ne compte pas
  const complete = cid => { const f = ctx.transcriptPath(cid); return !!f && fs.statSync(f).size > 0 && ![...sessions.values()].some(s => s.onServer?.born && s.claudeSessionId === cid); };
  // conversations nées sur le serveur, pour l'Historique : demandées à l'ouverture, jamais copiées ici (chaque ordinateur en ferait
  // son double). off : pas de Kalyxo hébergé pour ce compte
  // kept : une copie est gardée ici (lib/talkkeep.js) ; copy : il n'y a plus qu'elle, ou le serveur ne répond pas (down)
  // verrous du serveur relus à l'instant : une copie verrouillée là-bas n'est plus montrée ici. Faux : il ne les connaît pas encore lui-même
  const locksRead = async () => {
    try { return await copies.look(12000) !== null; } catch (e) {
      if (e.code === 404) return true; // serveur plus ancien : il n'a donné aucune copie
      throw e;
    }
  };
  const onlyHere = () => copies.copies().filter(h => !complete(h.id)).map(h => ({ ...h, kept: true, copy: true }));
  route('GET', /^\/api\/serverlink\/talks$/, guard(async ({ res }) => {
    const a = ctx.syncAccess?.(), base = a ? okOrigin(a.url) : '', full = copies.full() || undefined;
    if (!base || !await appOf(base)) { json(res, 200, { off: true, talks: onlyHere() }); return; }
    let list; try { list = (await call('GET', '/api/server/talks')).talks; } catch (e) {
      const mine = onlyHere(); if (!mine.length) throw e;
      json(res, 200, { down: e.message, talks: mine, full }); return;
    }
    const mine = await locksRead().catch(() => false) ? onlyHere() : []; // verrous inconnus : les copies seules ne sont pas montrées
    const one = (v, n) => String(v || '').replace(/\p{Cc}/gu, ' ').slice(0, n);
    const there = (Array.isArray(list) ? list : []).slice(0, 400).filter(h => CID.test(h?.id || '') && !complete(h.id)).map(h => ({ id: h.id, title: one(h.title, 120), cwd: one(h.cwd, 400), branch: one(h.branch, 200), lastPrompt: one(h.lastPrompt, 200), mtime: Number(h.mtime) || 0, ...(copies.fileOf(h.id) ? { kept: true } : {}) }));
    json(res, 200, { talks: [...there, ...mine.filter(h => !there.some(x => x.id === h.id))], full });
  }));
  route('GET', /^\/api\/serverlink\/born$/, guard(async ({ res }) => {
    if (!await ctx.serverReady()) { json(res, 200, { sessions: [] }); return; }
    const old = e => { // 404 : serveur pas à jour
      if (e.code === 404) return {};
      throw e;
    };
    const r = await call('GET', '/api/server/born', { timeout: 10000 }).catch(old), one = v => String(v || '').replace(/\p{Cc}/gu, ' ').slice(0, 120);
    json(res, 200, { sessions: (Array.isArray(r.sessions) ? r.sessions : []).slice(0, 100).filter(s => CID.test(s?.conversation || '') && !complete(s.conversation)).map(s => ({ conversation: s.conversation, name: one(s.name), status: one(s.status), alive: s.alive === true })) });
  }));
  route('GET', /^\/api\/serverlink\/talks\/([0-9a-f-]{36})$/, guard(async ({ res, m }) => {
    const r = await call('GET', `/api/server/talks/${m[1]}`).catch(async e => { // plus là-bas, ou serveur muet : la copie d'ici
      if (e.code === 404 && !await locksRead()) throw e; // verrouillée là-bas à l'instant : sa copie est cachée aussi
      const f = copies.fileOf(m[1]); if (!f) throw e;
      return { title: copies.copies().find(h => h.id === m[1]).title, text: await talkText(f) };
    });
    json(res, 200, { title: String(r.title || '').slice(0, 120), text: String(r.text || '').slice(0, 2e6).replace(/[^\P{Cc}\n\t]/gu, '') });
  }));
  // avant l'envoi : dépôts trouvés, et ceux qui resteront ici
  route('GET', /^\/api\/serverlink\/(\w+)\/plan$/, guard(async ({ res, m }) => {
    askedByHand();
    const s = mine(m[1]), company = companyRepo(), found = await reposOf(transcript(s), s.cwd, home);
    json(res, 200, { name: s.name, words: words(), repos: await Promise.all(found.map(async (r, i) => ({ dir: r.dir, size: await F.weigh(r.dir, !r.plain), name: path.basename(r.dir), company: r.plain ? holdsCompany(r.dir, company) : company(r.dir), plain: !!r.plain, first: i === 0 }))) });
  }));

  const calm = s => { if (s.pty && (['working', 'attention', 'starting'].includes(s.status) || justAsked(s))) throw error(409, 'attends la fin du travail en cours, ou mets la session en pause'); };

  // nom du dossier là-bas : lettres simples, unique sans tenir compte des majuscules
  function folderName(dir, used) {
    const stem = path.basename(dir).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 80) || 'projet', taken = new Set(used.map(r => r.name.toLowerCase()));
    let n = 1, name = stem;
    while (taken.has(name.toLowerCase())) { n++; name = `${stem}-${n}`; }
    return name;
  }
  // dépôts choisis copiés dans le paquet, avec tout ce que l'utilisateur doit confirmer
  async function packRepos(s, chosen, pack, list) {
    const company = companyRepo(), repos = [], warn = T.banned(s.name, list) ? [{ what: 'mot interdit', repo: '', files: ['nom de la session'] }] : [];
    for (const dir of chosen) {
      const name = folderName(dir, repos), plain = !isRepo(dir);
      if (plain ? holdsCompany(dir, company) : company(dir)) warn.push({ what: 'dépôt d’entreprise', repo: name, files: [] });
      const r = await (plain ? copyPlain : copyRepo)(dir, path.join(pack, 'depots', name), list);
      warn.push(...r.warn.map(w => ({ ...w, repo: name })));
      repos.push({ name, dir, plain, base: r.base, head: r.head, skipped: r.skipped });
    }
    return { repos, warn };
  }
  // tout est montré en une fois ; seule la liste exacte qui a été montrée peut être acceptée
  function mustAccept(warn, accept) {
    const seal = crypto.createHash('sha256').update(JSON.stringify(warn)).digest('hex');
    if (warn.length && accept !== seal) throw error(409, 'à confirmer avant l’envoi', { confirm: seal, warnings: warn.map(w => ({ ...w, files: w.files.slice(0, 5), count: w.files.length })) });
  }
  function maskValues() {
    const values = ctx.vault?.maskValues ? ctx.vault.maskValues() : [];
    if (!values) throw error(409, 'coffre illisible : les secrets ne peuvent pas être masqués');
    return values;
  }
  // ce que la mémoire IA sait déjà de cette conversation : le serveur ne l'analyse pas une seconde fois. Un mot interdit dedans : elle reste ici
  function memoryCard(cid, list, values) {
    const e = ctx.memai?.get?.(cid);
    if (!e || ctx.memai.hidden?.(cid) || T.banned(JSON.stringify(e), list)) return undefined;
    try { return JSON.parse(maskAll(JSON.stringify(e), values)); } catch { return undefined; }
  }
  async function writePack(s, pack, { repos, list, values, full }) {
    const talk = await T.clean(transcript(s), { words: list, mask: t => maskAll(t, values) });
    fs.writeFileSync(path.join(pack, 'DISCUSSION.md'), talk.text);
    if (full) fs.copyFileSync(transcript(s), path.join(pack, 'conversation.jsonl'));
    if (!s.sendKey) { s.sendKey = crypto.randomUUID(); persist(); } // réponse perdue : le même envoi n'ouvre pas une 2e session là-bas
    const model = /--model\s+(opus|sonnet|haiku)\b/.exec(s.args || '')?.[1] || '';
    fs.writeFileSync(path.join(pack, 'envoi.json'), JSON.stringify({ format: 1, origin: s.syncId || s.id, key: s.sendKey, name: s.name, model, conversation: full ? s.claudeSessionId : '', memory: full ? memoryCard(s.claudeSessionId, list, values) : undefined, repos: repos.map(r => ({ name: r.name, head: r.head, plain: r.plain, base: r.base })) }));
    return full ? 0 : talk.removed;
  }
  // arrivée là-bas : pause ici. Une demande tapée pendant l'envoi se termine d'abord (rien n'est coupé), puis la session s'arrête : jamais deux Claude.
  // Cette réponse n'est pas dans la copie : les deux discussions ne se suivent plus (split), et c'est dit
  const APART = 'la dernière réponse faite ici n’est pas en ligne', inTurn = s => s.status === 'working' || ctx.asking(s) || justAsked(s);
  async function pauseHere(s, size) {
    const late = !!s.pty && inTurn(s);
    if (late || (size && wrote(transcript(s), size))) { s.onServer.split = true; persist(); }
    if (!late) await stopHere(s);
    return late;
  }
  async function stopHere(s) {
    delete s.sleeping; // en veille, elle se rouvrirait dès qu'on l'affiche
    if (s.pty) await ctx.pauseAndSave(s, { wait: false });
    else { s.wantRun = false; s.paused = true; }
    if (s.onServer?.split) ctx.setStatus(s, 'exited', APART);
  }
  // fin de cette réponse, interrompue comprise (aucun événement ne l'annonce) ; server.js, chat.js et queue.js ne lui donnent plus rien
  const ending = new Set();
  async function endHere(s) {
    if (!s.onServer || !s.pty || s.pty.csmKilled || busy.has(s.id) || ending.has(s.id) || inTurn(s)) return;
    ending.add(s.id);
    try { await stopHere(s); show(s); } catch (e) { console.error('[serveur] arrêt ici', s.name, e.message); } finally { ending.delete(s.id); }
  }
  ctx.on('idle', s => void endHere(s));
  setInterval(() => { for (const s of sessions.values()) void endHere(s); }, 2000).unref();
  const tell = (s, step, more = {}) => broadcast({ t: 'sending', id: s.id, step, ...more }); // avancée, pour la fenêtre d'envoi
  // dossiers ordinaires : leur dépôt contient déjà tous les fichiers, compressés ; le serveur les en ressort (lib/serverwork.js). Moitié moins à envoyer
  async function slim(depots) {
    const can = await call('GET', '/api/server/can').catch(() => ({})); if (can.unfold !== true) return;
    for (const d of entries(depots).filter(e => e.isDirectory() && fs.existsSync(path.join(depots, e.name, '.git', F.PLAIN))).map(e => path.join(depots, e.name))) {
      for (const e of entries(d)) if (e.name !== '.git') fs.rmSync(path.join(d, e.name), { recursive: true, force: true });
    }
  }
  // dossier tmp/paquet envoyé au serveur ; ready : dernier contrôle avant le départ
  async function ship(s, tmp, url, ready = () => { }) {
    await slim(path.join(tmp, 'paquet', 'depots'));
    await tar(['-czf', 'paquet.tgz', '-C', 'paquet', '.'], tmp);
    const file = path.join(tmp, 'paquet.tgz'), size = fs.statSync(file).size;
    if (size > MAX) throw error(413, 'projet trop gros (10 Go au plus) : décoche les dossiers les plus lourds');
    ready();
    let done = 0, told = 0; tell(s, 'send', { done, size });
    const pieces = await sendParts(file, size, call, n => {
      done += n;
      if (done === size || Date.now() - told > 250) { told = Date.now(); tell(s, 'send', { done, size }); }
    });
    if (pieces) tell(s, 'open'); else if (size > ONE_GO) throw error(409, 'ton Kalyxo en ligne n’est pas à jour : 1 Go au plus en attendant');
    const got = await call('POST', url, pieces ? { body: pieces, timeout: 15 * 60e3 } : { type: 'application/octet-stream', body: () => Readable.toWeb(fs.createReadStream(file, { highWaterMark: 1048576 })), timeout: 30 * 60e3 });
    return { got, size };
  }
  // session gardée des deux côtés (lib/serverpc.js) ; fill(pack) remplit le paquet et dit ce qu'il y a mis
  async function sendPack(s, url, fill, ready) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kalyxo-envoi-'));
    try {
      const pack = path.join(tmp, 'paquet'); fs.mkdirSync(path.join(pack, 'depots'), { recursive: true });
      await fill(pack);
      return (await ship(s, tmp, url, ready)).got;
    } finally { clear(tmp); }
  }
  async function copyOne(r, to) {
    const company = companyRepo(), c = await (r.plain ? copyPlain : copyRepo)(r.dir, to, [...new Set([...words(), ...(ctx.hubNever?.() || [])])]);
    return { ...c, warn: [...((r.plain ? holdsCompany(r.dir, company) : company(r.dir)) ? [{ what: 'dépôt d’entreprise' }] : []), ...c.warn] };
  }
  const kept = keepOnPc(ctx, { call, error, transcript, show, busy, copyOne, sendPack, words });
  // never : mots interdits de plus ; still : conditions revues juste avant le départ (envoi seul, sendAway)
  async function send(s, { repos: dirs, accept, full, never = [], still }) {
    calm(s);
    if (s.onServer) throw error(409, 'cette session est déjà sur le serveur');
    const list = [...new Set([...words(), ...never])], values = maskValues(), chosen = [...new Set(dirs)];
    if (chosen.some(d => !path.isAbsolute(d) || !F.isDir(d))) throw error(400, 'dossier introuvable');
    if (chosen.some(d => d === home || home.startsWith(path.resolve(d) + path.sep) || path.dirname(d) === d)) throw error(400, 'choisis un dossier plus précis que ton dossier personnel');
    if (full && !transcript(s)) throw error(409, 'conversation introuvable');
    await enter(); // serveur joignable avant de préparer quoi que ce soit
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kalyxo-envoi-'));
    tell(s, 'pack');
    try {
      const pack = path.join(tmp, 'paquet');
      fs.mkdirSync(path.join(pack, 'depots'), { recursive: true });
      const { repos, warn } = await packRepos(s, chosen, pack, list);
      if (full) warn.push(...await inConversation(transcript(s), list));
      mustAccept(warn, accept);
      const ok = kept.agreed(s, warn, path.join(pack, 'depots'), !!full); // ce que l'utilisateur vient d'accepter, au fichier près
      const removed = await writePack(s, pack, { repos, list, values, full }), size0 = full ? fs.statSync(path.join(pack, 'conversation.jsonl')).size : 0;
      const { got, size } = await ship(s, tmp, '/api/server/work', () => {
        calm(mine(s.id)); // verrouillée pendant la préparation : ne part plus
        if (still && !still()) throw error(409, 'la session a changé pendant la préparation');
      });
      if (!/^\w+$/.test(got.id || '')) throw error(502, 'réponse inattendue du serveur');
      s.onServer = { id: got.id, at: Date.now(), same: !!full, repos: repos.map(({ name, dir, plain, base, head }) => ({ name, dir, plain, base, head })), ok };
      delete s.sendKey; delete s.serverCopy; persist();
      const late = await pauseHere(s, size0);
      show(s); ctx.sentAway?.(s);
      return { size, removed, skipped: repos.flatMap(r => r.skipped.map(f => `${r.name}/${f}`)).slice(0, 20), late };
    } finally { clear(tmp); }
  }

  // même historique des deux côtés (conversation complète) : la suite écrite là-bas est ajoutée à la conversation d'ici, qui
  // n'est jamais réécrite. Débuts différents (session reprise ici entre-temps) : plus rien n'est ajouté, et c'est dit
  function append(s, r) {
    const data = Buffer.from(String(r.data || ''), 'base64'), old = transcript(s), id = r.id;
    if (!data.length) return;
    // copiée à l'octet près ; pour l'affichage seulement : sans caractères de commande, et sans les lignes illisibles
    const plain = (_, v) => (typeof v === 'string' ? v.replace(/[^\P{Cc}\n\t]/gu, '') : v), entries = data.toString('utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l, plain); } catch { return null; } });
    if (id !== s.claudeSessionId) { // nouvelle conversation là-bas (/clear)
      const fresh = path.join(path.dirname(old), `${id}.jsonl`);
      if (ctx.transcriptPath(id) || fs.existsSync(fresh)) throw error(409, 'les deux historiques ont divergé');
      fs.writeFileSync(fresh, data, { mode: 0o600 }); s.claudeSessionId = id;
    } else fs.appendFileSync(old, data);
    const text = entries.flatMap(renderEntry).join('\r\n');
    if (text && !ctx.farView?.(s)) ctx.sessionOut?.(s, text + '\r\n'); // vue en direct : déjà à l'écran
  }
  // où Claude Code cherche une conversation : le chemin réel du dossier
  function emptyTalk(cid, dir) {
    let real = dir; try { real = fs.realpathSync(dir); } catch { /* dossier disparu */ }
    const f = path.join(home, '.claude', 'projects', real.replace(/[^a-zA-Z0-9]/g, '-'), `${cid}.jsonl`);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '', { mode: 0o600, flag: 'wx' });
    return f;
  }
  // rend true quand tout est arrivé
  async function pull(s) {
    const o = s.onServer;
    if (!o?.same || o.split) return false;
    for (;;) {
      if (!sessions.has(s.id)) return false;
      const file = transcript(s) || emptyTalk(s.claudeSessionId, s.cwd); // disparue d'ici : tout revient
      const from = fs.statSync(file).size, r = await call('GET', `/api/server/work/${o.id}/conversation?${new URLSearchParams({ id: s.claudeSessionId, from, tail: tailHash(file, from) })}`, { timeout: 5 * 60e3, max: TALK });
      if (from > TALK_ALL) throw error(413, 'conversation trop grosse');
      if (s.onServer !== o || !sessions.has(s.id)) return false;
      if (!r.id) return !o.born;
      if (!CID.test(r.id)) throw error(502, 'réponse inattendue du serveur');
      if (fs.statSync(file).size !== from) return false; // la conversation d'ici a bougé pendant la demande
      append(s, r);
      if (o.status !== r.status) { o.status = r.status; show(s); }
      if (!r.more || !r.data) return !r.more;
    }
  }
  // session née là-bas : le serveur a la seule version complète. Copie d'ici différente (renommée ici, par exemple) : mise de côté et
  // redemandée depuis le début
  async function follow(s) {
    const o = s.onServer;
    try {
      const all = await pull(s);
      if (all && o?.filling && s.onServer === o) { delete o.filling; show(s); }
      return all;
    } catch (e) {
      const f = /divergé/.test(e.message) && (o?.born || o?.adopted) && !o.filling && transcript(s);
      if (!f || !fs.statSync(f).size) throw e;
      o.filling = true; persist(); // tant que tout n'est pas revenu, la synchro ne donne pas ce début aux autres machines (lib/sync.js)
      fs.renameSync(f, `${f}.${Date.now()}.ancien`); fs.writeFileSync(f, '', { mode: 0o600 });
      return follow(s);
    }
  }
  const pulling = new Set();
  async function pullSafe(s) {
    if (pulling.has(s.id) || busy.has(s.id) || s.pty) return;
    pulling.add(s.id);
    try { await follow(s); } catch (e) {
      if (/divergé/.test(e.message) && s.onServer && !s.onServer.born) { s.onServer.split = true; show(s); }
    } finally { pulling.delete(s.id); }
  }
  const PULL_MS = Number(process.env.CSM_SERVER_PULL_MS) || 15000;
  setInterval(() => { for (const s of sessions.values()) if (s.onServer?.same) void pullSafe(s); }, PULL_MS).unref();
  // envoyée par un autre ordinateur du compte : suivie d'ici aussi. Serveur muet ou plus ancien : essais espacés, sans rien dire
  const others = followAll(ctx, { call, busy, transcript, show, pullSafe, reposOf, nameOf: dir => folderName(dir, []), home, DIR }), watch = { on: false, next: 0 };
  async function watchOthers() {
    if (watch.on || Date.now() < watch.next) return;
    watch.on = true;
    try { const a = ctx.syncAccess?.(), base = a ? okOrigin(a.url) : ''; if (base && await appOf(base)) await others.pass(); } catch (e) {
      watch.next = Date.now() + (e.code === 404 ? 40 : 8) * PULL_MS;
      if (e.code !== 404) console.error('[serveur] sessions en ligne', e.message);
    } finally { watch.on = false; }
  }
  setInterval(() => void watchOthers(), PULL_MS * 2).unref();
  // copies des conversations en ligne : peu après le démarrage, puis toutes les demi-heures
  const KEEP_MS = Number(process.env.CSM_KEEP_ONLINE_MS) || 30 * 60e3;
  setTimeout(() => void copies.pass(), Math.min(KEEP_MS, 3 * 60e3)).unref(); setInterval(() => void copies.pass(), KEEP_MS).unref();

  // mémoire commune : les fiches écrites là-bas arrivent ici. Serveur fermé à ce compte ou muet : essais de plus en plus espacés
  const memory = { busy: false, next: 0, fails: 0 };
  async function pullCards() {
    const mem = ctx.memai, sent = cid => [...sessions.values()].some(s => s.onServer && s.claudeSessionId === cid);
    const a = ctx.syncAccess?.(), base = a ? okOrigin(a.url) : '';
    if (!mem?.on() || !base || !await appOf(base)) return;
    const ids = cards.wanted((await call('GET', '/api/server/cards')).cards, mem.get, sent);
    for (let i = 0; i < ids.length; i += 30) {
      const ask = new Set(ids.slice(i, i + 30)), got = (await call('GET', `/api/server/cards?ids=${[...ask].join(',')}`)).cards;
      // relue au moment d'écrire : elle a pu changer ici, ou être oubliée, pendant la demande
      for (const e of Array.isArray(got) ? got : []) if (ask.has(e?.id) && cards.wanted([e], mem.get, sent).length) mem.put(cards.take(e, mem.get(e.id)));
    }
  }
  async function pullCardsSafe() {
    if (memory.busy || Date.now() < memory.next) return;
    memory.busy = true;
    try { await pullCards(); memory.fails = 0; } catch (e) {
      if (memory.fails) memory.next = Date.now() + Math.min(3600e3, 300e3 * 2 ** (memory.fails - 1)); // un seul raté (connexion coupée) : essai suivant normal
      memory.fails++;
      console.error('[serveur] mémoire', e.message);
    } finally { memory.busy = false; }
  }
  setInterval(() => void pullCardsSafe(), PULL_MS * 4).unref();

  async function download(r, file) {
    let n = 0;
    await pipeline(Readable.fromWeb(r.body), async function* (src) {
      for await (const c of src) {
        n += c.length;
        if (n > MAX) throw error(413, 'retour trop gros');
        yield c;
      }
    }, fs.createWriteStream(file));
  }
  // là-bas elle est arrêtée : la fin de l'historique ; les deux discussions ne se suivent plus : dit, et rien n'est décidé pour un simple message
  async function lastTalk(s, auto) {
    const o = s.onServer;
    return follow(s).catch(e => {
      if (!/divergé/.test(e.message) || o.born) throw e;
      o.split = true;
      show(s);
      if (auto) throw error(409, 'les deux discussions ne se suivent plus : choisis avec « Reprendre ici »');
    });
  }
  // code des dépôts envoyés, puis fichiers faits là-bas ailleurs
  async function unpack(s, got, { tmp, stamp, branches, failed, files }) {
    const o = s.onServer;
    for (const repo of o.repos.filter(r => got.bundles.has(r.name))) {
      const f = got.bundles.get(repo.name);
      try {
        if (repo.plain && o.born && (await git(repo.dir, ['bundle', 'list-heads', f])).out.trim().split('\n').length > 1) got.rest.push('autres branches du projet');
        if (repo.plain) files.push(await F.bringFolder(f, path.join(tmp, `dossier-${files.length}`), repo.dir, repo.head));
        else branches.push(...await fetchBack(repo, f, stamp));
      } catch (e) { // dépôt déplacé ou abîmé : le reste revient, son code est gardé à côté
        const kept = path.join(DIR, `${s.id}-${stamp}-${failed.length + 1}.bundle`); fs.copyFileSync(f, kept); failed.push({ name: repo.name, file: kept, why: e.message });
      }
    }
    // fichiers faits là-bas hors des dossiers envoyés : dans un dossier à part, dans Kalyxo Drive s'il existe
    if (got.bundles.has(OTHERS)) {
      const share = ctx.shareDir?.(), to = path.join(share && F.isDir(share) ? share : DIR, `${s.name.replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 60) || 'session'} (serveur ${stamp})`);
      files.push({ ...await F.bringFolder(got.bundles.get(OTHERS), path.join(tmp, 'autres'), to, ''), apart: `(serveur ${stamp})` }); // nom venu du serveur : Claude n'en lit que la fin (lib/servertext.js)
    }
  }
  // auto : pour un message écrit ici, pas un clic ; le serveur attend alors que rien ne soit en cours, et rien n'est décidé à la place de l'utilisateur
  async function bring(s, auto = false) {
    const o = s.onServer;
    if (!o) throw error(409, 'cette session n’est pas sur le serveur');
    calm(s);
    if (o.arrived) return finish(s); // tout est déjà ici : seule la fin manquait
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kalyxo-retour-'));
    try {
      const r = await call('POST', `/api/server/work/${o.id}/return`, { raw: true, body: JSON.stringify({ files: true, ...(auto ? { auto } : {}) }), timeout: 30 * 60e3 }), file = path.join(tmp, 'retour');
      await download(r, file);
      while (pulling.has(s.id)) await new Promise(ok => setTimeout(ok, 100));
      // là-bas elle est arrêtée : la fin de l'historique
      const all = await lastTalk(s, auto);
      if (o.same && !o.split && !all) throw error(502, 'la conversation n’est pas arrivée en entier : relance « Reprendre ici »');
      const same = !!o.same && !o.split, got = await readReturn(file, tmp, [...o.repos.map(x => x.name), OTHERS]);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-'), branches = [], failed = [], files = [];
      fs.mkdirSync(DIR, { recursive: true });
      await unpack(s, got, { tmp, stamp, branches, failed, files });
      const note = path.join(DIR, `${s.id}-${stamp}.md`);
      fs.writeFileSync(note, got.talk, { mode: 0o600 });
      const at = same ? transcript(s) : '', size = at ? fs.statSync(at).size : 0;
      o.arrived = { note: same ? '' : note, branches, failed, files, rest: got.rest, ...(at ? { proof: { id: s.claudeSessionId, size, tail: tailHash(at, size) } } : {}) };
      persist();
      return await finish(s);
    } finally { clear(tmp); }
  }
  // Claude ne démarre ici qu'une fois la session retirée du serveur : jamais deux à la fois. Réponse perdue : « Reprendre ici » reprend à
  // cette étape ; le serveur refuse si la conversation a avancé depuis, et le retour recommence
  async function finish(s) {
    const o = s.onServer, { proof, ...back } = o.arrived;
    if (!sessions.has(s.id)) throw error(409, 'session fermée pendant le retour');
    const stay = !!proof && !!o.same && !o.split; let r = null; // elle reste aussi là-bas, endormie (lib/serverkeep.js)
    try { r = await call('POST', `/api/server/work/${o.id}/done`, { body: JSON.stringify(proof ? { proof, ...(stay ? { keep: true, name: ctx.getSettings?.().syncMachine || os.hostname() } : {}) } : {}) }); } catch (e) {
      if (e.code !== 404 || o.born) { // venue d'ici et absente là-bas : elle n'est déjà plus qu'ici
        if (e.code === 404 || /avancé/.test(e.message)) { delete o.arrived; persist(); }
        throw e;
      }
    }
    if (!sessions.has(s.id)) throw error(409, 'session fermée pendant le retour : sa conversation est dans l’Historique');
    // même discussion, et rien d'autre de neuf : rien à dire à Claude. Sinon, gardé jusqu'à ce qu'il l'ait sous les yeux
    const news = back.note || [back.branches, back.failed, back.rest, (back.files || []).filter(f => f.added.length || f.refused.length)].some(l => l?.length);
    if (news) s.tellNext = [s.tellNext, T.backNote(back)].filter(Boolean).join('\n\n').slice(-6000); // dit à Claude avec le prochain message, jamais écrit dans la saisie
    delete s.onServer; delete s.paused; delete s.awayOn;
    if (stay) kept.begin(s, o, r);
    show(s);
    await ctx.restartSession(s);
    return { branches: back.branches, failed: back.failed, files: back.files, rest: back.rest };
  }
  for (const f of fs.readdirSync(os.tmpdir())) if (/^kalyxo-(envoi|retour)-/.test(f)) { const p = path.join(os.tmpdir(), f); try { if (Date.now() - fs.statSync(p).mtimeMs > 3600e3) clear(p); } catch { /* déjà parti */ } } // copies d'une coupure
  const once = fn => async a => {
    const s = mine(a.m[1]);
    if (busy.has(s.id)) throw error(409, 'transfert déjà en cours');
    busy.add(s.id);
    try { json(a.res, 200, await fn(s, await readBody(a.req))); } finally { busy.delete(s.id); }
  };
  route('POST', /^\/api\/serverlink\/(\w+)\/send$/, guard(once((s, b) => {
    if (Array.isArray(b.words)) setWords(b.words.filter(w => typeof w === 'string'));
    return send(s, { repos: Array.isArray(b.repos) ? b.repos.map(String) : [], accept: String(b.accept || ''), full: b.full === true });
  })));
  // demandée depuis le Kalyxo en ligne, pour une session que l'utilisateur a permise d'avance (lib/courrier.js) : son dossier et sa conversation
  // entière, ce qu'il a accepté alors. Rien d'autre n'est confirmé à sa place : au moindre doute (own : raison écrite ici), la question passe à l'écran
  const doubt = message => Object.assign(error(409, message), { own: true });
  async function alone(s) {
    if (!s.pty) await ctx.prepareResume?.(s); // d'abord : la conversation a pu avancer sur un autre ordinateur
    const found = await reposOf(transcript(s), s.cwd, home), company = companyRepo(), dir = found[0]?.dir, inside = dir && path.relative(dir, s.cwd);
    if (!dir || inside.startsWith('..') || path.isAbsolute(inside)) throw doubt('dossier du projet à choisir sur l’ordinateur');
    if (found.some(r => (r.plain ? holdsCompany(r.dir, company) : company(r.dir))) || await citesCompany(transcript(s))) throw doubt('dépôt d’entreprise : à confirmer sur l’ordinateur');
    return dir;
  }
  ctx.sendAway = async (id, still) => {
    const s = mine(id);
    if (busy.has(s.id)) throw doubt('transfert déjà en cours');
    busy.add(s.id);
    try {
      return await send(s, { repos: [await alone(s)], accept: '', full: true, never: ctx.hubNever?.() || [], still });
    } catch (e) {
      throw e.more?.warnings ? doubt('fichier secret ou mot interdit : à confirmer sur l’ordinateur') : e;
    } finally { busy.delete(s.id); }
  };
  route('POST', /^\/api\/serverlink\/(\w+)\/bring$/, guard(once(s => bring(s))));
  // un message écrit ici pour une session qui continue en ligne la ramène : le serveur finit d'abord sa réponse. Tant qu'un message attend ; un
  // refus est dit, le message reste en file et « Reprendre ici » reste possible
  const wants = new Set(), TAKE_MS = Number(process.env.CSM_TAKE_MS) || 3000, HELD = { asks: 'Claude y attend ta réponse', types: 'un texte y est commencé', bg: 'une commande y tourne encore', drive: 'son projet revient de Google Drive' };
  // vrai refus (à lire par l'utilisateur), ou panne passagère (réseau, mise à jour du serveur) : on réessaie
  const refusal = isRefusal;
  const said = (s, text) => ctx.setStatus(s, 'exited', text.replace(/\p{C}/gu, ' ').slice(0, 260));
  async function takeOnce(s) { // rend l'attente avant le prochain essai ; 0 : fini
    if (busy.has(s.id)) return TAKE_MS;
    busy.add(s.id);
    try { await bring(s, true); return 0; } catch (e) {
      const held = /travaille encore sur le serveur(?: \((\w+)\))?/.exec(e.message);
      if (held) { said(s, `ton message attend le Kalyxo en ligne : ${HELD[held[1]] || 'il finit sa réponse'}`); return TAKE_MS; }
      if (refusal(e)) { said(s, `pas revenue du Kalyxo en ligne : ${e.message}`); return 0; }
      said(s, 'ton message attend le Kalyxo en ligne : il ne répond pas'); return -1;
    } finally { busy.delete(s.id); }
  }
  async function takeBack(s) {
    let fails = 0;
    try {
      while (s.onServer && sessions.has(s.id) && !s.lock && s.queue?.length) { // verrouillée, ou message retiré entre-temps : plus rien à faire
        const next = await takeOnce(s);
        if (!next) return;
        fails = next < 0 ? fails + 1 : 0;
        await new Promise(ok => setTimeout(ok, next < 0 ? Math.min(60e3, TAKE_MS * 2 ** Math.min(fails, 5)) : next));
      }
    } finally { wants.delete(s.id); }
  }
  ctx.serverTake = s => {
    if (!s.onServer?.same || s.onServer.split || s.lock) return false;
    if (!wants.has(s.id)) { wants.add(s.id); setTimeout(() => takeBack(s).catch(e => console.error('[serveur] retour', s.name, e.message)), 0); }
    return true;
  };
  // Kalyxo relancé pendant l'attente : le message est resté en file, la session est redemandée
  setTimeout(() => { for (const s of sessions.values()) if (s.onServer && s.queue?.length) ctx.serverTake(s); }, TAKE_MS * 2).unref?.();
  route('GET', /^\/api\/serverlink\/(\w+)\/state$/, guard(async ({ res, m }) => { const s = mine(m[1]); json(res, 200, s.onServer ? await call('GET', `/api/server/work/${s.onServer.id}`) : {}); }));
  // conversation née sur le serveur, reprise dans un dossier d'ici. La session locale naît arrêtée et déjà marquée « sur le serveur » :
  // un autre ordinateur synchronisé ne peut pas la lancer. Tout le reste est le retour habituel ; interrompu, il se relance
  function computer() {
    const f = path.join(DIR, 'ordinateur'); let id = '';
    try { id = fs.readFileSync(f, 'utf8'); } catch { /* première reprise */ }
    if (!/^[\w-]{36}$/.test(id)) { id = crypto.randomUUID(); fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(f, id, { mode: 0o600 }); }
    return id;
  }
  const checkTarget = dir => { if (!path.isAbsolute(dir) || !F.isDir(dir) || dir === home || home.startsWith(dir + path.sep) || path.dirname(dir) === dir) throw error(400, 'choisis un dossier plus précis que ton dossier personnel'); };
  // copie gardée ici, reprise dans un dossier d'ici : le serveur ne l'a plus, ou ne répond pas et l'utilisateur l'a choisie
  function openCopy(cid, dir, queue) {
    checkTarget(dir);
    if (ctx.transcriptPath(cid)) throw error(409, 'cette conversation est déjà sur cet ordinateur');
    const f = emptyTalk(cid, dir); fs.rmSync(f); // refuse un fichier déjà là
    if (!copies.place(cid, path.dirname(f))) throw error(404, 'conversation absente du serveur');
    return ctx.createSession({ name: copies.copies().find(h => h.id === cid).title.slice(0, 80) || 'session', named: true, cwd: dir, resume: cid, queue: queue?.length ? queue : undefined }); // queue : messages qui attendaient le retour
  }
  // réservée là-bas pour cet ordinateur ; canCopy : le serveur ne l'a plus, ou rien n'en vient : la copie d'ici peut être proposée. Un refus de sa part
  // (Claude y travaille, ouverte ailleurs) reste un refus
  async function takeThere(cid) {
    try {
      const r = await call('POST', `/api/server/talks/${cid}/take`, { body: JSON.stringify({ by: computer() }) });
      if (!/^\w+$/.test(r.id || '')) throw error(502, 'réponse inattendue du serveur');
      return r;
    } catch (e) {
      e.canCopy = !e.http || e.http === 404 || e.http >= 502;
      throw e;
    }
  }
  async function openBorn(cid, dir) {
    const old = ctx.transcriptPath(cid);
    if (old && fs.statSync(old).size) throw error(409, 'cette conversation est déjà sur cet ordinateur');
    checkTarget(dir);
    const r = await takeThere(cid);
    const head = isRepo(dir) && r.git && !(await git(dir, ['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true })).code;
    if (!old) emptyTalk(cid, dir);
    const s = { id: crypto.randomBytes(6).toString('hex'), name: String(r.name || 'session').replace(/\p{Cc}/gu, ' ').slice(0, 80), named: true, cwd: dir, args: '', claudeSessionId: cid, createdAt: Date.now(), lastActivity: Date.now(), status: 'exited', message: '', statusSince: Date.now(),
      buf: '', pty: null, order: Math.max(0, ...[...sessions.values()].map(x => x.order || 0)) + 1, wantRun: false, paused: true,
      onServer: { id: r.id, at: Date.now(), same: true, born: true, repos: r.folder ? [{ name: BORN, dir, plain: !head, base: 'HEAD', head: '' }] : [] } };
    sessions.set(s.id, s); show(s);
    return s;
  }
  route('POST', /^\/api\/serverlink\/talks\/([0-9a-f-]{36})\/take$/, guard(async ({ req, res, m }) => {
    const cid = m[1], b = await readBody(req), dir = path.resolve(String(b.dir || '/'));
    if (busy.has(cid)) throw error(409, 'transfert déjà en cours');
    busy.add(cid);
    let s;
    try {
      s = [...sessions.values()].find(x => x.claudeSessionId === cid);
      if (s && (!s.onServer?.born || s.lock)) throw error(409, 'cette conversation est déjà sur cet ordinateur');
      if (s && s.cwd !== dir) throw error(409, `la reprise a commencé dans ${s.cwd} : choisis ce dossier, ou abandonne-la dans le menu de la session`);
      if (b.copy === true && !s?.onServer.arrived) {
        if (!await locksRead().catch(() => true) || !copies.fileOf(cid)) throw error(404, 'conversation absente du serveur');
        const half = s; s = null;
        if (half) await giveUp(half); // retour commencé, serveur tombé : ce qui en est arrivé reste à côté
        json(res, 200, { id: openCopy(cid, dir, half?.queue).id, branches: [], files: [] });
        return;
      }
      if (s && !s.onServer.arrived) { // reprise interrompue : la même session
        s.onServer.id = (await takeThere(cid)).id; persist();
      }
      if (!s) s = await openBorn(cid, dir);
      if (busy.has(s.id)) throw error(409, 'transfert déjà en cours');
      busy.add(s.id);
      json(res, 200, { id: s.id, ...await bring(s) });
    } catch (e) {
      if (!s?.onServer?.arrived && (e.canCopy ?? !isRefusal(e)) && copies.fileOf(cid)) e.more = { ...e.more, copy: true }; // tout arrivé : seule la fin du retour manque
      throw e;
    } finally { busy.delete(cid); if (s) busy.delete(s.id); }
  }));
  // reprise d'une conversation née là-bas abandonnée : elle reste sur le serveur, et sa copie d'ici disparaît (gardée à côté)
  // rend true si le retour était en fait fini : la copie d'ici est la bonne
  async function release(s) {
    try { return (await call('POST', `/api/server/work/${s.onServer.id}/release`, { body: '{}' })).gone === true; } catch (e) {
      if (e.code === 404) return false;
      throw e;
    }
  }
  async function dropBorn(s) {
    await release(s);
    sessions.delete(s.id); persist(); broadcast({ t: 'removed', id: s.id }); ctx.emit('removed', s);
  }
  // retour abandonné sans attendre le serveur, qui ne répond pas : sa réservation expire là-bas
  async function giveUp(s) {
    if (busy.has(s.id)) throw error(409, 'transfert déjà en cours');
    while (pulling.has(s.id)) await new Promise(ok => setTimeout(ok, 100)); // suite en vol : elle écrirait dans la copie rouverte
    left.add(s.id); void release(s).catch(() => { });
    const f = transcript(s); if (f) fs.renameSync(f, `${f}.${Date.now()}.ancien`);
    sessions.delete(s.id); persist(); broadcast({ t: 'removed', id: s.id }); ctx.emit('removed', s);
  }
  // fermée ici avant la fin du retour : même chose. Sa copie incomplète ne doit pas passer pour la vraie conversation dans l'Historique
  // Serveur muet et tout déjà reçu : on ne sait pas, la copie reste. left : le balayage de server.js annonce parfois deux fois
  const left = new Set();
  ctx.on('removed', async s => {
    if (!s.onServer?.born || left.has(s.id)) return;
    left.add(s.id);
    const mine = await release(s).catch(e => { console.error('[serveur] réservation', e.message); return !!s.onServer.arrived; }); // sinon, elle expire là-bas
    const f = mine ? '' : transcript(s);
    if (f && ![...sessions.values()].some(x => x.claudeSessionId === s.claudeSessionId)) fs.renameSync(f, `${f}.${Date.now()}.ancien`);
  });
  // copie endormie là-bas : plus gardée, ou un mot interdit accepté pour la suite
  route('POST', /^\/api\/serverlink\/(\w+)\/copy$/, guard(once(async (s, b) => {
    if (!s.serverCopy) throw error(409, 'cette session n’a pas de copie sur le serveur');
    if (b.allow === true) kept.allow(s); else await kept.drop(s);
    return {};
  })));
  // copie du serveur abandonnée (retirée de sa liste, fichiers gardés là-bas) : la session d'ici redevient utilisable
  route('POST', /^\/api\/serverlink\/(\w+)\/forget$/, guard(once(async s => {
    const o = s.onServer;
    if (o?.born) { await dropBorn(s); return {}; }
    if (o) await call('POST', `/api/server/work/${o.id}/done`, { body: '{}' }).catch(e => { if (e.code !== 404) throw e; }); // déjà partie de là-bas : rien à retirer
    delete s.onServer; delete s.sendKey; delete s.awayOn; show(s);
    return {};
  })));
};
Object.assign(module.exports, { reposOf, copyRepo, readReturn, spaceOf });
module.exports.isRefusal = isRefusal;
