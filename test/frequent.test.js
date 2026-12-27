'use strict';
// « À rouvrir » (lib/frequent.js) : demandes tapées seulement, régularité et date récente d'abord, lecture de la suite seule, rien de privé gardé.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { typedAt, score, dayOf } = require('../lib/frequent');

const DAY = 86400e3, line = (text, ago = 0, more = {}) => JSON.stringify({ type: 'user', timestamp: new Date(Date.now() - ago * DAY).toISOString(), message: { role: 'user', content: text }, ...more }) + '\n';

test('demandes tapées : ni outils, ni rappels, ni messages d’une autre session ou de Kalyxo', () => {
  assert.ok(typedAt(line('corrige le menu'))); assert.ok(typedAt(line([{ type: 'text', text: 'avec une image' }])));
  for (const x of ['<task-notification>', '<cross-session-message from="x">', 'Message de Kalyxo : ta session', 'Message de la session « B »', '[Request interrupted by user]', 'This session is being continued from', '  ']) assert.equal(typedAt(line(x)), 0, x);
  for (const more of [{ isMeta: true }, { isSidechain: true }, { isCompactSummary: true }, { toolUseResult: {} }]) assert.equal(typedAt(line('x', 0, more)), 0);
  assert.equal(typedAt(line([{ type: 'tool_result', content: 'x' }])), 0); assert.equal(typedAt('{"type":"user" abîmée'), 0);
});

test('classement : plusieurs jours devant une grosse journée ancienne ; au-delà de 14 jours, oublié', () => {
  const now = Date.now(), d = n => dayOf(now) - n;
  assert.ok(score({ [d(0)]: 4, [d(1)]: 4, [d(2)]: 4 }, now).points > score({ [d(10)]: 60 }, now).points);
  assert.deepEqual(score({ [d(20)]: 50 }, now), { n: 0, days: 0, points: 0 });
});

test('route : sessions verrouillées absentes, seule la suite est relue, conversation réécrite recomptée, aucun texte gardé', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-frequent-')), f = id => path.join(DATA, id + '.jsonl');
  try {
    const sessions = new Map([['a', { id: 'a', claudeSessionId: 'ca' }], ['b', { id: 'b', claudeSessionId: 'cb' }], ['v', { id: 'v', claudeSessionId: 'cv', lock: {} }], ['vide', { id: 'vide' }]]);
    fs.writeFileSync(f('ca'), line('un-secret é', 1) + line('deux')); fs.writeFileSync(f('cb'), line('seule')); fs.writeFileSync(f('cv'), line('cachée'));
    const boot = () => { let get; require('../lib/frequent')({ DATA, sessions, transcriptPath: id => (fs.existsSync(f(id)) ? f(id) : null), route: (m, r, h) => { get = h; }, json: (res, code, body) => { res.body = body; } }); return async () => { const res = {}; await get({ res }); return res.body; }; };
    const get = boot();
    assert.deepEqual(await get(), [{ id: 'a', n: 2, days: 2 }, { id: 'b', n: 1, days: 1 }]);
    const kept = fs.readFileSync(path.join(DATA, 'frequent.json'), 'utf8'); assert.ok(!kept.includes('secret') && !kept.includes('cv":{"texte'));
    // une ligne pas encore finie attend sa fin
    const l = line('trois'); fs.appendFileSync(f('ca'), l.slice(0, 20)); assert.equal((await boot()())[0].n, 2); fs.appendFileSync(f('ca'), l.slice(20)); assert.equal((await boot()())[0].n, 3);
    fs.writeFileSync(f('ca'), line('réécrite')); assert.equal((await boot()()).find(x => x.id === 'a').n, 1);
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});
