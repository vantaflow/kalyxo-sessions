'use strict';
// Bac à sable des sessions partagées (lib/sandbox.js) : module pur, plateformes simulées (chantier bac-a-sable, S-02).
// Uniquement des valeurs factices : jamais process.env comme base, jamais une valeur de secret affichée.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/sandbox');

// ---- critère 5 : arguments de session nettoyés (liste blanche, SEC-3 + SEC-5) ----
test('critère 5 / SEC-3 : stripArgs garde seulement la liste blanche, deux formes, ordre gardé', () => {
  const keep = ['--model', 'opus', '--fallback-model', 'sonnet', '--effort', 'high', '--append-system-prompt', 'Sois bref.', '--verbose'];
  assert.deepEqual(S.stripArgs(keep), keep);
  assert.deepEqual(S.stripArgs(['--model=opus', '--effort=high', '--fallback-model=sonnet', '--append-system-prompt=x y', '--verbose']),
    ['--model=opus', '--effort=high', '--fallback-model=sonnet', '--append-system-prompt=x y', '--verbose']);
  // anciennes options de permission : toujours retirées, avec leur valeur
  const cases = [
    [['--dangerously-skip-permissions', '--model', 'opus'], ['--model', 'opus']],
    [['--permission-mode', 'bypassPermissions', '--verbose'], ['--verbose']],
    [['--permission-mode=bypassPermissions', '--verbose'], ['--verbose']],
    [['--settings', '/x.json', '--verbose'], ['--verbose']],
    [['--settings={"a":1}', '--verbose'], ['--verbose']],
    [['--allowedTools', 'Bash', 'Edit', '--model', 'x'], ['--model', 'x']],
    [['--allowed-tools=Bash', '--model', 'x'], ['--model', 'x']],
    [['--add-dir', '/a', '/b', '--model', 'x'], ['--model', 'x']],
    [['--plugin-dir', '/p', '--model', 'x'], ['--model', 'x']],
    [['--mcp-config', '/m.json', '--model', 'x'], ['--model', 'x']],
  ];
  for (const [input, want] of cases) assert.deepEqual(S.stripArgs(input), want, input.join(' '));
});

test('SEC-3 : options hors liste blanche retirées (constat de la revue), arguments libres compris', () => {
  const bad = [['--plugin-url', 'https://x'], ['--agents', '{"a":{}}'], ['--debug-file', '/tmp/x'], ['--setting-sources', 'project'],
    ['--remote-control'], ['--chrome'], ['--ide'], ['--resume', 'abc'], ['--fork-session'], ['--allow-dangerously-skip-permissions'],
    ['--cloud'], ['--teleport', 'x'], ['--bg'], ['-c'], ['-r'], ['-p'], ['bonjour'], ['--modelx', 'y'], ['--verbose=1']];
  for (const b of bad) assert.deepEqual(S.stripArgs(['--model', 'x', ...b, '--verbose']), ['--model', 'x', '--verbose'], b.join(' '));
});

test('SEC-3 : valeur manquante ou qui commence par « - » → option retirée sans avaler la suivante', () => {
  assert.deepEqual(S.stripArgs(['--verbose', '--model']), ['--verbose']);
  assert.deepEqual(S.stripArgs(['--model', '--verbose']), ['--verbose']);
  assert.deepEqual(S.stripArgs(['--model', '--dangerously-skip-permissions', '--effort', 'low']), ['--effort', 'low']);
  assert.deepEqual(S.stripArgs(['--append-system-prompt', '-x']), []);
  assert.deepEqual(S.stripArgs(['--verbose', 'texte']), ['--verbose']);
});

test('SEC-5 : « -- » et toute la suite retirés ; entrée intacte ; undefined → []', () => {
  assert.deepEqual(S.stripArgs(['--model', 'x', '--', '--settings', '/x.json']), ['--model', 'x']);
  assert.deepEqual(S.stripArgs(['--', '--model', 'x']), []);
  const input = ['--dangerously-skip-permissions', '--add-dir', '/a', '--model', 'x'];
  const copy = [...input];
  const out = S.stripArgs(input);
  assert.deepEqual(input, copy);
  assert.notEqual(out, input);
  assert.deepEqual(S.stripArgs(undefined), []);
  assert.deepEqual(S.stripArgs([]), []);
});

// ---- critère 1 : mode d'isolation ----
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const IS_WIN = process.platform === 'win32';
const tmp = name => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  test.after?.(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const exe = (dir, name, mode = 0o700) => { const f = path.join(dir, name); fs.writeFileSync(f, ''); fs.chmodSync(f, mode); return f; };
const NEW = () => [2, 1, 353], OLD = () => [2, 1, 256], NONE = () => null;
// recherche simulée : noms présents
const has = (...names) => { const calls = []; const f = (n, o) => { calls.push([n, o]); return names.includes(n); }; f.calls = calls; return f; };
const modeOf = (o) => { S.clearModeCache(); return S.isolationMode({ bin: '/x/claude', env: { PATH: '/usr/bin' }, data: '/d/csm', now: 0, ...o }); };

test('critère 1 : constantes', () => {
  assert.deepEqual([...S.MIN_CLAUDE], [2, 1, 257]);
  assert.ok(Object.isFrozen(S.MIN_CLAUDE));
  assert.equal(S.MODE_TTL, 5 * 60e3);
});

test('critère 1 : macOS → sandbox si Claude Code ≥ 2.1.257, sinon confirm', () => {
  assert.equal(modeOf({ platform: 'darwin', versionOf: NEW, onPath: has() }), 'sandbox');
  assert.equal(modeOf({ platform: 'darwin', versionOf: () => [2, 1, 257], onPath: has() }), 'sandbox');
  assert.equal(modeOf({ platform: 'darwin', versionOf: () => [3, 0, 0], onPath: has() }), 'sandbox');
  assert.equal(modeOf({ platform: 'darwin', versionOf: OLD }), 'confirm');
  assert.equal(modeOf({ platform: 'darwin', versionOf: () => [2, 0, 999] }), 'confirm');
  assert.equal(modeOf({ platform: 'darwin', versionOf: () => [1, 9, 999] }), 'confirm');
  assert.equal(modeOf({ platform: 'darwin', versionOf: NONE }), 'confirm');
  assert.equal(modeOf({ platform: 'darwin', versionOf: () => { throw new Error('x'); } }), 'confirm');
});

test('critère 1 : Linux → sandbox seulement avec bwrap ET socat dans le PATH', () => {
  assert.equal(modeOf({ platform: 'linux', versionOf: NEW, onPath: has('bwrap', 'socat') }), 'sandbox');
  assert.equal(modeOf({ platform: 'linux', versionOf: NEW, onPath: has('bwrap') }), 'confirm');
  assert.equal(modeOf({ platform: 'linux', versionOf: NEW, onPath: has('socat') }), 'confirm');
  assert.equal(modeOf({ platform: 'linux', versionOf: OLD, onPath: has('bwrap', 'socat') }), 'confirm');
  assert.equal(modeOf({ platform: 'linux', versionOf: NONE, onPath: has('bwrap', 'socat') }), 'confirm');
  // la recherche se fait dans le PATH sans les dossiers de DATA
  const look = has('bwrap', 'socat');
  modeOf({ platform: 'linux', versionOf: NEW, onPath: look, env: { PATH: '/usr/bin:/d/csm/bin:/opt/b' } });
  assert.deepEqual(look.calls[0][1], { dirs: ['/usr/bin', '/opt/b'], platform: 'linux' });
});

test('critère 1 : Windows et plateforme inconnue → confirm, sans recherche', () => {
  const look = has('bwrap', 'socat');
  let asked = 0;
  assert.equal(modeOf({ platform: 'win32', versionOf: () => { asked++; return [9, 9, 9]; }, onPath: look }), 'confirm');
  assert.equal(look.calls.length, 0);
  assert.equal(asked, 0);
  assert.equal(modeOf({ platform: 'freebsd', versionOf: NEW, onPath: look }), 'confirm');
});

test('critère 1 : data obligatoire', () => {
  S.clearModeCache();
  assert.throws(() => S.isolationMode({ bin: '/x/claude', platform: 'darwin', env: {}, versionOf: NEW }), TypeError);
});

test('critère 1 : résultat gardé 5 minutes', () => {
  S.clearModeCache();
  const look = has('bwrap', 'socat');
  const o = { bin: '/x/claude', platform: 'linux', env: { PATH: '/usr/bin' }, data: '/d/csm', versionOf: NEW, onPath: look };
  const n = () => look.calls.length / 2; // deux recherches (bwrap, socat) par détection
  assert.equal(S.isolationMode({ ...o, now: 1000 }), 'sandbox');
  assert.equal(S.isolationMode({ ...o, now: 1000 + S.MODE_TTL - 1 }), 'sandbox');
  assert.equal(n(), 1);
  assert.equal(S.isolationMode({ ...o, now: 1000 + S.MODE_TTL }), 'sandbox');
  assert.equal(n(), 2);
  // autre binaire ou autre PATH : nouvelle détection
  S.isolationMode({ ...o, bin: '/y/claude', now: 2000 });
  S.isolationMode({ ...o, env: { PATH: '/bin' }, now: 2000 });
  assert.equal(n(), 4);
  S.clearModeCache();
  S.isolationMode({ ...o, now: 2000 });
  assert.equal(n(), 5);
});

test('SEC-7 : la version lue entre dans la clé du cache', () => {
  S.clearModeCache();
  let v = [2, 1, 300];
  const o = { bin: '/x/claude', platform: 'darwin', env: { PATH: '/usr/bin' }, data: '/d/csm', versionOf: () => v, onPath: has() };
  assert.equal(S.isolationMode({ ...o, now: 0 }), 'sandbox');
  v = [2, 1, 200]; // binaire remplacé par une version trop ancienne, dans les 5 minutes
  assert.equal(S.isolationMode({ ...o, now: 1 }), 'confirm');
  v = null;
  assert.equal(S.isolationMode({ ...o, now: 2 }), 'confirm');
  v = [2, 1, 300];
  assert.equal(S.isolationMode({ ...o, now: 3 }), 'sandbox');
  // Linux : version changée → nouvelle recherche de bwrap / socat
  S.clearModeCache();
  const look = has('bwrap', 'socat');
  const L = { ...o, platform: 'linux', onPath: look };
  S.isolationMode({ ...L, now: 0 });
  v = [2, 1, 301];
  S.isolationMode({ ...L, now: 1 });
  assert.equal(look.calls.length, 4);
});

test('critère 1 : onPathSync — exécutable réel, droits, DATA, noms invalides', { skip: IS_WIN && 'droits POSIX' }, () => {
  const a = tmp('sbx-path-'), b = tmp('sbx-path-');
  exe(a, 'bwrap'); exe(b, 'socat'); exe(a, 'lecture', 0o600);
  fs.mkdirSync(path.join(a, 'dossier'));
  assert.equal(S.onPathSync('bwrap', { dirs: [a, b], platform: 'linux' }), true);
  assert.equal(S.onPathSync('socat', { dirs: [a, b], platform: 'linux' }), true);
  assert.equal(S.onPathSync('lecture', { dirs: [a, b], platform: 'linux' }), false); // 0600 : pas exécutable
  assert.equal(S.onPathSync('dossier', { dirs: [a], platform: 'linux' }), false);
  assert.equal(S.onPathSync('absent', { dirs: [a, b], platform: 'linux' }), false);
  assert.equal(S.onPathSync('../x', { dirs: [a], platform: 'linux' }), false);
  assert.equal(S.onPathSync('.', { dirs: [a], platform: 'linux' }), false);
  assert.equal(S.onPathSync(path.join(a, 'bwrap'), { dirs: [a], platform: 'linux' }), false);
  assert.equal(S.onPathSync('bwrap', { dirs: ['relatif', ''], platform: 'linux' }), false);
  assert.equal(S.onPathSync('bwrap', { dirs: undefined, platform: 'linux' }), false);
});

test('critère 1 : Linux réel — bwrap 0600 ou seulement sous DATA → confirm', { skip: IS_WIN && 'droits POSIX' }, () => {
  const ok = tmp('sbx-ok-'), data = tmp('sbx-data-');
  exe(ok, 'bwrap'); exe(ok, 'socat');
  const run = (PATH) => { S.clearModeCache(); return S.isolationMode({ bin: '/x/claude', platform: 'linux', env: { PATH }, data, now: 0, versionOf: NEW }); };
  assert.equal(run(ok), 'sandbox');
  const ro = tmp('sbx-ro-'); exe(ro, 'bwrap', 0o600); exe(ro, 'socat');
  assert.equal(run(ro), 'confirm');
  fs.mkdirSync(path.join(data, 'bin')); exe(path.join(data, 'bin'), 'bwrap');
  const soc = tmp('sbx-soc-'); exe(soc, 'socat');
  assert.equal(run(`${path.join(data, 'bin')}:${soc}`), 'confirm');
});

// ---- critère 4 : environnement en liste blanche ----
const ID = '0123456789ab';
const FAKE = 'valeur-factice';
const envOf = (o = {}) => S.sharedEnv({ base: {}, id: ID, port: 7999, token: 'jeton-factice', platform: 'linux', data: '/home/u/.local/share/claude-sessions', tmpBase: '/tmp', ...o });

test('critère 4 : constantes SECRET_ENV et ENV_ALLOW', () => {
  assert.deepEqual([...S.SECRET_ENV], ['CSM_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']);
  assert.ok(Object.isFrozen(S.SECRET_ENV));
  for (const k of ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'TZ', 'TMPDIR', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'WINDIR',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
    'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR']) assert.ok(S.ENV_ALLOW.has(k), k);
  assert.equal(S.ENV_ALLOW.size, 25);
  assert.ok(Object.isFrozen(S.ENV_ALLOW));
  assert.throws(() => S.ENV_ALLOW.add('X'));
});

test('critère 4 : seuls la liste blanche, LC_*, ANTHROPIC_* et les variables CSM passent', () => {
  const base = {
    PATH: '/usr/bin:/home/u/.local/share/claude-sessions/bin:/home/u/.local/share/claude-sessions/tools/node/bin:relatif:/opt/x',
    HOME: '/home/u', USER: 'u', LANG: 'fr_FR.UTF-8', LC_ALL: 'fr_FR.UTF-8', LC_CTYPE: 'UTF-8', TERM: 'xterm', http_proxy: 'http://p:1',
    ANTHROPIC_API_KEY: FAKE, ANTHROPIC_BASE_URL: 'https://x', CLAUDE_CODE_OAUTH_TOKEN: FAKE, CLAUDE_CONFIG_DIR: '/home/u/.claude-alt',
    AWS_SECRET_ACCESS_KEY: FAKE, GITHUB_TOKEN: FAKE, NPM_TOKEN: FAKE, MON_SECRET: FAKE, CSM_SHARE: '/x', CLAUDE_ENV_FILE: '/x',
    CSM_USER_ENV_FILE: '/x', CSM_VIEW_FILE: '/x', CSM_TOKEN: 'herite-factice', CSM_ID: 'herite', npm_config_cache: '/home/u/.npm',
    XDG_CACHE_HOME: '/home/u/.cache', NODE_OPTIONS: '--require /x', LD_PRELOAD: '/x.so', DYLD_INSERT_LIBRARIES: '/x', UNDEF: undefined,
  };
  const frozen = JSON.stringify(base);
  const env = envOf({ base });
  assert.equal(JSON.stringify(base), frozen, 'entrée intacte');
  assert.deepEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'CSM_ID',
    'CSM_MCP_COLLAB', 'CSM_PORT', 'CSM_TOKEN', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'PATH', 'TERM', 'USER', 'XDG_CACHE_HOME', 'http_proxy', 'npm_config_cache'].sort());
  assert.equal(env.PATH, '/usr/bin:/opt/x');
  assert.equal(env.CSM_ID, ID);
  assert.equal(env.CSM_PORT, '7999');
  assert.ok(env.CSM_TOKEN === 'jeton-factice', 'CSM_TOKEN = paramètre, pas l\'hérité');
  assert.equal(env.CSM_MCP_COLLAB, '1');
  assert.equal(env.XDG_CACHE_HOME, `/tmp/csm-collab-${ID}/cache`);
  assert.equal(env.npm_config_cache, `/tmp/csm-collab-${ID}/cache/npm`);
  for (const k of ['XDG_CACHE_HOME', 'npm_config_cache']) assert.ok(!env[k].startsWith('/home/u'), k);
});

test('critère 4 : Windows — Path et variables système, DATA retiré sans casse', () => {
  const data = String.raw`C:\Users\u\AppData\Roaming\claude-sessions`;
  const base = {
    Path: String.raw`C:\Windows\System32;c:\users\u\appdata\roaming\claude-sessions\tools;C:\Tools`, SystemRoot: String.raw`C:\Windows`,
    ComSpec: String.raw`C:\Windows\System32\cmd.exe`, PATHEXT: '.COM;.EXE', windir: String.raw`C:\Windows`, USERPROFILE: String.raw`C:\Users\u`,
    APPDATA: String.raw`C:\Users\u\AppData\Roaming`, LOCALAPPDATA: String.raw`C:\Users\u\AppData\Local`, TEMP: String.raw`C:\Temp`, TMP: String.raw`C:\Temp`,
    GH_TOKEN: FAKE, csm_token: 'herite-factice',
  };
  const env = S.sharedEnv({ base, id: ID, port: 7890, token: 'jeton-factice', platform: 'win32', data, tmpBase: String.raw`C:\Temp` });
  assert.equal(env.Path, String.raw`C:\Windows\System32;C:\Tools`);
  assert.equal(env.PATH, undefined);
  for (const k of ['SystemRoot', 'ComSpec', 'PATHEXT', 'windir', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) assert.equal(env[k], base[k], k);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.csm_token, undefined);
  assert.ok(env.CSM_TOKEN === 'jeton-factice');
  assert.equal(env.XDG_CACHE_HOME, String.raw`C:\Temp\csm-collab-0123456789ab\cache`);
});

test('critère 4 : sharedPath — DATA et dessous retirés, relatifs retirés, ordre gardé', () => {
  const data = '/Users/u/Library/Application Support/claude-sessions';
  assert.equal(S.sharedPath(`/a:${data}:${data}/bin:/Users/U/Library/Application Support/Claude-Sessions/tools:${data}-7999/bin:.:/b`, { platform: 'darwin', data }),
    `/a:${data}-7999/bin:/b`);
  // Linux : sensible à la casse
  assert.equal(S.sharedPath('/D/csm:/d/csm/bin:/x', { platform: 'linux', data: '/d/csm' }), '/D/csm:/x');
  assert.equal(S.sharedPath(undefined, { platform: 'linux', data: '/d/csm' }), '');
  assert.throws(() => S.sharedPath('/a', { platform: 'linux' }), TypeError);
});

test('critère 4 : caches sous le dossier temporaire, id contrôlé, data obligatoire', () => {
  assert.equal(S.sessionCacheDir({ id: ID, tmpBase: '/tmp', platform: 'linux' }), `/tmp/csm-collab-${ID}/cache`);
  for (const id of ['', '0123456789AB', '../../etc/xx', '0123456789abc', undefined, 12]) {
    assert.throws(() => S.sessionCacheDir({ id, tmpBase: '/tmp', platform: 'linux' }), Error, String(id));
    assert.throws(() => envOf({ id }), Error, String(id));
  }
  assert.throws(() => S.sessionCacheDir({ id: ID, tmpBase: 'relatif', platform: 'linux' }), Error);
  assert.throws(() => envOf({ data: undefined }), TypeError);
  // dossier temporaire sous DATA : refusé
  assert.throws(() => envOf({ tmpBase: '/home/u/.local/share/claude-sessions/tmp' }), Error);
});

test('critère 4 : secretNames — SECRET_ENV et ANTHROPIC_* présents, triés', () => {
  assert.deepEqual(S.secretNames({ CSM_TOKEN: FAKE, ANTHROPIC_BASE_URL: 'x', ANTHROPIC_API_KEY: FAKE, CLAUDE_CODE_OAUTH_TOKEN: FAKE, HOME: '/h', ANTHROPIC_AUTH_TOKEN: undefined }),
    ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CSM_TOKEN']);
  assert.deepEqual(S.secretNames({}), []);
  assert.deepEqual(S.secretNames(undefined), []);
  assert.deepEqual(S.secretNames(envOf()), ['CSM_TOKEN']);
});

// ---- critère 3 : bloc commun des deux modes ----
const PLAT = {
  darwin: { platform: 'darwin', home: '/Users/u', data: '/Users/u/Library/Application Support/claude-sessions', share: '/Users/u/CSM Partage',
    cwd: '/Users/u/Projects/app', gitCommonDir: '/Users/u/Projects/app/.git', pathStr: '/usr/bin:/bin', env: {}, realpath: p => p, gitdirsOf: () => [] },
  linux: { platform: 'linux', home: '/home/u', data: '/home/u/.local/share/claude-sessions', share: '',
    cwd: '/home/u/p', gitCommonDir: '/home/u/p/.git', pathStr: '/usr/bin:/bin', env: {}, realpath: p => p, gitdirsOf: () => [] },
  win32: { platform: 'win32', home: String.raw`C:\Users\u`, data: String.raw`C:\Users\u\AppData\Roaming\claude-sessions`, share: String.raw`D:\Partage`,
    cwd: String.raw`C:\Users\u\p`, gitCommonDir: String.raw`C:\Users\u\p\.git`, pathStr: String.raw`C:\Windows\System32`, env: {}, realpath: p => p, gitdirsOf: () => [] },
};
const DENY = {
  darwin: ['//Users/u/Library/Application Support/claude-sessions', '//Users/u/CSM Partage', '//Users/u/Kalyxo Drive', '//Users/u/.ssh', '//Users/u/.claude'],
  linux: ['//home/u/.local/share/claude-sessions', '//home/u/CSM Partage', '//home/u/Kalyxo Drive', '//home/u/.ssh', '//home/u/.claude'],
  win32: ['//c/Users/u/AppData/Roaming/claude-sessions', '//d/Partage', '//c/Users/u/CSM Partage', '//c/Users/u/Kalyxo Drive', '//c/Users/u/.ssh', '//c/Users/u/.claude'],
};
const PROJ = { darwin: '//Users/u/Projects/app', linux: '//home/u/p', win32: '//c/Users/u/p' };
const WEB_LOCAL = ['127.0.0.1', 'localhost', 'localhost.', '[::1]', '0.0.0.0'].map(d => `WebFetch(domain:${d})`);
const projEdit = r => [`Edit(${r}/.claude/**)`, `Edit(${r}/.mcp.json)`, `Edit(${r}/.git/hooks/**)`, `Edit(${r}/.git/config)`, `Edit(${r}/.git/commondir)`, `Edit(${r}/.git/config.worktree)`, `Edit(${r}/.git/modules/**)`, `Edit(${r}/CLAUDE.md)`, `Edit(${r}/CLAUDE.local.md)`, `Edit(${r}/.git)`,
  ...['.claude/**', '.mcp.json', 'CLAUDE.md', 'CLAUDE.local.md', '.git/config', '.git/hooks/**'].map(f => `Edit(${r}/**/${f})`)]; // projet sans dossier .git : .git refusé aussi
// revue sécurité S-03, à vérifier 1 : envoi vers les autres sessions de Claude Code du propriétaire refusé
const CROSS_SESSION = ['SendMessage', 'CronCreate', 'ScheduleWakeup', 'RemoteTrigger'];
const denyOf = (dirs, projs = []) => [...dirs.flatMap(d => [`Read(${d}/**)`, `Edit(${d}/**)`]), ...projs.flatMap(projEdit), ...WEB_LOCAL, ...CROSS_SESSION];

test('critère 3 : ruleAbs — forme //chemin, Windows //c/…, métacaractères échappés', () => {
  assert.equal(S.ruleAbs('/a/b', 'linux'), '//a/b');
  assert.equal(S.ruleAbs('/a/b/', 'darwin'), '//a/b');
  assert.equal(S.ruleAbs('/', 'linux'), '//');
  assert.equal(S.ruleAbs(String.raw`C:\Users\x`, 'win32'), '//c/Users/x');
  assert.equal(S.ruleAbs('d:\\A B\\', 'win32'), '//d/A B');
  assert.equal(S.ruleAbs('/a/b*c?[d]{e}(f)', 'linux'), String.raw`//a/b\*c\?\[d\]\{e\}\(f\)`);
  // « CSM (2) » : règle échappée vérifiée en vrai (preuves/S-02/experience-echappement.md)
  assert.equal(S.ruleAbs('/Users/u/CSM (2)', 'darwin'), String.raw`//Users/u/CSM \(2\)`);
  assert.equal(S.ruleAbs(String.raw`/a\b`, 'linux'), String.raw`//a\\b`);
  assert.throws(() => S.ruleAbs('relatif', 'linux'), TypeError);
  assert.throws(() => S.ruleAbs(String.raw`\sans-lecteur`, 'win32'), TypeError);
  assert.throws(() => S.ruleAbs('/a\nb', 'linux'), Error);
  assert.throws(() => S.ruleAbs('/a\0b', 'linux'), Error);
});

for (const mode of ['confirm', 'sandbox']) {
  for (const name of Object.keys(PLAT)) {
    test(`critère 3 : ${mode} sous ${name} — defaultMode, bypass et auto coupés, deny exacts, WebFetch en ask`, () => {
      const out = S.sharedSettings(mode, PLAT[name]);
      const p = out.permissions;
      assert.equal(p.defaultMode, 'default');
      assert.equal(p.disableBypassPermissionsMode, 'disable');
      assert.equal(p.disableAutoMode, 'disable');
      assert.equal(p.blockReadsOutsideWorkingDirectories, true);
      assert.deepEqual(p.deny, denyOf(DENY[name], [PROJ[name]]));
      if (mode === 'confirm') {
        assert.deepEqual(p.ask, ['Bash', 'PowerShell', 'WebFetch']);
        assert.ok(!('sandbox' in out));
        assert.deepEqual(Object.keys(out), ['permissions']);
      } else {
        assert.deepEqual(p.ask, ['WebFetch']); // SEC-6 : WebFetch hors du bac à sable, toujours demandé
        assert.ok('sandbox' in out);
      }
      assert.deepEqual(Object.keys(p), ['defaultMode', 'disableBypassPermissionsMode', 'disableAutoMode', 'blockReadsOutsideWorkingDirectories', 'deny', 'ask']);
      // sortie stable
      assert.equal(JSON.stringify(S.sharedSettings(mode, PLAT[name])), JSON.stringify(out));
    });
  }
}

test('SEC-6 : refus locaux de WebFetch élargis', () => {
  const deny = S.sharedSettings('confirm', PLAT.linux).permissions.deny;
  for (const d of ['127.0.0.1', 'localhost', 'localhost.', '[::1]', '0.0.0.0']) assert.ok(deny.includes(`WebFetch(domain:${d})`), d);
});

test('revue S-03 (à vérifier 1) : SendMessage refusé dans les deux modes, toutes plateformes', () => {
  for (const mode of ['confirm', 'sandbox']) {
    for (const name of Object.keys(PLAT)) {
      const p = S.sharedSettings(mode, PLAT[name]).permissions;
      assert.ok(p.deny.includes('SendMessage'), `${mode} ${name}`);
      assert.ok(!p.ask.includes('SendMessage'), `${mode} ${name} : refusé, pas demandé`);
    }
  }
});

test('fichiers sensibles du projet : deny Edit (projet et chemin réel), denyWrite en sandbox', () => {
  const o = { ...PLAT.linux, cwd: '/home/u/lien', realpath: p => (p === '/home/u/lien' ? '/home/u/vrai' : p) };
  assert.deepEqual(S.sharedSettings('confirm', o).permissions.deny, denyOf(DENY.linux, ['//home/u/lien', '//home/u/vrai']));
  const fsb = S.sharedSettings('sandbox', o).sandbox.filesystem;
  for (const r of ['/home/u/lien', '/home/u/vrai']) {
    for (const f of ['.claude', '.mcp.json', '.git/hooks', '.git/config']) assert.ok(fsb.denyWrite.includes(`${r}/${f}`), `${r}/${f}`);
  }
  // sans projet absolu : rien d'ajouté
  assert.deepEqual(S.sharedSettings('confirm', { ...PLAT.linux, cwd: undefined }).permissions.deny, denyOf(DENY.linux));
});

test('SEC-4 : env obligatoire ; CLAUDE_CONFIG_DIR et secrets calculés depuis env (options ignorées)', () => {
  assert.throws(() => S.sharedSettings('confirm', { ...PLAT.linux, env: undefined }), TypeError);
  assert.throws(() => S.sharedSettings('sandbox', { ...PLAT.linux, env: null }), TypeError);
  // ancien appel : secrets / configDir passés à la main, ignorés
  const legacy = S.sharedSettings('sandbox', { ...PLAT.linux, configDir: '/home/u/.claude-alt', secrets: ['CSM_TOKEN'] });
  assert.deepEqual(legacy.permissions.deny, denyOf(DENY.linux, [PROJ.linux]));
  assert.deepEqual(legacy.sandbox.credentials, { envVars: [] });
  const env = { CLAUDE_CONFIG_DIR: '/home/u/.claude-alt', CSM_TOKEN: FAKE, ANTHROPIC_API_KEY: FAKE, HOME: '/home/u' };
  const out = S.sharedSettings('sandbox', { ...PLAT.linux, env });
  assert.deepEqual(out.permissions.deny, denyOf([...DENY.linux, '//home/u/.claude-alt'], [PROJ.linux]));
  assert.deepEqual(out.sandbox.credentials.envVars, [{ name: 'ANTHROPIC_API_KEY', mode: 'deny' }, { name: 'CSM_TOKEN', mode: 'deny' }]);
  // l'environnement produit par sharedEnv : son CSM_TOKEN est refusé sans rien passer d'autre
  assert.deepEqual(S.sharedSettings('sandbox', { ...PLAT.linux, env: envOf() }).sandbox.credentials.envVars, [{ name: 'CSM_TOKEN', mode: 'deny' }]);
  // CLAUDE_CONFIG_DIR = ~/.claude : pas de doublon ; relatif : refusé
  assert.deepEqual(S.sharedSettings('confirm', { ...PLAT.linux, env: { CLAUDE_CONFIG_DIR: '/home/u/.claude/' } }).permissions.deny, denyOf(DENY.linux, [PROJ.linux]));
  assert.throws(() => S.sharedSettings('confirm', { ...PLAT.linux, env: { CLAUDE_CONFIG_DIR: 'rel' } }), Error);
  // Windows : nom sans casse
  const w = S.sharedSettings('confirm', { ...PLAT.win32, env: { claude_config_dir: String.raw`C:\Users\u\cc` } }).permissions.deny;
  assert.ok(w.includes('Read(//c/Users/u/cc/**)'));
});

test('critère 3 : mode inconnu et data absent refusés', () => {
  assert.throws(() => S.sharedSettings('bypass', PLAT.linux), Error);
  assert.throws(() => S.sharedSettings('confirm', { ...PLAT.linux, data: undefined }), TypeError);
  assert.throws(() => S.sharedSettings('confirm', { ...PLAT.linux, data: '/home/u/a\nb' }), Error);
});

// ---- critère 2 : bloc sandbox ----
test('essai réel S-06 : dossier temporaire propre à la session, tous les autres fermés', () => {
  assert.equal(S.sessionTmpDir({ id: ID, platform: 'darwin' }), `/private/tmp/ky-${ID}`); assert.equal(S.sessionTmpDir({ id: ID, platform: 'linux' }), `/tmp/ky-${ID}`); assert.equal(S.sessionTmpDir({ id: ID, platform: 'win32' }), '');
  assert.ok(S.sessionTmpDir({ id: ID, platform: 'darwin' }).length <= 30, 'trop long : Claude Code revient au dossier commun sans le dire'); assert.throws(() => S.sessionTmpDir({ id: '../x' }));
  const T = '/var/folders/a/T', own = `/private/tmp/ky-${ID}`, o = { ...PLAT.darwin, tmpBase: T, cacheRoot: `${T}/csm-collab-1`, ownTmp: own, realpath: p => (p.startsWith('/var/') ? '/private' + p : p) }, f = S.sharedSettings('sandbox', o).sandbox.filesystem;
  for (const d of ['/tmp', '/private/tmp', T, '/private' + T, '/Library/Keychains']) assert.ok(f.denyRead.includes(d), d);
  for (const d of [`${T}/csm-collab-1`, `/private${T}/csm-collab-1`]) assert.ok(f.allowRead.includes(d) && f.allowWrite.includes(d) && !f.denyWrite.includes(d), d);
  assert.ok(f.allowRead.includes(own) && !f.allowRead.some(d => ['/tmp', '/private/tmp', T].includes(d)));
  // la session a remplacé ses dossiers par un lien vers un dossier fermé : la cible n'est jamais rouverte
  const l = S.sharedSettings('sandbox', { ...o, realpath: p => (p.endsWith('csm-collab-1') || p === own ? '/Users/u/.ssh' : p) }).sandbox.filesystem; assert.ok(!l.allowRead.includes('/Users/u/.ssh') && !l.allowWrite.includes('/Users/u/.ssh'));
  const x = S.sharedSettings('sandbox', { ...PLAT.linux, tmpBase: '/tmp', ownTmp: `/tmp/ky-${ID}` }).sandbox.filesystem; assert.ok(x.denyRead.includes('/tmp') && x.allowRead.includes(`/tmp/ky-${ID}`) && !x.denyRead.includes('/Library/Keychains'));
});
test('essai réel S-06 : réglages git et fichiers inclus ouverts, jamais un secret, un dossier sensible ni un fichier du projet', () => {
  const H = '/Users/u', P1 = `${H}/dot`, main = '[user]\n\tpath = ~/.zshrc\n[credential]\nhelper = osxkeychain\n[include]\n  path = ~/.gitconfig-perso\n  path = .gitconfig-rel\n[includeIf "gitdir:~/x/"]\n\tpath = "~/.config/git/pro"\n[include]\npath=~/.ssh/config\npath=~/.aws/x\npath=/etc/passwd\npath=~/jeton.inc\npath=~/cle.inc\npath=~/.config/gh/hosts\npath=~/lien\npath=~/absent\npath=~/.config/git/credentials\npath=~/dot/git.inc\n';
  const files = { [`${H}/.gitconfig`]: main, [`${H}/.gitconfig-perso`]: '[user]\nname=x', [`${H}/.gitconfig-rel`]: '', [`${H}/.config/git/pro`]: '', [`${H}/.ssh/config`]: '', [`${H}/.aws/x`]: '', '/etc/passwd': '', [`${H}/jeton.inc`]: '[http]\nextraheader = x', [`${H}/cle.inc`]: '-----BEGIN PRIVATE KEY-----', [`${H}/.config/gh/hosts`]: '', [`${H}/.config/git/credentials`]: '', [`${P1}/git.inc`]: '' };
  const at = (all, o) => S.gitConfigs({ ...PLAT.darwin, home: H, cwd: P1, readFile: f => { if (!(f in all)) throw new Error('absent'); return all[f]; }, realpath: p => (p === `${H}/lien` ? `${H}/.aws/x` : p in all || p === P1 || p === H ? p : null), lstat: p => (p in all ? { isFile: () => true } : null), ...o });
  assert.deepEqual(at(files), { read: [`${H}/.gitconfig`, `${H}/.gitconfig-perso`, `${H}/.gitconfig-rel`, `${H}/.config/git/pro`], inProject: [`${P1}/git.inc`], safe: true });
  for (const bad of ['[url "https://moi:abc@forge.test/"]\ninsteadOf = x', '[http]\nextraHeader = Authorization: x', '[sendemail]\nsmtpPass = x']) assert.deepEqual(at({ ...files, [`${H}/.gitconfig`]: bad }), { read: [], inProject: [], safe: false }, bad);
});
test('critère 2 : macOS — bloc sandbox exact, denyWrite sans le dossier personnel', () => {
  const out = S.sharedSettings('sandbox', { ...PLAT.darwin, env: { ANTHROPIC_API_KEY: FAKE, CSM_TOKEN: FAKE } });
  const d = PLAT.darwin.data, app = '/Users/u/Projects/app';
  assert.deepEqual(out.sandbox, {
    enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
    network: { allowedDomains: [], allowLocalBinding: false, allowAllUnixSockets: false },
    filesystem: {
      denyRead: ['/Users/u', d, '/Users/u/CSM Partage', '/Users/u/Kalyxo Drive', '/Volumes', '/tmp', '/private/tmp', '/Library/Keychains'],
      denyWrite: [d, '/Users/u/CSM Partage', '/Users/u/Kalyxo Drive', '/Volumes', `${app}/.claude`, `${app}/.mcp.json`, `${app}/.git/hooks`, `${app}/.git/config`, `${app}/.git/commondir`, `${app}/.git/config.worktree`, `${app}/.git/modules`, `${app}/CLAUDE.md`, `${app}/CLAUDE.local.md`, `${app}/.git`],
      allowRead: [app, `${app}/.git`, '/Users/u/.config/git/ignore', '/Users/u/.config/git/attributes'],
    },
    credentials: { envVars: [{ name: 'ANTHROPIC_API_KEY', mode: 'deny' }, { name: 'CSM_TOKEN', mode: 'deny' }] },
  });
  assert.ok(!out.sandbox.filesystem.denyWrite.includes('/Users/u'));
});

test('critère 2 : Linux — volumes, partage configuré et par défaut, aucun secret → envVars vide', () => {
  const sb = S.sharedSettings('sandbox', { ...PLAT.linux, share: '/srv/partage' }).sandbox;
  const d = PLAT.linux.data;
  assert.deepEqual(sb.filesystem.denyRead, ['/home/u', d, '/srv/partage', '/home/u/CSM Partage', '/home/u/Kalyxo Drive', '/mnt', '/media', '/run/media', '/tmp', '/private/tmp']);
  assert.deepEqual(sb.filesystem.denyWrite, [d, '/srv/partage', '/home/u/CSM Partage', '/home/u/Kalyxo Drive', '/mnt', '/media', '/run/media',
    '/home/u/p/.claude', '/home/u/p/.mcp.json', '/home/u/p/.git/hooks', '/home/u/p/.git/config', '/home/u/p/.git/commondir', '/home/u/p/.git/config.worktree', '/home/u/p/.git/modules', '/home/u/p/CLAUDE.md', '/home/u/p/CLAUDE.local.md', '/home/u/p/.git']);
  assert.deepEqual(sb.credentials, { envVars: [] });
});

test('SEC-1 : PATH réaliste — dossiers d\'outils exacts, parent d\'un runtime profond, jamais un dossier de premier niveau', () => {
  const H = '/home/u', inst = `${H}/.local/share/fnm/node-versions/v24/installation`;
  const o = { ...PLAT.linux, pathStr: [`${H}/.local/bin`, `${H}/.cargo/bin`, `${H}/.bun/bin`, `${H}/.aws`, `${H}/Projects`, `${inst}/bin`, '/usr/bin'].join(':') };
  const got = S.allowReadDirs(o).slice(4);
  assert.deepEqual(got, [`${H}/.local/bin`, `${H}/.cargo/bin`, `${H}/.bun/bin`, `${inst}/bin`, inst]);
  for (const bad of [`${H}/.local`, `${H}/.local/share`, `${H}/.cargo`, `${H}/.bun`, `${H}/.aws`, `${H}/Projects`]) assert.ok(!got.includes(bad), bad);
  // macOS : multishell fnm (lien) vers l'installation réelle
  const M = '/Users/u', minst = `${M}/Library/Application Support/fnm/node-versions/v24/installation`, ms = `${M}/.local/state/fnm_multishells/1_2`;
  const mo = { ...PLAT.darwin, realpath: p => (p === `${ms}/bin` ? `${minst}/bin` : p),
    pathStr: [`${M}/.local/bin`, `${M}/.cargo/bin`, `${M}/.bun/bin`, `${M}/.aws`, `${M}/Projects`, `${ms}/bin`].join(':') };
  assert.deepEqual(S.allowReadDirs(mo).slice(4), [`${M}/.local/bin`, `${M}/.cargo/bin`, `${M}/.bun/bin`, `${ms}/bin`, ms, `${minst}/bin`, minst]);
});

test('SEC-1 : nom bin / sbin / shims seulement, jamais sensible, jamais vers DATA', () => {
  const H = '/home/u', d = PLAT.linux.data;
  const real = { [`${H}/.local/bin`]: `${d}/bin`, [`${H}/.tool/bin`]: `${H}/.aws/bin`, [`${H}/.opt/bin`]: '/opt/tool/bin' };
  const o = { ...PLAT.linux, realpath: p => real[p] ?? p,
    pathStr: [`${H}/.local/bin`, `${H}/.tool/bin`, `${H}/.opt/bin`, `${H}/.pyenv/shims`, `${H}/.x/sbin`, `${H}/.x/tools`, `${H}/bin`,
      `${d}/bin`, `${H}/.claude/local/bin`, `${H}/.config/tool/bin`, `${H}/.ssh/bin`, `${H}/.gnupg/a/b/c/bin`, `${H}/.aws/bin`, `${H}/.docker/bin`,
      `${H}/.kube/bin`, `${H}/.azure/bin`, `${H}/.cargo/env/bin`, H, '/home', 'rel/bin'].join(':') };
  assert.deepEqual(S.allowReadDirs(o).slice(4), [`${H}/.opt/bin`, `${H}/.pyenv/shims`, `${H}/.x/sbin`, `${H}/bin`, `${H}/.cargo/env/bin`]);
  // casse : macOS et Windows
  assert.deepEqual(S.allowReadDirs({ ...PLAT.darwin, pathStr: '/USERS/U/.bun/BIN:/Users/u/.AWS/bin' }).slice(4), ['/USERS/U/.bun/BIN']);
  assert.deepEqual(S.allowReadDirs({ ...PLAT.win32, pathStr: String.raw`c:\users\U\.bun\bin;C:\Users\u\.config\x\bin;C:\Users\u\.bun` }).slice(4),
    [String.raw`c:\users\U\.bun\bin`]);
});

test('SEC-2 : gitCommonDir sous le projet réel, ou vrai worktree ; sinon ignoré', () => {
  const L = PLAT.linux, base = ['/home/u/.config/git/ignore', '/home/u/.config/git/attributes'];
  assert.deepEqual(S.allowReadDirs(L), ['/home/u/p', '/home/u/p/.git', ...base]);
  // .git réécrit vers un autre dépôt
  assert.deepEqual(S.allowReadDirs({ ...L, gitCommonDir: '/home/u/autre/.git' }), ['/home/u/p', ...base]);
  // vrai worktree : <common>/worktrees/<n>/gitdir → <projet>/.git
  const wt = { ...L, cwd: '/home/u/wt/app', gitCommonDir: '/home/u/p/.git' };
  assert.deepEqual(S.allowReadDirs({ ...wt, gitdirsOf: c => (c === '/home/u/p/.git' ? ['/home/u/wt/app/.git'] : []) }),
    ['/home/u/wt/app', '/home/u/p/.git', ...base]);
  assert.deepEqual(S.allowReadDirs({ ...wt, gitdirsOf: () => ['/home/u/wt/autre/.git'] }), ['/home/u/wt/app', ...base]);
  // worktree enregistré sous le chemin réel du projet
  assert.deepEqual(S.allowReadDirs({ ...wt, realpath: p => (p === '/home/u/wt/app' ? '/data/wt/app' : p), gitdirsOf: () => ['/data/wt/app/.git'] }),
    ['/home/u/wt/app', '/data/wt/app', '/home/u/p/.git', ...base]);
  // lien du dossier git commun vers un autre dépôt : ni l'un ni l'autre (B3)
  assert.deepEqual(S.allowReadDirs({ ...L, realpath: p => (p === '/home/u/p/.git' ? '/home/u/autre/.git' : p) }), ['/home/u/p', ...base]);
  // projet trop large : aucun dossier git
  assert.deepEqual(S.allowReadDirs({ ...L, cwd: '/home/u', gitCommonDir: '/home/u/p/.git' }), base);
  assert.deepEqual(S.allowReadDirs({ ...L, gitCommonDir: 'rel/.git' }), ['/home/u/p', ...base]);
});

test('SEC-2 : lecture réelle de <common>/worktrees/<n>/gitdir', { skip: IS_WIN && 'chemins POSIX' }, () => {
  const root = tmp('sbx-git-'), repo = path.join(root, 'repo'), wt = path.join(root, 'wt'), other = path.join(root, 'autre');
  for (const d of [path.join(repo, '.git', 'worktrees', 'wt'), wt, other]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'wt', 'gitdir'), `${path.join(wt, '.git')}\n`);
  const o = { platform: process.platform, home: '/nulle-part', data: '/nulle-part/csm', cwd: wt, gitCommonDir: path.join(repo, '.git') };
  assert.ok(S.allowReadDirs(o).includes(path.join(repo, '.git')));
  assert.ok(!S.allowReadDirs({ ...o, cwd: other }).includes(path.join(repo, '.git')));
  // gitdir relatif (worktree.useRelativePaths)
  fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'wt', 'gitdir'), `${path.relative(path.join(repo, '.git', 'worktrees', 'wt'), path.join(wt, '.git'))}\n`);
  assert.ok(S.allowReadDirs(o).includes(path.join(repo, '.git')));
  // pas de dossier worktrees
  assert.ok(!S.allowReadDirs({ ...o, gitCommonDir: path.join(other, '.git') }).includes(path.join(other, '.git')));
});

test('critère 2 : projet trop large — absent de allowRead', () => {
  const L = PLAT.linux;
  assert.equal(S.projectTooWide(L), false);
  for (const cwd of ['/home/u', '/home', '/', '/home/u/.local/share/claude-sessions', '/home/u/.local/share/claude-sessions/x', '/home/u/.local',
    '/home/u/CSM Partage/p', '/home/u/Kalyxo Drive/p', '/home/u/.claude', '/home/u/.ssh']) {
    assert.equal(S.projectTooWide({ ...L, cwd }), true, cwd);
    assert.ok(!S.allowReadDirs({ ...L, cwd }).includes(cwd), cwd);
  }
  // DATA hors du dossier personnel, projet qui le contient
  assert.equal(S.projectTooWide({ ...L, data: '/srv/csm', cwd: '/srv' }), true);
  // lien vers le dossier personnel
  assert.equal(S.projectTooWide({ ...L, cwd: '/lien', realpath: p => (p === '/lien' ? '/home/u' : p) }), true);
  assert.throws(() => S.allowReadDirs({ ...L, data: undefined }), TypeError);
});

test('critère 2 : Windows — chemins tels quels, aucun volume', () => {
  const sb = S.sharedSettings('sandbox', PLAT.win32).sandbox;
  assert.deepEqual(sb.filesystem.denyRead, [String.raw`C:\Users\u`, PLAT.win32.data, String.raw`D:\Partage`, String.raw`C:\Users\u\CSM Partage`, String.raw`C:\Users\u\Kalyxo Drive`]);
  assert.deepEqual(sb.filesystem.denyWrite.slice(0, 4), [PLAT.win32.data, String.raw`D:\Partage`, String.raw`C:\Users\u\CSM Partage`, String.raw`C:\Users\u\Kalyxo Drive`]);
});

test('projet trop large : dossier personnel, DATA ou partage atteints par un lien (macOS /var, Linux /home en lien)', () => {
  const real = p => p.replace(/^\/home\//, '/disque/home/').replace(/^\/lien$/, '/disque/home/moi').replace(/^\/lien-data$/, '/disque/home/moi/.csm/x'), o = { platform: 'linux', home: '/home/moi', data: '/home/moi/.csm', share: '/home/moi/Kalyxo', realpath: real };
  for (const cwd of ['/lien', '/disque/home/moi', '/disque/home', '/disque', '/lien-data', '/disque/home/moi/.csm/data', '/disque/home/moi/Kalyxo/a', '/disque/home/moi/.ssh', '/disque/home/moi/.claude/projects']) assert.equal(S.projectTooWide({ ...o, cwd }), true, cwd);
  for (const cwd of ['/home/moi/projet', '/disque/home/moi/projet', '/srv/projet']) assert.equal(S.projectTooWide({ ...o, cwd }), false, cwd);
  // chemin réel illisible : le chemin donné est jugé seul, jamais une exception
  assert.equal(S.projectTooWide({ ...o, cwd: '/home/moi', realpath: () => null }), true);
  // rien de ce qui touche ces dossiers réels n'est ouvert en lecture
  const read = S.allowReadDirs({ ...o, cwd: '/disque/home/moi', pathStr: '/home/moi/.local/bin' });
  assert.ok(!read.some(p => ['/disque/home/moi', '/home/moi'].includes(p)), read.join());
});

test('S-04 conversation d’un projet : UUID et fichier ordinaire dans le dossier de ce projet seulement (lien refusé)', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-conv-')));
  try {
    const projects = path.join(root, 'projects'), cwd = path.join(root, 'mon projet'), other = path.join(root, 'autre'), id = '0e2b6f0a-1111-4222-8333-444455556666', id2 = id.replace('0e', '1e'), dir = d => path.join(projects, d.replace(/[^a-zA-Z0-9]/g, '-'));
    for (const d of [cwd, other, dir(cwd), dir(other)]) fs.mkdirSync(d, { recursive: true });
    const ok = (x, d = cwd) => S.conversationInProject({ projects, cwd: d, id: x });
    assert.equal(ok(id), false); fs.writeFileSync(path.join(dir(other), id + '.jsonl'), ''); assert.equal(ok(id), false, 'ailleurs seulement'); assert.equal(ok(id, other), true);
    fs.writeFileSync(path.join(dir(cwd), id + '.jsonl'), ''); assert.equal(ok(id), true);
    for (const bad of ['', null, 3, {}, '../' + id, id.toUpperCase(), 'abc', id + '/x']) assert.equal(ok(bad), false, String(bad));
    if (process.platform !== 'win32') { fs.symlinkSync(path.join(dir(other), id + '.jsonl'), path.join(dir(cwd), id2 + '.jsonl')); assert.equal(ok(id2), false, 'lien'); }
    fs.mkdirSync(path.join(dir(cwd), id2 + 'x.jsonl')); assert.equal(S.conversationInProject({ projects, cwd: null, id }), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('revue S-04 : .git fichier ou absent jamais écrit (H2) ; fichiers des autres sessions refusés (M3) ; identifiants de git jamais lisibles (M2)', () => {
  const L = PLAT.linux, dirGit = { ...L, lstat: p => ({ isDirectory: () => p.endsWith('/.git') }) }, fileGit = { ...L, lstat: () => ({ isDirectory: () => false }) }, tmpDirs = ['/tmp/csm-uploads', '/tmp/csm-engines'];
  assert.ok(!S.sharedSettings('sandbox', dirGit).sandbox.filesystem.denyWrite.includes('/home/u/p/.git'), 'vrai dossier : commits possibles');
  for (const o of [fileGit, { ...L, lstat: () => null }]) { const r = S.sharedSettings('sandbox', o); assert.ok(r.sandbox.filesystem.denyWrite.includes('/home/u/p/.git')); assert.ok(r.permissions.deny.includes('Edit(//home/u/p/.git)')); }
  const f = S.sharedSettings('sandbox', { ...L, tmpDirs }).sandbox.filesystem; for (const d of tmpDirs) assert.ok(f.denyRead.includes(d) && f.denyWrite.includes(d), d);
  assert.ok(!f.allowRead.some(p => p === '/home/u/.config/git' || p.includes('credentials')), f.allowRead.join());
});
