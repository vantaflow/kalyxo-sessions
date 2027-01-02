'use strict';
// Mode chat : la conversation d'une session, lue dans son transcript Claude Code (le même que le terminal), en messages faciles à lire.
// Lue par la fin et par morceaux : un transcript dépasse parfois 300 Mo. Rien n'est gardé ici. Une session verrouillée est refusée avant
// (server.js, routes /api/sessions/<id>/…). L'envoi passe par le terminal de la session, comme au clavier.
const fs = require('node:fs');
const { maskAll } = require('./hub/mask');
const path = require('node:path');
const { emptyDraft } = require('./draft');
const { TEXT_MAX, TOO_LONG } = require('./queue');
const { stripAnsi } = require('./ansi');

const BLOCK = 1024 * 1024, READ_MAX = 24 * BLOCK, LINE_MAX = 40 * BLOCK, WANT = 60;
const TEXT = 60000, RESULT = 6000, ARG = 300;
const clip = (v, n) => { const t = String(v ?? ''); return t.length > n ? t.slice(0, n) + '…' : t; };
// ajoutés par Claude Code ou par Kalyxo dans un message : jamais écrits par l'utilisateur
const HIDDEN = ['<system-reminder', '<local-command', '<task-notification', '<agent-message', '<bash-', '<user-prompt-submit-hook', '[SYSTEM NOTIFICATION', 'Caveat: '];

function textOf(c) {
  if (typeof c === 'string') return c.trim();
  return Array.isArray(c) ? c.filter(x => x?.type === 'text').map(x => x.text).join('\n').trim() : '';
}
function between(t, tag) {
  const a = t.indexOf(`<${tag}>`), b = t.indexOf(`</${tag}>`);
  return a >= 0 && b > a ? t.slice(a + tag.length + 2, b).trim() : '';
}
// demande telle que l'utilisateur l'a tapée ; '' : rien à montrer
function asked(raw) {
  if (raw.startsWith('<command-')) return [between(raw, 'command-name'), between(raw, 'command-args')].filter(Boolean).join(' ');
  if (HIDDEN.some(h => raw.startsWith(h))) return '';
  return raw.split('\n').filter(l => !/^<\/?pasted_content\b[^>]*>$/.test(l.trim())).join('\n').trim();
}
function argOf(i = {}) {
  const v = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.uri ?? i.query ?? i.q ?? i.description ?? i.prompt ?? i.skill ?? '';
  return clip(typeof v === 'string' ? v.trim() : JSON.stringify(v), ARG);
}
// réglages d'un outil de connecteur, secrets masqués avant la coupe ; l'outil du Coffre reçoit la valeur d'un secret : seulement son nom et sa variable
const VAULT = /^mcp__.+__coffre$/;
function mcpArg(name, i = {}) {
  if (VAULT.test(name)) return clip(['nom', 'variable'].filter(k => typeof i[k] === 'string').map(k => `${k} : ${i[k]}`).join(', '), ARG);
  const plain = argOf(i);
  return clip(maskAll(plain || (Object.keys(i).length ? JSON.stringify(i) : '')), ARG);
}
// appel d'une autre machine, session ou personne par les outils de Kalyxo : qui est appelé, pour le téléphone du chat
const CALL = /^mcp__.*(?:kalyxo-mem|csm-memoire)__(?:reveiller|ouvrir_session|ramener_session|ami)$/;
function callOf(name, i = {}) {
  // messagerie intégrée de Claude Code : une autre session, par son nom ; « main » et les assistants qu'il a lancés (identifiant) ne sont pas des appels
  if (name === 'SendMessage') return typeof i.to === 'string' && i.message && !/^(?:main|a[\w-]{6,}|\*)$/.test(i.to) ? { call: { to: clip(i.to.replace(/ \[[\da-f]+\]$/, '').replace(/^(?:bridge:)?session_\w+$/, 'une autre session').replace(/[\p{C}\s]+/gu, ' ').trim(), 60), who: '' } } : {};
  if (!CALL.test(name)) return {};
  const say = v => (typeof v === 'string' ? clip(v.replace(/[\p{C}\s]+/gu, ' ').trim(), 60) : ''), who = say(i.session) || say(i.nom), to = say(i.machine) || say(i.personne);
  if (to) return { call: { to, who } };
  return who && !name.endsWith('ouvrir_session') ? { call: { to: who, who: '' } } : {}; // ouverte ici même : personne n'est appelé
}
// ce que l'action écrit ou lance, pour le petit terminal du chat : lignes « + », « - » ou commande ; lignes communes du début et de la fin retirées
const SHOWN = 160, WIDE = 400;
const rows = v => String(v ?? '').slice(0, 60000).replace(/\n$/, '').split('\n').map(l => clip(l, WIDE));
function changed(before, after) {
  const a = before ? rows(before) : [], b = after ? rows(after) : [];
  while (a.length && b.length && a[0] === b[0]) { a.shift(); b.shift(); }
  while (a.length && b.length && a.at(-1) === b.at(-1)) { a.pop(); b.pop(); }
  return [...a.map(l => '-' + l), ...b.map(l => '+' + l)];
}
function linesFor(name, i = {}) {
  let out = [];
  if (name === 'Edit') out = changed(i.old_string, i.new_string);
  else if (name === 'MultiEdit') out = (Array.isArray(i.edits) ? i.edits : []).slice(0, 40).flatMap(e => changed(e?.old_string, e?.new_string));
  else if (name === 'Write') out = changed('', i.content);
  else if (name === 'NotebookEdit') out = changed('', i.new_source);
  else if (name === 'Bash' || name === 'PowerShell') out = rows(i.command).map((l, n) => (n ? ' ' : '$') + l);
  return out.length > SHOWN ? { lines: out.slice(0, SHOWN), more: out.length - SHOWN } : { lines: out, more: 0 };
}
// message d'une autre session, ou de Kalyxo : qui l'envoie et ce qu'il dit, sans l'enveloppe de Claude Code ni les consignes ajoutées pour Claude
const NOTICE = '<artifact-content-authored-by-others/>', PEER = /<cross-session-message\b([^>]*)>\n?/;
const SENT = [/^Message de la session « (.{1,80}?) »(?: de la machine (.{1,60}?) \([^\n]*\))? \(via Kalyxo\) :\n/, /^Message de la session « (.{1,80}?) » de ton serveur, gardé par Kalyxo[^\n]*\n\n/, /^Message de (Kalyxo) : /];
function letterText(body) {
  const cut = body.indexOf(NOTICE), lines = (cut < 0 ? body : body.slice(0, cut)).split('\n'), shifted = lines.every(l => !l.trim() || l.startsWith('  '));
  return (shifted ? lines.map(l => l.slice(2)) : lines).join('\n').trim();
}
// par Claude Code : le texte est dans origin.body, sinon (version plus ancienne) entre les balises
function fromPeer(origin, raw) {
  if (origin.senderTaskId) return { text: '' }; // compte rendu d'un assistant lancé par Claude : pas un message
  const tag = PEER.exec(raw), attrs = tag?.[1] || '', name = origin.name || /\bfrom-name="([^"]*)"/.exec(attrs)?.[1] || '';
  const inside = tag ? raw.slice(tag.index + tag[0].length).split('</cross-session-message>')[0] : raw;
  return { from: String(name), text: letterText(typeof origin.body === 'string' ? origin.body : inside) };
}
function fromOther(origin, raw) {
  if (origin?.kind === 'peer') return fromPeer(origin, raw);
  const re = SENT.find(x => x.test(raw)); if (!re) return null; // écrit par Kalyxo : outil reveiller, courrier du serveur, relance
  const [head, from, machine] = re.exec(raw);
  return { from, ...(machine ? { machine } : {}), text: raw.slice(head.length).trim() };
}
// texte d'un message → bulle : de l'utilisateur, d'une autre session, ou rien
function said(origin, raw, images, at) {
  const other = fromOther(origin, asked(raw) || raw);
  if (other) return other.text ? [{ k: 'other', ...other, text: clip(other.text, TEXT), images, at }] : [];
  const text = clip(asked(raw), TEXT);
  return text || images ? [{ k: origin?.kind && origin.kind !== 'human' ? 'other' : 'me', text, images, at }] : [];
}
function userItems(o, at) {
  const c = o.message?.content, list = Array.isArray(c) ? c : [];
  const out = list.filter(x => x?.type === 'tool_result').map(x => ({ k: 'result', id: String(x.tool_use_id || ''), ok: x.is_error !== true, text: clip(textOf(x.content), RESULT) }));
  const chosen = o.toolUseResult?.answers;
  if (chosen && typeof chosen === 'object') out.push({ k: 'answers', list: Object.entries(chosen).slice(0, 8).map(([q, a]) => [clip(q, 1000), clip(a, 2000)]), at });
  if ((o.isMeta && o.origin?.kind !== 'peer') || o.isCompactSummary) return out; // message d'une autre session : interne pour Claude Code, montré ici
  const raw = textOf(c), images = list.filter(x => x?.type === 'image').length;
  if (raw.startsWith('[Request interrupted by user')) return [...out, { k: 'note', what: 'stop', at }];
  return [...out, ...said(o.origin, raw, images, at)];
}
function answerItems(o, at) {
  return (Array.isArray(o.message?.content) ? o.message.content : []).flatMap(x => {
    if (x?.type === 'thinking' && x.thinking?.trim()) return [{ k: 'think', text: clip(x.thinking.trim(), RESULT), at }]; // souvent vide : Claude Code n'en garde qu'une partie
    if (x?.type === 'tool_use' && x.name === 'AskUserQuestion') return []; // montrée avec sa réponse (userItems)
    if (x?.type === 'text' && x.text?.trim()) return [{ k: 'claude', text: clip(x.text.trim(), TEXT), at }];
    return x?.type === 'tool_use' ? [{ k: 'tool', id: String(x.id || ''), name: clip(x.name, 80), arg: String(x.name).startsWith('mcp__') ? mcpArg(x.name, x.input) : argOf(x.input), ...linesFor(x.name, x.input), ...callOf(x.name, x.input), at }] : [];
  });
}
// réponse d'une commande de Claude Code (/context, /cost…) : elle n'est écrite que là
function outputOf(raw, at) {
  const text = typeof raw === 'string' && raw.startsWith('<local-command-stdout>') ? stripAnsi(between(raw, 'local-command-stdout')).trim() : '';
  return text ? [{ k: 'out', text: clip(text, RESULT), at }] : [];
}
// une ligne du transcript → ce qui s'affiche
function itemsOf(o) {
  if (!o || o.isSidechain) return [];
  const at = Date.parse(o.timestamp) || 0;
  if (o.type === 'user') return [...outputOf(o.message?.content, at), ...userItems(o, at)];
  if (o.type === 'assistant') return answerItems(o, at);
  if (o.type === 'system' && o.subtype === 'local_command') return outputOf(o.content, at);
  if (o.type === 'system' && o.subtype === 'compact_boundary') return [{ k: 'note', what: 'compact', at }];
  // message tapé pendant que Claude travaillait
  if (o.type === 'attachment' && o.attachment?.type === 'queued_command') {
    const prompt = o.attachment.prompt;
    return said(o.attachment.origin, textOf(prompt), Array.isArray(prompt) ? prompt.filter(x => x?.type === 'image').length : 0, at);
  }
  return [];
}
function parse(buf) {
  if (buf.length < 2 || buf.length > LINE_MAX) return [];
  try { return itemsOf(JSON.parse(buf.toString('utf8'))); } catch { return []; }
}
// image jointe : retrouvée plus tard par la place de sa ligne
function line(at, items) {
  for (const x of items) if (x.images) x.line = at;
  return { at, items };
}
// lignes entières d'un morceau : [{ at (octet), items }]
function linesOf(buf, base) {
  const out = [];
  let from = 0;
  for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, from)) { out.push(line(base + from, parse(buf.subarray(from, i)))); from = i + 1; }
  return { lines: out, rest: from };
}
async function chunk(fh, from, to) {
  const buf = Buffer.alloc(to - from), { bytesRead } = await fh.read(buf, 0, buf.length, from);
  return buf.subarray(0, bytesRead);
}
// fin de la conversation avant l'octet « before » (toute la fin si absent) : au moins WANT messages, ou READ_MAX octets
async function tail(fh, size, before) {
  const end = Math.min(before ?? size, size);
  let from = end, held = Buffer.alloc(0), lines = [], shown = 0, to = 0;
  while (from > 0 && shown < WANT && end - from < READ_MAX) {
    const start = Math.max(0, from - BLOCK), buf = Buffer.concat([await chunk(fh, start, from), held]);
    const cut = start ? buf.indexOf(10) + 1 : 0; // début de ligne : le morceau commence souvent au milieu d'une ligne
    from = start;
    if (start && !cut) { held = buf; continue; } // ligne plus longue que le morceau
    const got = linesOf(buf.subarray(cut), start + cut);
    to = to || start + cut + got.rest; // dernière ligne en cours d'écriture : relue au prochain passage
    lines = [...got.lines, ...lines];
    shown = lines.reduce((n, l) => n + l.items.filter(x => x.k === 'me' || x.k === 'claude' || x.k === 'other').length, 0);
    held = buf.subarray(0, cut);
  }
  const first = held.length ? from + held.length : 0;
  return { items: lines.flatMap(l => l.items), from: first, to: to || end, more: first > 0 };
}
async function since(fh, size, after) {
  if (size <= after) return { items: [], from: after, to: after, more: false };
  const got = linesOf(await chunk(fh, after, Math.min(size, after + READ_MAX)), after);
  return { items: got.lines.flatMap(l => l.items), from: after, to: after + got.rest, more: false };
}
async function read(file, { before, after } = {}) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    return after !== undefined && after <= size ? await since(fh, size, after) : await tail(fh, size, before);
  } finally { await fh.close(); }
}

// dernier message de Claude : lu depuis la fin, par morceaux de plus en plus grands, jusqu'à le trouver (4 Mo au plus)
async function lastClaude(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    for (let want = 64 * 1024; want <= 4 * BLOCK; want *= 4) {
      const from = Math.max(0, size - want), buf = await chunk(fh, from, size), cut = from ? buf.indexOf(10) + 1 : 0; // début de ligne
      const found = from && !cut ? undefined : linesOf(buf.subarray(cut), from + cut).lines.flatMap(l => l.items).findLast(x => x.k === 'claude');
      if (found || !from) return found;
    }
    return undefined;
  } finally { await fh.close(); }
}

// image n d'un message : { type, data } ; null : rien, ou un format qu'un navigateur pourrait exécuter (svg)
const IMAGES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
async function imageAt(file, at, n) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat(), parts = [];
    for (let from = at; from < size && from - at < LINE_MAX; from += BLOCK) {
      const buf = await chunk(fh, from, Math.min(size, from + BLOCK)), i = buf.indexOf(10);
      parts.push(i < 0 ? buf : buf.subarray(0, i));
      if (i >= 0) break;
    }
    const o = JSON.parse(Buffer.concat(parts).toString('utf8')), c = o.message?.content ?? o.attachment?.prompt;
    const src = (Array.isArray(c) ? c : []).filter(x => x?.type === 'image')[n]?.source;
    return src?.type === 'base64' && Object.hasOwn(IMAGES, src.media_type) ? { type: src.media_type, data: Buffer.from(src.data, 'base64') } : null;
  } catch { return null; } finally { await fh.close(); }
}
// fichiers joints par Kalyxo cités dans un texte (« … /csm-uploads/x.png ») : { text sans eux, files }
function splitFiles(text, dir) {
  const files = [];
  const keep = text.replace(/"([^"\n]+)"|(\S+)/g, (all, quoted, bare) => {
    const p = quoted || bare;
    if (path.dirname(p) !== dir || !fs.existsSync(p)) return all;
    files.push(p); return '';
  });
  return { text: files.length ? keep.replace(/[ \t]{2,}/g, ' ').trim() : text, files };
}

// première ligne lisible d'une réponse, sans sa mise en forme (titre, gras, lien, code)
function firstLine(text) {
  let code = false;
  for (const raw of text.split('\n')) {
    if (raw.trimStart().startsWith('```')) { code = !code; continue; }
    if (code) continue;
    const line = raw.slice(0, 600).replace(/^[\s#>*-]+/, '').replace(/\[([^[\]]*)\]\([^()]*\)/g, '$1').replace(/[*_`]/g, '').trim();
    if (/[\p{L}\d]/u.test(line)) return clip(line, 160);
  }
  return '';
}

module.exports = function chat(ctx) {
  const { route, json, sessions } = ctx;
  const num = v => (/^\d{1,15}$/.test(v || '') ? Number(v) : undefined);
  const accepted = new WeakMap(); // session → derniers messages reçus (identifiant donné par l'écran)
  ctx.chatView = async (s, q) => {
    const conv = s.claudeSessionId || '', file = ctx.transcriptPath(conv), ask = s.pty && s.ask ? s.ask : null;
    if (!file) return { conv, ask, items: [], from: 0, to: 0, more: false };
    const same = q.get('conv') === conv; // autre conversation depuis (/clear, reprise) : relue depuis la fin
    return { conv, ask, ...await read(file, same ? { before: num(q.get('before')), after: num(q.get('after')) } : {}) };
  };
  route('GET', /^\/api\/sessions\/(\w+)\/chat$/, async ({ res, m, url }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    json(res, 200, await ctx.farChat?.(s, url.searchParams) || await ctx.chatView(s, url.searchParams)); // tourne ailleurs : lue là-bas (lib/watch.js)
  });
  // conversation de l'Historique, lue sans la relancer ; celle d'une session verrouillée : comme elle, seulement avec son mot de passe
  route('GET', /^\/api\/history\/([\w-]+)\/chat$/, async ({ req, res, m, url }) => {
    const lk = ctx.lockedByConversation?.(m[1]);
    if (lk && !ctx.canAccess(lk, req)) return json(res, 423, { error: 'conversation d’une session verrouillée' });
    const file = ctx.transcriptPath(m[1]); if (!file) return json(res, 404, { error: 'conversation introuvable' });
    json(res, 200, await read(file, { before: num(url.searchParams.get('before')) }));
  });
  // dernière phrase de Claude, montrée sous le nom de la session (publicView, server.js). Gardée ici et pas sur la session : rien à synchroniser ;
  // jamais pour une session verrouillée
  const said = new Map(); // conversation → { text, at }
  ctx.saidView = s => (s.lock ? undefined : said.get(s.claudeSessionId));
  async function noteSaid(s) {
    const id = s.claudeSessionId, file = id && !s.lock ? ctx.transcriptPath(id) : '';
    if (!file) return false;
    const last = await lastClaude(file), text = last ? firstLine(last.text) : '', was = said.get(id);
    if (!text || (was?.text === text && was.at === last.at)) return false;
    if (said.size > 1000) said.clear();
    said.set(id, { text, at: last.at });
    return true;
  }
  ctx.on?.('idle', s => { noteSaid(s).then(fresh => { if (fresh && sessions.has(s.id)) ctx.broadcast({ t: 'session', s: ctx.publicView(s) }); }).catch(() => { }); });
  setTimeout(async () => { // après le démarrage : celles d'avant, l'une après l'autre
    for (const s of sessions.values()) if (await noteSaid(s).catch(() => false) && sessions.has(s.id)) ctx.broadcast({ t: 'session', s: ctx.publicView(s) }); // eslint-disable-line no-await-in-loop -- une lecture à la fois
  }, 2500).unref();
  // souvenirs de la mémoire IA tirés de cette conversation (lib/memai), sujets déjà finis compris : chacun à son heure dans le fil
  route('GET', /^\/api\/sessions\/(\w+)\/chat\/memory$/, async ({ res, m }) => {
    const conv = sessions.get(m[1])?.claudeSessionId || '', all = conv ? ctx.memai?.live?.() || [] : [], mine = all.filter(e => e.id === conv || e.id.startsWith(conv + '-p')), now = mine.find(e => e.id === conv);
    const obs = mine.flatMap(e => e.obs || []).map(o => ({ id: o.id, type: String(o.type || ''), title: clip(o.title, 200), body: clip(o.body, 1200), at: Number(o.createdAt) || 0 }));
    json(res, 200, { topic: now ? { title: clip(now.summary.title, 200), request: clip(now.summary.request, 1200), state: clip(now.summary.state, 1200), next: clip(now.summary.next, 1200) } : null, obs: obs.sort((a, b) => a.at - b.at).slice(-400) });
  });
  route('POST', /^\/api\/sessions\/(\w+)\/chat$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const body = await ctx.readBody(req), text = String(body?.text || ''), mid = typeof body?.id === 'string' ? body.id.slice(0, 40) : '';
    const taken = extra => {
      if (mid) accepted.set(s, [...(accepted.get(s) || []), mid].slice(-20));
      json(res, 200, { ok: true, ...extra });
    };
    const again = () => !!mid && !!accepted.get(s)?.includes(mid); // déjà reçu, réponse perdue en route : dit « ok », pas redonné à Claude
    if (text.length > TEXT_MAX) return json(res, 413, { error: TOO_LONG });
    if (!text.trim()) return json(res, 400, { error: 'message vide' });
    for (let i = 0; i < 60 && s.pty?.csmKilled; i++) await new Promise(r => setTimeout(r, 100)); // eslint-disable-line no-await-in-loop -- ce claude s'arrête : le suivant lira le message
    if (again()) return json(res, 200, { ok: true, again: true });
    if (ctx.asking(s)) return json(res, 409, { error: 'Claude attend une réponse : réponds-lui d’abord' }); // le texte répondrait à sa place
    if (s.pty && s.draft && (s.draft.text.trim() || !s.draft.sure)) return json(res, 409, { error: 'un texte est déjà commencé dans le terminal : envoie-le ou efface-le d’abord' });
    if ((s.queue?.length || 0) >= 50) return json(res, 409, { error: 'file d’attente pleine (50 messages)' });
    if (s.pty && s.onServer) return json(res, 409, { error: 'cette session continue en ligne : elle s’arrête ici dès que Claude a fini sa réponse' }); // partie pendant une réponse (lib/serverlink.js)
    if (s.pty && ctx.turnHeld?.(s)) { ctx.enqueue(s, text); return taken({ queued: true }); } // serveur de synchro coupé (lib/turn.js)
    if (s.pty && !s.pty.csmKilled && s.status !== 'starting') { ctx.sendPrompt(s, text); return taken(); }
    // continue sur le serveur : jamais deux Claude sur la même conversation (comme « Reprendre », server.js)
    // écrire ici prend la main : le Kalyxo en ligne finit sa réponse et la rend (lib/serverlink.js), l'ordinateur aussi (lib/serverkeep.js)
    if (!s.pty && (ctx.serverTake?.(s) || (s.homeOn && ctx.homeTake?.(s)))) {
      if ((s.queue?.length || 0) >= 50) return json(res, 409, { error: 'file d’attente pleine (50 messages)' });
      ctx.enqueue(s, text); return taken({ queued: true });
    }
    if (s.onServer) return json(res, 409, { error: 'cette session continue sur le serveur : « Reprendre ici » la ramène' });
    if (s.leaving) return json(res, 409, { error: 'cette session est en train de partir sur le serveur' });
    if (s.homeOn) return json(res, 409, { error: `cette session est ouverte sur « ${s.homeOn} » : « Reprendre ici » la demande` });
    if (s.awayOn && !s.pty) return json(res, 409, { error: `cette session continue sur le serveur : reprends-la depuis « ${s.awayOn} »` });
    // tourne en ce moment sur un autre ordinateur, allumé : un message ne la relance pas ici en double ; « Reprendre » reste le choix de l'utilisateur
    // avec l'arbitre du serveur de synchro, écrire ici prend la main (lib/turn.js)
    const there = s.pty || ctx.turnTake?.(s) ? '' : await ctx.openElsewhereNow?.(s).catch(() => '');
    if (there) return json(res, 409, { error: `cette session est ouverte sur « ${there} » : écris-lui là-bas, ou clique sur « Reprendre » pour continuer ici` });
    // en veille, en pause, arrêtée ou en train de démarrer : gardé dans la file, donné à Claude dès qu'il est prêt ; la session repart toute seule
    if (again()) return json(res, 200, { ok: true, again: true }); // arrivé une seconde fois pendant la question ci-dessus
    ctx.enqueue(s, text); // lib/queue.js : réveille si elle est en veille, envoie aussitôt si elle est redevenue prête pendant la question ci-dessus
    if (!s.pty) ctx.restartSession(s).catch(e => console.error('[chat] reprise', s.name, e.message));
    taken({ queued: true });
  });
  function image(res, img) {
    if (!img) return json(res, 404, { error: 'image introuvable' });
    res.writeHead(200, { 'Content-Type': img.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    res.end(img.data);
  }
  // image d'un message déjà envoyé, ou fichier qui vient d'être joint (dossier des envois de Kalyxo seulement)
  route('GET', /^\/api\/sessions\/(\w+)\/chat\/image$/, async ({ res, m, url }) => {
    const s = sessions.get(m[1]), q = url.searchParams, name = q.get('file');
    if (!s) return json(res, 404, { error: 'session inconnue' });
    if (name) {
      const type = Object.keys(IMAGES).find(t => IMAGES[t] === path.extname(name).slice(1).toLowerCase().replace('jpeg', 'jpg')), file = path.join(ctx.UPLOADS, path.basename(name));
      return image(res, type && fs.existsSync(file) ? { type, data: await fs.promises.readFile(file) } : null);
    }
    const file = q.get('conv') === s.claudeSessionId ? ctx.transcriptPath(s.claudeSessionId) : null;
    image(res, file && await imageAt(file, num(q.get('line')) || 0, num(q.get('n')) || 0));
  });
  // texte commencé : passe du terminal au chat (take), ou du chat au terminal (put). seen : ce que la fenêtre lit dans l'invite, quand le
  // suivi des touches n'est plus sûr
  const both = n => '\x7f'.repeat(n) + '\x1b[3~'.repeat(n); // efface avant et après le curseur ; sans effet une fois l'invite vide
  route('POST', /^\/api\/sessions\/(\w+)\/chat\/draft$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]), b = await ctx.readBody(req) || {};
    if (!s) return json(res, 404, { error: 'session inconnue' });
    if (!s.pty || ctx.asking(s)) return json(res, b.put ? 409 : 200, { text: '', files: [], error: 'le terminal n’attend pas de texte' });
    if (typeof b.put === 'string') {
      if (b.put.length > TEXT_MAX) return json(res, 413, { error: TOO_LONG }); // reste dans le chat, entier
      if (b.put.trim()) ctx.ptyInput(s, `\x1b[200~${ctx.pasteSafe(b.put)}\x1b[201~`);
      return json(res, 200, { ok: true });
    }
    // chat ouvert d'office : un texte en train d'être tapé, peut-être sur un autre appareil, n'est pas déplacé
    if (b.auto === true && Date.now() - (s.inputAt || 0) < 2 * 60e3) return json(res, 200, { text: '', files: [] });
    const d = s.draft || emptyDraft(), text = d.sure ? d.text : String(b.seen || '').slice(0, 8000);
    if (text.length > 8000 || (!d.sure && /\[(?:Image|Pasted text) #\d/.test(text))) return json(res, 200, { text: '', files: [], left: true }); // reste dans le terminal, entier
    if (text || !d.sure) { ctx.ptyInput(s, both([...text].length + 20)); s.draft = emptyDraft(); s.draftLen = 0; }
    json(res, 200, splitFiles(text, ctx.UPLOADS));
  });
};
Object.assign(module.exports, { itemsOf, read, imageAt, splitFiles });
