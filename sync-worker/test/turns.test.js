// Le tour d'une session (src/turns.js), avec un faux objet d'espace : ce que les essais du Worker entier (worker.test.js) ne montrent pas
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTurns } from '../src/turns.js';

const A = 'aaaaaaaaaaaa', B = 'bbbbbbbbbbbb', UID = 'sess-000001';
function hub(online = []) {
  const kv = new Map(), on = new Set(online), told = [];
  const h = { env: {}, online: () => on, lastSeen: () => new Map(), kvGet: async k => kv.get(k) ?? null, kvPut: async (k, v) => { kv.set(k, v); }, kvDel: async k => { kv.delete(k); }, kvList: async p => [...kv].filter(([k]) => k.startsWith(p)), tellTurn: t => told.push(t) };
  const turns = createTurns(h), post = async (dev, b) => { const r = await turns.route(new Request('https://x/turn', { method: 'POST', body: JSON.stringify({ uid: UID, ...b }) }), dev); return { status: r.status, ...(await r.json()) }; };
  return { kv, on, told, post };
}

test('machine qui n’écoute pas en direct : la demande de main l’attend à sa prochaine confirmation', async () => {
  const x = hub([B]); assert.equal((await x.post(A, { busy: false })).ok, true);
  const no = await x.post(B, { want: true }); assert.equal(no.status, 409); assert.ok(no.retry > 0, 'absente depuis peu, pour ce serveur'); assert.deepEqual(x.told.filter(t => t.want), [], 'personne à prévenir en direct');
  assert.equal((await x.post(A, { busy: false })).want, B, 'apprise à sa demande suivante'); assert.equal((await x.post(B, {})).status, 409);
  const y = hub([A, B]); await y.post(A, {}); await y.post(B, { want: true }); assert.deepEqual(y.told.filter(t => t.want), [{ uid: UID, dev: A, want: B }]); assert.equal((await y.post(A, {})).want, B);
});

test('absence tolérée plus longue que les délais de l’application, signe de vie en retard compris', async () => {
  const src = readFileSync(new URL('../../lib/turn.js', import.meta.url), 'utf8'), ms = n => Function(`return ${new RegExp(`'${n}', ([\\d.e* ]+)\\)`).exec(src)[1]}`)(), LATE = 45e3;
  for (const [busy, app] of [[false, ms('CSM_TURN_LEASE_MS')], [true, ms('CSM_TURN_LEASE_BUSY_MS')]]) {
    const x = hub([B]); await x.post(A, { busy }); const { retry } = await x.post(B, { want: true }); assert.ok(retry > app + LATE + 10e3, `${busy} : ${retry} contre ${app}`);
  }
});
