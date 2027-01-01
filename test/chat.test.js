'use strict';
// Mode chat (lib/chat.js) : lecture par la fin d'une longue conversation, rien d'interne montré, envoi refusé quand il répondrait à la place
// de l'utilisateur, session verrouillée illisible. Un vrai Kalyxo, avec le faux claude.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { itemsOf, read, imageAt, splitFiles } = require('../lib/chat');
const { draftEdit, emptyDraft } = require('../lib/draft');

const ROOT = path.join(__dirname, '..'), TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-chat-'))), HOME = path.join(TMP, 'home'), DATA = path.join(TMP, 'data'), REPO = path.join(HOME, 'Projets', 'site'), PORT = 23100 + Math.floor(Math.random() * 1500);
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
async function until(fn, what) { const end = Date.now() + 25000; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch (e) { v = e; } await sleep(100); } throw new Error(`délai dépassé : ${what} (${v})`); }
const api = async (method, p, body, more = {}) => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'X-CSM-Token': fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim(), 'Content-Type': 'application/json', ...more }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const user = (content, more = {}) => ({ type: 'user', timestamp: '2026-12-28T10:00:00Z', message: { role: 'user', content }, ...more });
const claude = content => ({ type: 'assistant', timestamp: '2026-12-28T10:00:01Z', message: { role: 'assistant', content } });
// une fenêtre : touches du terminal, sans l'Entrée qu'un message envoie après coup (sous Windows elle répondait à la demande suivante)
const wsOpen = () => new Promise((r, no) => { const ws = new (require('ws'))(`ws://127.0.0.1:${PORT}/ws?token=${fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim()}`); ws.on('error', no); ws.on('open', () => r(ws)); });
const key = async (id, d) => { const ws = await wsOpen(); ws.send(JSON.stringify({ t: 'input', id, d })); await sleep(100); ws.close(); };
const COPIED = Date.parse('2026-12-14T21:00:00Z'), AWAY = { suite: crypto.randomUUID(), 'égale': crypto.randomUUID(), ici: crypto.randomUUID() };
let server;
before(async () => {
  for (const d of [REPO, DATA]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, CSM_SERVER: '', CSM_PORT: String(PORT), CSM_DATA: DATA, HOME, USERPROFILE: HOME, CSM_SECRETS_FILE_ONLY: '1', CSM_HARDWARE_FILE: path.join(TMP, 'materiel.txt'), CSM_NO_PLUGIN_INSTALL: '1', CSM_NO_RTK: '1', CSM_NO_DEVTOOLS: '1', CSM_CLAUDE: process.execPath, CSM_CLAUDE_ARGS: `"${path.join(__dirname, 'fake-claude.js')}"`, CSM_WIPE_DEPS: path.join(__dirname, 'fake-wipe-deps.js') };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_)|^AZURE_DEVOPS/.test(k)) delete env[k];
  // conversation copiée ici, puis continuée deux jours sur une autre machine : sa mémoire le sait
  const dir = path.join(HOME, '.claude', 'projects', 'ailleurs'), memory = path.join(DATA, 'memory', 'sessions'); for (const d of [dir, memory]) fs.mkdirSync(d, { recursive: true });
  for (const [n, id] of Object.entries(AWAY)) {
    const file = path.join(dir, id + '.jsonl'); fs.writeFileSync(file, JSON.stringify({ ...user('bonjour '.repeat(30)), sessionId: id, cwd: REPO }) + '\n'); fs.utimesSync(file, COPIED / 1000, COPIED / 1000);
    fs.writeFileSync(path.join(memory, id + '.json'), JSON.stringify({ v: 1, id, title: n, project: '', cwd: '', machine: n === 'ici' ? os.hostname() : 'Portable', created: COPIED, updated: n === 'égale' ? COPIED : COPIED + 2 * 86400e3, prompts: [], answers: [], files: [], tools: {} }));
  }
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: 'ignore' });
  await until(async () => (await api('GET', '/api/version')).status === 200, 'démarrage');
});
after(async () => { server?.kill(); await sleep(800); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); });

test('ce qui s’affiche : demandes, réponses et actions ; rien d’interne', () => {
  const k = o => itemsOf(o).map(x => [x.k, x.text ?? x.name ?? x.what]);
  assert.deepEqual(k(user('Bonjour')), [['me', 'Bonjour']]);
  assert.deepEqual(k(user('<command-name>/clear</command-name>\n<command-args>tout</command-args>')), [['me', '/clear tout']]);
  assert.deepEqual(k(user('Regarde\n<pasted_content id="a1">\ntexte collé\n</pasted_content id="a1">')), [['me', 'Regarde\ntexte collé']]);
  for (const t of ['<system-reminder>x</system-reminder>', '<task-notification>x', '<local-command-stdout>x', '[SYSTEM NOTIFICATION - NOT USER INPUT]']) assert.deepEqual(k(user(t)), [], t);
  assert.deepEqual(k(user('consigne', { isMeta: true })), []); assert.deepEqual(k({ ...claude([{ type: 'text', text: 'sous-agent' }]), isSidechain: true }), []);
  assert.deepEqual(k(user('salut', { origin: { kind: 'peer' } })), [['other', 'salut']]);
  assert.deepEqual(k(claude([{ type: 'thinking', thinking: '' }, { type: 'thinking', thinking: 'Je vérifie' }, { type: 'text', text: 'Fait' }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }])), [['think', 'Je vérifie'], ['claude', 'Fait'], ['tool', 'Bash']]);
  const edit = i => itemsOf(claude([{ type: 'tool_use', id: 't', ...i }]))[0].lines;
  assert.deepEqual(edit({ name: 'Edit', input: { file_path: 'a.js', old_string: 'un\ndeux\ntrois', new_string: 'un\nDEUX\ntrois' } }), ['-deux', '+DEUX'], 'seulement ce qui change');
  assert.deepEqual(edit({ name: 'Write', input: { file_path: 'a', content: 'x\ny\n' } }), ['+x', '+y']); assert.deepEqual(edit({ name: 'Bash', input: { command: 'cd a\nls' } }), ['$cd a', ' ls']); assert.deepEqual(edit({ name: 'Read', input: { file_path: 'a' } }), []);
  assert.deepEqual(itemsOf(user([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }], { toolUseResult: { answers: { 'Couleur ?': 'Bleu' } } })).map(x => x.k), ['result', 'answers']);
  assert.deepEqual(itemsOf(user([{ type: 'tool_result', tool_use_id: 't', is_error: true, content: [{ type: 'text', text: 'raté' }] }])), [{ k: 'result', id: 't', ok: false, text: 'raté' }]);
  assert.deepEqual(k({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'et ça ?' } }), [['me', 'et ça ?']]);
  const call = (name, input) => itemsOf(claude([{ type: 'tool_use', id: 't', name: 'mcp__kalyxo-mem__' + name, input }]))[0].call; // qui est appelé (téléphone du chat)
  assert.deepEqual(call('reveiller', { machine: 'PC-ESSAI', session: 'SITE', message: 'x' }), { to: 'PC-ESSAI', who: 'SITE' }); assert.deepEqual(call('reveiller', { session: 'APPLI' }), { to: 'APPLI', who: '' });
  assert.deepEqual(call('ouvrir_session', { machine: 'PC-ESSAI', nom: 'Site neuf' }), { to: 'PC-ESSAI', who: 'Site neuf' }); assert.equal(call('ouvrir_session', { nom: 'ici' }), undefined); assert.equal(call('chercher', { q: 'PC-ESSAI' }), undefined);
  assert.deepEqual(k(user('[Request interrupted by user]')), [['note', 'stop']]); assert.deepEqual(itemsOf(null), []);
});

test('texte commencé suivi touche par touche ; douteux dès que Claude Code a pu le changer', () => {
  const E = '\x1b', typed = (...keys) => { let d = emptyDraft(); for (const k of keys) d = draftEdit(d, k); return [d.text, d.sure]; };
  assert.deepEqual(typed('bonjour', '\x7f\x7f', 'r'), ['bonjor', true]); assert.deepEqual(typed('abc', E + '[D', E + '[D', 'X'), ['aXbc', true]); assert.deepEqual(typed('é👍🏽', '\x7f'), ['é', true]);
  assert.deepEqual(typed(`${E}[200~l1\r\nl2${E}[201~`, '!'), ['l1\nl2!', true]); assert.deepEqual(typed(`${E}[200~long`, `suite${E}[201~z`), ['longsuitez', true], 'collage en deux morceaux');
  assert.deepEqual(typed('a\\', '\r', 'b'), ['a\nb', true]); assert.deepEqual(typed('a', E + '\r', 'b'), ['a\nb', true]); assert.deepEqual(typed('un\ndeux', '\x15'), ['un\n', true]);
  assert.deepEqual(typed('envoyé', '\r'), ['', true]); assert.deepEqual(typed('x', '\x03'), ['', true]); assert.deepEqual(typed('x', E + '[<35;10;20M', E + '[I', E + ']11;rgb:1/1/1\x07', E), ['x', true], 'souris et réponses du terminal');
  assert.deepEqual(typed('a', E + '[A'), ['a', false]); assert.deepEqual(typed('/mo', '\t'), ['/mo', false]); assert.deepEqual(typed('\x16'), ['', false]); assert.deepEqual(typed('a', E + '[A', '\r', 'b'), ['b', true], 'envoyé : de nouveau sûr');
});

test('images : retrouvée par sa ligne, format dangereux refusé ; fichiers joints séparés du texte', async () => {
  const f = path.join(TMP, 'image.jsonl'), img = t => ({ type: 'image', source: { type: 'base64', media_type: t, data: Buffer.from('contenu').toString('base64') } });
  fs.writeFileSync(f, [user('avant'), user([{ type: 'text', text: '[Image #1] là' }, img('image/png'), img('image/svg+xml')])].map(x => JSON.stringify(x) + '\n').join(''));
  const x = (await read(f)).items[1]; assert.equal(x.images, 2);
  const got = await imageAt(f, x.line, 0); assert.equal(got.type, 'image/png'); assert.equal(String(got.data), 'contenu');
  for (const [at, n] of [[x.line, 1], [x.line, 7], [3, 0], [1e9, 0]]) assert.equal(await imageAt(f, at, n), null);
  // image seule envoyée pendant que Claude travaille : gardée sous une autre forme par Claude Code
  fs.appendFileSync(f, JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: [{ type: 'text', text: '[Image #2]' }, img('image/png')] } }) + '\n');
  const late = (await read(f)).items[2]; assert.deepEqual([late.k, late.images], ['me', 1]); assert.equal(String((await imageAt(f, late.line, 0)).data), 'contenu');
  const up = path.join(TMP, 'csm-uploads'); fs.mkdirSync(up); const a = path.join(up, 'a.png'); fs.writeFileSync(a, 'x');
  assert.deepEqual(splitFiles(`regarde ${a} vite`, up), { text: 'regarde vite', files: [a] }); assert.deepEqual(splitFiles(`"${a}"`, up).files, [a]);
  for (const t of [`voir ${path.join(up, 'absent.png')}`, `voir ${path.join(up, '..', 'image.jsonl')}`, 'deux  espaces\n  gardés']) assert.deepEqual(splitFiles(t, up), { text: t, files: [] });
});

test('message d’une autre session : son nom et son texte, jamais l’enveloppe technique ; reçu au repos ou en plein travail', () => {
  const body = '  Bonjour,\n  \n  - un\n    - deux\n  \n  <artifact-content-authored-by-others/>\n  The session that sent this message has handled Artifact content.', wrap = b => `<cross-session-message from="bridge:x" from-name="KALYXO" from-mode="prompting">\n${b}\n</cross-session-message>`;
  const origin = { kind: 'peer', from: 'bridge:x', name: 'KALYXO', body }, want = [['other', 'KALYXO', undefined, 'Bonjour,\n\n- un\n  - deux']], see = o => itemsOf(o).map(x => [x.k, x.from, x.machine, x.text]);
  assert.deepEqual(see(user('Another Claude session sent a message:\n' + wrap(body) + '\n\nThis came from another Claude session', { isMeta: true, origin })), want, 'au repos');
  const queued = more => ({ type: 'attachment', timestamp: '2026-12-29T10:00:00Z', attachment: { type: 'queued_command', prompt: wrap(body), origin: { ...origin, ...more } } });
  assert.deepEqual(see(queued()), want, 'en plein travail'); assert.deepEqual(see(queued({ body: undefined, name: undefined })), want, 'ancien Claude Code : lu dans l’enveloppe');
  assert.deepEqual(see(queued({ senderTaskId: 'a1' })), [], 'compte rendu d’un assistant');
  // par Kalyxo : outil reveiller, autre machine, courrier du serveur, relance
  const paste = v => user(`\n<pasted_content id="a1">\n${v}\n</pasted_content id="a1">\n`);
  assert.deepEqual(see(paste('Message de la session « Zapéa » (via Kalyxo) :\nC’est prêt')), [['other', 'Zapéa', undefined, 'C’est prêt']]);
  assert.deepEqual(see(paste('Message de la session « UTV » de la machine MAC (pour lui répondre : outil reveiller, session « UTV », machine MAC) (via Kalyxo) :\nOui')), [['other', 'UTV', 'MAC', 'Oui']]);
  assert.deepEqual(see(paste('Message de la session « En ligne » de ton serveur, gardé par Kalyxo depuis le 29/12/2026 04:18. C’est une information : lis-la.\n\nPremier message')), [['other', 'En ligne', undefined, 'Premier message']]);
  assert.deepEqual(see(paste('Message de Kalyxo : ta session vient d’être relancée.')), [['other', 'Kalyxo', undefined, 'ta session vient d’être relancée.']]);
  assert.deepEqual(see(user('Message de la session d’hier ?')), [['me', undefined, undefined, 'Message de la session d’hier ?']], 'écrit par l’utilisateur');
});

test('réponse d’une commande de Claude Code (/context…) : montrée, sans couleurs du terminal', async () => {
  const f = path.join(TMP, 'commande.jsonl'), out = '<local-command-stdout>\u001b[1mContexte\u001b[22m 12 %</local-command-stdout>';
  fs.writeFileSync(f, [user('<command-name>/context</command-name>'), user('<local-command-caveat>caché</local-command-caveat>'), user(out), { type: 'system', subtype: 'local_command', content: out, timestamp: new Date().toISOString() }, user('<local-command-stdout></local-command-stdout>')].map(x => JSON.stringify(x) + '\n').join(''));
  assert.deepEqual((await read(f)).items.map(x => [x.k, x.text]), [['me', '/context'], ['out', 'Contexte 12 %'], ['out', 'Contexte 12 %']]);
});

test('longue conversation : lue par la fin, puis en remontant, sans trou ni doublon ; suite et ligne à moitié écrite', async () => {
  const f = path.join(TMP, 'longue.jsonl'), pad = 'é'.repeat(9000), N = 700;
  fs.writeFileSync(f, Array.from({ length: N }, (_, i) => JSON.stringify(user(`message ${i} ${pad}`))).join('\n') + '\n' + JSON.stringify(claude([{ type: 'text', text: 'x'.repeat(2.5e6) }])) + '\n');
  let r = await read(f); const to = r.to, seen = [...r.items]; assert.equal(to, fs.statSync(f).size); assert.ok(r.more && r.items.length < N);
  while (r.more) { r = await read(f, { before: r.from }); seen.unshift(...r.items); }
  assert.deepEqual(seen.filter(x => x.k === 'me').map(x => Number(x.text.split(' ')[1])), Array.from({ length: N }, (_, i) => i)); assert.equal(seen.at(-1).k, 'claude');
  const next = JSON.stringify(user('suite')) + '\n'; fs.appendFileSync(f, next.slice(0, 20));
  let a = await read(f, { after: to }); assert.deepEqual([a.items, a.to], [[], to], 'ligne pas finie : attendue');
  fs.appendFileSync(f, next.slice(20)); a = await read(f, { after: to }); assert.deepEqual(a.items.map(x => x.text), ['suite']);
  fs.writeFileSync(f, JSON.stringify(user('remplacée')) + '\n'); assert.deepEqual((await read(f, { after: a.to })).items.map(x => x.text), ['remplacée'], 'fichier plus court : relu');
});

test('envoi et lecture d’une vraie session ; demande en attente, brouillon et verrou respectés', async () => {
  const id = (await api('POST', '/api/sessions', { cwd: REPO, name: 'Site' })).body.id, S = async () => (await api('GET', '/api/sessions')).body.find(s => s.id === id), say = text => api('POST', `/api/sessions/${id}/chat`, { text }), get = (q = '', h) => api('GET', `/api/sessions/${id}/chat${q}`, undefined, h);
  await until(async () => (await S()).status === 'idle' && (await S()).claudeSessionId, 'session prête');
  assert.equal((await say('  ')).status, 400); assert.equal((await api('GET', '/api/sessions/inconnue/chat')).status, 404);
  assert.equal((await say('Bonjour\nà toi')).status, 200);
  const first = await until(async () => { const r = (await get()).body; return r.items.some(x => x.k === 'claude') && r; }, 'réponse');
  assert.equal(first.items.find(x => x.k === 'me').text, 'Bonjour\nà toi'); await until(async () => (await S()).status === 'idle', 'tour fini');
  const now = (await get()).body; assert.deepEqual((await get(`?conv=${now.conv}&after=${now.to}`)).body.items, []); assert.ok((await get(`?conv=autre&after=${now.to}`)).body.items.length, 'autre conversation : relue');
  // réponse perdue en route, même message renvoyé : donné une seule fois ; un autre identifiant, même texte : voulu
  const twice = mid => api('POST', `/api/sessions/${id}/chat`, { text: 'une seule fois', id: mid }), times = async () => (await get()).body.items.filter(x => x.k === 'me' && x.text === 'une seule fois').length;
  assert.deepEqual((await twice('m1')).body, { ok: true }); assert.deepEqual((await twice('m1')).body, { ok: true, again: true });
  await until(async () => await times() === 1 && (await S()).status === 'idle', 'arrivé'); assert.deepEqual((await twice('m2')).body, { ok: true }); await until(async () => await times() === 2 && (await S()).status === 'idle', 'redit exprès');
  // texte commencé : du terminal au chat, et retour ; pendant ce temps, rien ne part collé à lui
  const draft = b => api('POST', `/api/sessions/${id}/chat/draft`, b);
  assert.equal((await draft({ put: 'commencé' })).status, 200); assert.equal((await say('autre')).status, 409);
  assert.deepEqual((await draft({ auto: true })).body, { text: '', files: [] }, 'chat ouvert d’office : un texte en train d’être tapé reste où il est');
  assert.deepEqual((await draft({})).body, { text: 'commencé', files: [] }); assert.deepEqual((await draft({})).body, { text: '', files: [] }, 'pris une seule fois');
  assert.equal((await api('GET', `/api/sessions/${id}/chat/image?file=..%2F..%2Fetc%2Fpasswd`)).status, 404); assert.equal((await api('GET', `/api/sessions/${id}/chat/image?conv=${now.conv}&line=0&n=0`)).status, 404);
  assert.equal((await say('après')).status, 200); await until(async () => (await get()).body.items.some(x => x.k === 'me' && x.text === 'après'), 'terminal vraiment vidé : le message part seul'); await until(async () => (await S()).status === 'idle', 'tour fini');
  // question à choix : donnée au chat avec ses options, retirée une fois répondue
  assert.equal((await say('pose-une-question')).status, 200); await until(async () => (await S()).status === 'attention', 'question posée');
  const { ask } = (await get()).body; assert.deepEqual(ask.questions.map(q => [q.question, q.multi, q.options.map(o => o.label)]), [['Quelle couleur ?', false, ['Rouge', 'Bleu']], ['Quels fruits ?', true, ['Pomme', 'Kiwi']]]);
  assert.equal((await say('x')).status, 409); await key(id, '1'); await until(async () => (await S()).status === 'idle' && (await get()).body.ask === null, 'question finie');
  assert.deepEqual((await api('GET', `/api/sessions/${id}/chat/memory`)).body, { topic: null, obs: [] });
  assert.equal((await say('une demande')).status, 200); await until(async () => (await S()).status === 'attention', 'permission demandée');
  assert.equal((await say('1')).status, 409, 'le texte ne répond pas à la place de l’utilisateur');
  assert.equal((await api('POST', `/api/sessions/${id}/lock`, { password: 'correct-horse' })).status, 200);
  assert.equal((await draft({})).status, 423); assert.equal((await api('GET', `/api/sessions/${id}/chat/image?file=a.png`)).status, 423); assert.equal((await get()).status, 423); assert.equal((await say('x')).status, 423);
});

// 29/12 : « Refuser » envoie le numéro du choix, pas Échap ; la carte restait affichée et bloquait le message suivant
test('demande d’accord refusée par son numéro : la session redevient prête et reçoit le message suivant', async () => {
  const id = (await api('POST', '/api/sessions', { cwd: REPO, name: 'Refus' })).body.id, S = async () => (await api('GET', '/api/sessions')).body.find(s => s.id === id), say = text => api('POST', `/api/sessions/${id}/chat`, { text });
  await until(async () => (await S()).status === 'idle' && (await S()).claudeSessionId, 'prête'); await say('accord-refus'); await until(async () => (await S()).status === 'attention', 'demande');
  assert.equal((await say('trop tôt')).status, 409, 'le texte répondrait à la demande'); await key(id, 'x'); await sleep(1000); assert.equal((await S()).status, 'attention', 'autre touche : la demande attend toujours');
  await key(id, '2'); await until(async () => (await S()).status === 'idle', 'prête après le refus'); assert.equal((await S()).message, 'interrompu');
  assert.equal((await say('autre chose')).status, 200); await until(async () => (await api('GET', `/api/sessions/${id}/chat`)).body.items.some(x => x.k === 'me' && x.text === 'autre chose'), 'message reçu');
});
// 30/12 : brouillon créé, Claude réfléchit encore : une seconde demande vide restait à l'écran
test('accord donné et action finie : la session travaille de nouveau, sans attendre la suivante ; tant qu’une action attend, elle attend', async () => {
  const { settled, answered } = require('../lib/answered'), at = Date.now(), L = (kind, id, ms, more = {}) => JSON.stringify({ type: kind === 'use' ? 'assistant' : 'user', timestamp: new Date(at + ms).toISOString(), message: { content: [kind === 'use' ? { type: 'tool_use', id } : { type: 'tool_result', tool_use_id: id }] }, ...more });
  assert.equal(settled([L('use', 'a', -100), L('fin', 'a', 900)].join('\n'), at), true); assert.equal(settled(['{"coupée', L('use', 'a', -100), L('use', 'b', -90), L('fin', 'a', 900)].join('\n'), at), false, 'la seconde attend encore');
  assert.equal(settled([L('use', 'a', -90e3), L('fin', 'a', -60e3)].join('\n'), at), false, 'action pas encore écrite'); assert.equal(settled('', at), false); assert.equal(settled([L('use', 'a', -100), L('fin', 'a', 900), L('use', 'c', 950, { isSidechain: true })].join('\n'), at), true);
  // résultat arrivé juste avant la demande : peut-être celui de l'action d'avant, la nouvelle pas encore écrite. La demande reste à l'écran, le temps d'en être sûr
  const file = path.join(TMP, 'doute.jsonl'), s = { statusSince: at }; fs.writeFileSync(file, [L('use', 'a', -9e3), L('fin', 'a', -2e3)].join('\n') + '\n');
  assert.deepEqual([2e3, 5e3, 14e3, 16e3].map(ms => answered(s, file, at + ms)), [false, false, false, true]);
  fs.appendFileSync(file, L('use', 'b', 100) + '\n'); assert.equal(answered(s, file, at + 17e3), false, 'écrite entre-temps : elle attend'); fs.appendFileSync(file, L('fin', 'b', 18e3) + '\n'); assert.equal(answered({ statusSince: at }, file, at + 19e3), true);
  const id = (await api('POST', '/api/sessions', { cwd: REPO, name: 'Brouillon' })).body.id, S = async () => (await api('GET', '/api/sessions')).body.find(s => s.id === id);
  await until(async () => (await S()).status === 'idle' && (await S()).claudeSessionId, 'prête'); await api('POST', `/api/sessions/${id}/chat`, { text: 'accord-brouillon' }); await until(async () => (await S()).status === 'attention', 'demande'); await sleep(3500); assert.equal((await S()).status, 'attention', 'sans réponse : elle attend');
  await key(id, '1'); const from = Date.now(); await until(async () => (await S()).status === 'working', 'reprise'); assert.ok(Date.now() - from < 6000, 'sans attendre la fin du tour'); await until(async () => (await S()).status === 'idle', 'finie');
});
test('long message envoyé depuis le chat : écrit par morceaux, dans l’ordre, jamais coupé dans un emoji ou une touche, Entrée seulement à la fin ; reçu en entier', async () => {
  const { send, type } = require('../lib/typing'), long = 'é😀mot '.repeat(1500), wrote = [], pty = { write: d => { wrote.push(d); } }, s = { pty };
  send(s, long); type(s, 'x'); await sleep(900);
  assert.ok(wrote.length > 15 && wrote.every(d => d.length <= 512), 'petits morceaux'); assert.equal(wrote.join(''), `\x1b[200~${long}\x1b[201~\rx`, 'touche tapée pendant l’envoi : après le message, jamais dedans'); assert.ok(wrote.every(d => !/[\ud800-\udbff]$/.test(d) && !/\x1b\[?\d*$/.test(d))); assert.equal(wrote.at(-1), 'x');
  wrote.length = 0; send(s, 'court'); assert.deepEqual(wrote, ['\x1b[200~court\x1b[201~'], 'court : tout de suite'); await sleep(250); assert.equal(wrote.at(-1), '\r');
  wrote.length = 0; send(s, long); s.pty = { write: () => { wrote.push('AUTRE'); } }; await sleep(500); assert.ok(!wrote.includes('AUTRE') && !wrote.includes('\r'), 'Claude relancé entre-temps : ni suite ni Entrée dans le nouveau');
  const id = (await api('POST', '/api/sessions', { cwd: REPO, name: 'Long' })).body.id, S = async () => (await api('GET', '/api/sessions')).body.find(x => x.id === id), text = Array.from({ length: 1800 }, (_, n) => 'mot' + n).join(' ');
  await until(async () => (await S()).status === 'idle' && (await S()).claudeSessionId, 'prête'); assert.equal((await api('POST', `/api/sessions/${id}/chat`, { text })).status, 200);
  await until(async () => (await api('GET', `/api/sessions/${id}/chat`)).body.items.some(x => x.k === 'me' && x.text === text), 'reçu en entier'); await api('DELETE', `/api/sessions/${id}`);
});
test('téléphone : la messagerie intégrée de Claude Code compte aussi comme un appel ; pas ses assistants', () => {
  const one = (name, input) => itemsOf({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name, input }] } }).find(x => x.k === 'tool').call;
  assert.deepEqual(one('SendMessage', { to: 'KALYXO [84953f]', message: 'x' }), { to: 'KALYXO', who: '' }); assert.deepEqual(one('SendMessage', { to: 'bridge:session_01A3', message: 'x' }), { to: 'une autre session', who: '' });
  for (const to of ['main', 'a1b2c3d4-x', '*', undefined]) assert.equal(one('SendMessage', { to, message: 'x' }), undefined, String(to)); assert.equal(one('SendMessage', { to: 'UTV' }), undefined, 'simple attente, sans message');
  assert.deepEqual(one('mcp__kalyxo-mem__reveiller', { session: 'UTV', machine: 'PC' }), { to: 'PC', who: 'UTV' });
});
// 29/12 : un message envoyé à une session en pause ou arrêtée était refusé ; pendant le démarrage, il partait dans un terminal pas encore prêt
test('message envoyé à une session arrêtée, puis pendant son démarrage : elle repart toute seule et les reçoit, dans l’ordre', async () => {
  const id = (await api('POST', '/api/sessions', { cwd: REPO, name: 'Reprise' })).body.id, S = async () => (await api('GET', '/api/sessions')).body.find(s => s.id === id), say = text => api('POST', `/api/sessions/${id}/chat`, { text });
  const mine = async () => (await api('GET', `/api/sessions/${id}/chat`)).body.items.filter(x => x.k === 'me').map(x => x.text);
  await until(async () => (await S()).status === 'idle' && (await S()).claudeSessionId, 'prête'); await say('avant'); await until(async () => (await mine()).length === 1 && (await S()).status === 'idle', 'premier message');
  assert.equal((await api('POST', `/api/sessions/${id}/kill`)).status, 200); await until(async () => !(await S()).alive, 'arrêtée');
  const r = await say('reprends ici'); assert.deepEqual([r.status, r.body.queued], [200, true]);
  assert.equal((await say('et ensuite')).status, 200, 'pendant le démarrage');
  await until(async () => (await mine()).length === 3 && (await S()).status === 'idle', 'messages reçus'); assert.deepEqual(await mine(), ['avant', 'reprends ici', 'et ensuite']); assert.equal((await S()).queue?.length || 0, 0);
});

test('conversation disparue du disque : jamais relancée à vide sans le dire ; un message attend, et seul un choix clair en commence une nouvelle', async () => {
  const id = (await api('POST', '/api/sessions', { cwd: REPO, name: 'Disparue' })).body.id, S = async () => (await api('GET', '/api/sessions')).body.find(s => s.id === id), dir = path.join(HOME, '.claude', 'projects');
  const file = conv => fs.readdirSync(dir).map(d => path.join(dir, d, `${conv}.jsonl`)).find(f => fs.existsSync(f));
  await until(async () => (await S()).status === 'idle' && (await S()).claudeSessionId, 'prête'); await api('POST', `/api/sessions/${id}/chat`, { text: 'avant' }); const conv = (await S()).claudeSessionId;
  await until(async () => file(conv) && (await S()).status === 'idle', 'écrite'); assert.equal((await api('POST', `/api/sessions/${id}/kill`)).status, 200); await until(async () => !(await S()).alive, 'arrêtée');
  const here = file(conv), aside = here + '.parti'; fs.renameSync(here, aside);
  await api('POST', `/api/sessions/${id}/chat`, { text: 'suite' }); await until(async () => /introuvable/.test((await S()).message), 'dit'); let s = await S();
  assert.deepEqual([s.alive, s.claudeSessionId, s.queue?.length, s.seenTalk, s.lostTalk], [false, conv, 1, undefined, undefined], 'message gardé, conversation non remplacée'); assert.equal(file(conv), undefined);
  fs.renameSync(aside, here); await api('POST', `/api/sessions/${id}/restart`); await until(async () => (await S()).alive && (await S()).status === 'idle' && !(await S()).queue?.length, 'revenue : elle reprend'); assert.equal((await S()).claudeSessionId, conv);
  await api('POST', `/api/sessions/${id}/kill`); await until(async () => !(await S()).alive, 'arrêtée'); fs.renameSync(file(conv), aside);
  for (let i = 0; i < 3; i++) { const r = await api('POST', `/api/sessions/${id}/restart`); assert.deepEqual([r.status, /introuvable/.test(r.body.error)], [409, true]); s = await S(); assert.deepEqual([s.alive, s.gone, s.claudeSessionId, /introuvable/.test(s.message)], [false, true, conv, true], 'autant de clics qu’on veut : jamais de zéro'); }
  await api('POST', `/api/sessions/${id}/restart`, { fresh: true }); await until(async () => { s = await S(); return s.alive && s.status === 'idle' && s.claudeSessionId && s.claudeSessionId !== conv; }, 'choisie : nouvelle conversation'); assert.ok(fs.existsSync(aside));
  await api('DELETE', `/api/sessions/${id}`);
});

test('message à une session arrêtée ici mais ouverte sur un autre ordinateur, ou sur le serveur : refusé, jamais relancée en double', async () => {
  let post, there = 'pc-bureau'; const done = [], s = { id: 'a1', name: 'X', pty: null, status: 'exited' };
  const ctx = { sessions: new Map([['a1', s]]), route: (m, re, h) => { if (m === 'POST' && re.test('/api/sessions/a1/chat')) post = h; }, json: (res, code, body) => { res.code = code; res.body = body; }, readBody: async () => ({ text: 'bonjour' }), asking: () => false,
    enqueue: (x, text) => { x.queue = [...(x.queue || []), { text }]; }, restartSession: async () => { done.push('relance'); }, openElsewhereNow: async () => there };
  require('../lib/chat')(ctx); const say = async () => { const res = {}; await post({ req: {}, res, m: ['', 'a1'] }); return res; };
  let r = await say(); assert.equal(r.code, 409); assert.match(r.body.error, /pc-bureau/);
  s.sleeping = true; assert.equal((await say()).code, 409, 'en veille aussi'); there = '';
  s.awayOn = 'mac'; assert.equal((await say()).code, 409); delete s.awayOn; s.onServer = {}; assert.equal((await say()).code, 409); delete s.onServer;
  assert.deepEqual([done, s.queue], [[], undefined], 'rien relancé, rien gardé');
  assert.equal((await say()).code, 200); s.sleeping = false; assert.equal((await say()).code, 200); assert.deepEqual([done, s.queue.length], [['relance', 'relance'], 2]);
});

test('barre du chat : modèle, contexte et mode dits par Claude Code ; modèle changé au repos et en plein travail ; rien de plus pour une session verrouillée', async () => {
  const id = (await api('POST', '/api/sessions', { cwd: REPO, name: 'Modele', args: '--model opus' })).body.id, S = async () => (await api('GET', '/api/sessions')).body.find(s => s.id === id), set = model => api('POST', `/api/sessions/${id}/model`, { model });
  const told = data => api('POST', '/api/hook', { csm: id, event: 'quota', data }), launched = async () => { const c = (await S()).claudeSessionId, dir = path.join(HOME, '.claude', 'projects', REPO.replace(/[^a-zA-Z0-9]/g, '-')); return JSON.parse(fs.readFileSync(path.join(dir, `${c}.args.json`), 'utf8')).join(' '); };
  const ready = what => until(async () => (await S()).status === 'idle' && (await S()).claudeSessionId, what);
  await ready('prête'); await told({ model: 'Opus 5.6', ctx: 41.6 }); assert.deepEqual((await S()).live, { model: 'Opus 5.6', ctx: 42 });
  await told({ ctx: 'x', model: 'Opus\n5.6' }); await told({ ctx: 900 }); assert.deepEqual((await S()).live, { model: 'Opus 5.6', ctx: 42 }, 'valeurs folles écartées');
  await api('POST', `/api/sessions/${id}/chat`, { text: 'bonjour' }); await until(async () => (await S()).live?.mode === 'default' && (await S()).status === 'idle', 'mode dit au message'); await until(async () => /haiku/.test((await S()).args), 'modèle de la conversation suivi');
  // au repos : relancée tout de suite, dans la même conversation
  const conv = (await S()).claudeSessionId; assert.deepEqual((await set('sonnet')).body, { model: 'sonnet', later: false });
  await until(async () => (await S()).status === 'idle' && /--model sonnet/.test(await launched()), 'relancée avec sonnet'); assert.equal((await S()).claudeSessionId, conv); assert.match(await launched(), new RegExp(`--resume ${conv}`));
  // en plein travail : à la fin du tour, sans être remis au modèle de ce tour
  await api('POST', `/api/sessions/${id}/chat`, { text: 'travail-long' }); await until(async () => (await S()).status === 'working', 'au travail'); assert.equal((await set('opus')).body.later, true);
  await until(async () => (await S()).status === 'idle' && /--model opus/.test(await launched()), 'relancée avec opus à la fin'); assert.match((await S()).args, /--model opus/);
  for (const bad of ['a b', '--resume', 'x"; rm', 'x'.repeat(99)]) assert.equal((await set(bad)).status, 400, bad);
  await told({ model: 'Opus 5.6', ctx: 5 }); await api('POST', `/api/sessions/${id}/lock`, { password: 'correct-horse' }); assert.equal((await S()).live, undefined, 'verrouillée'); assert.equal((await set('haiku')).status, 423);
});

test('une session s’ouvre en discussion ; réglage pour le terminal, valeurs inconnues refusées', async () => {
  const get = async () => (await api('GET', '/api/settings')).body.startView, set = v => api('PUT', '/api/settings', { startView: v });
  assert.equal(await get(), 'chat', 'au départ'); await set('autre'); assert.equal(await get(), 'chat');
  await set('term'); assert.equal(await get(), 'term'); await set('chat');
});

test('tableau : borné, un petit texte ne fait pas des millions de cases', () => {
  let made = 0; const el = () => ({ append() { }, setAttribute() { }, classList: { add() { } } });
  const document = { createTextNode: () => ({}), createElement: () => { made++; return el(); }, createDocumentFragment: el }, window = {};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'mdview.js'), 'utf8'), { window, document, URL });
  const table = (cols, rows) => ['|' + 'a|'.repeat(cols), '|' + '-|'.repeat(cols), ...Array(rows).fill('|')].join('\n'), cells = t => { made = 0; window.renderMarkdown(t, { tables: true }); return made; };
  assert.ok(cells(table(3, 4)) >= 15, 'petit tableau'); assert.ok(cells(table(2000, 2000)) < 100); assert.ok(cells(table(64, 5000)) < 6000);
});

// 29/12 : la copie d'ici s'arrêtait au 15/12, la conversation avait continué sur le Mac jusqu'au 28 ; l'Historique ne le disait pas
test('Historique : conversation continuée sur une autre machine signalée ; copie à jour ou d’ici : rien', async () => {
  const list = (await api('GET', '/api/history')).body, of = n => list.find(h => h.id === AWAY[n]);
  assert.deepEqual(of('suite').elsewhere, { name: 'Portable', at: COPIED + 2 * 86400e3 }); assert.equal(of('égale').elsewhere, undefined); assert.equal(of('ici').elsewhere, undefined);
});

test('conversation d’avant (/clear) et session fermée : verrouillées aussi, rendues par le mot de passe', async () => {
  const made = (await api('POST', '/api/sessions', { cwd: REPO, name: 'secrète' })).body, of = async () => (await api('GET', '/api/sessions')).body.find(x => x.id === made.id);
  await until(async () => (await of())?.claudeSessionId, 'prête'); await api('POST', `/api/sessions/${made.id}/kill`); await until(async () => (await of()).status === 'exited', 'arrêtée');
  const [old, next] = [crypto.randomUUID(), crypto.randomUUID()], dir = path.join(HOME, '.claude', 'projects', REPO.replace(/[^a-zA-Z0-9]/g, '-')), password = 'cheval-correct';
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, old + '.jsonl'), JSON.stringify({ ...user('motcachexx à ne pas montrer'), sessionId: old, cwd: REPO }) + '\n');
  for (const c of [old, next]) { await api('POST', '/api/hook', { csm: made.id, event: 'start', data: { session_id: c } }); await until(async () => (await of()).claudeSessionId === c, 'conversation'); }
  const seen = async () => (await api('GET', '/api/history')).body.find(h => h.id === old), found = async () => (await api('GET', '/api/search-conv?q=motcachexx')).body.results.length;
  assert.match(JSON.stringify(await seen()), /motcachexx/); await until(found, 'cherchable avant');
  assert.equal((await api('POST', `/api/sessions/${made.id}/lock`, { password })).status, 200);
  const shut = async why => {
    assert.doesNotMatch(JSON.stringify(await seen()), /motcachexx/, why); assert.equal((await seen()).locked, true, why); assert.equal(await found(), 0, why);
    assert.equal((await api('GET', `/api/history/${old}/export`)).status, 423, why); assert.equal((await api('POST', '/api/sessions', { cwd: REPO, resume: old })).status, 423, why);
  };
  await shut('après /clear'); assert.equal((await api('POST', `/api/history/${old}/unlock`, { password })).status, 404, 'encore ouverte : par la session');
  // rien de nouveau ne lui est programmé sans son mot de passe
  assert.equal((await api('PUT', '/api/schedules', [{ id: 'p1', name: 'x', target: 'session', session: made.id, text: 'écris', time: '09:00', days: [1], enabled: true }])).status, 423);
  const ws = await wsOpen(), ticket = await new Promise(r => {
    ws.on('message', d => { const m = JSON.parse(d); if (m.t === 'unlock-result') r(m.ticket); }); ws.send(JSON.stringify({ t: 'unlock', id: made.id, password }));
  });
  assert.equal((await api('DELETE', `/api/sessions/${made.id}`, undefined, { 'X-CSM-Unlock': `${made.id}:${ticket}` })).status, 200); ws.close();
  await shut('session fermée'); assert.equal((await api('POST', `/api/history/${old}/unlock`, { password: 'faux' })).status, 403);
  assert.equal((await api('POST', `/api/history/${old}/unlock`, { password })).status, 200); assert.match(JSON.stringify(await seen()), /motcachexx/); assert.ok(await found());
});

// 29/12 : l'outil du Coffre reçoit la valeur d'un secret ; les réglages d'un connecteur s'affichent dans le chat
test('action d’un connecteur : réglages montrés, secrets jamais ; Coffre : seulement le nom et la variable', () => {
  const arg = (name, input) => itemsOf({ type: 'assistant', uuid: 'a', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name, input }] } })[0].arg;
  assert.equal(arg('mcp__claude_ai_Microsoft_365__read_resource', { uri: 'mail:///messages/1' }), 'mail:///messages/1');
  assert.match(arg('mcp__x__create', { titre: 'Bilan', jours: 3 }), /Bilan.*3/);
  assert.equal(arg('mcp__kalyxo-mem__coffre', { nom: 'Essai', valeur: 'FAUX-SECRET-123', variable: 'ESSAI' }), 'nom : Essai, variable : ESSAI');
  for (const input of [{ titre: 'x', password: 'FAUX-SECRET-123' }, { api_key: 'FAUX-SECRET-123' }, { description: 'token: FAUX-SECRET-123' }, { long: 'a'.repeat(30), jeton: 'FAUX-SECRET-123' }]) assert.doesNotMatch(arg('mcp__x__faire', input), /FAUX-SECRET/, JSON.stringify(input));
  assert.equal(arg('mcp__x__liste', {}), '');
});
