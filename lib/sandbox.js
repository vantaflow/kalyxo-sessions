'use strict';
// Bac à sable des sessions partagées (chantier bac-a-sable, docs/chantiers/bac-a-sable/conception.md D-3 à D-6, D-10) :
// module pur qui calcule, pour une session partagée, le mode d'isolation, l'environnement en liste blanche, les
// réglages de Claude Code (--settings) et les arguments nettoyés. Aucun branchement ici (server.js : S-03).

const fs = require('node:fs');
const path = require('node:path');
const { CMD_NAME } = require('./envintel');
const { pickEnv } = require('./proc');

const MIN_CLAUDE = Object.freeze([2, 1, 257]); // première version avec le bac à sable complet (D-10)
const MODE_TTL = 5 * 60e3;

// ---- chemins (plateforme simulée possible) ----
const P = platform => (platform === 'win32' ? path.win32 : path.posix);
// clé de comparaison : chemin résolu, sans casse sous Windows et macOS (systèmes de fichiers insensibles par défaut)
function pathKey(p, platform) {
  const k = P(platform).resolve(p);
  return platform === 'win32' || platform === 'darwin' ? k.toLowerCase() : k;
}
// a est b ou en dessous
function isUnder(a, b, platform) {
  const ka = pathKey(a, platform), kb = pathKey(b, platform), sep = P(platform).sep;
  return ka === kb || ka.startsWith(kb.endsWith(sep) ? kb : kb + sep);
}
function needData(data, platform) {
  if (typeof data !== 'string' || !data || !P(platform).isAbsolute(data)) throw new TypeError('sandbox : dossier DATA absolu obligatoire');
}

// PATH d'une session partagée : dossiers absolus seulement, jamais DATA ni dessous ; ordre gardé
function sharedPath(pathStr, { platform = process.platform, data } = {}) {
  needData(data, platform);
  const sep = platform === 'win32' ? ';' : ':';
  return String(pathStr || '').split(sep).filter(d => d && P(platform).isAbsolute(d) && !isUnder(d, data, platform)).join(sep);
}

// ---- mode d'isolation (D-10) ----
// programme exécutable du nom donné dans l'un des dossiers (synchrone : D-10 veut un résultat sans attente)
function onPathSync(name, { dirs, platform = process.platform } = {}) {
  if (typeof name !== 'string' || !CMD_NAME.test(name) || !Array.isArray(dirs)) return false;
  const win = platform === 'win32', exts = win ? ['.exe', '.cmd', '.bat'] : [''];
  return dirs.filter(d => typeof d === 'string' && d && P(platform).isAbsolute(d)).some(d => exts.some(ext => runnable(path.join(d, name + ext), win)));
}
function runnable(file, win) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!win) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; } // absent ou non exécutable
}
function atLeast(v, min) {
  const i = min.findIndex((m, n) => (v[n] || 0) !== m);
  return i < 0 || (v[i] || 0) > min[i];
}
const defaultVersionOf = bin => require('./config').claudeVersion(bin); // paresseux : lib/config.js a des effets de bord
let modeCache = new Map();
function clearModeCache() { modeCache = new Map(); }
// 'sandbox' seulement si le bac à sable de Claude Code peut vraiment tourner ; sinon 'confirm' (gardé MODE_TTL)
function isolationMode({ bin, platform = process.platform, env = process.env, data, now = Date.now(), versionOf = defaultVersionOf, onPath = onPathSync } = {}) {
  needData(data, platform);
  if (platform !== 'darwin' && platform !== 'linux') return 'confirm';
  let v = null;
  try { v = versionOf(bin); } catch { v = null; }
  if (!Array.isArray(v) || !atLeast(v, MIN_CLAUDE)) return 'confirm';
  if (platform === 'darwin') return 'sandbox';
  // la version lue entre dans la clé : un binaire remplacé n'hérite pas du résultat (SEC-7)
  const PATH = env.PATH;
  const key = [platform, bin, v.join('.'), data, PATH].join('|');
  const hit = modeCache.get(key);
  if (hit && now - hit.at < MODE_TTL) return hit.mode;
  const dirs = sharedPath(PATH, { platform, data }).split(':').filter(Boolean);
  const mode = onPath('bwrap', { dirs, platform }) && onPath('socat', { dirs, platform }) ? 'sandbox' : 'confirm';
  modeCache.set(key, { mode, at: now });
  return mode;
}

// ---- environnement (D-6) ----
// seul endroit de la liste : variables masquées aux commandes en mode sandbox (plus toute ANTHROPIC_* transmise)
const SECRET_ENV = Object.freeze(['CSM_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']);
// liste blanche (noms en majuscules, comparés sans casse) ; LC_* et ANTHROPIC_* ajoutés par motif
const ENV_ALLOW = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'TZ', 'TMPDIR',
  'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR']);
for (const m of ['add', 'delete', 'clear']) Object.defineProperty(ENV_ALLOW, m, { value() { throw new TypeError('ENV_ALLOW est figée'); } });
Object.freeze(ENV_ALLOW);
const ENV_PATTERN = /^(LC_|ANTHROPIC_)/i;
const SESSION_ID = /^[0-9a-f]{12}$/;

// caches d'outils propres à la session, sous le dossier temporaire
function sessionCacheDir({ id, tmpBase, platform = process.platform } = {}) {
  if (typeof id !== 'string' || !SESSION_ID.test(id)) throw new Error('sandbox : id de session invalide');
  if (typeof tmpBase !== 'string' || !P(platform).isAbsolute(tmpBase)) throw new Error('sandbox : dossier temporaire absolu obligatoire');
  return P(platform).join(tmpBase, `csm-collab-${id}`, 'cache');
}
// dossier temporaire de Claude Code propre à la session (CLAUDE_CODE_TMPDIR). Court exprès : au-delà d'une trentaine de caractères, Claude Code revient sans le dire
// à /tmp/claude-<uid>, commun à toutes les sessions (essai réel S-06). '' sous Windows (pas de bac à sable)
function sessionTmpDir({ id, platform = process.platform } = {}) {
  if (typeof id !== 'string' || !SESSION_ID.test(id)) throw new Error('sandbox : id de session invalide');
  if (platform === 'win32') return '';
  return (platform === 'darwin' ? '/private/tmp' : '/tmp') + '/ky-' + id;
}
// dossiers temporaires communs, fermés en entier : autres sessions Claude (claude-<uid>), autres sessions partagées (ky-<id>), applications
const TMP_ROOTS = Object.freeze(['/tmp', '/private/tmp']);
// environnement neuf d'une session partagée : jamais tout process.env (l'entrée n'est pas modifiée)
function sharedEnv({ base, id, port, token, platform = process.platform, data, tmpBase } = {}) {
  needData(data, platform);
  const cache = sessionCacheDir({ id, tmpBase, platform });
  if (isUnder(tmpBase, data, platform)) throw new Error('sandbox : dossier temporaire sous DATA');
  const env = pickEnv(base, ENV_ALLOW);
  for (const [k, v] of Object.entries(base || {})) if (v != null && ENV_PATTERN.test(k)) env[k] = v;
  for (const k of Object.keys(env)) if (/^path$/i.test(k)) env[k] = sharedPath(env[k], { platform, data });
  Object.assign(env, {
    CSM_ID: id, CSM_PORT: String(port), CSM_TOKEN: token, CSM_MCP_COLLAB: '1',
    XDG_CACHE_HOME: cache, npm_config_cache: P(platform).join(cache, 'npm'),
  });
  return env;
}
// noms des secrets présents (pour credentials.envVars), triés
function secretNames(env) {
  const out = new Set();
  for (const [k, v] of Object.entries(env || {})) {
    if (v == null) continue;
    const u = k.toUpperCase();
    if (SECRET_ENV.includes(u) || u.startsWith('ANTHROPIC_')) out.add(k);
  }
  return [...out].sort((a, b) => (a < b ? -1 : 1)); // sans doublon : ordre des codes, le même partout
}

// ---- réglages (D-3, D-4, D-5) ----
// chemin absolu → forme des règles de permission (« //chemin », Windows « //c/… ») ; métacaractères de motif échappés
const GLOB_CHARS = /[\\*?[\]{}()]/g;
function ruleAbs(p, platform = process.platform) {
  if (typeof p !== 'string' || !p) throw new TypeError('sandbox : chemin absolu attendu');
  if ([...p].some(c => c.codePointAt(0) < 0x20)) throw new Error('sandbox : caractère de contrôle dans un chemin de règle');
  const esc = seg => seg.replace(GLOB_CHARS, String.raw`\$&`);
  if (platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(p)) throw new TypeError('sandbox : chemin Windows absolu (lecteur) attendu');
    const r = path.win32.resolve(p);
    return `//${r[0].toLowerCase()}/${r.slice(3).split('\\').filter(Boolean).map(esc).join('/')}`;
  }
  if (!path.posix.isAbsolute(p)) throw new TypeError('sandbox : chemin absolu attendu');
  return '/' + esc(path.posix.resolve(p));
}
// liste sans doublon (clé de chemin de la plateforme), ordre de première apparition
function uniquePaths(list, platform) {
  const seen = new Set(), out = [];
  for (const p of list) {
    if (typeof p !== 'string' || !p) continue;
    const k = pathKey(p, platform);
    if (!seen.has(k)) { seen.add(k); out.push(p); }
  }
  return out;
}
// chemins et leurs chemins réels (dossier atteint par un lien : macOS /var → /private/var, Linux /home en lien)
const withReal = (list, realpath) => list.flatMap(p => (typeof p === 'string' && p ? [p, realpath(p)] : []));
// dossiers refusés à Read / Edit dans les deux modes (D-5), chemins réels compris
function deniedDirs({ platform, home, data, share, configDir, realpath }) {
  const J = P(platform).join, homes = uniquePaths(withReal([home], realpath), platform);
  return uniquePaths(withReal([data, share, ...homes.flatMap(h => [J(h, 'CSM Partage'), J(h, 'Kalyxo Drive'), J(h, '.ssh'), J(h, '.claude')]), configDir], realpath), platform);
}
const ASK_CONFIRM = Object.freeze(['Bash', 'PowerShell', 'WebFetch']);
const ASK_SANDBOX = Object.freeze(['WebFetch']); // WebFetch tourne hors du bac à sable : toujours demandé (SEC-6)
const WEB_LOCAL = Object.freeze(['127.0.0.1', 'localhost', 'localhost.', '[::1]', '0.0.0.0']);
// outils d'envoi vers les autres sessions de Claude Code du propriétaire (revue sécurité S-03, à vérifier 1) : refusés
// et outils qui programment une demande pour plus tard : elle pourrait partir une fois le partage fini, hors du bac à sable
const CROSS_SESSION = Object.freeze(['SendMessage', 'CronCreate', 'ScheduleWakeup', 'RemoteTrigger']);
// fichiers du projet qui font exécuter du code ou changent les réglages hors du bac à sable : jamais écrits par la session
// [chemin relatif, dossier ?]
const PROJECT_SENSITIVE = Object.freeze([['.claude', true], ['.mcp.json', false], ['.git/hooks', true], ['.git/config', false],
  ['.git/commondir', false], ['.git/config.worktree', false], ['.git/modules', true],
  // consignes relues par les sessions suivantes du dossier, avec tous leurs droits
  ['CLAUDE.md', false], ['CLAUDE.local.md', false]]);
// « .git » fichier (worktree, sous-module) ou absent : jamais écrit, il désignerait un autre dépôt, dont la configuration fait lancer
// des programmes au git de Kalyxo, hors du bac à sable (revue S-04, H2)
const sensitiveOf = (project, lstat, J) => { const git = lstat(J(project, '.git')); return git?.isDirectory() ? PROJECT_SENSITIVE : [...PROJECT_SENSITIVE, ['.git', false]]; };
// volumes et montages (D-3)
const VOLUMES = Object.freeze({ darwin: ['/Volumes'], linux: ['/mnt', '/media', '/run/media'], win32: [] });
// dossiers cachés de premier niveau sensibles : rien dessous n'est ouvert
const SENSITIVE_TOP = new Set(['.ssh', '.claude', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config']);
// noms des dossiers d'outils du PATH ouverts en lecture (SEC-1)
const TOOL_NAMES = new Set(['bin', 'sbin', 'shims']);
const defaultLstat = p => { try { return fs.lstatSync(p); } catch { return null; } };
const defaultRealpath = p => { try { return fs.realpathSync.native(p); } catch { return null; } };
// <common>/worktrees/<n>/gitdir lus (chemins résolus) ; [] si absents
function defaultGitdirs(common) {
  const wt = path.join(common, 'worktrees');
  let names;
  try { names = fs.readdirSync(wt); } catch { return []; }
  const out = [];
  for (const n of names) {
    const dir = path.join(wt, n);
    try { out.push(path.resolve(dir, fs.readFileSync(path.join(dir, 'gitdir'), 'utf8').trim())); } catch { /* entrée illisible : ignorée */ }
  }
  return out;
}
// a est b, en dessous ou au-dessus
const touches = (one, other, platform) => [[one, other], [other, one]].some(([x, y]) => isUnder(x, y, platform));
function needHome(home, platform) {
  if (typeof home !== 'string' || !P(platform).isAbsolute(home)) throw new TypeError('sandbox : dossier personnel absolu obligatoire');
}
// projet à ne pas ouvrir en lecture : dossier personnel ou au-dessus, ou qui touche DATA, le partage, ~/.ssh, ~/.claude
function projectTooWide({ platform = process.platform, home, data, share = '', cwd, configDir = '', realpath = defaultRealpath } = {}) {
  needData(data, platform); needHome(home, platform);
  if (typeof cwd !== 'string' || !P(platform).isAbsolute(cwd)) return true;
  const roots = deniedDirs({ platform, home, data, share, configDir, realpath }), homes = uniquePaths(withReal([home], realpath), platform);
  return [cwd, realpath(cwd)].filter(Boolean).some(c => homes.some(h => isUnder(h, c, platform)) || roots.some(r => touches(c, r, platform)));
}
// SEC-2 : dossier git commun (et son chemin réel) sous le projet, ou dépôt dont un worktree enregistré est ce projet ; sinon []
function gitDirsAllowed({ platform, projects, gitCommonDir, realpath, gitdirsOf }) {
  if (!projects.length || typeof gitCommonDir !== 'string' || !P(platform).isAbsolute(gitCommonDir)) return [];
  const dotgits = new Set(projects.map(p => pathKey(P(platform).join(p, '.git'), platform)));
  const registered = c => { try { return gitdirsOf(c).some(g => typeof g === 'string' && dotgits.has(pathKey(g, platform))); } catch { return false; } };
  const ok = c => projects.some(p => isUnder(c, p, platform)) || registered(c);
  if (!ok(gitCommonDir)) return [];
  const r = realpath(gitCommonDir);
  if (!r) return [gitCommonDir]; // absent : rien à lire
  return ok(r) ? [gitCommonDir, r] : []; // lien vers un autre dépôt : rien d'ouvert (B3)
}
// SEC-1 : dossiers d'outils du PATH (voir toolDirsOf) ; un dossier dont le chemin réel est refusé l'est aussi
function pathToolDirs({ platform, home, data, pathStr, roots, realpath }) {
  const toolDirs = toolDirsOf({ platform, home, roots });
  const sep = platform === 'win32' ? ';' : ':', out = [];
  for (const dir of sharedPath(pathStr, { platform, data }).split(sep).filter(Boolean)) {
    if (!isUnder(dir, home, platform)) continue; // hors du dossier personnel : déjà lisible
    const own = toolDirs(dir);
    if (!own) continue;
    const r = realpath(dir);
    const moved = r && pathKey(r, platform) !== pathKey(dir, platform) && isUnder(r, home, platform);
    const real = moved ? toolDirs(r) : [];
    if (real) out.push(...own, ...real);
  }
  return out;
}
// dossier exact nommé bin / sbin / shims sous le dossier personnel, jamais sensible ni touchant un dossier refusé,
// plus son parent s'il est à plus de deux niveaux sous le dossier personnel (installation d'un runtime) ; null sinon
function toolDirsOf({ platform, home, roots }) {
  const Px = P(platform), ci = platform === 'win32' || platform === 'darwin';
  const hd = Px.resolve(home).split(Px.sep).filter(Boolean).length;
  const segs = p => Px.resolve(p).split(Px.sep).filter(Boolean).map(x => (ci ? x.toLowerCase() : x));
  const safe = p => isUnder(p, home, platform) && pathKey(p, platform) !== pathKey(home, platform)
    && !SENSITIVE_TOP.has(segs(p)[hd]) && !roots.some(r => touches(p, r, platform));
  return p => {
    if (!safe(p) || !TOOL_NAMES.has(segs(p).at(-1))) return null;
    const parent = Px.dirname(p);
    return segs(parent).length - hd > 2 && safe(parent) ? [p, parent] : [p];
  };
}
// dossiers ouverts en lecture malgré denyRead du dossier personnel (D-3) ; un allowRead l'emporte sur denyRead :
// aucune entrée ne touche DATA, le partage, ~/.ssh ni ~/.claude, ni n'englobe le dossier personnel
function allowReadDirs({ platform = process.platform, home, data, share = '', cwd, gitCommonDir, pathStr = '', configDir = '', realpath = defaultRealpath, gitdirsOf = defaultGitdirs } = {}) {
  needData(data, platform); needHome(home, platform);
  const Px = P(platform);
  const roots = deniedDirs({ platform, home, data, share, configDir, realpath }), homes = uniquePaths(withReal([home], realpath), platform);
  const wide = projectTooWide({ platform, home, data, share, cwd, configDir, realpath });
  const projects = wide ? [] : uniquePaths([cwd, realpath(cwd)], platform);
  const list = [
    ...projects,
    ...gitDirsAllowed({ platform, projects, gitCommonDir, realpath, gitdirsOf }),
    ...homes.flatMap(h => ['ignore', 'attributes'].map(f => Px.join(h, '.config', 'git', f))), // réglages : gitConfigs ; jamais ~/.config/git/credentials (M2)
    ...pathToolDirs({ platform, home, data, pathStr, roots, realpath }),
  ];
  return uniquePaths(list, platform)
    .filter(p => Px.isAbsolute(p) && !homes.some(h => isUnder(h, p, platform)) && !roots.some(r => touches(p, r, platform)));
}
// Réglages git de l'utilisateur : ~/.gitconfig, ~/.config/git/config et les fichiers qu'ils incluent (sans eux git refuse de démarrer).
// read : à ouvrir ; inProject : ceux que la session pourrait changer (à protéger en écriture) ; safe : false si l'un des deux réglages
// principaux contient un accès (jeton dans une adresse, en-tête, mot de passe) : aucun n'est alors ouvert, git tourne sans eux
const GIT_SECRET = /extraheader|authorization|PRIVATE KEY|(?:passw(?:or)?d|pass|token)[ \t]*=|:\/\/[^\s/@]+@/i;
// chemins « path = » des sections [include] et [includeIf …]
function includePaths(text) {
  const out = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    const l = line.trim();
    if (l.startsWith('[')) { inside = /^\[include(if\s|\])/i.test(l); continue; }
    const [key, ...rest] = l.split('=');
    if (inside && rest.length && key.trim().toLowerCase() === 'path') out.push(rest.join('=').trim().replaceAll('"', ''));
  }
  return out;
}
function gitConfigs({ platform = process.platform, home, data, share = '', configDir = '', cwd = '', realpath = defaultRealpath, readFile = f => fs.readFileSync(f, 'utf8'), lstat = defaultLstat } = {}) {
  const Px = P(platform), roots = deniedDirs({ platform, home, data, share, configDir, realpath }), own = Px.join(home, '.config', 'git'), projects = projectSensitive({ platform, cwd, realpath });
  const text = f => { try { return readFile(f); } catch { return ''; } };
  const homes = uniquePaths(withReal([home], realpath), platform), inProject = [];
  const topOf = p => { const h = homes.find(x => isUnder(p, x, platform)); return h && Px.relative(h, p).split(Px.sep)[0]; };
  const fine = p => !!topOf(p) && !roots.some(r => touches(p, r, platform)) && (!SENSITIVE_TOP.has(topOf(p)) || isUnder(p, own, platform)) && !/credential/i.test(Px.basename(p));
  // fichier ordinaire, hors des dossiers sensibles et du projet, chemin réel compris
  const usable = f => {
    const real = realpath(f);
    if (!real || !lstat(real)?.isFile?.()) return [];
    if ([f, real].some(p => projects.some(d => isUnder(p, d, platform)))) { inProject.push(f, real); return []; }
    return [f, real].every(fine) ? [f, real] : [];
  };
  const main = [Px.join(home, '.gitconfig'), Px.join(own, 'config')], opened = main.map(usable);
  if (main.some(f => GIT_SECRET.test(text(f)))) return { read: [], inProject: uniquePaths(inProject, platform), safe: false };
  const included = main.flatMap(f => includePaths(text(f)).map(v => (v.startsWith('~/') ? Px.join(home, v.slice(2)) : Px.resolve(Px.dirname(f), v))));
  const read = [...opened.flat(), ...included.map(usable).filter(l => l.length && !GIT_SECRET.test(text(l[1]))).flat()];
  return { read: uniquePaths(read, platform), inProject: uniquePaths(inProject, platform), safe: true };
}
// CLAUDE_CONFIG_DIR de l'environnement produit (nom sans casse sous Windows) ; absolu obligatoire
function configDirOf(env, platform) {
  const k = Object.keys(env).find(n => (platform === 'win32' ? /^claude_config_dir$/i : /^CLAUDE_CONFIG_DIR$/).test(n));
  const v = k === undefined ? '' : env[k];
  if (v == null || v === '') return '';
  if (typeof v !== 'string' || !P(platform).isAbsolute(v)) throw new Error('sandbox : CLAUDE_CONFIG_DIR absolu attendu');
  return v;
}
// fichiers sensibles du projet (et de son chemin réel), refusés en écriture
function projectSensitive({ platform, cwd, realpath }) {
  if (typeof cwd !== 'string' || !P(platform).isAbsolute(cwd)) return [];
  return uniquePaths([cwd, realpath(cwd)], platform);
}
// réglages --settings d'une session partagée ; mode 'sandbox' ou 'confirm' ; env = environnement produit par sharedEnv
function sharedSettings(mode, opts = {}) {
  const { platform = process.platform, home, data, share = '', cwd, env, realpath = defaultRealpath, lstat = defaultLstat, tmpDirs = [], tmpBase = '', cacheRoot = '', ownTmp = '' } = opts;
  if (mode !== 'sandbox' && mode !== 'confirm') throw new Error('sandbox : mode inconnu');
  needData(data, platform);
  needHome(home, platform);
  if (!env || typeof env !== 'object') throw new TypeError('sandbox : environnement de la session obligatoire');
  const configDir = configDirOf(env, platform), secrets = secretNames(env); // SEC-4 : jamais laissés à l'appelant
  const J = P(platform).join, projects = projectSensitive({ platform, cwd, realpath });
  const deny = deniedDirs({ platform, home, data, share, configDir, realpath }).flatMap(d => { const r = ruleAbs(d, platform); return [`Read(${r}/**)`, `Edit(${r}/**)`]; });
  for (const p of projects) {
    const r = ruleAbs(p, platform);
    // puis mêmes fichiers dans un sous-dossier, relus par une session ouverte là ; pas tout .git : Claude Code étend ces règles au bac à sable, un commit y serait refusé (outils de modification ; les commandes restent demandées ou isolées)
    deny.push(...sensitiveOf(p, lstat, J).map(([f, dir]) => `Edit(${r}/${f}${dir ? '/**' : ''})`),
      ...['.claude/**', '.mcp.json', 'CLAUDE.md', 'CLAUDE.local.md', '.git/config', '.git/hooks/**'].map(f => `Edit(${r}/**/${f})`));
  }
  deny.push(...WEB_LOCAL.map(d => `WebFetch(domain:${d})`), ...CROSS_SESSION);
  const permissions = { defaultMode: 'default', disableBypassPermissionsMode: 'disable', disableAutoMode: 'disable', blockReadsOutsideWorkingDirectories: true, deny };
  if (mode === 'confirm') return { permissions: { ...permissions, ask: [...ASK_CONFIRM] } };
  const shares = uniquePaths(withReal([share, J(home, 'CSM Partage'), J(home, 'Kalyxo Drive')], realpath), platform), own = withReal([data, ...tmpDirs], realpath); // tmpDirs : fichiers collés dans les autres sessions, état de Kalyxo (M3)
  const volumes = VOLUMES[platform] || VOLUMES.linux;
  // essai réel S-06 : dossiers temporaires des autres sessions Claude ; sous macOS, aussi ceux des applications et le trousseau système
  const others = platform === 'win32' ? [] : TMP_ROOTS, system = platform === 'darwin' ? [...withReal([tmpBase], realpath), '/Library/Keychains'] : [];
  // seules parties rouvertes : caches et dossier temporaire de la session. Chemin réel du dossier parent seulement : la session pourrait
  // remplacer le sien par un lien vers un dossier fermé
  const denied = deniedDirs({ platform, home, data, share, configDir, realpath });
  const reopen = p => (p ? uniquePaths([p, J(realpath(P(platform).dirname(p)) || P(platform).dirname(p), P(platform).basename(p))], platform).filter(d => !denied.some(r => touches(d, r, platform))) : []);
  const cache = reopen(cacheRoot), git = gitConfigs({ ...opts, platform, share, configDir, realpath, lstat });
  const projectFiles = projects.flatMap(p => sensitiveOf(p, lstat, J).map(([f]) => J(p, ...f.split('/'))));
  return {
    permissions: { ...permissions, ask: [...ASK_SANDBOX] },
    sandbox: {
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
      network: { allowedDomains: [], allowLocalBinding: false, allowAllUnixSockets: false },
      filesystem: {
        denyRead: uniquePaths([...withReal([home], realpath), ...own, ...shares, ...volumes, ...others, ...system], platform),
        denyWrite: uniquePaths([...own, ...shares, ...volumes, ...projectFiles, ...git.inProject], platform), // jamais le dossier personnel (preuves/S-02/experience-ecriture.md)
        allowRead: uniquePaths([...allowReadDirs({ ...opts, configDir, realpath }), ...git.read, ...cache, ...reopen(ownTmp)], platform),
        ...(cache.length ? { allowWrite: uniquePaths(cache, platform) } : {}),
      },
      credentials: { envVars: secrets.map(name => ({ name, mode: 'deny' })) },
    },
  };
}

// ---- conversation d'une session partagée (D-8) ----
const CLAUDE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// la conversation id existe-t-elle dans le dossier de Claude Code de ce projet ? Fichier ordinaire seulement : un lien posé par une
// commande de la session ne désigne pas la conversation d'un autre projet
function conversationInProject({ projects, cwd, id, realpath = defaultRealpath, lstat = defaultLstat } = {}) {
  if (typeof id !== 'string' || !CLAUDE_UUID.test(id) || typeof cwd !== 'string' || !cwd) return false;
  return [...new Set([cwd, realpath(cwd)].filter(Boolean))].some(d => {
    const dir = path.join(projects, d.replace(/[^a-zA-Z0-9]/g, '-'));
    return !!lstat(dir)?.isDirectory() && !!lstat(path.join(dir, `${id}.jsonl`))?.isFile();
  });
}

// ---- arguments (D-5, SEC-3, SEC-5) ----
// liste blanche d'une session partagée : tout le reste est retiré, « -- » et la suite compris ; CSM ajoute ses options (S-03)
const ARG_FLAG = new Set(['--verbose']);
const ARG_ONE = new Set(['--model', '--fallback-model', '--effort', '--append-system-prompt']);

// copie des seules options permises ; une valeur absente ou qui commence par « - » retire l'option sans avaler la suivante
function stripArgs(args) {
  const all = Array.isArray(args) ? args.map(String) : [], end = all.indexOf('--'), list = end < 0 ? all : all.slice(0, end), out = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i], eq = a.indexOf('='), next = list[i + 1];
    if (ARG_FLAG.has(a) || (a.startsWith('--') && eq > 0 && ARG_ONE.has(a.slice(0, eq)))) out.push(a);
    else if (ARG_ONE.has(a) && next !== undefined && !next.startsWith('-')) { out.push(a, next); i++; }
  }
  return out;
}

module.exports = {
  MIN_CLAUDE, MODE_TTL, SECRET_ENV, ENV_ALLOW, onPathSync, isolationMode, clearModeCache, sharedPath, sessionCacheDir, sessionTmpDir, gitConfigs, sharedEnv,
  secretNames, ruleAbs, allowReadDirs, projectTooWide, sharedSettings, stripArgs, CLAUDE_UUID, conversationInProject,
};
