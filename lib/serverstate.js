'use strict';
// « État du serveur » (Kalyxo hébergé, CSM_SERVER=1 ; haut du tableau des sessions, public/board.js) : version installée, ce qui attend de
// l'être et ce qui le retient (tests de la version officielle, session au travail), place et mémoire. Lecture seule ; l'installation
// elle-même est faite par un programme à part (session-server/enligne.js), qui attend des tests verts et qu'aucune session ne travaille.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GB = 1024 ** 3, LOW_DISK = 5 * GB, BUSY = new Set(['working', 'starting']);

// ce qui retient la mise à jour ; next : lib/topics.js (rien : null), sessions : au travail, moving : envois et retours de session en cours
function holdOf(next, sessions, moving = 0) {
  if (!next) return 'none';
  if (next.state === 'fix') return 'tests-bad';
  if (next.state !== 'approve') return 'tests-run';
  if (sessions.length) return 'busy';
  return moving ? 'moving' : 'soon';
}
const available = () => { try { return Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) * 1024; } catch { return os.freemem(); } };

module.exports = function serverstate(ctx) {
  if (process.env.CSM_SERVER !== '1') return;
  const root = fs.realpathSync(path.resolve(__dirname, '..')), started = Date.now() - process.uptime() * 1000;
  ctx.route('GET', /^\/api\/server\/state$/, async ({ res }) => {
    const repo = (await ctx.topics?.().catch(() => []) || []).find(r => r.here), next = repo?.next || null;
    const working = [...ctx.sessions.values()].filter(s => BUSY.has(s.status)).map(s => String(s.name || '').slice(0, 60));
    const moving = ctx.serverMoving?.() || 0;
    // question ou autorisation qui attend, commande en arrière-plan : perdues par un redémarrage. La mise à jour patiente, six heures au plus
    const waiting = [...ctx.sessions.values()].filter(s => s.pty && (ctx.asking?.(s) || s.bgShells > 0)).length;
    let disk = null; try { const d = fs.statfsSync(ctx.DATA); disk = { free: d.bavail * d.bsize, total: d.blocks * d.bsize }; } catch { /* inconnu */ }
    ctx.json(res, 200, {
      version: ctx.VERSION, commit: require('./topics').installedOf(root), startedAt: Math.round(started), next, hold: holdOf(next, working, moving || waiting), working, moving, waiting, seenAt: repo?.at || 0,
      disk: disk && { ...disk, low: disk.free < LOW_DISK }, memory: { free: available(), total: os.totalmem() },
    });
  });
};
Object.assign(module.exports, { holdOf });
