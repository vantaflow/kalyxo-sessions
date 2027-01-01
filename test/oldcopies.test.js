'use strict';
// Anciennes copies de conversations (lib/oldcopies.js) : seulement les nôtres, après 30 jours, et jamais la dernière trace.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { sweep } = require('../lib/oldcopies');
test('effacées après 30 jours ; gardées : récentes, sans leur conversation, autres fichiers, liens', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-anciens-')), dir = path.join(root, '-projet'), now = Date.now(), at = d => now - d * 86400e3, put = (n, v = 'x') => fs.writeFileSync(path.join(dir, n), v); fs.mkdirSync(dir); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  put('aa-1.jsonl'); put('vide.jsonl', ''); const gone = `aa-1.jsonl.${at(31)}.ancien`, kept = [`aa-1.jsonl.${at(29)}.ancien`, `seule.jsonl.${at(90)}.ancien`, `vide.jsonl.${at(90)}.ancien`, 'aa-1.jsonl.ancien', `notes.${at(90)}.ancien`, `aa-1.jsonl.${at(90)}.ancien.txt`]; for (const n of [gone, ...kept]) put(n);
  const link = `aa-1.jsonl.${at(95)}.ancien`; let linked = true; try { fs.symlinkSync(path.join(dir, 'aa-1.jsonl'), path.join(dir, link)); } catch { linked = false; } // Windows : liens souvent refusés
  assert.equal(sweep(root, now), 1); assert.deepEqual(fs.readdirSync(dir).sort(), ['aa-1.jsonl', 'vide.jsonl', ...kept, ...(linked ? [link] : [])].sort()); assert.equal(sweep(root, now), 0); assert.equal(sweep(path.join(root, 'absent')), 0);
});
