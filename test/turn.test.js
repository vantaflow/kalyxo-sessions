'use strict';
// Le tour d'une session, côté application (lib/turn.js), avec un faux serveur : refus, conversation pas partie ou pas arrivée, tour perdu
// pendant une coupure, réveil, session partagée. De bout en bout avec le vrai serveur : test/turn-live.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, { CSM_TURN_HOLD_MS: '400', CSM_TURN_CALM_MS: '0', CSM_TURN_PASS_MS: '3600000', CSM_TURN_BUSY_MS: '1', CSM_TURN_IDLE_MS: '1', CSM_TURN_BACK_MS: '1', CSM_TURN_LEASE_MS: '600', CSM_TURN_LEASE_BUSY_MS: '600', CSM_TURN_DRAFT_MS: '20' });
const turn = require('../lib/turn');
const sleep = ms => new Promise(r => setTimeout(r, ms)), ME = 'aaaaaaaaaaaa', PC = 'bbbbbbbbbbbb';
async function until(fn, what) { for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(10); } throw new Error('délai dépassé : ' + what); }

function machine(more = {}) {
  const x = { calls: [], answer: () => ({ ok: true, from: '' }), launched: 0, sent: true, ready: true, live: true, heard: () => Date.now(), killed: 0, on: {}, typed: [] };
  const s = { id: 's1', syncId: 'sess-000001', name: 'essai', status: 'idle', pty: null, ...more };
  const ctx = {
    sessions: new Map([[s.id, s]]), broadcast() { }, persist() { }, publicView: v => v, on: (e, f) => { (x.on[e] ||= []).push(f); }, asking: () => false, appendNote() { },
    setStatus: (v, status, message) => { v.status = status; v.message = message || ''; ctx.turnStatus?.(v); },
    getSettings: () => ({}), syncEnabled: () => true, syncLive: () => x.live, syncHeard: () => x.heard(), syncInfo: () => ({ dev: ME }), syncNow: async () => { },
    syncMachines: () => ({ a: { name: 'pc', dev: PC, seen: Date.now(), turns: x.turns !== false } }), pressEscape: v => { x.escaped = (x.escaped || 0) + 1; v.status = 'idle'; },
    syncApi: async (method, p, body) => { x.calls.push([method, body]); const r = x.answer(method, body); if (r instanceof Error) throw r; return r; },
    turnSent: () => x.sent, turnReady: async () => x.ready, collabOf: v => !!v.collab, isTyping: () => false,
    killSession: v => { v.pty = null; x.killed++; }, pauseAndSave: async v => { v.pty = null; v.paused = true; x.killed++; },
    enqueue: (v, text) => { v.queue = [...(v.queue || []), { id: text, text }]; }, resumeQueue() { x.resumed = (x.resumed || 0) + 1; }, ptyInput: (v, d) => { const k = ctx.turnKeys(v, d); if (k) x.typed.push(k); },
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

test('réveil : l’autre machine a travaillé puis rendu le tour ; rien ne part dans l’ancien Claude, la suite est reçue d’abord', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); let behind = true, asked = 0; m.ctx.turnBehind = async () => { asked++; if (behind === 'muet') throw new Error('réseau'); return behind; };
  m.x.heard = () => 0; m.x.answer = () => no(undefined); await sleep(700); m.ctx.enqueue(m.s, 'au réveil'); m.x.heard = () => Date.now(); m.x.answer = () => ({ ok: true, from: '' }); behind = 'muet'; await m.ctx.turnPass(); assert.equal(m.ctx.turnHeld(m.s), true, 'liste pas encore lue : retenu'); assert.equal(m.x.resumed, undefined); assert.equal(await m.ctx.turnElsewhere(m.s), true, 'rien n’est envoyé par-dessus'); assert.equal(m.x.killed, 0);
  behind = true; m.x.ready = false; await m.ctx.turnPass(); await until(() => /récupération/.test(m.s.message), 'suite demandée'); assert.equal(m.x.killed, 1); assert.equal(m.x.launched, 1, 'pas relancée sur la vieille copie'); assert.equal(m.s.yielded, true); assert.equal(m.s.queue.length, 1);
  await m.start(); assert.equal(m.x.launched, 1, 'un second clic non plus'); m.x.ready = true; await m.ctx.turnPass(); await until(() => m.x.launched === 2, 'repart sur la suite'); assert.equal(m.ctx.turnHeld(m.s), false);
  // rien de plus récent : elle continue sans être arrêtée
  const n = machine(); await n.ctx.onSyncLive(); await n.start(); await until(() => n.s.pty, 'lancée'); n.ctx.turnBehind = async () => false; n.x.heard = () => 0; n.x.answer = () => no(undefined); await sleep(700); n.ctx.enqueue(n.s, 'x'); n.x.heard = () => Date.now(); n.x.answer = () => ({ ok: true, from: '' }); await n.ctx.turnPass(); assert.equal(n.x.killed, 0); assert.equal(n.ctx.turnHeld(n.s), false); assert.ok(n.x.resumed);
});
test('réveil, puis arrêt avant la comparaison : le tour n’est pas retenu, la suite de l’autre passe devant', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.ctx.turnBehind = async () => { throw new Error('réseau'); };
  m.x.heard = () => 0; m.x.answer = () => no(undefined); await sleep(700); m.x.heard = () => Date.now(); m.x.answer = () => ({ ok: true, from: '' }); await m.ctx.turnPass(); assert.equal(await m.ctx.turnElsewhere(m.s), true, 'pas encore comparée');
  m.ctx.killSession(m.s); for (const f of m.x.on.exit) f(m.s); assert.equal(await m.ctx.turnElsewhere(m.s), false, 'sa conversation peut partir'); assert.equal(m.s.yielded, true);
  m.x.ready = false; await m.start(); await until(() => /récupération/.test(m.s.message), 'suite demandée'); assert.equal(m.x.launched, 1, 'reprise aussitôt : pas sur la vieille copie'); m.x.ready = true; await m.ctx.turnPass(); await until(() => m.x.launched === 2, 'repart'); assert.equal(m.ctx.turnHeld(m.s), false);
  delete m.s.yielded; m.x.heard = () => 0; m.x.answer = () => no(undefined); await sleep(700); m.x.heard = () => Date.now(); m.x.answer = () => ({ ok: true, from: '' }); await m.ctx.turnPass(); m.s.pty = null; await m.ctx.turnPass(); assert.equal(m.s.yielded, true, 'arrêt sans signal'); assert.equal(await m.ctx.turnElsewhere(m.s), false);
});
test('demandée par deux machines à la fois : la première garde sa place tant qu’elle la redemande', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.s.status = 'working'; const C = 'c'.repeat(PC.length);
  m.ctx.onTurn({ uid: m.s.syncId, dev: ME, want: PC }); m.ctx.onTurn({ uid: m.s.syncId, dev: ME, want: C }); await sleep(20); m.s.status = 'idle'; await m.ctx.turnPass(); await until(() => m.deletes().length, 'passée'); assert.equal(m.deletes()[0].to, PC);
});
test('Kalyxo relancé pendant la demande de main : elle est refaite, le message part', async () => {
  const m = machine(); m.s.askedHand = true; m.s.wantRun = false; m.s.queue = [{ id: 'q', text: 'avant l’arrêt' }]; await m.ctx.onSyncLive(); await until(() => m.x.launched === 1, 'redemandée'); assert.equal(m.s.askedHand, undefined);
  const n = machine(); n.s.askedHand = true; n.s.paused = true; await n.ctx.onSyncLive(); await sleep(50); assert.equal(n.x.launched, 0, 'en pause : non'); assert.equal(n.s.askedHand, undefined);
});
test('version illisible sur le serveur : reprise avec la copie d’ici après trois essais, pas une attente sans fin', async () => {
  const m = machine(); await m.ctx.onSyncLive(); m.x.ready = 'illisible'; await m.start(); await sleep(30); assert.equal(m.x.launched, 0); await m.ctx.turnPass(); assert.equal(m.x.launched, 0); await m.ctx.turnPass(); assert.equal(m.x.launched, 1);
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
  { const b = machine(); await b.ctx.onSyncLive(); b.x.answer = () => no(403, { blocked: true }); await b.start(); await until(() => b.x.launched === 1, 'machine ou espace bloqué : ne dépend plus du serveur'); }
  for (const e of [no(401), no(426), no(403, { ended: true })]) { const m = machine(); await m.ctx.onSyncLive(); m.x.answer = () => e; await m.start(); await until(() => m.x.launched === 1, 'lancée malgré ' + e.status); assert.ok(m.s.pty); assert.equal(m.ctx.turnHeld(m.s), false, 'rien n’est retenu'); }
});

test('« Reprendre » une session en pause : le tour obtenu, elle est lancée ; remise en pause pendant l’attente, non', async () => {
  const m = machine({ paused: true }); await m.ctx.onSyncLive(); await m.start(); await until(() => m.x.launched === 1, 'lancée'); assert.equal(m.s.paused, undefined);
  const n = machine({ paused: true }); await n.ctx.onSyncLive(); n.x.answer = () => no(500); await n.start(); await sleep(20); n.s.paused = true; n.x.answer = () => ({ ok: true, from: '' }); await n.ctx.turnPass(); await sleep(20); assert.equal(n.x.launched, 0);
  // tenue par une autre machine : demandée, puis lancée quand elle passe la main
  const p = machine({ paused: true, liveOn: 'pc' }); await p.ctx.onSyncLive(); p.x.answer = () => no(409, { dev: PC }); assert.equal(p.ctx.turnTake(p.s), true); await p.start(); await sleep(20); assert.match(p.s.message, /prend la main/); p.x.answer = () => ({ ok: true, from: '' }); p.ctx.onTurn({ uid: p.s.syncId, dev: ME }); await until(() => p.x.launched === 1, 'main passée');
});

test('Entrée retenue, connexion revenue mais confirmation refusée : rien ne tourne en rond ; elle part à la confirmation', { timeout: 20000 }, async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.x.heard = () => 0; m.x.answer = () => no(undefined); await sleep(450);
  m.s.draftLen = 4; assert.equal(m.ctx.turnKeys(m.s, '\r'), ''); m.x.heard = () => Date.now(); m.x.answer = (method, b) => (method === 'POST' && b ? no(500) : { ok: true });
  for (let i = 0; i < 3; i++) await m.ctx.turnPass(); assert.deepEqual(m.x.typed, []); assert.equal(m.ctx.turnHeld(m.s), true);
  m.x.answer = () => ({ ok: true, from: '' }); await m.ctx.turnPass(); await m.ctx.turnPass(); assert.deepEqual(m.x.typed, ['\r'], 'une seule fois');
});

test('main demandée et redite pendant un envoi plus long que l’écart entre deux demandes : elle passe quand même', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.ctx.syncNow = () => sleep(80);
  const ask = setInterval(() => m.ctx.onTurn({ uid: m.s.syncId, dev: ME, want: PC }), 15); try { await until(() => m.deletes().length, 'passée'); } finally { clearInterval(ask); } await sleep(30); assert.deepEqual(m.deletes()[0], { uids: [m.s.syncId], to: PC }); assert.equal(m.x.killed, 1);
});

test('serveur muet : chaque outil redit « au travail » sans raccourcir le délai ; jamais dit au serveur, le délai court compte', async () => {
  process.env.CSM_TURN_LEASE_BUSY_MS = '60000';
  try {
    const run = async known => {
      const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); if (!known) m.x.answer = () => no(undefined);
      m.ctx.setStatus(m.s, 'working', 'Bash'); await sleep(40); m.x.heard = () => 0; m.x.answer = () => no(undefined); for (let i = 0; i < 12; i++) { m.ctx.setStatus(m.s, 'working', 'outil ' + i); await sleep(70); } return m.x.escaped || 0;
    };
    assert.deepEqual(await Promise.all([run(true), run(false)]), [0, 1]);
  } finally { process.env.CSM_TURN_LEASE_BUSY_MS = '600'; }
});

test('texte commencé avant de passer la main : rendu à l’invite une fois le message en attente parti, jamais collé devant', async () => {
  const m = machine({ keptDraft: 'un début', queue: [{ id: 'q', text: 'le message' }] }); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); for (const f of m.x.on.start) f(m.s);
  await sleep(120); assert.deepEqual(m.x.typed, []); m.s.queue = []; m.s.promptAt = Date.now(); m.ctx.setStatus(m.s, 'working'); await sleep(80); assert.deepEqual(m.x.typed, []); m.ctx.setStatus(m.s, 'idle'); await until(() => m.x.typed.length, 'rendu'); assert.deepEqual(m.x.typed, ['\x1b[200~un début\x1b[201~']); assert.equal(m.s.keptDraft, undefined);
  // tour perdu pendant une coupure, texte sans Entrée : gardé aussi
  const n = machine(); await n.ctx.onSyncLive(); await n.start(); await until(() => n.s.pty, 'lancée'); Object.assign(n.s, { draftLen: 5, draft: { text: 'pas fini' } }); n.x.answer = () => no(409, { dev: PC }); n.ctx.onTurn({ uid: n.s.syncId, dev: PC }); await until(() => !n.s.pty, 'arrêtée'); assert.equal(n.s.keptDraft, 'pas fini');
});

test('le serveur vient de dire que le tour est ailleurs : rien ne part dans le Claude d’ici avant son arrêt', async () => {
  const m = machine(); await m.ctx.onSyncLive(); await m.start(); await until(() => m.s.pty, 'lancée'); m.x.heard = () => 0; m.x.answer = () => no(undefined); await sleep(560); m.x.heard = () => Date.now(); m.x.answer = () => no(409, { dev: PC });
  assert.equal(await m.ctx.turnElsewhere(m.s), true); assert.ok(m.s.pty); assert.equal(m.ctx.turnHeld(m.s), true); await until(() => !m.s.pty, 'arrêtée sans attendre le passage suivant');
});
