'use strict';
// Mode chat : la conversation d'une session, lue dans son transcript Claude Code (le même que le terminal), en messages faciles à lire.
// Lue par la fin et par morceaux : un transcript dépasse parfois 300 Mo. Rien n'est gardé ici. Une session verrouillée est refusée avant
// (server.js, routes /api/sessions/<id>/…). L'envoi passe par le terminal de la session, comme au clavier.
const fs = require('node:fs');

const BLOCK = 1024 * 1024, READ_MAX = 24 * BLOCK, LINE_MAX = 8 * BLOCK, WANT = 60;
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
  const v = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.prompt ?? i.skill ?? '';
  return clip(typeof v === 'string' ? v.trim() : JSON.stringify(v), ARG);
}
function userItems(o, at) {
  const c = o.message?.content, list = Array.isArray(c) ? c : [];
  const out = list.filter(x => x?.type === 'tool_result').map(x => ({ k: 'result', id: String(x.tool_use_id || ''), ok: x.is_error !== true, text: clip(textOf(x.content), RESULT) }));
  if (o.isMeta || o.isCompactSummary) return out;
  const text = clip(asked(textOf(c)), TEXT), images = list.filter(x => x?.type === 'image').length;
  if (text.startsWith('[Request interrupted by user')) out.push({ k: 'note', what: 'stop', at });
  else if (text || images) out.push({ k: o.origin?.kind && o.origin.kind !== 'human' ? 'other' : 'me', text, images, at });
  return out;
}
function answerItems(o, at) {
  return (Array.isArray(o.message?.content) ? o.message.content : []).flatMap(x => {
    if (x?.type === 'thinking' && x.thinking?.trim()) return [{ k: 'think', text: clip(x.thinking.trim(), RESULT), at }]; // souvent vide : Claude Code n'en garde qu'une partie
    if (x?.type === 'text' && x.text?.trim()) return [{ k: 'claude', text: clip(x.text.trim(), TEXT), at }];
    return x?.type === 'tool_use' ? [{ k: 'tool', id: String(x.id || ''), name: clip(x.name, 80), arg: argOf(x.input), at }] : [];
  });
}
// une ligne du transcript → ce qui s'affiche
function itemsOf(o) {
  if (!o || o.isSidechain) return [];
  const at = Date.parse(o.timestamp) || 0;
  if (o.type === 'user') return userItems(o, at);
  if (o.type === 'assistant') return answerItems(o, at);
  if (o.type === 'system' && o.subtype === 'compact_boundary') return [{ k: 'note', what: 'compact', at }];
  // message tapé pendant que Claude travaillait
  if (o.type === 'attachment' && o.attachment?.type === 'queued_command') {
    const text = clip(asked(textOf(o.attachment.prompt)), TEXT);
    return text ? [{ k: o.attachment.origin?.kind && o.attachment.origin.kind !== 'human' ? 'other' : 'me', text, images: 0, at }] : [];
  }
  return [];
}
function parse(buf) {
  if (buf.length < 2 || buf.length > LINE_MAX) return [];
  try { return itemsOf(JSON.parse(buf.toString('utf8'))); } catch { return []; }
}
// lignes entières d'un morceau : [{ at (octet), items }]
function linesOf(buf, base) {
  const out = [];
  let from = 0;
  for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, from)) { out.push({ at: base + from, items: parse(buf.subarray(from, i)) }); from = i + 1; }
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

module.exports = function chat(ctx) {
  const { route, json, sessions } = ctx;
  const num = v => (/^\d{1,15}$/.test(v || '') ? Number(v) : undefined);
  route('GET', /^\/api\/sessions\/(\w+)\/chat$/, async ({ res, m, url }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const conv = s.claudeSessionId || '', file = ctx.transcriptPath(conv), q = url.searchParams;
    if (!file) return json(res, 200, { conv, items: [], from: 0, to: 0, more: false });
    const same = q.get('conv') === conv; // autre conversation depuis (/clear, reprise) : relue depuis la fin
    json(res, 200, { conv, ...await read(file, same ? { before: num(q.get('before')), after: num(q.get('after')) } : {}) });
  });
  route('POST', /^\/api\/sessions\/(\w+)\/chat$/, async ({ req, res, m }) => {
    const s = sessions.get(m[1]); if (!s) return json(res, 404, { error: 'session inconnue' });
    const body = await ctx.readBody(req), text = String(body?.text || '').slice(0, 20000);
    if (!text.trim()) return json(res, 400, { error: 'message vide' });
    if (s.status === 'attention') return json(res, 409, { error: 'Claude attend une réponse : réponds-lui d’abord' }); // le texte répondrait à sa place
    if (s.pty && s.draftLen > 0) return json(res, 409, { error: 'un texte est déjà commencé dans le terminal : envoie-le ou efface-le d’abord' });
    if (s.pty) { ctx.sendPrompt(s, text); return json(res, 200, { ok: true }); }
    if (!s.sleeping) return json(res, 409, { error: 'session arrêtée : relance-la d’abord' });
    s.queue = [...(s.queue || []), { id: Math.random().toString(36).slice(2, 10), text }].slice(-50); // part au réveil (lib/queue.js)
    ctx.persist(); ctx.broadcast({ t: 'session', s: ctx.publicView(s) }); ctx.wakeSession?.(s);
    json(res, 200, { ok: true, queued: true });
  });
};
Object.assign(module.exports, { itemsOf, read });
