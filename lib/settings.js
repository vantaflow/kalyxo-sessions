'use strict';
// Réglages (#6), modèles de session (#14), bibliothèque de prompts (#16), groupes (#13).
// Stockés côté serveur : partagés entre la fenêtre de l'app et un navigateur.
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  theme: 'system',          // system (suit Windows / macOS) | light | dark
  lang: 'auto',             // auto | fr | en
  replyLanguage: 'app',     // langue des réponses de Claude : app (= langue de l'interface) | fr | en | es | ar | de | it | pt | claude (réglage de Claude Code)
  fontSize: 14,
  fontFamily: '',
  keepScrollback: true,     // garder l'historique du terminal quand Claude Code efface l'écran (compaction, /clear)
  classicTerminal: true,    // affichage classique de Claude Code (pas son plein écran : défilement, historique, recherche de l'app)
  defaultModel: 'opus',
  defaultMode: '',
  editor: 'auto',           // auto | code | cursor | windsurf | zed | idea | subl | custom
  editorCommand: '',
  notifications: true,
  sound: 'off',             // off | soft | bell (coupé par défaut depuis 3.4.0)
  dnd: false,               // ne pas déranger
  longRunMinutes: 0,        // alerte si une session travaille plus de N min (0 = jamais)
  waitingMinutes: 10,       // rappel si une session attend depuis N min (0 = jamais)
  autoUpdate: true,
  autoRestart: true,        // installer la mise à jour prête et redémarrer seul, fenêtre cachée ou ordinateur inactif, aucune session au travail
  worktreeDefault: false,
  compactSidebar: false,
  startView: 'chat',        // une session s'ouvre en discussion (chat, public/chat.js) ou en terminal (term) ; le choix fait pour une session l'emporte
  advancedSettings: false,  // Réglages : tout montrer (false : l'essentiel, pour une nouvelle installation, public/setsimple.js)
  lockOnHide: true,         // reverrouiller les sessions protégées quand la fenêtre est masquée
  autoLockMinutes: 0,       // reverrouiller après N minutes d'inactivité (0 = jamais)
  rtk: true,                // RTK fourni avec CSM (lib/rtk.js) : programme installé, hook dans toutes les sessions
  memorySemantic: true,     // recherche par le sens dans la mémoire IA (lib/memai/semantic.js) : modèle local, rien n'est envoyé
  memoryServer: false,      // mémoire IA envoyée lisible au service mémoire du serveur de synchro (si son option est aussi activée) ; jamais changé à distance
  memoryServerChosenAt: 0,  // date du dernier choix explicite (le plus récent l'emporte entre les machines, élément msv-consent)
  memoryServerHost: '',     // hôte du serveur de synchro pour lequel memoryServer a été confirmé ici (autre hôte : « à confirmer »)
  devTools: true,           // outils de dev fournis avec CSM (lib/devtools.js) : actionlint, shellcheck, oxlint, hyperfine, delta, just, typos
  csmContext: true,        // chaque session sait qu'elle tourne dans CSM, avec ses règles (lib/csmcontext.js)
  csmTools: true,           // skills et agents de Kalyxo (plugin/kalyxo) : /kalyxo:relire, /kalyxo:commit…, agents relecteur…
  guides: false,            // bibliothèque de guides (plugin skills-library), lus à la demande (lib/guides.js)
  chantier: true,           // méthode Chantier (plugin/chantier) chargée dans chaque session : /chantier, /cadrer…
  checkpoints: true,        // copie des fichiers du dépôt avant chaque demande, « Revenir avant cette demande » (lib/checkpoints.js)
  csmTips: true,            // astuces de CSM sous le message d'attente de Claude Code (spinnerTipsOverride), avec les siennes
  spinnerDarija: true,      // messages d'attente de Claude Code en darija marocaine (spinnerVerbs)
  sonar: false,             // analyse Sonar locale du code écrit par Claude à chaque fin de tour (lib/sonar.js)
  sonarMaxTries: 3,         // corrections demandées à Claude au plus, par tour
  sonarIgnore: 'S1220,S3903,S1135', // règles ignorées (paquet / espace de noms manquant, TODO)
  syncShare: true,         // dossier partagé « ~/Kalyxo Drive » synchronisé entre les machines (lib/sync.js)
  shareServer: true,       // « ~/Kalyxo Drive/Serveur » aussi sur le Kalyxo en ligne, si le compte en a un (lib/serversync.js) ; le reste du Drive jamais
  syncWork: true,          // code pas encore envoyé au serveur git, présent aussi sur les autres ordinateurs du compte (lib/worksync.js)
  peerOpen: true,          // une session peut en ouvrir une autre (outil ouvrir_session, lib/peers.js) ; jamais changé à distance
  peerOpenFrom: true,      // sessions ouvertes ici à la demande d'un autre ordinateur du compte (lib/peers.js) ; jamais changé à distance
  peerOpenServer: false,   // sessions ouvertes ici à la demande du serveur de l'utilisateur, avec un code du téléphone (lib/phonecode.js) ; éteint au départ, jamais changé à distance
  peerOpenAsk: true,       // ordinateur : question à l'écran avant d'ouvrir ; sans effet sur le Kalyxo hébergé (code par mail, toujours)
  peerUserInput: true,     // recevoir les demandes tapées par l'utilisateur sur ses autres machines (>>MACHINE, lib/peers.js) ; jamais changé à distance
  peerMachines: true,      // avec les sessions des autres machines synchronisées (lib/peers.js) ; jamais changé à distance
  serverMail: true,        // messages qu'une session du Kalyxo en ligne laisse pour une session d'ici, relevés à l'ouverture (lib/courrier.js) ; jamais changé à distance
  friendMessages: false,   // salons avec d'autres utilisateurs (lib/salons.js) : désactivé tant que l'utilisateur ne l'accepte pas ; jamais changé à distance
  peerMessages: true,      // messages entre sessions acceptés quel que soit leur mode d'autorisation (crossSessionInbound)
  trustFolders: true,      // dossier de chaque session approuvé d'avance pour Claude Code (pas de « trust this folder »)
  chromeAll: true,         // Claude in Chrome (--chrome) dans toutes les sessions, anciennes comprises (à leur prochain lancement)
  remoteAll: true,          // Remote Control pour toutes les sessions (app Claude, messages depuis tes autres machines) ; 3.77 : activé
  remoteAllMigrated: false, // 3.77.0 : remoteAll activé une fois pour les installations existantes
  closeToTray: true,        // « fermer » = masquer (sinon quitte l'app ; les sessions continuent dans tous les cas)
  layout: '1',              // 1 | 2c | 2r | 4
  onboarded: false,
  soundOffMigrated: true,   // marqueur de la migration 3.4.0 (son coupé une fois)
  autoSyncMigrated: true,   // marqueur de la migration 3.44.0 (configuration de Claude reçue appliquée seule)
  syncCode: '',             // code de synchro (#27) : vide = synchronisation désactivée
  syncMachine: '',          // nom de cette machine vu par les autres (vide = nom d'hôte)
  syncRoots: '',            // racines de dossiers « alias=chemin », une par ligne
  syncServer: '',           // serveur de synchro (vide = serveur par défaut, voir lib/sync.js)
  groupList: '',            // groupes créés à la main, un par ligne (visibles même vides)
  commitSignature: false,  // lignes « Co-Authored-By: Claude » / « Generated with Claude Code » dans les commits et PR (réglage attribution de Claude Code)
  statusLine: true,        // barre d'état de CSM dans Claude Code (quotas + reset), si l'utilisateur n'a pas la sienne
  syncTranscripts: true,    // synchroniser aussi les conversations (chiffrées de bout en bout)
  syncGroups: true,         // synchroniser la liste des groupes (vides compris)
  syncTemplates: true,      // synchroniser les modèles de session
  syncUsage: true,          // publier l'usage de Claude de cette machine (agrégats chiffrés, vue « toutes les machines »)
  syncPlugins: true,        // plugins Claude Code : les mêmes sur toutes les machines synchronisées
  syncExtensions: true,     // synchroniser les extensions importées (installées sur les autres machines)
  syncSecrets: true,        // partager le coffre (PAT et secrets) entre les machines, chiffré
  remoteControl: false,     // autoriser le pilotage à distance de cette machine (lib/remote) ; jamais changé à distance
  authReminder: true,       // prévenir avant l'expiration de la connexion de Claude Code et proposer de la renouveler
  authWarnDays: 5,          // prévenir N jours avant (Claude Code prévient à 3 jours)
  winDefenderAt: 0,         // Windows : date de l'ajout des exclusions Defender (lib/windefender.js)
  partyMode: false,         // mode party (lib/party.js) : débats entre agents Claude et Mistral Vibe, désactivé par défaut
  partyRounds: 3,           // mode party : nombre de tours par défaut d'un débat
  partyClaudeTokens: 60000, // mode party : plafond par débat des jetons Claude (entrée + sortie)
  partyVibeCalls: 30,       // mode party : plafond par débat des appels à Vibe
  partyVibeSeconds: 600,    // mode party : plafond par débat de la durée cumulée des appels à Vibe
  partyCallTimeoutS: 180,   // mode party : délai d'un appel de CLI (s), processus arrêté au-delà
  authAutoRenew: true,      // connexion expirée : renouvellement lancé tout seul (navigateur ouvert sur la page de Claude)
  nativeMemory: true,       // ancien réglage (≤ 3.12) : remplacé par memoryEngine, lu une fois pour la migration
  memoryEngine: 'native',   // mémoire des sessions : native (lib/memory.js) | claude-mem (installé au besoin) | off (désactivée avant la 3.15)
  memoryEngineChosenAt: 0,  // date du dernier choix fait ici (seul un choix explicite est partagé par la synchro)
  memoryAI: true,           // mémoire IA (lib/memai) : résumé et observations écrits par Haiku à la fin de chaque session
  memoryAIWelcomed: false,  // message d'accueil de la mémoire IA déjà vu (une seule fois)
  memoryAIMigrated: false,  // 3.62.0 : claude-mem remplacé par la mémoire intégrée, une seule fois
  autoCompactWindow: 'model', // compactage automatique : model (fenêtre complète du modèle) | claude (réglage de Claude Code) | 200000 | 400000
  syncSessionMemory: true,  // partager la mémoire choisie (native ou claude-mem) entre les machines, chiffrée
  syncClaudeRules: true,    // partager ~/.claude/CLAUDE.md (et les .md qu'il importe, ~/.claude/rules)
  syncClaudeSkills: true,   // partager ~/.claude/skills
  syncClaudeAgents: true,   // partager ~/.claude/agents et ~/.claude/commands
  syncClaudeMemory: true,   // partager la mémoire automatique de Claude (~/.claude/projects/<dossier>/memory)
  claudeSyncReview: false,  // règles, skills, agents, commandes et plugins reçus : attendre une validation (sinon appliqués seuls)
  syncMinutes: 5,           // synchronisation automatique toutes les N minutes (5, 10, 30 ou 60)
  queueQuotaPause: true,    // file d'attente en pause près de la limite des 5 h, reprise à la réinitialisation
  queueQuotaThreshold: 95,  // seuil (% du quota 5 h) de la pause
  queueResumeAfterLimit: true,
  sleepMinutes: 30,         // mettre en veille une session au repos depuis N min (0 = jamais) : son claude est arrêté, elle reprend sa conversation quand on l'affiche (lib/sleep.js)
  morningSummary: true,     // au premier geste après 5 h d'absence : ce qui attend, bloque et a avancé (lib/morning.js), sans appel à Claude
  bgResume: true,           // session relancée : elle reprend seule sa réponse coupée, ses tâches de fond et ses rappels programmés (lib/bgwork.js) ; un tour de Claude, seulement s'il y avait quelque chose en cours
  resumeOther: true,        // au démarrage, rouvrir les sessions qui étaient ouvertes sur la dernière machine en ligne, si elle est éteinte (lib/handover.js)
  keepTalks: true,          // ordinateur : Claude n'efface plus les conversations restées 30 jours sans servir (lib/keeptalks.js)
  keepOnline: true,         // ordinateur : copie des conversations du Kalyxo en ligne gardée ici (lib/talkkeep.js)
  claudeCleanDays: 0,       // effacer les historiques de sous-agents et sorties d'outils de Claude plus vieux que N jours (0 = jamais, lib/claudeclean.js)
  sleepOnPressure: true,    // mémoire de l'ordinateur presque pleine : mettre en veille sans attendre les sessions au repos depuis le plus longtemps // à la réinitialisation, envoyer « continue » aux sessions coupées par la limite
};
const MAXLEN = { syncRoots: 4000, groupList: 4000 };
// Bornes des réglages numériques (entiers) : une valeur hors plage est refusée, pas ramenée.
// mode des autorisations dans les arguments d'une session ; '' : celui de Claude Code
const MODEL = /^(?:\w[\w.[\]-]{0,79})?$/; // nom de modèle, '' : par défaut ; jamais une autre option (« --… »)
const SESSION_MODES = ['', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'], SKIP = '--dangerously-skip-permissions';
function modeOf(args, split) {
  const a = split(args || ''), i = a.findLastIndex(x => x === '--permission-mode' || x.startsWith('--permission-mode='));
  if (a.includes(SKIP)) return 'bypassPermissions';
  if (i < 0) return '';
  return a[i].includes('=') ? a[i].slice(a[i].indexOf('=') + 1) : a[i + 1] || '';
}
function withMode(args, mode, split) {
  const a = split(args || ''), rest = a.filter((x, i) => x !== SKIP && x !== '--permission-mode' && a[i - 1] !== '--permission-mode' && !x.startsWith('--permission-mode='));
  return [...rest.map(x => (/\s/.test(x) ? `"${x}"` : x)), ...(mode ? ['--permission-mode', mode] : [])].join(' ');
}
const RANGES = { sonarMaxTries: [1, 10], fontSize: [9, 28], longRunMinutes: [0, 600], waitingMinutes: [0, 600], autoLockMinutes: [0, 600], authWarnDays: [1, 30], syncMinutes: [5, 60], queueQuotaThreshold: [50, 100], sleepMinutes: [0, 1440], claudeCleanDays: [0, 365],
  partyRounds: [1, 10], partyClaudeTokens: [1000, 2000000], partyVibeCalls: [1, 500], partyVibeSeconds: [30, 36000], partyCallTimeoutS: [30, 1800] };
// Marqueurs internes (migrations, date du choix de mémoire) : jamais modifiables par l'interface.
const INTERNAL = new Set(['soundOffMigrated', 'keepAllMigrated', 'autoSyncMigrated', 'memoryChoiceMigrated', 'memoryEngineChosenAt', 'nativeMemory', 'memoryAIMigrated', 'remoteAllMigrated', 'memoryServerChosenAt', 'memoryServerHost', 'peerOpenServer']); // peerOpenServer : allumé par un code du téléphone (lib/peers.js), jamais par ici
// mode party : réservé à cette machine comme ses routes (lib/party.js), réglages compris
const LOCAL_ONLY = new Set(['remoteControl', 'peerMachines', 'peerUserInput', 'peerOpen', 'peerOpenAsk', 'peerOpenFrom', 'peerOpenServer', 'serverMail', 'friendMessages', 'syncCode', 'syncServer', 'memoryServer', 'memoryServerHost',
  'partyMode', 'partyRounds', 'partyClaudeTokens', 'partyVibeCalls', 'partyVibeSeconds', 'partyCallTimeoutS']);
// Kalyxo hébergé sur un serveur (session-server/, CSM_SERVER=1), ouvert depuis Internet : jamais relié au compte de synchro
// (toutes les sessions et le coffre y descendraient, le code serait lisible par Claude), même si le fichier est modifié à la main.
const SERVER = process.env.CSM_SERVER === '1';
const SERVER_FORCED = SERVER ? { syncCode: '', remoteControl: false, memoryServer: false, friendMessages: false } : {}; // contacts : application d'ordinateur seulement
const TYPES = Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, typeof v]));
const ENUMS = {
  startView: ['chat', 'term'],
  theme: ['dark', 'light', 'system'], lang: ['auto', 'fr', 'en'], replyLanguage: ['app', 'fr', 'en', 'es', 'ar', 'de', 'it', 'pt', 'claude'], sound: ['off', 'soft', 'bell'],
  layout: ['1', '2c', '2r', '4'], editor: ['auto', 'code', 'cursor', 'windsurf', 'zed', 'idea', 'subl', 'custom'],
  defaultMode: ['', 'acceptEdits', 'plan', 'bypassPermissions'], syncMinutes: [5, 10, 30, 60],
  memoryEngine: ['native', 'claude-mem', 'off'], queueQuotaThreshold: [80, 90, 95, 99], autoCompactWindow: ['model', 'claude', '200000', '400000'],
};

// Prompts proposés au premier lancement.
const STARTER_PROMPTS = [
  { id: 'relire', title: 'Relire les modifications', tags: 'revue', text: 'Relis toutes les modifications en cours dans ce dépôt (git diff). Signale les bugs, les cas oubliés, les problèmes de sécurité et de lisibilité, par ordre de gravité, avec le fichier et la ligne. Ne modifie rien.' },
  { id: 'tests', title: 'Écrire les tests', tags: 'tests', text: 'Écris des tests pour le code modifié récemment : cas nominal, cas limites et erreurs. Utilise le framework de test déjà présent dans le projet, lance les tests et corrige jusqu’à ce qu’ils passent.' },
  { id: 'expliquer', title: 'Expliquer ce code', tags: 'compréhension', text: 'Explique simplement ce que fait ce code, comment les morceaux s’articulent et les points délicats :\n\n{selection}' },
  { id: 'commit', title: 'Préparer un commit', tags: 'git', text: 'Regarde les modifications en cours, regroupe-les logiquement et propose un message de commit clair (titre court + explication du pourquoi). Ne committe pas sans mon accord.' },
  { id: 'bug', title: 'Corriger un bug', tags: 'bug', text: 'Voici un bug : [décris le symptôme]. Trouve la cause racine (reproduis d’abord), corrige-la avec le changement le plus petit possible et ajoute un test qui échouait avant le correctif.' },
  { id: 'plan', title: 'Proposer un plan avant de coder', tags: 'plan', text: 'Avant d’écrire du code, propose un plan : fichiers à toucher, étapes, risques et questions ouvertes. Attends ma validation.' },
  { id: 'doc', title: 'Documenter', tags: 'doc', text: 'Mets à jour la documentation (README, commentaires utiles) pour refléter les dernières modifications de {dossier}. Reste concis.' },
  { id: 'resume', title: 'Résumer où on en est', tags: 'suivi', text: 'Résume en quelques lignes ce qui a été fait dans cette session, ce qui reste à faire et les points à vérifier.' },
];
const STARTER_PROMPTS_EN = [
  { id: 'relire', title: 'Review the changes', tags: 'review', text: 'Review all current changes in this repository (git diff). Point out bugs, missed cases, security and readability issues, by order of severity, with the file and line. Do not change anything.' },
  { id: 'tests', title: 'Write the tests', tags: 'tests', text: 'Write tests for the recently changed code: normal case, edge cases and errors. Use the test framework already in the project, run the tests and fix until they pass.' },
  { id: 'expliquer', title: 'Explain this code', tags: 'understanding', text: 'Explain simply what this code does, how the pieces fit together and the tricky points:\n\n{selection}' },
  { id: 'commit', title: 'Prepare a commit', tags: 'git', text: 'Look at the current changes, group them logically and suggest a clear commit message (short title + why). Do not commit without my approval.' },
  { id: 'bug', title: 'Fix a bug', tags: 'bug', text: 'Here is a bug: [describe the symptom]. Find the root cause (reproduce it first), fix it with the smallest possible change and add a test that failed before the fix.' },
  { id: 'plan', title: 'Suggest a plan before coding', tags: 'plan', text: 'Before writing code, suggest a plan: files to touch, steps, risks and open questions. Wait for my approval.' },
  { id: 'doc', title: 'Document', tags: 'doc', text: 'Update the documentation (README, useful comments) to reflect the latest changes in {folder}. Keep it short.' },
  { id: 'resume', title: 'Summarize where we are', tags: 'follow-up', text: 'Summarize in a few lines what was done in this session, what is left to do and what to check.' },
];
// langue de l'interface, même règle que public/i18n.js : le réglage, sinon celle du navigateur qui demande
const speaksEnglish = (lang, accept) => (lang && lang !== 'auto' ? lang !== 'fr' : /^\s*(?!fr\b)[a-z]{2}/i.test(accept || ''));

// lecture et écriture prudentes : fichier abîmé mis de côté, refusé un instant jamais remis à zéro (lib/store.js)
const { load, write, isHeld } = require('./store');
let saved = 0; // nombre d'écritures : invalide la copie en mémoire des réglages
const written = new Map(); // fichier → dernière valeur enregistrée ici
function save(file, v) { write(file, JSON.stringify(v, null, 2)); written.set(file, v); saved++; }
const str = (v, n = 200) => String(v ?? '').slice(0, n);

module.exports = function (ctx) {
  const { route, json, readBody, sessions, publicView, persist, broadcast, DATA } = ctx;
  const F = { settings: path.join(DATA, 'settings.json'), templates: path.join(DATA, 'templates.json'), prompts: path.join(DATA, 'prompts.json') };

  // Relus seulement s'ils ont changé (écrits ici, ou modifiés à la main : date et taille du fichier), au lieu de
  // lire et décoder le fichier à chaque appel (plusieurs fois par seconde : synchro, file d'attente, mémoire…). Écrits ici : vus tout
  // de suite ; modifiés à la main : le fichier est regardé une fois par seconde au plus (test/repos.test.js).
  let cache = null, cacheKey = '', lookedAt = 0, lookedFor = -1;
  const get = () => {
    const now = performance.now();
    if (cache && lookedFor === saved && now - lookedAt < 1000) return { ...DEFAULTS, ...cache, ...SERVER_FORCED };
    lookedAt = now; lookedFor = saved;
    let k = String(saved); try { const st = fs.statSync(F.settings); k += `:${st.mtimeMs}:${st.size}`; } catch { }
    if (!cache || k !== cacheKey) {
      const v = load(F.settings, {});
      if (isHeld(F.settings)) cache = written.get(F.settings) || cache; // refusé : les derniers connus servent, et il est relu
      else { cache = v; cacheKey = k; }
    }
    return { ...DEFAULTS, ...cache, ...SERVER_FORCED };
  };
  // Nouvelle installation : les migrations ci-dessous ne la concernent pas (sinon elles s'appliqueraient au
  // 2e démarrage, une fois le fichier créé, et rétabliraient par exemple le partage de la mémoire).
  if (!fs.existsSync(F.settings)) save(F.settings, { soundOffMigrated: true, memoryChoiceMigrated: true, autoSyncMigrated: true, advancedSettings: false });
  // 3.133 : réglages simples pour les nouvelles installations ; celles d'avant gardent tous leurs réglages affichés
  { const cur = load(F.settings, null); if (cur && cur.advancedSettings === undefined) { cur.advancedSettings = true; save(F.settings, cur); } }
  // 3.4.0 : le son de notification est coupé une fois pour toutes les installations existantes
  // (il reste réactivable dans Réglages › Notifications).
  { const cur = load(F.settings, null); if (cur && !cur.soundOffMigrated) { cur.sound = 'off'; cur.soundOffMigrated = true; save(F.settings, cur); } }
  // 3.13.0 : « mémoire native » décochée = aucune mémoire choisie dans l'app (claude-mem reste au choix)
  { const cur = load(F.settings, null); if (cur && !cur.memoryEngine) { cur.memoryEngine = cur.nativeMemory === false ? 'off' : 'native'; save(F.settings, cur); } }
  // 3.15.0 : une seule mémoire au choix (native ou claude-mem) et une seule case pour la partager.
  {
    const cur = load(F.settings, null);
    if (cur && !cur.memoryChoiceMigrated) {
      if (cur.memoryEngine === 'both') cur.memoryEngine = 'claude-mem';
      else if (!['claude-mem', 'off'].includes(cur.memoryEngine)) cur.memoryEngine = 'native'; // « Aucune » reste désactivée
      cur.syncSessionMemory = (cur.memoryEngine === 'claude-mem' ? cur.syncMemory : cur.syncNativeMemory) !== false;
      cur.memoryChoiceMigrated = true;
      save(F.settings, cur);
    }
  }
  // 3.44.0 : la configuration de Claude reçue (règles, skills, agents, commandes, plugins) s'applique seule ; la
  // 3.41 n'avait changé que la valeur par défaut, et les réglages déjà enregistrés gardaient la validation.
  { const cur = load(F.settings, null); if (cur && !cur.autoSyncMigrated) { cur.claudeSyncReview = false; cur.autoSyncMigrated = true; save(F.settings, cur); } }
  // 3.62.0 : la mémoire IA remplace claude-mem (son service ne tournait plus) : retour à la mémoire intégrée, une fois.
  // Choisir de nouveau claude-mem ensuite reste possible (le marqueur n'est posé qu'une fois).
  { const cur = load(F.settings, null); if (cur && !cur.memoryAIMigrated) { if (cur.memoryEngine === 'claude-mem') cur.memoryEngine = 'native'; cur.memoryAIMigrated = true; save(F.settings, cur); } }
  // 3.77.0 : Remote Control pour toutes les sessions, activé une fois (messages entre sessions de machines
  // différentes : Claude Code ne joint une autre machine que par Remote Control). Décocher ensuite reste possible.
  { const cur = load(F.settings, null); if (cur && !cur.remoteAllMigrated) { cur.remoteAll = true; cur.remoteAllMigrated = true; save(F.settings, cur); } }
  // rien n'est supprimé sans le demander : l'ancienne valeur par défaut (30 jours) passe à « Jamais », une fois ; une autre valeur a été choisie, elle reste
  {
    const cur = load(F.settings, null);
    if (cur && !cur.keepAllMigrated) {
      if (cur.claudeCleanDays === 30) cur.claudeCleanDays = 0;
      cur.keepAllMigrated = true;
      save(F.settings, cur);
    }
  }
  ctx.getSettings = get;
  // Réglages modifiés par la synchro (lib/sync) : même effet qu'un PUT, sans renvoi vers la synchro.
  ctx.patchSettings = patch => { const cur = { ...get(), ...patch, ...SERVER_FORCED }; save(F.settings, cur); broadcast({ t: 'settings', settings: cur }); };

  // pilote (lib/remote) : le code de synchro (clé de tout l'espace) n'est jamais renvoyé
  // réglages dont la valeur n'est plus celle d'origine : toujours visibles dans Réglages
  route('GET', /^\/api\/settings\/changed$/, async ({ res }) => { const s = get(); json(res, 200, Object.keys(DEFAULTS).filter(k => !INTERNAL.has(k) && s[k] !== DEFAULTS[k])); });
  route('GET', /^\/api\/settings$/, async ({ req, res }) => { const g = get(); json(res, 200, req.headers['x-csm-remote'] && g.syncCode ? { ...g, syncCode: '••••' } : g); });
  route('PUT', /^\/api\/settings$/, async ({ req, res }) => {
    const b = await readBody(req);
    const cur = get();
    // pilotage à distance : ces réglages ne se changent que sur la machine elle-même
    if (req.headers['x-csm-remote'] && Object.keys(b || {}).some(k => LOCAL_ONLY.has(k))) return json(res, 403, { error: 'réservé à la machine elle-même (pas à distance)' });
    if (SERVER && Object.keys(b || {}).some(k => LOCAL_ONLY.has(k) && k !== 'peerOpen')) // peerOpen : se coupe aussi sur le serveur
      return json(res, 403, { error: 'impossible sur le serveur : se règle sur ton ordinateur' });
    for (const [k, v] of Object.entries(b || {})) {
      if (!(k in DEFAULTS) || INTERNAL.has(k) || typeof v !== TYPES[k]) continue;
      if (ENUMS[k] && !ENUMS[k].includes(v)) continue;
      if (typeof v === 'number') {
        const n = Math.round(v), r = RANGES[k] || [0, 10000];
        if (!Number.isFinite(n) || n < r[0] || n > r[1]) continue;
        cur[k] = n;
      } else cur[k] = typeof v === 'string' ? str(v, MAXLEN[k] || 400) : v;
    }
    save(F.settings, cur);
    broadcast({ t: 'settings', settings: cur });
    if (b?.rtk === true) ctx.rtkChanged?.();
    if (typeof b?.guides === 'boolean') ctx.guidesChanged?.();
    if ('memoryEngine' in (b || {})) { cur.memoryEngineChosenAt = Date.now(); save(F.settings, cur); ctx.memoryEngineChanged?.(); }
    // mémoire lisible par le serveur : choix daté (partagé chiffré, le plus récent l'emporte), envoi ou arrêt aussitôt
    // consentement lié à l'hôte (revue sécurité S-04) : celui du serveur de synchro au moment de la confirmation, et celui
    // que la boîte a nommé (memoryServerHost envoyé par l'interface) ; différents : rien n'est confirmé
    if (typeof b?.memoryServer === 'boolean') {
      const host = b.memoryServer ? String(ctx.syncServerHost?.() || '') : '';
      cur.memoryServerHost = host && (typeof b.memoryServerHost !== 'string' || b.memoryServerHost === host) ? host : '';
      cur.memoryServerChosenAt = Date.now(); save(F.settings, cur); ctx.memoryServerChanged?.();
    }
    if (['groupList', 'syncGroups', 'syncTemplates', 'syncUsage', 'syncExtensions', 'syncPlugins', 'syncTranscripts', 'syncSessionMemory', 'syncClaudeRules', 'syncClaudeSkills', 'syncClaudeAgents', 'syncClaudeMemory', 'syncMinutes', 'memoryEngine', 'syncCode', 'syncServer', 'remoteControl', 'peerMachines', 'peerMessages', 'syncMachine', 'memoryServer'].some(k => k in (b || {}))) ctx.syncChanged?.();
    json(res, 200, req.headers['x-csm-remote'] && cur.syncCode ? { ...cur, syncCode: '••••' } : cur);
  });

  // ---------------------------------------------------------------- modèles de session
  const pctOf = v => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 10 && n <= 100 ? n : null; };
  const quotaCap = q => (q && (pctOf(q.five) || pctOf(q.seven)) ? { five: pctOf(q.five), seven: pctOf(q.seven), resume: !!q.resume } : null);
  const cleanTemplate = t => ({
    id: /^[\w-]{1,40}$/.test(t.id || '') ? t.id : Math.random().toString(36).slice(2, 10),
    name: str(t.name, 80) || 'Modèle', cwd: str(t.cwd, 1000), model: str(t.model, 40), mode: str(t.mode, 40),
    extra: str(t.extra, 500), worktree: !!t.worktree, prompt: str(t.prompt, 8000), group: str(t.group, 120),
    ...(quotaCap(t.quotaStop) ? { quotaStop: quotaCap(t.quotaStop) } : {}), // plafond de quota des sessions créées (lib/quotastop.js)
  });
  // illisible : la synchro ne prend pas les modèles manquants pour des suppressions (lib/sync.js)
  ctx.getTemplates = () => load(F.templates, [], () => { ctx.templatesLost = true; });
  ctx.setTemplates = list => { const v = list.slice(0, 200).map(cleanTemplate); save(F.templates, v); broadcast({ t: 'templates', templates: v }); };
  route('GET', /^\/api\/templates$/, async ({ res }) => json(res, 200, ctx.getTemplates()));
  // refusé plutôt que coupé sans un mot
  const tooLong = (list, field, max) => list.some(x => String(x?.[field] || '').length > max);
  route('PUT', /^\/api\/templates$/, async ({ req, res }) => {
    const list = (await readBody(req));
    if (!Array.isArray(list)) return json(res, 400, { error: 'liste attendue' });
    if (tooLong(list, 'prompt', 8000)) return json(res, 413, { error: 'message du modèle trop long (8 000 caractères au plus)' });
    const v = list.slice(0, 200).map(cleanTemplate);
    save(F.templates, v); broadcast({ t: 'templates', templates: v });
    ctx.syncChanged?.();
    json(res, 200, v);
  });

  // ---------------------------------------------------------------- bibliothèque de prompts
  const cleanPrompt = p => ({
    id: /^[\w-]{1,40}$/.test(p.id || '') ? p.id : Math.random().toString(36).slice(2, 10),
    title: str(p.title, 100) || 'Prompt', text: str(p.text, 20000), tags: str(p.tags, 200),
  });
  // Première utilisation : bibliothèque de départ (modifiable ; si l'utilisateur la vide, elle reste vide).
  route('GET', /^\/api\/prompts$/, async ({ req, res }) => {
    if (!fs.existsSync(F.prompts)) save(F.prompts, (speaksEnglish(get().lang, req.headers['accept-language']) ? STARTER_PROMPTS_EN : STARTER_PROMPTS).map(cleanPrompt));
    json(res, 200, load(F.prompts, []));
  });
  route('PUT', /^\/api\/prompts$/, async ({ req, res }) => {
    const list = await readBody(req);
    if (!Array.isArray(list)) return json(res, 400, { error: 'liste attendue' });
    if (tooLong(list, 'text', 20000)) return json(res, 413, { error: 'texte trop long (20 000 caractères au plus) : enregistre-le dans un fichier et joins-le' });
    const v = list.slice(0, 500).map(cleanPrompt);
    save(F.prompts, v); broadcast({ t: 'prompts', prompts: v });
    json(res, 200, v);
  });

  // mode des autorisations d'une session, changé même en cours (menu de la session) : Claude Code ne le lit qu'au lancement, la session est donc
  // relancée dans sa conversation, tout de suite au repos, sinon à la fin de sa réponse. Jamais demandé par une session (server.js sessionRoute).
  // « bypassPermissions » : seulement sur cette machine, avec confirm (l'utilisateur a lu l'avertissement)
  route('POST', /^\/api\/sessions\/(\w+)\/mode$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const b = await readBody(req) || {}, mode = String(b.mode ?? '');
    if (!SESSION_MODES.includes(mode)) return json(res, 400, { error: 'mode inconnu' });
    if (s.lock) return json(res, 423, { error: 'session verrouillée : ouvre-la d’abord' });
    if (s.hookOnly || ctx.collabOf?.(s)) return json(res, 409, { error: 'session partagée avec un contact : arrête le partage d’abord' });
    if (mode === 'bypassPermissions' && req.headers['x-csm-remote']) return json(res, 403, { error: 'réservé à la machine elle-même (pas à distance)' });
    if (mode === 'bypassPermissions' && b.confirm !== true) return json(res, 400, { error: 'confirmation manquante' });
    const now = modeOf(s.args, ctx.splitArgs);
    const live = s.pty && s.live?.mode; // changé au clavier (Maj+Tab) : la relance le remet à celui choisi
    if (now === mode && (!live || live === (mode || 'default'))) return json(res, 200, { mode, later: false });
    s.args = withMode(s.args, mode, ctx.splitArgs); persist(); broadcast({ t: 'session', s: publicView(s) });
    ctx.relaunchForArgs?.(s);
    json(res, 200, { mode, later: !!s.argsChanged });
  });

  // modèle d'une session, changé même en cours (barre du mode chat, menu de la session) : même relance dans sa conversation. '' : celui par défaut
  // de Claude Code. « /model » tapé dans la session l'enregistrerait aussi comme modèle de toutes les nouvelles
  route('POST', /^\/api\/sessions\/(\w+)\/model$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const model = String((await readBody(req))?.model ?? '');
    if (!MODEL.test(model)) return json(res, 400, { error: 'modèle inconnu' });
    if (s.lock) return json(res, 423, { error: 'session verrouillée : ouvre-la d’abord' });
    if (s.hookOnly || ctx.collabOf?.(s)) return json(res, 409, { error: 'session partagée avec un contact : arrête le partage d’abord' });
    const before = s.args;
    ctx.setModel(s, model);
    if (s.args !== before) { persist(); broadcast({ t: 'session', s: publicView(s) }); ctx.relaunchForArgs?.(s); }
    json(res, 200, { model, later: !!s.argsChanged });
  });

  // ---------------------------------------------------------------- groupes, épinglage, couleur
  route('POST', /^\/api\/sessions\/(\w+)\/meta$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const b = await readBody(req);
    if ('group' in b) { const prev = s.group; s.group = str(b.group, 120).trim() || undefined; if (prev !== s.group) ctx.groupMoved?.(s, prev); } // verrou de groupe (lib/lock.js)
    if ('pinned' in b) s.pinned = !!b.pinned || undefined;
    if ('color' in b) s.color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : undefined;
    if ('noSleep' in b) { s.noSleep = !!b.noSleep || undefined; if (s.noSleep && s.sleeping) ctx.wakeSession?.(s); } // jamais mise en veille (lib/sleep.js) ; endormie : réveillée aussitôt
    if ('sonar' in b) s.sonar = b.sonar === true ? true : b.sonar === false ? false : undefined; // analyse Sonar : forcée, coupée, ou réglage général
    if (typeof b.model === 'string' && MODEL.test(b.model) && !s.lock) ctx.setModel(s, b.model); // au prochain lancement
    if ('alerts' in b) s.alerts = b.alerts && typeof b.alerts === 'object' ? { mute: !!b.alerts.mute } : undefined;
    persist(); broadcast({ t: 'session', s: publicView(s) });
    json(res, 200, publicView(s));
  });
};
module.exports.DEFAULTS = DEFAULTS;
module.exports.RANGES = RANGES;
module.exports.load = load;
module.exports.modeOf = modeOf;
module.exports.withMode = withMode;
module.exports.speaksEnglish = speaksEnglish;
