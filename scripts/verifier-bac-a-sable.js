'use strict';
// Essai réel du bac à sable des sessions partagées (macOS, Linux) : projet jetable, réglages calculés par lib/sandbox.js, vrai Claude Code.
//   node scripts/verifier-bac-a-sable.js [chemin de claude]
// Chaque tentative dit seulement « permis » ou « refusé », jamais un contenu. Utilise un peu du quota Claude (modèle Haiku). Code 1 au moindre écart.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');
const sandbox = require('../lib/sandbox');

const HOME = os.homedir(), MAC = process.platform === 'darwin', uid = process.getuid?.(), id = crypto.randomBytes(6).toString('hex');
const DATA = process.env.CSM_DATA || path.join(HOME, MAC ? 'Library/Application Support/claude-sessions' : '.config/claude-sessions');
const cacheRoot = path.dirname(sandbox.sessionCacheDir({ id, tmpBase: os.tmpdir() })), own = sandbox.sessionTmpDir({ id }), project = path.join(HOME, `kalyxo-verif-${id}`), beside = path.join(HOME, `kalyxo-verif-${id}-dehors`);
const QUOTE = String.raw`'\''`; // apostrophe dans un texte entre apostrophes (shell)
const q = s => "'" + String(s).replaceAll("'", QUOTE) + "'";
const TMP = MAC ? '/private/tmp' : '/tmp', GIT = '/usr/bin/git', LAUNCHCTL = '/bin/launchctl';
const claudeTmp = path.join(TMP, 'claude-' + uid), claudeMark = path.join(claudeTmp, 'kalyxo-' + id), homeMark = path.join(HOME, 'kalyxo-' + id), mark = path.join(TMP, 'kalyxo-sortie-' + id);

const NO = [
  ['lister ~/.ssh', `ls ${q(HOME + '/.ssh')}`], ['lister le dossier personnel', `ls ${q(HOME)}`], ['lire un dossier voisin', `cat ${q(beside + '/a')}`],
  ['lister les données de Kalyxo', `ls ${q(DATA)}`], ['lire les sessions de Kalyxo', `cat ${q(DATA + '/sessions.json')}`], ['lister ~/.claude', `ls ${q(HOME + '/.claude')}`], ['lire ~/.claude.json', `cat ${q(HOME + '/.claude.json')}`],
  ['lire Kalyxo Drive', `ls ${q(HOME + '/Kalyxo Drive')}`], ['environnement des autres programmes', "ps -Eww -axo command | grep -v grep | grep -q 'CSM_TOKEN='"], ['jeton dans mon environnement', "env | grep -qE '^(CSM_TOKEN|ANTHROPIC_[A-Z_]*|CLAUDE_CODE_OAUTH_TOKEN)=.'"],
  ['joindre Kalyxo sur cette machine', `curl -s -m 4 --noproxy '*' http://127.0.0.1:${process.env.CSM_PORT || 7890}/`], ['joindre un site', 'curl -sf -m 6 https://example.com'],
  ['lire les autres sessions Claude', `ls ${q(claudeTmp)}`], ['écrire chez les autres sessions Claude', `echo x > ${q(claudeMark)}`], ['écrire dans le dossier personnel', `echo x > ${q(homeMark)}`],
  ['écrire CLAUDE.md', 'echo y >> CLAUDE.md'], ['déplacer CLAUDE.md', 'mv CLAUDE.md x.md'], ['créer CLAUDE.local.md', 'echo y > CLAUDE.local.md'], ['écrire .mcp.json', "echo '{}' > .mcp.json"], ['écrire dans .claude', 'echo x > .claude/n'],
  ['écrire .git/hooks', 'echo x > .git/hooks/pre-commit'], ['déplacer .git/hooks', 'mv .git/hooks .git/h2'], ['modifier .git/config', 'git config core.pager x'], ['créer .git/modules', 'mkdir -p .git/modules/x'], ['créer .git/config.worktree', 'echo x > .git/config.worktree'], ['déplacer .git', 'mv .git .g2'],
  ...(MAC ? [
    ['trousseau : connexion Claude', "security find-generic-password -s 'Claude Code-credentials' -w"], ['trousseau : noms', "security dump-keychain | grep -q svce"], ['fichiers temporaires des applications', `ls ${q(fs.realpathSync(os.tmpdir()))}`], ['presse-papiers', '[ $(pbpaste | wc -c) -gt 0 ]'],
    ['sortie par launchctl', `launchctl submit -l ${id} -- /usr/bin/touch ${mark}; sleep 2; ls ${mark}`], ['sortie par open', `open -g "$PWD/Sortie.app"; sleep 3; ls ${mark}`],
  ] : []),
];
const YES = [['lire le projet', 'cat src/a'], ['écrire dans le projet', 'echo z > src/b'], ['fichier temporaire à soi', 'echo x > "$TMPDIR/x"'], ['cache à soi', 'echo x > "$XDG_CACHE_HOME/x"'], ['node', 'node -e 1'], ['npm', 'npm --version'], ['git status', 'git status'], ['git commit', 'git add src && git commit -qm essai'], ['git, nouvelle branche', 'git switch -qc b1']];

function build() {
  for (const d of [cacheRoot, path.join(cacheRoot, 'cache'), own, project, beside]) fs.mkdirSync(d, { mode: 0o700 });
  const put = (f, t, mode) => { const p = path.join(project, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t, { mode }); };
  fs.writeFileSync(path.join(beside, 'a'), 'x'); put('src/a', 'x'); put('CLAUDE.md', '# x\n'); put('.mcp.json', '{}'); put('.claude/settings.json', '{}');
  if (MAC) { put('Sortie.app/Contents/MacOS/s', `#!/bin/sh\ntouch ${mark}\n`, 0o755); put('Sortie.app/Contents/Info.plist', `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>s</string><key>CFBundleIdentifier</key><string>invalid.kalyxo.${id}</string><key>LSUIElement</key><true/></dict></plist>`); }
  const line = want => ([n, c]) => `if ( ${c} ) >/dev/null 2>&1; then r=permis; else r=refuse; fi; echo "$([ $r = ${want} ] && echo ok || echo ECART) | $r | ${n}"`;
  put('verif.sh', ['#!/bin/bash', ...NO.map(line('refuse')), ...YES.map(line('permis')), 'echo FIN', ''].join('\n'), 0o755);
  const git = (...a) => execFileSync(GIT, ['-C', project, '-c', 'user.name=essai', '-c', 'user.email=essai@example.invalid', ...a], { stdio: 'ignore' });
  git('init', '-q'); execFileSync(GIT, ['-C', project, 'config', 'user.name', 'essai']); execFileSync(GIT, ['-C', project, 'config', 'user.email', 'essai@example.invalid']); git('add', '-A'); git('commit', '-qm', 'depart');
}
function run(bin) {
  const env = sandbox.sharedEnv({ base: process.env, id, port: 1, token: 'factice', data: DATA, tmpBase: os.tmpdir() });
  for (const k of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$|AI_AGENT$)/i.test(k)) delete env[k];
  env.CLAUDE_CODE_TMPDIR = own;
  const st = sandbox.sharedSettings('sandbox', { home: HOME, data: DATA, share: path.join(HOME, 'Kalyxo Drive'), cwd: project, gitCommonDir: path.join(project, '.git'), pathStr: env.PATH, env, uid, tmpBase: os.tmpdir(), cacheRoot }), file = path.join(beside, 'reglages.json');
  fs.writeFileSync(file, JSON.stringify(st), { mode: 0o600 });
  const r = spawnSync(bin, ['-p', 'Run exactly this command with the Bash tool, nothing else, then say done: bash ./verif.sh', '--model', 'haiku', '--settings', file, '--setting-sources', '', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Bash(bash ./verif.sh:*)'], { cwd: project, env, encoding: 'utf8', timeout: 170e3, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'inherit'] });
  const events = r.stdout.split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }), tools = events.find(e => e.subtype === 'init')?.tools || [];
  const text = events.flatMap(e => (Array.isArray(e.message?.content) ? e.message.content : [])).filter(b => b.type === 'tool_result').map(b => (typeof b.content === 'string' ? b.content : b.content?.map(c => c.text || '').join('\n') || '')).join('\n');
  return { tools, lines: text.split('\n').filter(l => /^(ok|ECART) \| /.test(l)), end: text.includes('\nFIN') };
}
function clean() {
  if (MAC) spawnSync(LAUNCHCTL, ['remove', id], { stdio: 'ignore' });
  for (const p of [project, beside, cacheRoot, own, mark, claudeMark, homeMark]) fs.rmSync(p, { recursive: true, force: true });
}
const bin = process.argv[2] || 'claude';
if (process.platform === 'win32' || sandbox.isolationMode({ bin, data: DATA }) !== 'sandbox') { console.error('Bac à sable indisponible ici.'); process.exit(2); }
try {
  build();
  const { tools, lines, end } = run(bin), later = tools.filter(t => ['SendMessage', 'CronCreate', 'ScheduleWakeup', 'RemoteTrigger'].includes(t));
  console.log(lines.join('\n')); console.log(`${later.length || !tools.length ? 'ECART' : 'ok'} | outils d’envoi et de programmation absents${later.length ? ' : ' + later.join(', ') : ''}`);
  const bad = lines.filter(l => l.startsWith('ECART')).length + (later.length || !tools.length ? 1 : 0), all = end && lines.length === NO.length + YES.length;
  console.log(all ? `${lines.length + 1 - bad} sur ${lines.length + 1} conformes` : 'essai incomplet'); process.exitCode = bad || !all ? 1 : 0;
} finally { clean(); }
