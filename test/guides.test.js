'use strict';
// Bibliothèque de guides (lib/guides.js) : case cochée, décochée, panne, plugin déjà là, et synchro des plugins (lib/pluginsync.js).
// Faux « claude plugin » : il écrit les mêmes fichiers que Claude Code dans un dossier de configuration temporaire.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pluginsync = require('../lib/pluginsync');
const guides = require('../lib/guides');

const KEY = 'skills-library@claude-skills-collection', REPO = 'vantaflow/claude-skills-collection', UID = 'csmplug-skills-library--claude-skills-collection';

function env(fn) {
  return async () => {
    const conf = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-guides-conf-')), DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-guides-data-'));
    const before = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = conf;
    fs.mkdirSync(path.join(conf, 'plugins'));
    const file = n => path.join(conf, 'plugins', n), read = n => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch { return {}; } };
    const h = { on: false, calls: [], fail: null, latest: '1.3.0', wait: null, conf,
      plugins: () => read('installed_plugins.json').plugins || {},
      put: version => { const p = h.plugins(); p[KEY] = [{ scope: 'user', version }]; fs.writeFileSync(file('installed_plugins.json'), JSON.stringify({ version: 2, plugins: p })); },
      market: repo => fs.writeFileSync(file('known_marketplaces.json'), JSON.stringify({ 'claude-skills-collection': { source: { source: 'github', repo } } })) };
    const run = async args => {
      const cmd = args.slice(1).join(' '); h.calls.push(cmd);
      if (h.wait) await h.wait;
      if (h.fail?.test(cmd)) return { ok: false, out: 'pas de réseau' };
      if (cmd === `marketplace add ${REPO}`) h.market(REPO);
      if (cmd === `install ${KEY}` || cmd === `update ${KEY}`) h.put(h.latest);
      if (cmd === `uninstall ${KEY}`) { const p = h.plugins(); delete p[KEY]; fs.writeFileSync(file('installed_plugins.json'), JSON.stringify({ version: 2, plugins: p })); }
      return { ok: true, out: '' };
    };
    const routes = [];
    h.start = () => { const ctx = { DATA, getSettings: () => ({ guides: h.on }), route: (...r) => routes.push(r), json: () => { } }; guides(ctx, { run, timers: false }); return ctx; };
    h.ctx = h.start();
    try { await fn(h); } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
      for (const d of [conf, DATA]) fs.rmSync(d, { recursive: true, force: true });
    }
  };
}

test('éteinte au départ : aucune commande lancée', env(async h => {
  assert.equal(require('../lib/settings').DEFAULTS?.guides ?? false, false);
  await h.ctx.guidesChanged();
  assert.deepEqual(h.calls, []);
  assert.equal(h.ctx.guidesView().state, 'off');
}));

test('cochée : installée ; décochée : retirée', env(async h => {
  h.on = true; await h.ctx.guidesChanged();
  assert.deepEqual(h.calls, [`marketplace add ${REPO}`, `install ${KEY}`]);
  assert.deepEqual({ ...h.ctx.guidesView() }, { state: 'on', version: '1.3.0', error: '' });
  h.on = false; await h.ctx.guidesChanged();
  assert.equal(h.calls.at(-1), `uninstall ${KEY}`);
  assert.equal(h.plugins()[KEY], undefined);
}));

test('mise à jour, et toujours retirable après un redémarrage de Kalyxo', env(async h => {
  h.on = true; await h.ctx.guidesChanged();
  h.latest = '1.4.0'; const again = h.start(); await again.guidesChanged();
  assert.equal(again.guidesView().version, '1.4.0');
  h.on = false; await again.guidesChanged();
  assert.equal(h.plugins()[KEY], undefined);
}));

test('installée par l’utilisateur avant : jamais retirée', env(async h => {
  h.market(REPO); h.put('1.2.0');
  h.on = true; await h.ctx.guidesChanged();
  h.on = false; await h.ctx.guidesChanged();
  assert.ok(h.plugins()[KEY]);
  assert.ok(!h.calls.some(c => c.startsWith('uninstall')));
  assert.equal(h.ctx.guidesView().state, 'kept');
}));

test('panne : l’erreur est dite, et le prochain essai réussit', env(async h => {
  h.on = true; h.fail = /^install/; await h.ctx.guidesChanged();
  assert.equal(h.ctx.guidesView().state, 'error'); assert.match(h.ctx.guidesView().error, /pas de réseau/);
  h.fail = null; await h.ctx.guidesChanged();
  assert.equal(h.ctx.guidesView().state, 'on');
}));

test('mise à jour ratée : la version en place continue de servir', env(async h => {
  h.on = true; await h.ctx.guidesChanged();
  h.fail = /update/; await h.ctx.guidesChanged();
  assert.equal(h.ctx.guidesView().state, 'on'); assert.equal(h.ctx.guidesView().version, '1.3.0');
}));

test('autre dépôt sous le même nom : refusé', env(async h => {
  h.market('quelquun/autre'); h.on = true; await h.ctx.guidesChanged();
  assert.equal(h.ctx.guidesView().state, 'error');
  assert.deepEqual(h.calls, []);
}));

test('décochée pendant l’installation : retirée à la fin', env(async h => {
  let go; h.wait = new Promise(r => { go = r; });
  h.on = true; const first = h.ctx.guidesChanged();
  h.on = false; const second = h.ctx.guidesChanged();
  go(); await Promise.all([first, second]);
  assert.equal(h.plugins()[KEY], undefined);
}));

test('synchro des plugins : ni publiée, ni retirée par une autre machine quand la case la gère', env(async h => {
  const state = { known: { [UID]: 1 } }, sync = pluginsync({ ctx: h.ctx, settings: () => ({ claudeSyncReview: false }), getState: () => state, saveState() { }, broadcastStatus() { } });
  h.market(REPO); h.put('1.3.0');
  assert.ok(sync.docs(new Set()).has(UID), 'installée à la main : partagée comme avant');
  h.ctx.guidesChanged(); h.on = true; await h.ctx.guidesChanged();
  const keep = new Set();
  assert.ok(!sync.docs(keep).has(UID)); assert.ok(keep.has(UID), 'jamais effacée chez les autres');
  await sync.receive(UID, null, 'autre'); await sync.receive(UID, { plugin: 'skills-library', marketplace: 'claude-skills-collection', repo: REPO }, 'autre');
  assert.ok(h.plugins()[KEY]); assert.deepEqual(state.plugins.pending, {});
}));
