'use strict';
// « Changer de dossier… » : une session ouverte au mauvais endroit part dans le dossier de son projet, avec sa conversation. Claude Code ne
// cherche une conversation que dans le dossier où il est lancé : son fichier (et ce qui l'accompagne) change donc de place aussi.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const STOP_MS = 8000;
const dirOf = cwd => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));

module.exports = function sessionfolder(ctx) {
  const { route, json, readBody, sessions, persist, broadcast, publicView } = ctx;
  const refuse = (code, error) => { throw Object.assign(new Error(error), { code }); };
  function target(raw) {
    const asked = String(raw || '').trim().replace(/^~(?=$|[\\/])/, os.homedir());
    if (!path.isAbsolute(asked)) refuse(400, 'dossier introuvable');
    try { const real = fs.realpathSync.native(asked); if (fs.statSync(real).isDirectory()) return real; } catch { /* absent ou illisible */ }
    return refuse(400, 'dossier introuvable');
  }
  function check(s) {
    if (s.lock) refuse(423, 'session verrouillée : ouvre-la d’abord');
    if (s.worktree) refuse(409, 'cette session travaille dans sa propre copie du projet : elle ne change pas de dossier');
    if (s.onServer || s.awayOn || s.liveOn) refuse(409, 'cette session tourne ailleurs : reprends-la ici d’abord');
    if (s.hookOnly || ctx.collabOf?.(s) || ctx.salonsOf?.(s.id)?.length) refuse(409, 'session partagée avec un contact : arrête le partage d’abord');
    if (s.pty && ['working', 'attention', 'starting'].includes(s.status)) refuse(409, 'elle travaille : attends la fin de sa réponse');
  }
  async function stop(s) {
    if (!s.pty) return;
    ctx.killSession(s);
    for (let i = 0; i < STOP_MS / 100 && s.pty; i++) await new Promise(r => { setTimeout(r, 100); });
    if (s.pty) refuse(409, 'la session ne s’arrête pas : réessaie dans un instant');
  }
  // rangée ailleurs → à sa nouvelle place ; jamais par-dessus une autre
  function moveConversation(id, to) {
    const from = id ? ctx.transcriptPath(id) : '';
    if (!from) return;
    const file = path.join(dirOf(to), `${id}.jsonl`);
    if (path.resolve(from) === path.resolve(file)) return;
    if (fs.existsSync(file)) refuse(409, 'une copie de cette conversation existe déjà dans ce dossier');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const extra = from.slice(0, -'.jsonl'.length), extraTo = file.slice(0, -'.jsonl'.length); // sous-agents, longues sorties
    fs.renameSync(from, file);
    if (fs.existsSync(extra) && !fs.existsSync(extraTo)) try { fs.renameSync(extra, extraTo); } catch (e) { console.error('[Kalyxo] changement de dossier :', e.code || e.message); }
  }
  const moving = new Set();
  route('POST', /^\/api\/sessions\/(\w+)\/folder$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    if (moving.has(s.id)) return json(res, 409, { error: 'changement déjà en cours' });
    moving.add(s.id);
    let live = false;
    try {
      const to = target((await readBody(req))?.cwd);
      check(s);
      if (to === s.cwd) return json(res, 200, publicView(s));
      live = !!s.pty;
      await stop(s);
      moveConversation(s.claudeSessionId, to);
      s.cwd = to; delete s.bringOk; delete s.syncCwd; // recalculé à la prochaine synchro ; les autres machines gardent leur dossier
      persist(); broadcast({ t: 'session', s: publicView(s) });
      return json(res, 200, publicView(s));
    } catch (e) { return json(res, Number.isInteger(e.code) ? e.code : 500, { error: e.message }); } finally {
      moving.delete(s.id);
      if (live && !s.pty && sessions.has(s.id)) ctx.restartSession(s).catch(e => console.error('[Kalyxo] relance après changement de dossier :', e.message));
    }
  });
};
