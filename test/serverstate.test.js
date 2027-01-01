'use strict';
// « État du serveur » (lib/serverstate.js) : ce qui retient la prochaine version ; route réservée au Kalyxo hébergé.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const state = require('../lib/serverstate');

test('ce qui retient la mise à jour, dans l’ordre : tests, puis sessions au travail', () => {
  assert.equal(state.holdOf(null, ['a']), 'none'); assert.equal(state.holdOf({ state: 'fix' }, []), 'tests-bad'); assert.equal(state.holdOf({ state: 'testing' }, []), 'tests-run');
  assert.equal(state.holdOf({ state: 'approve' }, ['a']), 'busy'); assert.equal(state.holdOf({ state: 'approve' }, []), 'soon');
  assert.equal(state.holdOf({ state: 'approve' }, [], 1), 'moving'); assert.equal(state.holdOf({ state: 'approve' }, ['a'], 1), 'busy');
});

test('route : sur le serveur seulement ; GitHub muet n’empêche pas la réponse', async () => {
  const old = process.env.CSM_SERVER, load = async topics => {
    let go = null, out; state({ route: (m, re, f) => { go = f; }, json: (r, c, v) => { out = { c, v }; }, DATA: os.tmpdir(), VERSION: '1.2.3', sessions: new Map([['a', { name: 'travaille', status: 'working' }], ['b', { name: 'repos', status: 'idle' }]]), topics });
    if (go) await go({ res: null });
    return out;
  };
  try {
    delete process.env.CSM_SERVER; assert.equal(await load(async () => []), undefined);
    process.env.CSM_SERVER = '1'; const ok = await load(async () => [{ here: false }, { here: true, at: 5, next: { state: 'approve', reasons: [], list: [] } }]);
    assert.equal(ok.c, 200); assert.deepEqual([ok.v.version, ok.v.hold, ok.v.working, ok.v.seenAt], ['1.2.3', 'busy', ['travaille'], 5]); assert.ok(ok.v.memory.total > 0 && ok.v.startedAt > 0);
    const mute = await load(async () => { throw new Error('GitHub'); }); assert.deepEqual([mute.c, mute.v.hold, mute.v.seenAt], [200, 'none', 0]);
  } finally { if (old === undefined) delete process.env.CSM_SERVER; else process.env.CSM_SERVER = old; }
});
