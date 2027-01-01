'use strict';
const os = require('os'), path = require('path');
// Hooks de Claude Code : ce que CSM garde de l'entrée (shape) et ce qu'il répond sur la sortie (output). Partagé par
// hook.js (lancé par Node) et par la route /api/hook/raw (appel direct par curl, sans Node : plus rapide sous Windows).

// champs utiles au garde-fou (commande, chemin, adresse) : jamais le contenu entier d'un fichier écrit. Ce que CSM ne voit
// pas en entier est signalé (partial) et fait demander l'accord (lib/salons.js collabGuard) : « coupé » (valeur plus longue
// que GUARD_MAX) ou « inconnu » (paramètre d'un outil que CSM ne connaît pas)
const GUARD_MAX = 200000, GUARD_KEYS = ['command', 'file_path', 'path', 'notebook_path', 'url', 'pattern', 'glob', 'description'];
const KNOWN_TOOLS = /^(Bash|BashOutput|KillShell|KillBash|PowerShell|Read|Edit|MultiEdit|Write|NotebookEdit|NotebookRead|Glob|Grep|LS|WebFetch|WebSearch|Task\w*|Agent|Todo\w*|ExitPlanMode|EnterPlanMode|AskUserQuestion|Skill|SlashCommand|ToolSearch|mcp__(?:kalyxo-mem|csm-memoire)__\w+)$/;
function guardInput(t, tool = '') {
  const o = {}, x = t && typeof t === 'object' ? t : {};
  for (const k of GUARD_KEYS) if (typeof x[k] === 'string') { o[k] = x[k].slice(0, GUARD_MAX); if (x[k].length > GUARD_MAX) o.partial = 'coupé'; }
  if (!o.partial && !KNOWN_TOOLS.test(tool) && Object.keys(x).some(k => !GUARD_KEYS.includes(k) || typeof x[k] !== 'string')) o.partial = 'inconnu';
  return o;
}
const WRITES = /^(Edit|Write|MultiEdit|NotebookEdit)$/;

// Dossiers visés par une commande du tour (cd, pushd, Set-Location, git -C) : fichiers changés par sed, un script…
function commandDirs(cmd, base) {
  const out = [];
  const re = /(?:^|[;&|(]\s*)(?:cd|pushd|Set-Location|sl)\s+(?:-(?:Path|LiteralPath)\s+)?("[^"]+"|'[^']+'|[^\s;&|)]+)|\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/gi;
  for (const m of String(cmd || '').matchAll(re)) {
    let d = (m[1] || m[2] || '').replace(/^["']|["']$/g, '');
    if (!d || d === '-') continue;
    d = d.replace(/^~(?=$|[\\/])/, os.homedir());
    if (process.platform === 'win32') d = d.replace(/^\/([a-z])(?=\/|$)/i, (_, l) => l.toUpperCase() + ':');
    out.push(path.resolve(base || os.homedir(), d));
  }
  return out;
}


// travail en fond annoncé à la fin d'un tour (lib/bgwork.js) : descriptions et rappels, jamais les commandes ; null : liste non donnée
function backgroundOf(d) {
  if (!Array.isArray(d.background_tasks) && !Array.isArray(d.session_crons)) return null;
  const text = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : ''), list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object').slice(0, 20) : []);
  return { tasks: list(d.background_tasks).filter(x => x.status === undefined || x.status === 'running').map(x => text(x.description, 200) || text(x.type, 40) || 'tâche'),
    crons: list(d.session_crons).map(x => ({ schedule: text(x.schedule, 60), recurring: x.recurring === true, prompt: text(x.prompt, 2000) })).filter(x => x.prompt) };
}

// texte collé d'un bloc, comme Kalyxo envoie ses messages : Claude Code l'entoure de <pasted_content id="…">. Retiré du début : Kalyxo reconnaît un
// message de contact, une lettre ou « continue » à ses premiers mots, et les garde-fous en dépendent
function unwrapped(prompt) {
  let v = prompt;
  for (let m = PASTED.exec(v); m; m = PASTED.exec(v)) v = v.slice(m[0].length);
  return v;
}
const PASTED = /^\s{0,20}<pasted_content\b[^>\n]{0,200}>\s{0,20}/;

// entrée brute de Claude Code (stdin du hook) → données envoyées à CSM
// question à choix de Claude (AskUserQuestion) : montrée avec de vrais boutons par le mode chat (public/chat.js) ; locale, jamais gardée
function questionsOf(list) {
  const cut = (v, n) => String(v ?? '').slice(0, n);
  return (Array.isArray(list) ? list : []).slice(0, 4).map(q => ({ question: cut(q?.question, 1000), header: cut(q?.header, 60), multi: q?.multiSelect === true,
    options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map(o => ({ label: cut(o?.label, 200), text: cut(o?.description, 600) })) })).filter(q => q.question && q.options.length);
}
function shape(event, data) {
  const d = data && typeof data === 'object' ? data : {};
  const ti = d.tool_input && typeof d.tool_input === 'object' ? d.tool_input : {};
  return {
    session_id: d.session_id, ...(typeof d.cwd === 'string' ? { cwd: d.cwd.slice(0, 4000) } : {}), message: d.message, tool_name: d.tool_name, source: d.source, stop_hook_active: !!d.stop_hook_active,
    ...(event === 'fail' ? { error: String(d.error || 'unknown').slice(0, 40) } : {}), // StopFailure : genre d'erreur, jamais son texte
    ...(event === 'idle' && backgroundOf(d) ? { background: backgroundOf(d) } : {}),
    // mode d'autorisation du moment (il se change en cours de session) : dit si elle demande avant d'agir (lib/courrier.js)
    ...(typeof d.permission_mode === 'string' ? { permission_mode: d.permission_mode.slice(0, 40) } : {}),
    ...(typeof d.notification_type === 'string' ? { notification_type: d.notification_type } : {}),
    // début du message envoyé (UserPromptSubmit) : reconnaît la demande du plafond de quota (lib/quotastop.js) ; local seulement
    ...(typeof d.prompt === 'string' ? { prompt: unwrapped(d.prompt.slice(0, 2000)).slice(0, 200) } : {}),
    // garde-fou d'une session partagée avec un contact (3.96) : l'outil et ses paramètres, jugés par CSM
    ...(event === 'guard' ? { tool_input: guardInput(ti, String(d.tool_name || '')) } : {}),
    // fichier écrit par Claude (Edit, Write…) : l'analyse Sonar de fin de tour regarde ce qu'il a vraiment écrit (lib/sonar.js)
    ...(event === 'working' && WRITES.test(String(d.tool_name || '')) && typeof (ti.file_path || ti.notebook_path) === 'string'
      ? { tool_input: { file_path: String(ti.file_path || ti.notebook_path).slice(0, 4000) } } : {}),
    ...(event === 'working' && d.tool_name === 'AskUserQuestion' ? { questions: questionsOf(ti.questions) } : {}),
    // commande : seulement les dossiers qu'elle vise (fichiers changés par sed, un script…), jamais son texte
    ...(event === 'working' && /^(Bash|PowerShell)$/.test(String(d.tool_name || '')) && typeof ti.command === 'string' ? { dirs: commandDirs(ti.command.slice(0, GUARD_MAX), d.cwd) } : {}),
  };
}

// réponse de CSM → texte attendu par Claude Code sur la sortie du hook ('' : rien à dire)
function output(event, v) {
  v = v && typeof v === 'object' ? v : {};
  // garde-fou (3.96) : décision de CSM pour cet outil (ask : Claude Code demande à l'utilisateur ; deny : refusé). « Rien à
  // dire » est explicite ({ none: true }) : une réponse absente, en erreur ou sans décision valable fait demander
  if (event === 'guard' && v.none === true) return '';
  if (event === 'guard' && !['ask', 'deny', 'allow'].includes(v.decision)) v = { decision: 'ask', reason: 'réponse de Kalyxo illisible : vérification de la collaboration impossible' };
  if (event === 'guard') return v.decision ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: v.decision, permissionDecisionReason: v.reason || '' } }) : '';
  // message refusé avant d'être lu (UserPromptSubmit, lib/courrier.js) : raison montrée à l'utilisateur, jamais donnée à Claude
  if (event === 'working' && v.refuse) return JSON.stringify({ decision: 'block', reason: v.refuse });
  // information de Kalyxo jointe au message qui vient de partir (session arrivée d'une autre machine)
  if (event === 'working' && v.context) return JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: v.context } });
  // écriture d'un fichier qu'une autre session vient de modifier (lib/conflicts.js) : Claude Code demande à l'utilisateur
  if (event === 'working') return v.decision ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: v.decision, permissionDecisionReason: v.reason || '' } }) : '';
  // fin de tour : problèmes trouvés par l'analyse Sonar, Claude continue pour les corriger (decision: block)
  if (event === 'idle') {
    if (v.block && v.reason) return JSON.stringify({ decision: 'block', reason: v.reason });
    return v.message ? JSON.stringify({ systemMessage: v.message }) : '';
  }
  // démarrage : mémoire des sessions précédentes (contexte pour Claude) et résumé montré dans le terminal
  if (event === 'start' && (v.context || v.display)) {
    return JSON.stringify({ ...(v.display ? { systemMessage: v.display } : {}), ...(v.context ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: v.context } } : {}) });
  }
  return '';
}

module.exports = { shape, output, guardInput, commandDirs };
