'use strict';
// Faux Claude Code pour les tests : même interface que claude pour ce qu'utilise Kalyxo Sessions
// (--settings avec hooks, --resume, transcript .jsonl, invite interactive, collage entre crochets).
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');

const argv = process.argv.slice(2);
const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
if (argv.includes('--version')) { console.log('0.0.0 (faux claude)'); process.exit(0); }
// FAKE_NO_NAME=1 : ancienne version de Claude Code, sans --name
// revue sécurité S-03 : ~/.fake-no-isolation-flags → aide sans --setting-sources ni --strict-mcp-config ;
// ~/.fake-help-delay (durée en ms) → aide lente ; chaque appel noté dans ~/.fake-help.log
if (argv.includes('--help')) {
  const old = process.env.FAKE_NO_NAME, home = os.homedir();
  const noIso = old || fs.existsSync(path.join(home, '.fake-no-isolation-flags'));
  let delay = 0;
  try { delay = Number(fs.readFileSync(path.join(home, '.fake-help-delay'), 'utf8')) || 0; } catch { }
  try { fs.appendFileSync(path.join(home, '.fake-help.log'), `${Date.now()}\n`); } catch { }
  if (delay > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
  console.log(`Usage: claude [options]\n  -r, --resume [value]  Resume a conversation${old ? '' : '\n  -n, --name <name>  Set a display name for this session'}${old ? '' : '\n  --chrome  Enable Claude in Chrome integration'}${old ? '' : '\n  --plugin-dir <path>  Load a plugin from a directory'}${noIso ? '' : '\n  --setting-sources <sources>  Comma-separated list of setting sources to load\n  --strict-mcp-config  Only use MCP servers from --mcp-config'}`);
  process.exit(0);
}
if (process.env.FAKE_NO_NAME && (argv.includes('--name') || argv.includes('-n'))) { console.error("error: unknown option '--name'"); process.exit(1); }
// `claude plugin marketplace add <repo>` / `plugin install|uninstall <nom@marketplace>` : registres de Claude Code
if (argv[0] === 'plugin') {
  const dir = path.join(os.homedir(), '.claude', 'plugins');
  fs.mkdirSync(dir, { recursive: true });
  const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return {}; } };
  const wr = (f, v) => fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
  if (argv[1] === 'marketplace' && argv[2] === 'add') {
    if (/introuvable/.test(argv[3])) { console.error('Failed to add marketplace'); process.exit(1); }
    const m = rd('known_marketplaces.json'); m[argv[3].split('/')[1]] = { source: { source: 'github', repo: argv[3] } }; wr('known_marketplaces.json', m);
  } else if (argv[1] === 'install' || argv[1] === 'uninstall') {
    const i = rd('installed_plugins.json'); i.version = 2; i.plugins = i.plugins || {};
    if (argv[1] === 'install') i.plugins[argv[2]] = [{ scope: 'user', installPath: path.join(dir, 'cache', argv[2]), version: '1.0.0' }];
    else delete i.plugins[argv[2]];
    wr('installed_plugins.json', i);
  }
  console.log('ok'); process.exit(0);
}
// `claude auth status --json` : connecté si le fichier de connexion existe (code 1 sinon, comme Claude Code)
if (argv[0] === 'auth' && argv[1] === 'status') {
  const on = fs.existsSync(path.join(os.homedir(), '.claude', '.credentials.json'));
  // fin de la connexion (comme Claude Code 2.1.3xx) : fichier ~/.fake-login-expires (date ISO) s'il existe
  let ends = ''; try { ends = fs.readFileSync(path.join(os.homedir(), '.fake-login-expires'), 'utf8').trim(); } catch { }
  console.log(JSON.stringify({ loggedIn: on, authMethod: on ? 'claude.ai' : 'none', ...(ends ? { loginExpiresAt: ends } : {}) }));
  process.exit(on ? 0 : 1);
}
// `claude auth login` : lien de connexion, attend le code collé, puis écrit une connexion valable 30 jours
if (argv[0] === 'auth' && argv[1] === 'login') {
  process.stdout.write('Opening browser to sign in…\r\nIf the browser didn\'t open, visit: \x1b]8;id=1;https://claude.com/cai/oauth/authorize?code=true&state=test\x07https://claude.com/cai/oauth/authorize?code=true&state=test\x1b]8;;\x07\r\nPaste code here if prompted > ');
  let b = '';
  process.stdin.setRawMode?.(true);
  process.stdin.on('data', d => {
    b += d;
    if (!b.includes('\r')) return;
    if (b.trim() !== 'CODE-OK') { process.stdout.write('\r\nInvalid code\r\n'); process.exit(1); }
    const f = path.join(os.homedir(), '.claude', '.credentials.json');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ claudeAiOauth: { accessToken: 'x', refreshToken: 'y', expiresAt: Date.now() + 8 * 3600e3, refreshTokenExpiresAt: Date.now() + 30 * 86400e3 } }));
    process.stdout.write('\r\nLogin successful.\r\n');
    process.exit(0);
  });
  return;
}
// `claude -p` (analyse de la mémoire IA, lib/memai) : appel noté dans ~/.fake-ai-calls.jsonl ; réponse JSON
// avec structured_output (FAKE_AI_OUT : fichier de la réponse ; FAKE_AI_FAIL=1 : erreur d'API)
if (argv.includes('-p')) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { input += d; });
  process.stdin.on('end', async () => {
    if (process.env.FAKE_AI_DELAY) await new Promise(r => setTimeout(r, Number(process.env.FAKE_AI_DELAY))); // analyse lente (test)
    fs.appendFileSync(path.join(os.homedir(), '.fake-ai-calls.jsonl'), JSON.stringify({ args: argv, env: { CSM_ID: process.env.CSM_ID, CSM_PORT: process.env.CSM_PORT }, cwd: process.cwd(), input }) + '\n');
    if (process.env.FAKE_AI_FAIL === '1') { console.log(JSON.stringify({ type: 'result', is_error: true, result: 'API Error: 529 overloaded' })); process.exit(0); }
    const first = (input.match(/Demande : (.*)/) || [, 'inconnu'])[1].slice(0, 40);
    // nouveau sujet (test du découpage) : un résumé précédent, et une demande « nouveau-sujet » qu'il ne couvre pas
    const prev = (input.match(/mets-le à jour[^\n]*\n(.*)/) || [])[1] || '';
    const newTopic = !!prev && /nouveau-sujet/.test(first) && !/nouveau-sujet/.test(prev);
    // message de commit (lib/git.js)
    if (/Écris le message de commit git/.test(input)) {
      const r = { message: 'Corrige le calcul du compte rendu' };
      console.log(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(r), structured_output: r }));
      process.exit(0);
    }
    // relecture avant commit (lib/git.js) : une remarque sur la première ligne ajoutée du diff
    if (/Tu relis, avant commit/.test(input)) {
      const f = (input.match(/^\+\+\+ b\/(.+)$/m) || input.match(/nouveau fichier : (.+)/) || [, 'inconnu'])[1];
      const r = { summary: 'Une remarque.', findings: [{ file: f, line: 1, severity: 'important', message: 'division par zéro possible', fix: 'vérifier le diviseur' }] };
      console.log(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(r), structured_output: r }));
      process.exit(0);
    }
    const out = process.env.FAKE_AI_OUT ? JSON.parse(fs.readFileSync(process.env.FAKE_AI_OUT, 'utf8')) : {
      newTopic, summary: { title: 'Sujet : ' + first, request: 'La demande.', state: 'Fait.', next: 'rien' },
      observations: [{ type: 'decision', title: 'Choix fait', body: 'Parce que.', files: [], keywords: ['choix', 'choice'] }],
    };
    console.log(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(out), structured_output: out }));
    process.exit(0);
  });
  return;
}

const settings = JSON.parse(fs.readFileSync(opt('--settings'), 'utf8'));
// bac à sable qui ne démarre pas (marqueur ~/.fake-sandbox-fail, test S-03) : comme Claude Code avec failIfUnavailable,
// tentative notée dans ~/.fake-sandbox-attempts.jsonl, erreur affichée, arrêt sans repli
if (settings.sandbox?.enabled && settings.sandbox.failIfUnavailable && fs.existsSync(path.join(os.homedir(), '.fake-sandbox-fail'))) {
  fs.appendFileSync(path.join(os.homedir(), '.fake-sandbox-attempts.jsonl'), JSON.stringify({ csm: process.env.CSM_ID, at: Date.now() }) + '\n');
  process.stdout.write('Error: sandbox unavailable (faux bac à sable en échec)\r\n');
  process.exit(1);
}
const resume = opt('--resume');
const fork = argv.includes('--fork-session');
const sessionId = resume && !fork ? resume : crypto.randomUUID();
const cwd = process.cwd();
const dir = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, `${sessionId}.jsonl`);
// comme Claude Code : --resume ne cherche la conversation que dans le dossier de travail ; rangée sous un autre
// dossier, « No conversation found » et arrêt (une conversation absente partout reste acceptée : session neuve)
if (resume && !fork && !fs.existsSync(transcript) && fs.readdirSync(path.dirname(dir)).some(d => fs.existsSync(path.join(path.dirname(dir), d, `${resume}.jsonl`)))) {
  process.stdout.write(`No conversation found with session ID: ${resume}\r\n`);
  process.exit(1);
}
if (resume && fork) { const src = fs.readdirSync(path.dirname(dir)).map(d => path.join(path.dirname(dir), d, `${resume}.jsonl`)).find(fs.existsSync); if (src) fs.copyFileSync(src, transcript); }
// variables claude-mem reçues (test de la mémoire synchronisée)
if (process.env.CSM_ID && process.env.CLAUDE_MEM_DATA_DIR) fs.writeFileSync(path.join(process.env.CLAUDE_MEM_DATA_DIR, `env-${process.env.CSM_ID}.json`), JSON.stringify({ CLAUDE_MEM_DATA_DIR: process.env.CLAUDE_MEM_DATA_DIR, CLAUDE_MEM_WORKER_PORT: process.env.CLAUDE_MEM_WORKER_PORT }));
fs.writeFileSync(path.join(dir, `${sessionId}.settings.json`), JSON.stringify(settings)); // réglages reçus par --settings (test)
fs.writeFileSync(path.join(dir, `${sessionId}.args.json`), JSON.stringify(argv)); // arguments reçus (test : --mcp-config)
// environnement reçu : PAT (test du coffre), pas de bascule de modèle ; variables de CSM et noms de toutes les variables
// (caractérisation S-01) ; FAKE_ENV_SHOW (noms séparés par des virgules) : valeurs de ces variables. Jamais la valeur du jeton ;
// SONAR_TOKEN noté seulement si c'est une valeur de test (« sonar-… »), sinon sa seule présence.
const env = process.env, show = String(env.FAKE_ENV_SHOW || '').split(',').map(x => x.trim()).filter(Boolean);
fs.writeFileSync(path.join(dir, `${sessionId}.env.json`), JSON.stringify({
  AZURE_DEVOPS_PAT: env.AZURE_DEVOPS_PAT, AZURE_DEVOPS_EXT_PAT: env.AZURE_DEVOPS_EXT_PAT, SONAR_TOKEN: env.SONAR_TOKEN?.startsWith('sonar-') ? env.SONAR_TOKEN : undefined, SONAR_TOKEN_SET: !!env.SONAR_TOKEN, CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: env.CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK,
  CSM_ID: env.CSM_ID, CSM_PORT: env.CSM_PORT, CSM_TOKEN_SET: !!env.CSM_TOKEN, COLORTERM: env.COLORTERM, CLAUDE_ENV_FILE: env.CLAUDE_ENV_FILE,
  CSM_USER_ENV_FILE: env.CSM_USER_ENV_FILE, CSM_SHARE: env.CSM_SHARE, CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN,
  CSM_VIEW_FILE: env.CSM_VIEW_FILE, PATH: env.PATH ?? env.Path, keys: Object.keys(env).sort((a, b) => a.localeCompare(b)),
  CSM_MCP_COLLAB: env.CSM_MCP_COLLAB, XDG_CACHE_HOME: env.XDG_CACHE_HOME, npm_config_cache: env.npm_config_cache, // session partagée (S-03)
  show: Object.fromEntries(show.filter(k => k !== 'CSM_TOKEN').map(k => [k, env[k]])),
}));
// processus en cours par session (~/.fake-pids/<CSM_ID>-<pid>) : repère un claude laissé orphelin (test)
// jeton reçu par la session (~/.fake-tokens/<CSM_ID>, dossier temporaire des tests) : propre à chaque session (S-06)
if (process.env.CSM_ID) { const td = path.join(os.homedir(), '.fake-tokens'); fs.mkdirSync(td, { recursive: true }); fs.writeFileSync(path.join(td, process.env.CSM_ID), process.env.CSM_TOKEN || ''); }
if (process.env.CSM_ID) { const pd = path.join(os.homedir(), '.fake-pids'); fs.mkdirSync(pd, { recursive: true }); fs.writeFileSync(path.join(pd, `${process.env.CSM_ID}-${process.pid}`), ''); }
const log = o => fs.appendFileSync(transcript, JSON.stringify({ ...o, sessionId, cwd, timestamp: new Date().toISOString() }) + '\n');

let mode = argv.includes('--dangerously-skip-permissions') ? 'bypassPermissions' : opt('--permission-mode') || 'default', refused = ''; // mode dit à chaque hook, changé par Maj+Tab
function hook(ev, data = {}) {
  return Promise.all((settings.hooks[ev] || []).flatMap(h => h.hooks).map(h => new Promise(res => {
    // comme Claude Code : le contexte renvoyé par le hook SessionStart est donné à Claude (ici, gardé dans un fichier)
    const p = exec(h.command, { env: process.env }, (err, stdout) => {
      try { const c = ev === 'SessionStart' && stdout.trim() && JSON.parse(stdout).hookSpecificOutput?.additionalContext; if (c) fs.writeFileSync(path.join(dir, `${sessionId}.context.txt`), c); } catch { }
      // comme Claude Code : un message refusé par le hook n'est jamais lu, sa raison est affichée
      try { const v = ev === 'UserPromptSubmit' && stdout.trim() && JSON.parse(stdout); if (v?.decision === 'block') refused = v.reason;
        const more = v?.hookSpecificOutput?.additionalContext; if (more) log({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [more] } }); } catch { }
      res();
    });
    p.stdin.on('error', () => { }); // commande finie avant d'avoir tout lu (EPIPE) : Claude continue, lui aussi
    p.stdin.end(JSON.stringify({ session_id: sessionId, hook_event_name: ev, cwd, ...(ev === 'SessionStart' ? {} : { permission_mode: mode }), ...data }));
  })));
}

const out = s => process.stdout.write(s);
let turn = 0;
const queued = []; // comme Claude Code : un message tapé pendant un tour part au tour suivant
let pending = null; // 'busy' : long tour qui finit seul ; 'long' : réponse en cours (Ctrl+C l'interrompt) ; 'ask' : attend une permission (Entrée répond)
// texte collé : entouré d'une balise pour les hooks, comme Claude Code 2.1.358
const wrapped = text => `\n\n<pasted_content id="fa4e">\n${text}\n</pasted_content id="fa4e">\n`;
async function prompt(text, said = text) {
  // mots déclencheurs du faux claude : pas dans la consigne que CSM ajoute après un message d'un contact (« — Ce message… ») ni l'explication d'une session débloquée
  const k = String(text).split(/\n\n— |\n\n\(Une demande attendait /)[0];
  if (/travail-long/.test(k)) pending = 'busy'; // occupé dès le début du tour, comme Claude Code : un message reçu pendant les premiers hooks attend
  turn++;
  log({ type: 'user', message: { role: 'user', content: text }, uuid: crypto.randomUUID() });
  refused = ''; await hook('UserPromptSubmit', { prompt: said });
  if (refused) { out(`\r\nREFUSÉ:${refused}\r\n❯ `); return; }
  await hook('PreToolUse', { tool_name: 'Read' });
  // comme Claude Code : Ctrl+C n'appelle aucun hook, seule une ligne est ajoutée au transcript
  if (/longue/.test(k)) { pending = 'long'; out('\r\n✻ réfléchit…'); return; }
  if (/travail-long/.test(k)) { // long tour qui se termine seul ; les messages reçus entre-temps partent ensuite
    pending = 'busy'; out('\r\n✻ travaille…');
    // « travail-long-groupe » (vue partagée) : 9 s, pour que le test voie à coup sûr les deux sessions travailler
    const step = /groupe/.test(k) ? 1500 : 400;
    for (let k = 0; k < 6; k++) { await new Promise(r => setTimeout(r, step)); await hook('PreToolUse', { tool_name: 'Bash' }); }
    out(`\r\n● echo: ${text}\r\n`); await hook('Stop'); out('\r\n❯ ');
    pending = null;
    for (const l of queued.splice(0)) await prompt(l);
    return;
  }
  // compactage automatique en plein tour : SessionStart (source compact) du même processus, puis le tour continue
  if (/compacte/.test(k)) { await hook('SessionStart', { source: 'compact' }); out('\r\nCOMPACTÉ\r\n'); await new Promise(r => setTimeout(r, 1500)); }
  // question à choix (AskUserQuestion) : annoncée par le hook, comme Claude Code ; Entrée ou un chiffre y répond
  if (/pose-une-question/.test(k)) {
    await hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Quelle couleur ?', header: 'Couleur', multiSelect: false, options: [{ label: 'Rouge', description: 'Chaud' }, { label: 'Bleu', description: 'Froid' }] }, { question: 'Quels fruits ?', header: 'Fruits', multiSelect: true, options: [{ label: 'Pomme', description: '' }, { label: 'Kiwi', description: '' }] }] } });
    pending = 'ask'; await hook('Notification', { message: 'Claude needs your input' }); out('\r\nQuelle couleur ?\r\n❯ 1. Rouge\r\n  2. Bleu\r\n  esc to cancel'); return;
  }
  // autorisation d'un outil de connecteur, comme Claude Code : l'action est déjà dans la conversation, l'écran la nomme au-dessus de la question
  if (/accord-mail/.test(k)) {
    pending = 'ask'; log({ type: 'assistant', uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_mail', name: 'mcp__claude_ai_Microsoft_365__read_resource', input: { uri: 'mail:///messages/transfert' } }] } });
    out('\r\n● Je lis ce transfert.\r\n\r\n─────────────────────────\r\n Tool use\r\n\r\n   Microsoft 365 - read_resource(uri: "mail:///messages/transfert") (MCP)\r\n   Read a mail message\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No, and tell Claude what to do differently (esc)\r\n');
    await hook('Notification', { message: 'Claude needs your permission' }); return;
  }
  if (/grande-commande/.test(k)) { // commande de 60 lignes : le petit terminal du chat défile
    log({ type: 'assistant', uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_long', name: 'Bash', input: { command: Array.from({ length: 60 }, (_, n) => 'echo ligne-' + n).join('\n') } }] } });
    log({ type: 'user', uuid: crypto.randomUUID(), toolUseResult: {}, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_long', content: 'fini' }] } }); await hook('Stop'); out('\r\n❯ '); return;
  }
  if (/recherches-suivies/.test(k)) { // cinq recherches à la suite, dans des endroits différents : chacune finit avant la suivante
    const all = [['mcp__kalyxo-mem__chercher', { requete: 'x', query: 'ancien dépôt' }], ['mcp__kalyxo-mem__details', { id: 'ddc6d7d0-e048:45' }], ['mcp__kalyxo-mem__savoir', { q: 'contrat' }], ['WebSearch', { query: 'météo du jour' }], ['Grep', { pattern: 'function draw' }]];
    for (const [n, [name, input]] of all.entries()) {
      log({ type: 'assistant', uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_r' + n, name, input }] } }); await new Promise(r => setTimeout(r, 1900));
      log({ type: 'user', uuid: crypto.randomUUID(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_r' + n, content: name === 'Grep' ? 'public/chat.js:317' : 'trouvé' }] } });
    }
    await hook('Stop'); out('\r\n❯ '); return;
  }
  if (/appel-machine/.test(k)) { // une autre machine est appelée : réponse quatre secondes après, puis fin du tour
    log({ type: 'assistant', uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_appel', name: 'mcp__kalyxo-mem__reveiller', input: { machine: 'PC-ESSAI', session: 'SITE', message: 'bonjour' } }] } });
    await new Promise(r => setTimeout(r, 4000));
    log({ type: 'user', uuid: crypto.randomUUID(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_appel', content: 'remis' }] } }); await new Promise(r => setTimeout(r, 1000)); await hook('Stop'); out('\r\n❯ '); return;
  }
  if (/accord-brouillon/.test(k)) { // autorisée : l'action se finit, puis Claude réfléchit longtemps avant la suite, sans aucun hook
    pending = 'brouillon'; log({ type: 'assistant', uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_brouillon', name: 'mcp__claude_ai_Microsoft_365__outlook_create_draft', input: { subject: 'Essai' } }] } });
    out('\r\n─────────────────────────\r\n Tool use\r\n\r\n   Microsoft 365 - outlook_create_draft(subject: "Essai") (MCP)\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No (esc)\r\n');
    await hook('Notification', { message: 'Claude needs your permission' }); return;
  }
  if (/accord-deux/.test(k)) { // deux commandes en attente ; l'écran montre l'une d'elles, qui parle du coffre
    pending = 'ask'; log({ type: 'assistant', uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_d1', name: 'Bash', input: { command: 'ls' } }, { type: 'tool_use', id: 'toolu_d2', name: 'Bash', input: { command: 'rm -rf coffre/' } }] } });
    out('\r\n─────────────────────────\r\n Bash command\r\n\r\n   rm -rf coffre/\r\n   Efface le dossier coffre\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No (esc)\r\n');
    await hook('Notification', { message: 'Claude needs your permission' }); return;
  }
  if (/accord-coffre/.test(k)) { // outil du Coffre : l'écran de Claude Code montre la valeur
    pending = 'ask'; log({ type: 'assistant', uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_coffre', name: 'mcp__kalyxo-mem__coffre', input: { nom: 'Essai', valeur: 'FAUX-SECRET-123', variable: 'ESSAI' } }] } });
    out('\r\n─────────────────────────\r\n Tool use\r\n\r\n   kalyxo-mem - coffre(nom: "Essai", valeur: "FAUX-SECRET-123", variable: "ESSAI") (MCP)\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No (esc)\r\n');
    await hook('Notification', { message: 'Claude needs your permission' }); return;
  }
  if (/accord-refus/.test(k)) { // refusée : comme le vrai, seulement notée dans la conversation, aucun hook
    pending = 'refus'; log({ type: 'assistant', uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_refus', name: 'Bash', input: { command: 'ls' } }] } });
    await hook('Notification', { message: 'Claude needs your permission' }); out('\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n'); return;
  }
  if (/demande/.test(k)) { pending = 'ask'; await hook('Notification', { message: 'Claude needs your permission' }); out('\r\nDo you want to proceed? ❯ 1. Yes'); return; }
  // commande laissée en arrière-plan (outil Bash) : la session ne doit pas être mise en veille tant qu'elle tourne
  if (/arriere-plan/.test(k)) require('node:child_process').spawn(process.execPath, ['-e', `setTimeout(() => {}, ${process.platform === 'win32' ? 30000 : 9000})`, 'CSM_FAKE_BG'], { stdio: 'ignore' });
  const images = (text.match(/(?<!\S)\S+\.(png|jpe?g|gif|webp)/gi) || []).length;
  const reply = `echo: ${text.replace(/(?<!\S)\S+\.(png|jpe?g|gif|webp)/gi, m => `[Image #${images}]`)}`;
  log({ type: 'assistant', message: { id: `msg_${turn}_${sessionId.slice(0, 6)}`, model: 'claude-haiku-4-5', role: 'assistant',
    content: [{ type: 'text', text: reply }, { type: 'tool_use', name: 'Read', input: { file_path: path.join(cwd, 'README.md') } }],
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } } });
  // session d'un type d'extension : consignes reçues (--append-system-prompt) et vue écrite dans CSM_VIEW_FILE
  // variables de couleur reçues (3.94.1 : jamais NO_COLOR, même si le serveur en a hérité)
  // long collage (3.94.1) : longueur reçue, et texte intact (rien de perdu ni de mélangé)
  // (aussi pour tout texte très long : si le début du collage est perdu, le test montre ce qui est arrivé)
  if (/COLLAGE-LONG/.test(k) || text.length > 10000) { const want = 'COLLAGE-LONG ' + 'abcdefghij'.repeat(2000) + ' FIN'; out(`\r\nLONGUEUR:${text.length}|INTACT:${text.includes(want) ? 'oui' : 'non'}|DEBUT:${JSON.stringify(text.slice(0, 24))}\r\n`); }
  if (/montre-couleurs/.test(k)) out(`\r\nCOULEURS:NO_COLOR=${process.env.NO_COLOR || '-'}|TERM=${process.env.TERM || '-'}|COLORTERM=${process.env.COLORTERM || '-'}\r\n`);
  if (/montre-consignes/.test(k)) out(`\r\nCONSIGNES:${(opt('--append-system-prompt') || '').split('\n')[0]}|VUE:${process.env.CSM_VIEW_FILE ? 'oui' : 'non'}\r\n`);
  if (/ecris-vue/.test(k) && process.env.CSM_VIEW_FILE) {
    fs.writeFileSync(process.env.CSM_VIEW_FILE, JSON.stringify({
      title: 'Analyse <b>test</b>', meta: [{ label: 'État', value: 'Active' }],
      sections: [
        { kind: 'text', title: 'Constat', text: 'Tout <script>alert(1)</script> va bien' },
        { kind: 'checklist', title: 'Actions', items: [{ label: 'Publier', done: false }] },
        { kind: 'draft', title: 'Commentaire', text: 'Bonjour', actions: [{ label: 'Publier', send: 'publie : {draft}' }] },
        { kind: 'inconnu', text: 'ignoré' },
      ],
    }));
  }
  // publication : l'affichage est réécrit (état « publié »)
  if (/publie :/.test(k) && process.env.CSM_VIEW_FILE) fs.writeFileSync(process.env.CSM_VIEW_FILE, JSON.stringify({ title: 'Publié', sections: [{ kind: 'text', text: 'publié' }] }));
  if (/montre-jeton/.test(k)) out(`\r\nJETON:${process.env.CSM_TOKEN}\r\n`);
  // comme l'indicateur de Claude Code : « redessine N » réécrit N fois les 5 mêmes lignes en bas de l'écran
  // (beaucoup de sortie, aucune ligne de plus dans le terminal)
  if (/^redessine (\d+)/.test(k)) {
    const n = Number(RegExp.$1);
    out('\r\n\r\n\r\n\r\n\r\n');
    for (let k = 0; k < n; k += 200) {
      let chunk = '';
      for (let j = k; j < Math.min(n, k + 200); j++) {
        chunk += '\x1b[5A';
        for (let l = 0; l < 5; l++) chunk += `\r\x1b[2K\x1b[33m✻ Réflexion ${j} · ligne ${l} ${'·'.repeat(60)}\x1b[0m\r\n`;
      }
      out(chunk);
      await new Promise(r => setTimeout(r, 5));
    }
  }
  // mesure de performance (test/bench.js) : « flot N S » écrit N lignes colorées réparties sur S secondes
  if (/^flot (\d+) (\d+)/.test(k)) {
    const n = Number(RegExp.$1), ms = Number(RegExp.$2) * 1000, batch = Math.max(1, Math.ceil(n / Math.max(1, ms / 50)));
    for (let k = 0; k < n; k += batch) {
      let chunk = '';
      for (let j = k; j < Math.min(n, k + batch); j++) chunk += `\x1b[3${j % 7 + 1}m● ligne ${j}\x1b[0m outil Read(src/fichier-${j % 97}.js) — ${'x'.repeat(j % 60)}\r\n`;
      out(chunk);
      if (ms) await new Promise(r => setTimeout(r, 50));
    }
  }
  if (/touch (\S+)/.test(k)) fs.writeFileSync(path.join(cwd, RegExp.$1), `créé par le faux claude (${turn})\n`);
  out(`\r\n● ${reply}\r\n`);
  if (/attends/.test(k)) await hook('Notification', { message: 'Claude attend ta permission' });
  if (/quota-limite/.test(k)) out('\r\n  ⎿  5-hour limit reached ∙ resets 3am\r\n'); // message de Claude Code à la limite
  // « taches-de-fond » : comme Claude Code 2.1.358, la liste de ce qui tourne en fond accompagne la fin du tour
  await hook('Stop', /taches-de-fond/.test(k) ? { background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'Suivi des tests', command: 'secret-de-commande' }, { id: 'b2', type: 'shell', status: 'completed', description: 'finie' }], session_crons: [{ id: 'c1', schedule: '*/29 * * * *', recurring: true, prompt: 'regarde GitHub' }] } : {});
  out('\r\n❯ ');
}

void (async () => {
  // touches lues dès le lancement et gardées jusqu'à l'invite : sans cela, le terminal coupait un long message arrivé pendant le démarrage
  const early = [], keepEarly = c => early.push(c); process.stdin.setRawMode?.(true); process.stdin.on('data', keepEarly);
  await hook('SessionStart', { source: resume ? 'resume' : 'startup' });
  if (argv.includes('--chrome')) out('CHROME:oui\r\n');
  const rtkHook = (settings.hooks?.PreToolUse || []).flatMap(g => g.hooks || []).find(h => /hook claude/.test(h.command || ''));
  if (rtkHook) out(`RTKHOOK:${rtkHook.command}\r\nPATHHEAD:${(process.env.PATH || process.env.Path || '').split(path.delimiter)[0]}\r\n`);
  // script lu par l'outil Bash avant chaque commande (RTK de CSM en tête du PATH)
  if (process.env.CLAUDE_ENV_FILE) { try { out(`RTKENV:${require('fs').readFileSync(process.env.CLAUDE_ENV_FILE, 'utf8').split('\n').find(l => l.startsWith('export PATH=')) || ''}|USER:${process.env.CSM_USER_ENV_FILE || ''}\r\n`); } catch { } }
  if (argv.includes('--remote-control')) out(`REMOTE:${opt('--remote-control')}\r\n`);
  if (settings.language) out(`LANGUE:${settings.language}\r\n`);
  if (settings.crossSessionInbound) out(`MESSAGES:${settings.crossSessionInbound}\r\n`);
  if (settings.spinnerVerbs) out(`SPINNER:${settings.spinnerVerbs.mode}:${settings.spinnerVerbs.verbs[0]}\r\n`);
  if (process.env.HOME || process.env.USERPROFILE) {
    try {
      const cj = JSON.parse(fs.readFileSync(path.join(process.env.USERPROFILE || process.env.HOME, '.claude.json'), 'utf8'));
      const here = fs.realpathSync(process.cwd());
      const ok = Object.entries(cj.projects || {}).some(([k, v]) => { try { return v.hasTrustDialogAccepted && fs.realpathSync(k) === here; } catch { return false; } });
      if (ok) out('CONFIANCE:oui\r\n');
    } catch { }
  }
  // nom de la session pour les autres sessions : --name, sinon la dernière entrée agent-name de la conversation
  const agentName = opt('--name') || (fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8').split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(o => o && o.type === 'agent-name').map(o => o.agentName).pop() : undefined);
  if (agentName) out(`NOM:${agentName}\r\n`);
  out(`AFFICHAGE:${process.env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN === '1' ? 'classique' : 'plein-ecran'}\r\n`);
  out(`SIGNATURE:${settings.attribution ? JSON.stringify(settings.attribution) + '|' + settings.includeCoAuthoredBy : 'claude'}\r\n`);
  out(`FAUX CLAUDE prêt${resume ? '(reprise ' + resume.slice(0, 8) + ')' : ''} — session ${sessionId}\r\n❯ `);
  let buf = '', cur = '', inPaste = false, byPaste = false, tail = '';
  const ESC = String.fromCharCode(27); // Échap, sans caractère de contrôle dans les expressions régulières
  const askKey = new RegExp(`[\\r\\n12${ESC}]`), askChoice = new RegExp(`[12${ESC}]`);
  const PASTE_ON = `${ESC}[200~`, PASTE_OFF = `${ESC}[201~`;
  process.stdin.off('data', keepEarly);
  process.stdin.on('data', chunk => {
    // comme Claude Code : un collage (entre ESC[200~ et ESC[201~) peut arriver en plusieurs morceaux, ses retours à la
    // ligne font partie du texte ; seul Entrée hors collage envoie. Une marque coupée en fin de morceau attend la suite.
    let d = tail + chunk.toString('utf8'); tail = '';
    const cut = d.lastIndexOf(ESC);
    const end = cut >= 0 ? d.slice(cut) : '';
    if (end.length > 1 && end.length < PASTE_ON.length && (PASTE_ON.startsWith(end) || PASTE_OFF.startsWith(end))) { tail = end; d = d.slice(0, cut); } // Échap seul : jamais retenu
    buf += d;
    if (buf.includes(`${ESC}[Z`)) { mode = mode === 'default' ? 'acceptEdits' : 'default'; buf = ''; d = d.replace(`${ESC}[Z`, ''); }
    if ((pending === 'long' && buf.includes('\x03')) || (pending === 'refus' && (buf.includes('2') || buf === ESC))) {
      buf = ''; cur = ''; pending = null;
      log({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, uuid: crypto.randomUUID() });
      out('\r\n  ⎿ Interrupted · What should Claude do instead?\r\n❯ ');
      return;
    }
    if (pending === 'brouillon' && buf.includes('1')) {
      buf = ''; cur = ''; pending = null; out('\x1b[2J\x1b[H\r\n● Brouillon créé\r\n');
      log({ type: 'user', uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_brouillon', content: 'créé' }] } });
      setTimeout(() => { void hook('Stop'); out('\r\n❯ '); }, 9000);
      return;
    }
    // comme Claude Code : 1 / 2 / Échap répondent directement à une demande d'autorisation (Entrée = choix courant)
    if (pending === 'ask' && askKey.test(buf)) {
      const r = (buf.match(askChoice) || ['1'])[0];
      buf = ''; cur = ''; pending = null;
      out(`\r\nAUTORISATION:${r === '\x1b' ? 'non' : r === '2' ? 'toujours' : 'oui'}`);
      void hook('Stop').then(() => out('\r\n❯ '));
      return;
    }
    buf = '';
    for (let k = 0; k < d.length; k++) {
      if (d.startsWith(PASTE_ON, k)) { inPaste = byPaste = true; k += PASTE_ON.length - 1; continue; }
      if (d.startsWith(PASTE_OFF, k)) { inPaste = false; k += PASTE_OFF.length - 1; continue; }
      if (d.startsWith(`${ESC}[3~`, k)) { k += 3; continue; } // Suppr : curseur toujours à la fin ici
      const ch = d[k];
      if (ch === '\x7f') { cur = cur.slice(0, -1); continue; }
      if ((ch === '\r' || ch === '\n') && !inPaste) {
        const line = cur.trim(), whole = byPaste; cur = ''; byPaste = false;
        if (line === '/exit') { void hook('SessionEnd').then(() => process.exit(0)); return; }
        if (line.startsWith('/rename ')) { log({ type: 'agent-name', agentName: line.slice(8) }); out(`\r\nRENOMMÉE:${line.slice(8)}\r\n❯ `); continue; }
        if (line && pending === 'busy') queued.push(line);
        else if (line) void prompt(line, whole ? wrapped(line) : line);
      } else cur += ch === '\r' ? '\n' : ch;
    }
  });
  for (const c of early) process.stdin.emit('data', c);
})();
