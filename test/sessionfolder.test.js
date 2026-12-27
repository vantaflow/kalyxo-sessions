'use strict';
// « Changer de dossier… » (lib/sessionfolder.js) : la conversation suit, rien n'est écrasé, refus clairs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

test('changer de dossier : session arrêtée, conversation et annexes déplacées, session relancée ; refus sans rien toucher', async () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-dossier-'))), old = process.env.CLAUDE_CONFIG_DIR, id = '11111111-2222-4333-8444-555555555555';
  process.env.CLAUDE_CONFIG_DIR = path.join(base, 'claude');
  const at = cwd => path.join(base, 'claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), A = path.join(base, 'a'), B = path.join(base, 'b é'), sent = [];
  try {
    for (const d of [A, B, path.join(at(A), id, 'subagents')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(at(A), id + '.jsonl'), 'conversation');
    const s = { id: 's', cwd: A, syncCwd: 'x', claudeSessionId: id, pty: {}, status: 'idle' }, sessions = new Map([['s', s]]); let call, body;
    const find = c => [A, B].map(d => path.join(at(d), c + '.jsonl')).find(f => fs.existsSync(f)) || null;
    require('../lib/sessionfolder')({ sessions, persist() { }, broadcast() { }, publicView: x => ({ cwd: x.cwd }), transcriptPath: find, killSession: x => { sent.push('stop'); setTimeout(() => { x.pty = null; }, 20); }, restartSession: async x => { sent.push('relance ' + path.basename(x.cwd)); x.pty = {}; },
      readBody: async () => body, json: (res, code, b) => { res.code = code; res.body = b; }, route: (m, r, h) => { call = h; } });
    const go = async cwd => { const res = {}; body = { cwd }; await call({ req: {}, res, m: [0, 's'] }); return res; };
    for (const [change, code] of [[{ status: 'working' }, 409], [{ lock: {} }, 423], [{ worktree: {} }, 409], [{ onServer: {} }, 409], [{ hookOnly: true }, 409]]) { const keep = { ...s }; Object.assign(s, change); assert.equal((await go(B)).code, code, JSON.stringify(change)); for (const k of Object.keys(change)) { if (k in keep) s[k] = keep[k]; else delete s[k]; } }
    for (const bad of ['', 'relatif', path.join(base, 'absent'), path.join(at(A), id + '.jsonl')]) assert.equal((await go(bad)).code, 400, bad);
    assert.deepEqual(sent, []); assert.equal(s.cwd, A);
    assert.deepEqual(await go(B), { code: 200, body: { cwd: B } }); assert.deepEqual(sent, ['stop', 'relance b é']); assert.equal(s.syncCwd, undefined);
    assert.equal(fs.readFileSync(path.join(at(B), id + '.jsonl'), 'utf8'), 'conversation'); assert.ok(fs.existsSync(path.join(at(B), id, 'subagents'))); assert.ok(!fs.existsSync(path.join(at(A), id + '.jsonl')));
    // une autre copie déjà là : refusé, rien d'écrasé, session relancée où elle était
    const C = path.join(base, 'c'), f = path.join(at(B), id + '.jsonl'); sent.length = 0;
    for (const d of [C, at(C)]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(at(C), id + '.jsonl'), 'autre');
    assert.equal((await go(C)).code, 409); assert.equal(s.cwd, B); assert.deepEqual(sent, ['stop', 'relance b é']); assert.equal(fs.readFileSync(f, 'utf8'), 'conversation'); assert.equal(fs.readFileSync(path.join(at(C), id + '.jsonl'), 'utf8'), 'autre');
  } finally { if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old; fs.rmSync(base, { recursive: true, force: true }); }
});
