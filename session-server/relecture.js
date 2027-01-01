#!/usr/bin/env node
'use strict';
// Relecture des propositions de Kalyxo par d'autres IA (Mistral par « vibe », Gemini par « agy »), toutes les deux minutes, que les sessions soient allumées ou
// non. Le code est public ; rien d'autre n'est envoyé. Chaque IA tourne sous son propre compte, sans outil, sans accès aux sessions ni à GitHub : elle reçoit un
// texte et en rend un. Ce service ne sait que demander ce qui est à relire et rendre un avis (sync-worker/src/relecture.js) ; il ne fusionne rien.
// Le changement relu est une donnée : une réponse d'une autre forme que celle attendue est un essai raté, jamais un « bon ».
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawn } = require('node:child_process');
const MAX = 600e3, OUT = 64 * 1024, SHA = /^[0-9a-f]{40}$/;
const RULES = fs.readFileSync(path.join(__dirname, 'relecture-consigne.txt'), 'utf8');
// sans code à relire : verrous, images, polices, et les pages d'aide fabriquées par scripts/. Jamais docs/boutique (installé chez les gens) ni un script
const PICTURE = /\.(?:png|jpe?g|webp|ico|icns|woff2?)$/, PAGE = /^docs\/aide\/(?:[\w-]+\/)*[\w-]+\.html$/;
const MADE = new Set(['package-lock.json', 'sync-worker/package-lock.json', 'docs/guide.html', 'docs/guide-en.html']), isDull = n => MADE.has(n) || PAGE.test(n) || (PICTURE.test(n) && !n.includes('"'));

// retire ces fichiers de ce qui est relu ; leur nom reste dit. Un fichier déplacé, ou au nom inhabituel, est toujours montré
function trimDiff(diff) {
  const parts = diff.split(/^(?=diff --git )/m).filter(Boolean), kept = [], names = [];
  for (const p of parts) {
    const head = p.slice(0, p.indexOf('\n')), half = (head.length - 'diff --git '.length - 1) / 2, n = head.slice('diff --git a/'.length, 'diff --git '.length + half);
    if (head === `diff --git a/${n} b/${n}` && isDull(n) && !/^(?:rename|copy) (?:from|to) /m.test(p)) names.push(n); else kept.push(p);
  }
  return kept.join('') + (names.length ? `\n(fichiers non montrés : ${names.slice(0, 200).join(', ')})\n` : '');
}
// fin (incluse) de l'objet ouvert en i ; -1 : jamais refermé. Les accolades écrites dans un texte entre guillemets ne comptent pas
function closing(t, i) {
  let depth = 0;
  for (const m of t.slice(i).matchAll(/"(?:[^"\\]|\\.)*"|[{}]/gs)) {
    if (m[0] === '{') depth++;
    else if (m[0] === '}' && --depth === 0) return i + m.index;
  }
  return -1;
}
const parsed = text => { try { return JSON.parse(text); } catch { return null; } };
// objets JSON complets d'un texte, dans l'ordre
function objects(t) {
  const out = []; let tries = 40; // réponse pleine d'accolades : abandonnée, donc un essai raté
  for (let i = t.indexOf('{'); i >= 0 && tries--;) {
    const end = closing(t, i), o = end < 0 ? null : parsed(t.slice(i, end + 1));
    if (o) out.push(o);
    i = t.indexOf('{', o ? end + 1 : i + 1);
  }
  return out;
}
const cut = (v, n) => String(v ?? '').slice(0, n);
// avis de la réponse ; code : écrit tout à la fin de la demande, preuve qu'elle a été lue jusqu'au bout ; null : pas un avis. Plusieurs avis : un seul
// « bloquant » l'emporte, et un « bon » ne compte que si tous le sont
function readAnswer(text, code) {
  const all = objects(String(text || '')).filter(o => 'verdict' in o), no = all.find(o => o.verdict === 'bloquant'), o = no || all.at(-1);
  if (!o || all.some(x => !['bon', 'bloquant'].includes(x.verdict)) || o.fin !== code || !o.regles || [1, 2, 3, 4, 5].some(n => typeof o.regles[n] !== 'string' || !o.regles[n].trim())) return null;
  // mêmes longueurs que le serveur (sync-worker/src/relecture.js) : un avis trop long serait refusé, donc perdu
  const notes = (Array.isArray(o.constats) ? o.constats : []).filter(x => cut(x?.probleme, 400).trim()).slice(0, 5).map(x => ({ fichier: cut(x.fichier, 120), probleme: cut(x.probleme, 400), scenario: cut(x.scenario, 500) }));
  return no && !notes.length ? null : { v: o.verdict, notes }; // un blocage dit pourquoi
}
// programme lancé sous son compte, dans un dossier à lui
function run([cmd, ...args], { uid, gid, env, cwd, ms }) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { uid, gid, env, cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); let out = '', err = '';
    const stop = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* déjà fini */ } }, ms);
    p.stdout.on('data', d => { if (out.length < OUT) out += d; }); p.stderr.on('data', d => { if (err.length < 2000) err += d; });
    p.on('error', e => { clearTimeout(stop); reject(e); });
    p.on('close', code => { clearTimeout(stop); try { process.kill(-p.pid, 'SIGKILL'); } catch { /* plus rien derrière lui */ } if (code) reject(new Error(`code ${code} ${err.trim().slice(-160)}`)); else resolve(out); });
  });
}
// avis d'une IA sur un changement ; lève une erreur si elle n'a pas rendu un avis lisible
async function review(ai, diff) {
  if (diff.length > MAX) throw new Error(`changement trop gros (${diff.length})`);
  if (!/^diff --git /m.test(diff) && !diff.startsWith('\n(fichiers non montrés')) throw new Error('ce n’est pas un changement de code');
  // bornes tirées au hasard : un changement ne peut pas écrire une fausse fin, suivie d'une consigne
  const mark = crypto.randomBytes(8).toString('hex'), code = crypto.randomBytes(6).toString('hex');
  const a = readAnswer(await ai(`${RULES}\n===== CHANGEMENT ${mark} =====\n${diff}\n===== FIN DU CHANGEMENT ${mark} =====\nCode de fin : ${code}\n`), code);
  if (!a) throw new Error('réponse sans avis lisible');
  return a;
}
// o : { ask(corps) → réponse du serveur, diff(sha) → texte, ai: { mistral(demande), gemini(demande) } → texte, log }
async function pass(o) {
  const { due = [] } = await o.ask({ list: true }), seen = new Map(), say = (who, sha, ...more) => o.log(who, sha.slice(0, 8), ...more); let done = 0;
  const one = async ({ sha, who }) => {
    let a = null;
    try {
      if (!seen.has(sha)) seen.set(sha, trimDiff(await o.diff(sha)));
      a = await review(o.ai[who], seen.get(sha));
    } catch (e) { say(who, sha, 'raté :', String(e.message).replace(/\s+/g, ' ').slice(0, 200)); } // rendu comme un essai raté
    try { await o.ask({ sha, who, ...a }); } catch (e) { say(who, sha, 'avis non rendu :', e.message); return; }
    if (a) { done++; say(who, sha, a.v, a.notes.length); }
  };
  for (const d of due.filter(x => SHA.test(x.sha) && Object.hasOwn(o.ai, x.who)).slice(0, 12)) await one(d); // un à la fois : mémoire du serveur et quotas gratuits
  return done;
}
// Mistral et Gemini, d'après les réglages du service (deploy/relecture.env.exemple)
function readers(e, key, ms = 7 * 60e3) {
  // chaque demande dans un dossier neuf du service (root), que le relecteur lit sans pouvoir y écrire ; HOME : celui du compte, avec sa connexion
  const inside = async (gid, text, go) => {
    const dir = fs.mkdtempSync(path.join(e.RUNTIME_DIRECTORY, 'demande-')), file = path.join(dir, 'demande.txt');
    try { fs.writeFileSync(file, text, { mode: 0o640 }); fs.chownSync(file, 0, gid); fs.chmodSync(file, 0o640); fs.chownSync(dir, 0, gid); fs.chmodSync(dir, 0o750); return await go(dir, file); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const M = { uid: Number(e.MISTRAL_UID), gid: Number(e.MISTRAL_GID) }, G = { uid: Number(e.GEMINI_UID), gid: Number(e.GEMINI_GID) }, base = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };
  if (![M.uid, M.gid, G.uid, G.gid].every(n => n > 0)) throw new Error('comptes des relecteurs : jamais root');
  return {
    mistral: text => inside(M.gid, text, (cwd, file) => run([e.VIBE, '--prompt-file', file, '--workdir', cwd, '--max-price', '0', '--max-turns', '8', '--time-limit', '400', '--enabled-tools', 'aucun', '--output', 'text'], { ...M, cwd, ms, env: { ...base, HOME: e.MISTRAL_HOME, MISTRAL_API_KEY: key } })),
    gemini: text => inside(G.gid, text, (cwd, file) => run([e.AGY, '--mode', 'plan', '--model', e.GEMINI_MODEL, '--print-timeout', '400s', '-p', `Lis en entier, jusqu’à la dernière ligne, le fichier ${path.basename(file)} de ce dossier, puis réponds exactement comme il le demande. Ne lis rien d’autre.`], { ...G, cwd, ms, env: { ...base, HOME: e.GEMINI_HOME } })),
  };
}
module.exports = { trimDiff, readAnswer, review, readers, pass };

if (require.main === module) {
  const e = process.env, token = fs.readFileSync(path.join(e.CREDENTIALS_DIRECTORY, 'jeton'), 'utf8').trim(), key = fs.readFileSync(path.join(e.CREDENTIALS_DIRECTORY, 'mistral'), 'utf8').trim(), log = (...a) => console.log('[relecture]', ...a);
  const ask = async b => {
    const r = await fetch(`${e.SYNC}/porte/relecture`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(b), signal: AbortSignal.timeout(60e3), redirect: 'error' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${r.status} ${j.error || ''}`);
    return j;
  };
  const diff = async sha => {
    const r = await fetch(`https://github.com/${e.REPO}/compare/${e.BASE || 'main'}...${sha}.diff`, { signal: AbortSignal.timeout(60e3) });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    return r.text();
  };
  const ai = readers(e, key);
  pass({ ask, diff, ai, log }).catch(error => { console.error('[relecture]', error.message); process.exitCode = 1; });
}
