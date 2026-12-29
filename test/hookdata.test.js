'use strict';
// Garde-fou des sessions partagées (hook « guard ») : entrée entière ou signalée incomplète, réponse absente = demander.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { shape, output } = require('../lib/hookdata');
const { cleanMeta } = require('../lib/sync');

const of = (tool, input) => shape('guard', { tool_name: tool, tool_input: input }).tool_input;
const asked = t => JSON.parse(t).hookSpecificOutput.permissionDecision;

test('garde-fou : commande longue transmise en entier, coupure ou paramètre inconnu signalés', () => {
  const long = 'echo ' + 'a'.repeat(5000) + ' ; rm -rf x';
  assert.equal(of('Bash', { command: long }).command, long);
  assert.equal(of('Bash', { command: long }).partial, undefined);
  assert.equal(of('Bash', { command: 'x'.repeat(200001) }).partial, 'coupé');
  assert.equal(of('Write', { file_path: '/a', content: 'x' }).partial, undefined, 'contenu d’un fichier : jamais transmis, connu');
  assert.equal(of('mcp__autre__envoyer', { cible: '/etc' }).partial, 'inconnu');
  assert.ok(!JSON.stringify(of('mcp__autre__envoyer', { cible: '/etc' })).includes('/etc'));
});

test('garde-fou : réponse absente, en erreur ou sans décision valable → demander ; « rien à dire » est explicite', () => {
  for (const v of [null, undefined, {}, { error: 'x' }, { decision: 'n’importe quoi' }]) assert.equal(asked(output('guard', v)), 'ask', JSON.stringify(v));
  assert.equal(output('guard', { none: true }), '');
  assert.equal(asked(output('guard', { decision: 'deny', reason: 'x' })), 'deny');
  assert.equal(output('working', {}), '', 'autres hooks inchangés');
});

test('garde-fou : hook.js demande si CSM répond une erreur ou autre chose que du JSON', async () => {
  let answer = [401, '{"error":"token"}'];
  const srv = http.createServer((q, r) => { q.resume(); r.writeHead(answer[0]); r.end(answer[1]); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const run = () => new Promise(res => { const p = spawn(process.execPath, [path.join(__dirname, '..', 'hook.js'), 'guard'], { env: { ...process.env, CSM_ID: 'a', CSM_PORT: String(srv.address().port), CSM_TOKEN: 't' } }); let o = ''; p.stdout.on('data', d => { o += d; }); p.on('close', () => res(o)); p.stdin.end('{"tool_name":"Bash","tool_input":{"command":"ls"}}'); });
  try {
    for (const a of [[401, '{"error":"token"}'], [404, '{}'], [200, 'pas du json'], [200, '{}']]) { answer = a; assert.equal(asked(await run()), 'ask', a.join()); }
    answer = [200, '{"none":true}']; assert.equal(await run(), '');
  } finally { srv.close(); }
});

test('synchro : caractères de contrôle et séparateurs de ligne retirés du nom, du dossier et du groupe reçus', () => {
  const d = cleanMeta({ name: 'a\r\nb\u001b[201~\u2028c', cwd: '{home}/x\ny', group: 'g\u0007h', liveOn: 'p\rc' });
  for (const v of Object.values(d)) assert.doesNotMatch(String(v), /[\p{Cc}\u2028\u2029]/u);
  assert.match(d.name, /^a b/); assert.equal(cleanMeta({ name: '\r\n' }).name, undefined); assert.equal(cleanMeta({ name: 'Été · n°1' }).name, 'Été · n°1');
});

test('Sonar : dossier de travail et dossiers visés par une commande transmis, jamais la commande', () => {
  const home = require('os').homedir(), path = require('path');
  const r = shape('working', { cwd: home, tool_name: 'Bash', tool_input: { command: 'export JETON=secret; cd ~/projet; sed -i s/a/b/ x.js' } });
  assert.equal(r.cwd, home);
  assert.deepEqual(r.dirs, [path.join(home, 'projet')]);
  assert.ok(!JSON.stringify(r).includes('secret'), 'texte de la commande gardé hors du message');
  assert.equal(shape('idle', { cwd: home }).cwd, home, 'dossier de fin du tour');
  assert.equal(shape('working', { permission_mode: 'plan' }).permission_mode, 'plan', 'mode du moment'); assert.ok(!('permission_mode' in shape('working', { permission_mode: 3 })));
  assert.deepEqual(JSON.parse(require('../lib/hookdata').output('working', { refuse: 'non' })), { decision: 'block', reason: 'non' }, 'message refusé avant d’être lu');
});

test('fin de tour : tâches et rappels en fond, sans les commandes ; liste absente ou piégée supportée', () => {
  const { shape } = require('../lib/hookdata'), of = d => shape('idle', d).background;
  assert.deepEqual(of({ background_tasks: [{ type: 'shell', status: 'running', description: 'Suivi\n des tests', command: 'x --cle secret' }, { type: 'shell', status: 'completed', description: 'finie' }, { type: 'monitor', status: 'running' }, null, 3], session_crons: [{ schedule: '*/5 * * * *', recurring: true, prompt: 'regarde' }, { schedule: 3, prompt: {} }] }),
    { tasks: ['Suivi des tests', 'monitor'], crons: [{ schedule: '*/5 * * * *', recurring: true, prompt: 'regarde' }] });
  assert.equal(of({}), undefined, 'ancien Claude Code'); assert.deepEqual(of({ background_tasks: [] }), { tasks: [], crons: [] }); assert.equal(shape('working', { background_tasks: [] }).background, undefined);
  assert.equal(of({ background_tasks: Array.from({ length: 50 }, () => ({ description: 'x'.repeat(5000) })) }).tasks.length, 20);
});

test('tâches de fond d’une session partagée avec un contact : jamais retenues, celles d’avant oubliées', () => {
  const fs = require('node:fs'), path = require('node:path'), DATA = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'csm-fond-')), said = [], on = {}, shared = new Set();
  try {
    const ctx = { DATA, on: (e, f) => { on[e] = f; }, collabOf: s => shared.has(s.id), sessions: new Map(), enqueue: (s, t) => said.push(t), getSettings: () => ({ bgResume: true }) }; require('../lib/bgwork')(ctx);
    const read = () => Object.keys(JSON.parse(fs.readFileSync(path.join(DATA, 'bgwork.json'), 'utf8'))), work = { tasks: [], crons: [{ schedule: '* * * * *', recurring: true, prompt: 'fais ceci' }] };
    ctx.bgNote({ id: 'a' }, work); ctx.bgNote({ id: 'b' }, work); assert.deepEqual(read(), ['a', 'b']);
    shared.add('a'); ctx.bgNote({ id: 'a' }, work); assert.deepEqual(read(), ['b']); ctx.bgNote({ id: 'b', hookOnly: true }, work); assert.deepEqual(read(), []);
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});

test('session relancée : rappels à vérifier avant d’être recréés (Claude Code les garde souvent), rien à ce sujet sans rappel', () => {
  const { message } = require('../lib/bgwork'), cron = { schedule: '*/29 * * * *', recurring: true, prompt: 'surveille' };
  assert.match(message({ tasks: ['suivi'], crons: [cron] }), /surveille\nUn rappel a pu être gardé.*CronList.*ne recrée que ceux qui manquent\.\n\nRelance/);
  assert.doesNotMatch(message({ tasks: ['suivi'], crons: [] }), /CronList/);
});

test('session coupée en pleine réponse : reprise une fois relancée, même au redémarrage avec la veille ; tour fini, interrompu, partagé ou en boucle : rien', async () => {
  const fs = require('node:fs'), path = require('node:path'), DATA = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'csm-tour-'));
  const boot = () => { // un Kalyxo qui démarre avec le même dossier de données
    const on = {}, said = [], ctx = { DATA, sessions: new Map(), collabOf: s => s.contact, enqueue: (s, t) => said.push(t), getSettings: () => ({ bgResume: true, sleepMinutes: 30 }), persist() { }, broadcast() { }, publicView: s => s, route() { }, json() { }, on: (e, f) => { (on[e] ||= []).push(f); } };
    require('../lib/bgwork')(ctx); require('../lib/sleep')(ctx);
    return { ctx, said, fire: (e, s, d) => { for (const f of on[e] || []) f(s, d); }, wait: () => new Promise(r => setTimeout(r, 2700)) };
  };
  const add = (k, s) => { k.ctx.sessions.set(s.id, s); return s; };
  try {
    let k = boot();
    for (const id of ['coupee', 'finie', 'stoppee']) k.fire('working', { id, pty: {} });
    k.fire('working', { id: 'contact', contact: true, pty: {} });
    k.ctx.bgNote({ id: 'finie' }, undefined); k.ctx.bgTurnEnd({ id: 'stoppee' });
    k = boot();
    assert.equal(k.ctx.sleepOnRestore({ id: 'coupee' }), false, 'relancée'); for (const id of ['finie', 'stoppee', 'contact']) assert.equal(k.ctx.sleepOnRestore({ id }), true, id + ' : en veille');
    const s = add(k, { id: 'coupee', pty: {} }); k.fire('start', s, { source: 'resume' }); await k.wait();
    assert.equal(k.said.length, 1); assert.match(k.said[0], /coupée avant la fin/); assert.doesNotMatch(k.said[0], /en fond/);
    // coupée de nouveau à chaque reprise : abandon après trois
    for (let i = 0; i < 2; i++) { k.fire('working', s); k.fire('start', s, { source: 'resume' }); }
    k.fire('working', s); assert.equal(k.ctx.bgPending(s), false, 'pas de boucle'); k.ctx.bgTurnEnd(s); k.fire('working', s); assert.equal(k.ctx.bgPending(s), true, 'tour fini : compteur remis à zéro');
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});

// 29/12 : Claude Code entoure un texte collé d'une balise ; un message de contact n'était plus reconnu, ni ses garde-fous appliqués
test('message collé par Kalyxo : reconnu à ses premiers mots malgré la balise de Claude Code ; le reste est inchangé', () => {
  const said = prompt => shape('working', { prompt }).prompt;
  assert.equal(said('\n\n<pasted_content id="fbe6">\nMessage de « Camille » : bonjour\n</pasted_content id="fbe6">\n').startsWith('Message de « Camille »'), true);
  assert.equal(said('<pasted_content id="1"><pasted_content id="2">\nMessage de « X »').startsWith('Message de « '), true, 'balises à la suite');
  for (const v of ['bonjour', '  continue', 'regarde <pasted_content id="a">\nMessage de « X »', '<pasted_contentx>a', '', 'a\n\nb']) assert.equal(said(v), v);
  assert.equal(said('<pasted_content id="1">\n' + 'a'.repeat(5000)), 'a'.repeat(200)); assert.equal(said('<pasted_content id="1">'), '');
});
