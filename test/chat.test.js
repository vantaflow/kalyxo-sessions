'use strict';
// Mode chat (lib/chat.js) : lecture par la fin d'une longue conversation, rien d'interne montré, envoi refusé quand il répondrait à la place
// de l'utilisateur, session verrouillée illisible. Un vrai Kalyxo, avec le faux claude.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { itemsOf, read } = require('../lib/chat');

const ROOT = path.join(__dirname, '..'), TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-chat-'))), HOME = path.join(TMP, 'home'), DATA = path.join(TMP, 'data'), REPO = path.join(HOME, 'Projets', 'site'), PORT = 23100 + Math.floor(Math.random() * 1500);
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
async function until(fn, what) { const end = Date.now() + 25000; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch (e) { v = e; } await sleep(100); } throw new Error(`délai dépassé : ${what} (${v})`); }
const api = async (method, p, body, more = {}) => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'X-CSM-Token': fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim(), 'Content-Type': 'application/json', ...more }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const user = (content, more = {}) => ({ type: 'user', timestamp: '2026-12-28T10:00:00Z', message: { role: 'user', content }, ...more });
const claude = content => ({ type: 'assistant', timestamp: '2026-12-28T10:00:01Z', message: { role: 'assistant', content } });
let server;
before(async () => {
  for (const d of [REPO, DATA]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, CSM_SERVER: '', CSM_PORT: String(PORT), CSM_DATA: DATA, HOME, USERPROFILE: HOME, CSM_SECRETS_FILE_ONLY: '1', CSM_HARDWARE_FILE: path.join(TMP, 'materiel.txt'), CSM_NO_PLUGIN_INSTALL: '1', CSM_NO_RTK: '1', CSM_NO_DEVTOOLS: '1', CSM_CLAUDE: process.execPath, CSM_CLAUDE_ARGS: `"${path.join(__dirname, 'fake-claude.js')}"`, CSM_WIPE_DEPS: path.join(__dirname, 'fake-wipe-deps.js') };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_)|^AZURE_DEVOPS/.test(k)) delete env[k];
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
  assert.deepEqual(itemsOf(user([{ type: 'tool_result', tool_use_id: 't', is_error: true, content: [{ type: 'text', text: 'raté' }] }])), [{ k: 'result', id: 't', ok: false, text: 'raté' }]);
  assert.deepEqual(k({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'et ça ?' } }), [['me', 'et ça ?']]);
  assert.deepEqual(k(user('[Request interrupted by user]')), [['note', 'stop']]); assert.deepEqual(itemsOf(null), []);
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
  assert.equal((await say('une demande')).status, 200); await until(async () => (await S()).status === 'attention', 'permission demandée');
  assert.equal((await say('1')).status, 409, 'le texte ne répond pas à la place de l’utilisateur');
  assert.equal((await api('POST', `/api/sessions/${id}/lock`, { password: 'correct-horse' })).status, 200);
  assert.equal((await get()).status, 423); assert.equal((await say('x')).status, 423);
});
