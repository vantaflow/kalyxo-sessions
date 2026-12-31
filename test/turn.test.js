'use strict';
// Le tour d'une session, côté application (lib/turn.js), avec un faux serveur : refus, conversation pas partie ou pas arrivée, tour perdu
// pendant une coupure, réveil, session partagée. De bout en bout avec le vrai serveur : test/turn-live.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, { CSM_TURN_HOLD_MS: '400', CSM_TURN_CALM_MS: '0', CSM_TURN_PASS_MS: '3600000', CSM_TURN_BUSY_MS: '1', CSM_TURN_IDLE_MS: '1', CSM_TURN_BACK_MS: '1', CSM_TURN_LEASE_MS: '600', CSM_TURN_LEASE_BUSY_MS: '600' });
const turn = require('../lib/turn');
const sleep = ms => new Promise(r => setTimeout(r, ms)), ME = 'aaaaaaaaaaaa', PC = 'bbbbbbbbbbbb';
async function until(fn, what) { for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(10); } throw new Error('délai dépassé : ' + what); }

function machine(more = {}) {
  const x = { calls: [], answer: () => ({ ok: true, from: '' }), launched: 0, sent: true, ready: true, live: true, heard: () => Date.now(), killed: 0 };
  const s = { id: 's1', syncId: 'sess-000001', name: 'essai', status: 'idle', pty: null, ...more };
  const ctx = {
    sessions: new Map([[s.id, s]]), broadcast() { }, persist() { }, publicView: v => v, on() { }, asking: () => false, appendNote() { },
    setStatus: (v, status, message) => { v.status = status; v.message = message || ''; ctx.turnStatus?.(v); },
    getSettings: () => ({}), syncEnabled: () => true, syncLive: () => x.live, syncHeard: () => x.heard(), syncInfo: () => ({ dev: ME }), syncNow: async () => { },
    syncMachines: () => ({ a: { name: 'pc', dev: PC, seen: Date.now(), turns: x.turns !== false } }), pressEscape: v => { x.escaped = (x.escaped || 0) + 1; v.status = 'idle'; },
    syncApi: async (method, p, body) => { x.calls.push([method, body]); const r = x.answer(method, body); if (r instanceof Error) throw r; return r; },
    turnSent: () => x.sent, turnReady: async () => x.ready, collabOf: v => !!v.collab, isTyping: () => false,
    killSession: v => { v.pty = null; x.killed++; }, pauseAndSave: async v => { v.pty = null; v.paused = true; x.killed++; },
    enqueue: (v, text) => { v.queue = [...(v.queue || []), { id: text, text }]; }, resumeQueue() { x.resumed = (x.resumed || 0) + 1; }, ptyInput() { },
    restartSession: async v => { if (ctx.turnGate(v, () => ctx.launch(v))) ctx.launch(v); },
    launch: v => { x.launched++; v.pty = {}; v.status = 'idle'; },
  };
  turn(ctx);
  return { ctx, s, x, start: () => ctx.restartSession(s), deletes: () => x.calls.filter(c => c[0] === 'DELETE').map(c => c[1]) };
}
const no = (status, more) => Object.assign(new Error('refus'), { status, ...more });

test('une fois l’arbitre connu, un refus ou une coupure fait attendre : jamais lancée dans le doute', async () => {
  for (const status of [403, 404, 429, 500, undefined]) {
    const m = machine(); await m.ctx.onSyncLive(); m.x.answer = () => no(status);
    await m.start(); await sleep(30); assert.equal(m.x.launched, 0, String(status)); assert.match(m.s.message, /attente du serveur/);
    m.x.answer = () => ({ ok: true, from: '' }); await m.ctx.turnPass(); await until(() => m.x.launched === 1, 'repart seule après ' + status);
  }
  const old = machine(); old.x.answer = () => no(404); await old.ctx.onSyncLive(); await old.start(); assert.equal(old.x.launched, 1, 'serveur d’avant : comme avant');
});

test('la main ne passe pas tant que la conversation n’est pas partie ; rien n’est arrêté', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.x.sent = false;
  m.ctx.onTurn({ uid: m.s.syncId, dev: ME, want: PC }); await sleep(40); assert.ok(m.s.pty); assert.equal(m.x.killed, 0); assert.deepEqual(m.deletes(), []);
  const n = machine(); await n.ctx.onSyncLive(); await n.start(); await until(() => n.s.pty, 'lancée');
  n.ctx.onTurn({ uid: n.s.syncId, dev: ME, want: PC }); await until(() => n.deletes().length, 'passée'); assert.deepEqual(n.deletes(), [{ uids: [n.s.syncId], to: PC }]); assert.equal(n.s.pty, null);
});

test('tour obtenu mais dernière version pas encore reçue : pas lancée sur une vieille copie', async () => {
  const m = machine(); await m.ctx.onSyncLive(); m.x.ready = false; m.x.answer = () => ({ ok: true, from: PC });
  await m.start(); await sleep(30); assert.equal(m.x.launched, 0); assert.match(m.s.message, /récupération/);
  m.x.ready = true; await m.ctx.turnPass(); assert.equal(m.x.launched, 1);
});

test('tour perdu pendant une coupure : arrêtée sans rien envoyer par-dessus, et le message retenu reprend la main', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.x.live = false; m.x.heard = () => 0; m.x.answer = () => no(undefined);
  await sleep(450); assert.equal(m.ctx.turnHeld(m.s), true); m.ctx.enqueue(m.s, 'écrit pendant la coupure');
  const asked = []; m.x.answer = (method, b) => { if (b?.want) asked.push(b.uid); return no(409, { dev: PC }); };
  await m.ctx.turnPass(); await until(() => asked.length, 'main redemandée');
  assert.equal(m.s.yielded, true, 'la suite de l’autre passe devant'); assert.equal(m.s.pty, null); assert.equal(m.x.launched, 1, 'pas relancée ici'); assert.equal(m.s.queue.length, 1, 'message gardé');
  m.ctx.onTurn({ uid: m.s.syncId, dev: ME }); await until(() => m.x.launched === 2, 'le tour arrive');
});

test('demandée alors que rien ne tourne ici : le tour est rendu ; réponse perdue : rendu au passage suivant', async () => {
  const m = machine(); m.x.answer = method => (method === 'GET' ? { turns: [{ uid: m.s.syncId, dev: ME }] } : no(500)); await m.ctx.onSyncLive();
  m.ctx.onTurn({ uid: m.s.syncId, dev: ME, want: PC }); await until(() => m.deletes().length, 'essai'); const n = m.deletes().length;
  m.x.answer = () => ({ ok: true }); await m.ctx.turnPass(); assert.ok(m.deletes().length > n); assert.equal(m.deletes().at(-1).to, PC);
});

test('session partagée avec un contact : ni prise, ni passée à une autre machine', async () => {
  const there = machine({ sharedOn: 'pc' }); await there.ctx.onSyncLive(); assert.equal(there.ctx.turnTake(there.s), false);
  const here = machine({ collab: true }); await here.ctx.onSyncLive(); await here.start(); await until(() => here.s.pty, 'lancée');
  here.ctx.onTurn({ uid: here.s.syncId, dev: ME, want: PC }); await sleep(40); assert.ok(here.s.pty); assert.deepEqual(here.deletes(), []);
});

test('Entrée pendant une coupure : retenue seule, collage intact, annulée si le texte est retouché', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.x.heard = () => 0; m.x.answer = () => no(undefined); await sleep(450);
  assert.equal(m.ctx.turnKeys(m.s, 'abc'), 'abc'); assert.equal(m.ctx.turnKeys(m.s, '\r'), ''); assert.equal(m.ctx.turnKeys(m.s, '\x1b[200~a\rb\x1b[201~'), '\x1b[200~a\rb\x1b[201~'); assert.equal(m.ctx.turnKeys(m.s, 'a\rb'), 'a\nb');
});

test('machine d’une version sans tours : écrire ici ne lance pas un second Claude dans son dos', async () => {
  const m = machine({ liveOn: 'pc' }); await m.ctx.onSyncLive(); m.x.turns = false; assert.equal(m.ctx.turnTake(m.s), false, 'l’ancienne question reste posée (lib/chat.js)');
  m.x.turns = true; assert.equal(m.ctx.turnTake(m.s), true);
});

test('passage de main : jamais « en pause », et une relance d’ici pendant l’envoi attend puis redemande', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée');
  let free; const slow = new Promise(r => { free = r; }); let n = 0; m.ctx.syncNow = async () => { if (++n === 2) await slow; }; const seen = []; m.ctx.persist = () => seen.push(!!m.s.paused);
  m.ctx.onTurn({ uid: m.s.syncId, dev: ME, want: PC }); await until(() => n === 2, 'arrêtée, envoi en cours'); assert.equal(m.s.pty, null);
  m.x.answer = method => (method === 'DELETE' ? { ok: true } : no(409, { dev: PC })); await m.ctx.restartSession(m.s); await sleep(150); assert.equal(m.x.launched, 1, 'pas relancée pendant le passage');
  free(); await until(() => m.deletes().length, 'passée'); await sleep(150); assert.equal(m.x.launched, 1); assert.ok(!seen.includes(true)); assert.match(m.s.message, /ouverte sur pc/);
});

test('demande abandonnée par l’autre machine : oubliée ; demande apprise par la réponse du serveur : servie', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.s.status = 'working';
  m.ctx.onTurn({ uid: m.s.syncId, dev: ME, want: PC }); const now = Date.now; Date.now = () => now() + 60e3;
  try { m.s.status = 'idle'; await m.ctx.turnPass(); await sleep(30); assert.ok(m.s.pty, 'reste ici'); assert.deepEqual(m.deletes(), []); } finally { Date.now = now; }
  m.x.answer = method => (method === 'POST' ? { ok: true, from: '', want: PC } : { ok: true }); m.x.live = false; await m.ctx.turnPass(); await until(() => m.deletes().length, 'servie'); assert.equal(m.deletes()[0].to, PC);
});

test('tour reçu sans demande en cours ici : gardé, et le message qui attend part', async () => {
  const m = machine(); await m.ctx.onSyncLive(); m.s.queue = [{ id: 'q', text: 'en file' }]; m.s.status = 'exited';
  m.ctx.onTurn({ uid: m.s.syncId, dev: ME }); await until(() => m.x.launched === 1, 'lancée'); assert.ok(m.s.pty); assert.equal(m.s.queue.length, 1, 'message toujours là');
});

test('serveur muet pendant que Claude travaille : interrompu avant la fin du délai, « continue » au retour', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.s.status = 'working';
  m.x.live = false; m.x.heard = () => 0; m.x.answer = () => no(undefined); await until(() => m.x.escaped === 1, 'interrompu'); await sleep(250); assert.equal(m.x.escaped, 1, 'une seule fois');
  m.x.answer = () => ({ ok: true, from: '' }); m.x.live = true; m.x.heard = () => Date.now(); await m.ctx.onSyncLive(); await until(() => m.s.queue?.[0]?.text === 'continue', 'reprend seul');
});

test('la connexion revient : rien ne part avant la confirmation du serveur', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.x.heard = () => 0; m.x.answer = () => no(undefined); await sleep(500);
  assert.equal(m.ctx.turnHeld(m.s), true); m.x.heard = () => Date.now(); assert.equal(m.ctx.turnHeld(m.s), true, 'reliée, pas encore confirmée');
  m.x.answer = () => ({ ok: true, from: '' }); await m.ctx.onSyncLive(); await until(() => !m.ctx.turnHeld(m.s), 'confirmée');
});

test('plus de synchro du tout (code refusé, compte en lecture seule) : on travaille ici comme sans synchro', async () => {
  for (const e of [no(401), no(426), no(403, { ended: true })]) { const m = machine(); await m.ctx.onSyncLive(); m.x.answer = () => e; await m.start(); await until(() => m.x.launched === 1, 'lancée malgré ' + e.status); assert.ok(m.s.pty); assert.equal(m.ctx.turnHeld(m.s), false, 'rien n’est retenu'); }
});
