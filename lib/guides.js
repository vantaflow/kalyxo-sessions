'use strict';
// Bibliothèque de guides (réglage « guides », éteint au départ) : plugin Claude Code « skills-library », 348 guides sur le
// disque et un seul petit skill chargé, qui cherche le bon et le lit. Installé, mis à jour (au lancement puis chaque jour) et
// retiré par « claude plugin », depuis son dépôt public : ses corrections arrivent sans nouvelle version de Kalyxo.
//
// - Retiré seulement si c'est cette case qui l'a installé (guides.json) : celui de l'utilisateur reste.
// - Géré ici, il ne passe plus par le partage des plugins (lib/pluginsync.js) : deux machines dont la case diffère se
//   l'installeraient et se le retireraient sans fin.
const fs = require('node:fs');
const path = require('node:path');
const { claudeDir, runClaude, uidOf } = require('./pluginsync');

const PLUGIN = 'skills-library', MARKET = 'claude-skills-collection', REPO = 'vantaflow/claude-skills-collection';
const KEY = `${PLUGIN}@${MARKET}`, UID = uidOf(PLUGIN, MARKET);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { return {}; } };

module.exports = function guides(ctx, { run = args => runClaude(ctx, args), timers = true } = {}) {
  const STATE = path.join(ctx.DATA, 'guides.json');
  const on = () => ctx.getSettings?.().guides === true;
  const inPlugins = name => readJson(path.join(claudeDir(), 'plugins', name));
  const installed = () => { const all = inPlugins('installed_plugins.json'), e = (all.plugins || all)[KEY]; return Array.isArray(e) ? e[0] : e; };
  const ours = () => readJson(STATE).ours === true;
  let error = '', work = null, again = false;

  async function claude(...args) {
    const r = await run(['plugin', ...args]);
    if (!r.ok) throw new Error(r.out || 'échec de la commande claude');
  }
  async function install() {
    const source = inPlugins('known_marketplaces.json')[MARKET]?.source;
    if (source && source.repo !== REPO) throw new Error(`« ${MARKET} » vient d'un autre dépôt sur cette machine : rien n'est installé`);
    if (installed()) {
      // hors ligne : la version en place continue de servir, nouvel essai demain
      try { await claude('marketplace', 'update', MARKET); await claude('update', KEY); } catch (e) { console.error('[guides] mise à jour :', e.message); }
      return;
    }
    if (!source) await claude('marketplace', 'add', REPO);
    fs.writeFileSync(STATE, JSON.stringify({ ours: true })); // avant : une installation coupée reste retirable
    await claude('install', KEY);
  }
  async function remove() {
    if (!ours()) return;
    if (installed()) await claude('uninstall', KEY);
    fs.rmSync(STATE, { force: true });
  }
  async function settle() {
    do {
      again = false;
      try { await (on() ? install() : remove()); error = ''; } catch (e) { error = e.message; console.error('[guides]', e.message); }
    } while (again);
  }
  // une seule commande à la fois ; case changée entre-temps : un tour de plus avec son dernier état
  ctx.guidesChanged = () => {
    if (work) { again = true; return work; }
    work = settle().finally(() => { work = null; });
    return work;
  };
  ctx.guidesManaged = uid => uid === UID && (on() || ours());
  ctx.guidesView = () => {
    const here = installed();
    let state = 'off';
    if (work) state = 'busy'; else if (error) state = 'error'; else if (here) state = on() ? 'on' : 'kept';
    return { state, version: here?.version || '', error };
  };
  ctx.route('GET', /^\/api\/guides$/, async ({ res }) => ctx.json(res, 200, ctx.guidesView()));

  // tests : aucun téléchargement (CSM_NO_RTK, comme les outils de dev)
  if (!timers || process.env.CSM_NO_RTK) return;
  const check = () => { if (on() || ours()) ctx.guidesChanged(); };
  setTimeout(check, 45e3).unref?.();
  setInterval(check, 24 * 3600e3).unref?.();
};
