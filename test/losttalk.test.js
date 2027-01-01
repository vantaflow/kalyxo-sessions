'use strict';
// Reprise jamais vide (lib/losttalk.js) : ce qui prouve qu'une conversation a existé, ici ou sur une autre machine, et le choix clair de l'utilisateur.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), losttalk = require('../lib/losttalk');
function make(t, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-introuvable-')), said = [], started = []; t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = id => path.join(dir, `${id}.jsonl`), ctx = { sessions: new Map(), persist() { }, sessionOut: (s, x) => said.push(x), setStatus: (s, st, m) => Object.assign(s, { status: st, message: m }), transcriptPath: id => (fs.existsSync(file(id)) ? file(id) : null), restartSession: async s => { started.push(s.id); }, ...more };
  losttalk(ctx); let n = 0;
  const add = s => { const x = { id: `s${++n}`, claudeSessionId: null, ...s }; ctx.sessions.set(x.id, x); return x; }, write = id => fs.writeFileSync(file(id), '{}\n');
  return { ctx, said, started, add, write, lose: id => fs.rmSync(file(id)) };
}

test('jamais utilisée, ou conversation présente : elle démarre comme toujours', t => {
  const { ctx, said, add, write } = make(t); write('conv-a');
  for (const s of [add({}), add({ claudeSessionId: 'conv-neuve' }), add({ claudeSessionId: 'conv-a' }), add({ claudeSessionId: 'conv-a', farTalk: 'conv-loin' })]) { assert.equal(ctx.talkGone(s, s.claudeSessionId || undefined), false); assert.equal(ctx.talkLost(s), false); }
  assert.equal(ctx.talkGone(add({ claudeSessionId: 'conv-neuve', farTalk: 'conv-loin' }), 'conv-autre'), false, 'copie d’une autre conversation'); assert.equal(said.length, 0);
});
test('née sur une autre machine et pas encore reçue : arrêtée, dite une fois, avec ou sans conversation neuve ici', t => {
  const { ctx, said, add } = make(t);
  for (const s of [add({ farTalk: 'conv-loin' }), add({ farTalk: 'conv-loin', claudeSessionId: 'conv-vide' })]) {
    said.length = 0; for (let i = 0; i < 3; i++) assert.equal(ctx.talkGone(s, s.claudeSessionId || undefined), true);
    assert.deepEqual([s.status, s.message, ctx.talkLost(s), said.length], ['exited', losttalk.GONE, true, 1]);
  }
});
test('a existé ici avant que Kalyxo le note : son nom écrit dedans, ou son envoi, le prouvent', t => {
  const { ctx, add } = make(t, { talkSent: s => s.name === 'envoyée' });
  assert.equal(ctx.talkGone(add({ claudeSessionId: 'conv-b', titleFor: 'conv-b' }), 'conv-b'), true); assert.equal(ctx.talkGone(add({ claudeSessionId: 'conv-b', name: 'envoyée' }), 'conv-b'), true);
  assert.equal(ctx.talkGone(add({ claudeSessionId: 'conv-b', titleFor: 'conv-a' }), 'conv-b'), false, 'nom d’une conversation d’avant');
});
test('« Nouvelle conversation » : ce choix vaut pour cette conversation-là, pas pour une autre qui arriverait ensuite', t => {
  const { ctx, add } = make(t), s = add({ farTalk: 'conv-loin' }); ctx.talkAgain(s); assert.equal(ctx.talkGone(s), true, 'rien n’a été demandé : le choix ne compte pas');
  ctx.talkAgain(s); assert.equal(ctx.talkLost(s), false); s.farTalk = 'conv-loin'; assert.equal(ctx.talkGone(s), false, 'choisie, même redite par la synchro'); assert.equal(ctx.talkGone(s), false, 'second passage du même lancement');
  s.farTalk = 'conv-suivante'; assert.equal(ctx.talkGone(s), true);
});
test('arrivée : repart toute seule si un message attend ou si c’était demandé à l’instant ; sinon elle attend un clic', t => {
  const { ctx, started, add, write } = make(t), asked = add({ farTalk: 'conv-1' }), later = add({ farTalk: 'conv-2', lostTalk: 'conv-2' }), queued = add({ farTalk: 'conv-3', lostTalk: 'conv-3', queue: [{ text: 'x' }] }), never = add({ farTalk: 'conv-4' }), open = add({ farTalk: 'conv-5', lostTalk: 'conv-5', queue: [{ text: 'x' }], pty: {} });
  assert.equal(ctx.talkGone(asked), true); ctx.talkCame(asked); assert.deepEqual(started, [], 'pas encore là');
  for (const s of [asked, later, queued, never, open]) { s.claudeSessionId = s.farTalk; write(s.farTalk); ctx.talkCame(s); assert.deepEqual([ctx.talkLost(s), s.farTalk, s.lostTalk], [false, undefined, undefined]); }
  assert.deepEqual(started, [asked.id, queued.id]);
});
