'use strict';
// « Autorisations… » (lib/settings.js) : mode d'une session changé en cours de route ; « tout faire sans demander » jamais par surprise.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const settings = require('../lib/settings'), { modeOf, withMode } = settings;
const split = s => { const out = []; for (const m of s.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]); return out; };

test('arguments : l’ancien mode est remplacé sous toutes ses formes, le reste est gardé', () => {
  assert.equal(withMode('--model opus --permission-mode plan --add-dir "/a b"', 'auto', split), '--model opus --add-dir "/a b" --permission-mode auto');
  assert.equal(withMode('--dangerously-skip-permissions --permission-mode=acceptEdits --effort high', '', split), '--effort high');
  assert.deepEqual(['', '--permission-mode plan', '--permission-mode=auto', '--model x --dangerously-skip-permissions'].map(a => modeOf(a, split)), ['', 'plan', 'auto', 'bypassPermissions']);
});

test('route : relance demandée une fois ; bypass confirmé et sur place seulement ; verrouillée ou partagée : refus', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-mode-'));
  try {
    const s = { id: 's', args: '--model opus' }, routes = [], relances = [];
    const base = { DATA, sessions: new Map([['s', s]]), route: (m, r, h) => routes.push([m, r, h]), readBody: async q => q.body, json: (r, code, b) => { r.code = code; r.body = b; }, persist() { }, broadcast() { }, publicView: x => x, splitArgs: split, relaunchForArgs: x => { relances.push(x.args); x.argsChanged = x.status === 'working' || undefined; }, collabOf: x => x.contact, on() { }, emit() { } };
    settings(new Proxy(base, { get: (o, k) => (k in o ? o[k] : undefined) }));
    const [, , h] = routes.find(([m, r]) => m === 'POST' && r.test('/api/sessions/s/mode')), go = async (body, headers = {}) => { const res = {}; await h({ req: { body, headers }, res, m: [0, 's'] }); return res; };
    assert.equal((await go({ mode: 'nimporte' })).code, 400); assert.equal((await go({ mode: 'bypassPermissions' })).code, 400, 'sans confirmation'); assert.equal((await go({ mode: 'bypassPermissions', confirm: true }, { 'x-csm-remote': '1' })).code, 403);
    for (const k of ['lock', 'contact', 'hookOnly']) { s[k] = true; assert.ok((await go({ mode: 'plan' })).code >= 409, k); delete s[k]; }
    assert.deepEqual(relances, []); assert.equal(s.args, '--model opus');
    assert.deepEqual((await go({ mode: 'bypassPermissions', confirm: true })).body, { mode: 'bypassPermissions', later: false }); assert.equal(s.args, '--model opus --permission-mode bypassPermissions');
    assert.equal((await go({ mode: 'bypassPermissions', confirm: true })).code, 200); assert.equal(relances.length, 1, 'déjà ce mode : pas de relance');
    // changé au clavier (Maj+Tab) : choisir le mode du lancement le remet vraiment
    s.pty = {}; s.live = { mode: 'default' }; relances.length = 0; assert.equal((await go({ mode: 'bypassPermissions', confirm: true })).code, 200); assert.equal(relances.length, 1); s.live.mode = 'bypassPermissions'; await go({ mode: 'bypassPermissions', confirm: true }); assert.equal(relances.length, 1);
    s.status = 'working'; assert.deepEqual((await go({ mode: '' })).body, { mode: '', later: true }); assert.equal(s.args, '--model opus');
  } finally { fs.rmSync(DATA, { recursive: true, force: true }); }
});
