// Entrée du propriétaire dans l'administration depuis Mon compte (3.147) : son code de synchro, puis, une fois par navigateur, un
// code à 6 chiffres reçu par mail. Boîte mail perdue : codes de secours à usage unique, puis changement d'adresse. Ni mot de passe
// ni application de codes. Toutes ces routes demandent la clé d'accès du compte propriétaire, et une demande de la page elle-même.
// POST /account/admin                 { }              → { url } (navigateur confirmé) ou { need: 'code', mail: 'k•••@…' }
// POST /account/admin/mail            { }              → { ok, mail }   code envoyé (10 min, 5 essais)
// POST /account/admin/open            { code }|{ rescue } → { url, rescue: [..] | undefined, left }   navigateur confirmé
// POST /account/admin/address         { mail }         → { ok }         navigateur confirmé ; code envoyé à la nouvelle adresse
// POST /account/admin/address-confirm { code }         → { ok, mail }
// POST /account/admin/rescue          { }              → { rescue: [..] }   anciens codes annulés
// url : https://admin.<domaine>/#entree=<billet> ; le billet (une minute, une fois) s'échange contre la session : POST /admin/api/enter
import { jsonBody, count, ipOf, plain } from './limits.js';
import { isOwner, ownerSet } from './signup.js';
import { esc, para, badge, layout } from './mail.js';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha256 = async v => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
const random = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const MIN = 60e3, HOUR = 60 * MIN, YEAR = 365 * 24 * HOUR, RESCUES = 8;
const MAIL = /^[^\s@<>"',;]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const NAME = '__Host-csm_proprio', COOKIE = /(?:^|;\s*)__Host-csm_proprio=([0-9a-f]{64})(?:;|$)/; // __Host- : un site voisin (app.) ne peut pas en poser un faux
const hidden = m => m.replace(/^(.)[^@]*/, '$1•••');
export const entryReady = env => !!env.ADMIN_TOTP && !!env.RESEND_API_KEY && /@/.test(String(env.MAIL_FROM || ''));

const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // sans 0, O, 1, I, L
function pick(n, set) { // tirage sans biais
  let out = '';
  while (out.length < n) for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) if (b < 256 - (256 % set.length) && out.length < n) out += set[b % set.length];
  return out;
}
const LOCAL = /^(localhost|127\.0\.0\.1)$/;
function adminOf(url) {
  if (url.hostname.startsWith('compte.')) return `https://admin.${url.host.slice(7)}/`;
  return `${LOCAL.test(url.hostname) ? url.origin : 'https://' + url.host}/admin`;
}
const addressOf = async env => (await env.DB.prepare('SELECT mail FROM csm_owner_mail WHERE one = 1').first())?.mail || '';
const codeHash = (kind, code) => sha256(`csm-entree|${kind}|${code}`);

async function send(env, to, subject, title, inner, text) {
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ from: String(env.MAIL_FROM), to: [to], subject, html: layout(title, inner), text }) });
    return r.status >= 200 && r.status < 300;
  } catch { return false; }
}
// un seul code en cours par usage : le nouveau remplace l'ancien. Écrit avant l'envoi, oublié si l'envoi échoue
// compteurs propres au compte : code de synchro volé puis changé, ils repartent de zéro
async function mailCode(env, space, kind, to) {
  if (await count(env, `entree-mail:${kind}:${space}`, HOUR) > 6 || await count(env, `entree-mail-jour:${kind}:${space}`, 24 * HOUR) > 20) return json({ error: 'trop de codes demandés : réessaie dans une heure' }, 429);
  const code = pick(6, '0123456789'), h = await codeHash(kind, code);
  await env.DB.batch([env.DB.prepare('DELETE FROM csm_owner_codes WHERE kind = ?').bind(kind),
    env.DB.prepare('INSERT INTO csm_owner_codes (h, kind, mail, exp) VALUES (?, ?, ?, ?)').bind(h, kind, kind === 'neuf' ? to : '', Date.now() + 10 * MIN)]);
  const why = kind === 'neuf' ? 'Ce code confirme ta nouvelle adresse pour l’administration de Kalyxo.' : 'Ce code ouvre l’administration de Kalyxo sur un nouveau navigateur.';
  const ok = await send(env, to, `${code} : ton code Kalyxo`, // code dans le titre : jamais deux codes regroupés dans une même conversation
    'Ton code Kalyxo', para(esc(why)) + badge(code) + para('Il marche une fois, pendant 10 minutes. <b>Tu n’as rien demandé ?</b> Quelqu’un connaît ton code de synchro : change-le dans Kalyxo, Réglages › Synchronisation.'),
    `${why}\n\n${code}\n\nIl marche une fois, pendant 10 minutes.\nTu n'as rien demandé ? Quelqu'un connaît ton code de synchro : change-le dans Kalyxo, Réglages > Synchronisation.`);
  if (ok) return json({ ok: true, mail: hidden(to) });
  await env.DB.prepare('DELETE FROM csm_owner_codes WHERE h = ?').bind(h).run();
  return json({ error: 'le mail n’est pas parti : réessaie dans un instant' }, 502);
}
// Code consommé en une seule écriture (deux demandes ensemble : une seule passe). Mail : 5 essais par code envoyé, comptés avant la
// vérification et seulement si un code attend. Secours (59 bits) : 10 essais par heure et par adresse, sans borne commune qui
// laisserait un voleur du code de synchro fermer cette porte
async function useCode(env, space, kind, code, ip) {
  if (kind === 'secours') {
    if (await count(env, `entree-secours:${space}:${ip}`, HOUR) > 10) return { stop: json({ error: 'trop d’essais : réessaie dans une heure' }, 429) };
  } else {
    const t = await env.DB.prepare('UPDATE csm_owner_codes SET tries = tries + 1 WHERE kind = ? AND exp > ? RETURNING tries').bind(kind, Date.now()).first();
    if (t && t.tries > 5) return { stop: json({ error: 'trop d’essais sur ce code : demande-en un nouveau' }, 429) };
  }
  const r = await env.DB.prepare('DELETE FROM csm_owner_codes WHERE h = ? AND kind = ? AND exp > ? RETURNING mail').bind(await codeHash(kind, code), kind, Date.now()).first();
  return r ? { mail: r.mail } : { stop: json({ error: kind === 'secours' ? 'code de secours inconnu ou déjà utilisé' : 'code faux ou périmé' }, 403) };
}
async function newRescue(env) {
  const list = Array.from({ length: RESCUES }, () => pick(12, LETTERS)), hs = await Promise.all(list.map(c => codeHash('secours', c)));
  await env.DB.batch([env.DB.prepare(`DELETE FROM csm_owner_codes WHERE kind = 'secours'`),
    ...hs.map(h => env.DB.prepare(`INSERT INTO csm_owner_codes (h, kind, exp) VALUES (?, 'secours', ?)`).bind(h, Date.now() + 20 * YEAR))]);
  return list.map(c => c.match(/.{4}/g).join('-'));
}
const rescueLeft = async env => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM csm_owner_codes WHERE kind = 'secours'`).first()).n;
async function pass(env, space, kind, ms) {
  const v = random(32), now = Date.now();
  await env.DB.batch([env.DB.prepare('DELETE FROM csm_owner_passes WHERE exp < ?').bind(now), env.DB.prepare('INSERT INTO csm_owner_passes (h, kind, space, exp) VALUES (?, ?, ?, ?)').bind(await sha256(v), kind, space, now + ms)]);
  return v;
}
export const trustedBrowser = async (req, env, space) => {
  const c = COOKIE.exec(req.headers.get('cookie') || '')?.[1];
  return !!c && !!(await env.DB.prepare(`SELECT 1 AS x FROM csm_owner_passes WHERE h = ? AND kind = 'navigateur' AND space = ? AND exp > ?`).bind(await sha256(c), space, Date.now()).first());
};
const ticketUrl = async (env, url, space) => `${adminOf(url)}#entree=${await pass(env, space, 'billet', MIN)}`;
export const isOwnerSpace = async (env, space) => isOwner(env, space, await env.DB.prepare('SELECT owner, replaced FROM csm_accounts WHERE space = ?').bind(space).first());
// billet échangé une seule fois (src/security.js, /admin/api/enter) → compte du propriétaire, ou ''
export async function takeTicket(env, v) {
  if (!/^[0-9a-f]{64}$/.test(String(v || ''))) return '';
  const r = await env.DB.prepare(`DELETE FROM csm_owner_passes WHERE h = ? AND kind = 'billet' AND exp > ? RETURNING space`).bind(await sha256(String(v)), Date.now()).first();
  return r && await isOwnerSpace(env, r.space) ? r.space : '';
}
// session de l'administration ouverte ainsi : liée au compte, donc fermée dès que son code de synchro change
export const linkSession = (env, h, space, exp) => env.DB.prepare(`INSERT INTO csm_owner_passes (h, kind, space, exp) VALUES (?, 'session', ?, ?)`).bind(h, space, exp).run();
export async function sessionStands(env, h) {
  let r; try { r = await env.DB.prepare(`SELECT space FROM csm_owner_passes WHERE h = ? AND kind = 'session'`).bind(h).first(); } catch { return !(await entryOnly(env)); } // table pas encore créée
  return r ? isOwnerSpace(env, r.space) : !(await entryOnly(env));
}
// ADMIN_ENTRY=compte : mot de passe et application de codes retirés, sauf si cette entrée-ci n'est pas utilisable (jamais les deux fermées)
export async function entryUsable(env) {
  if (!entryReady(env) || !ownerSet(env)) return false;
  try { return !!(await addressOf(env)); } catch { return false; }
}
export const entryOnly = async env => env.ADMIN_ENTRY === 'compte' && await entryUsable(env);
// tous les navigateurs du propriétaire oubliés, administration fermée partout
export const forgetBrowsers = env => env.DB.batch([env.DB.prepare(`DELETE FROM csm_admin_sessions WHERE h IN (SELECT h FROM csm_owner_passes WHERE kind = 'session')`), env.DB.prepare('DELETE FROM csm_owner_passes')]);

// gestes sensibles annoncés à l'adresse actuelle (échec d'envoi : le geste reste fait, et journalisé)
const NOT_YOU = 'Ce n’est pas toi ? Change ton code de synchro dans Kalyxo, Réglages › Synchronisation : tout ce qui est ouvert se ferme.';
const warn = (env, to, what) => send(env, to, 'Sécurité de ton compte Kalyxo', 'Sécurité de ton compte Kalyxo', para(esc(what)) + para('<b>' + esc(NOT_YOU) + '</b>'), what + '\n\n' + NOT_YOU);
// ---- une fonction par geste ; c : { req, env, url, b, to (adresse actuelle), log, alert }
const digits = v => String(v || '').replace(/\D/g, '');
async function openWith({ req, env, url, b, space, to, log, alert }) {
  const rescue = String(b?.rescue || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const r = rescue ? await useCode(env, space, 'secours', rescue, ipOf(req)) : await useCode(env, space, 'mail', digits(b?.code));
  if (r.stop) { log('échec de l’entrée depuis Mon compte'); return r.stop; }
  const v = await pass(env, space, 'navigateur', YEAR), left = await rescueLeft(env), fresh = !rescue && !left ? await newRescue(env) : null;
  log(rescue ? 'navigateur confirmé par un code de secours' : 'navigateur confirmé par mail');
  alert(`administration ouverte sur un nouveau navigateur${rescue ? ', avec un code de secours' : ''} (${ipOf(req) || 'adresse inconnue'})`);
  if (rescue) await warn(env, to, 'Un code de secours a ouvert l’administration de Kalyxo sur un nouveau navigateur.');
  return json({ url: await ticketUrl(env, url, space), left: fresh ? fresh.length : left, ...(fresh ? { rescue: fresh } : {}), ...(rescue ? { change: true } : {}) }, 200,
    { 'set-cookie': `${NAME}=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${YEAR / 1000}` });
}
function newAddress({ env, space, b }) {
  const mail = String(b?.mail || '').trim();
  return mail.length <= 200 && MAIL.test(mail) ? mailCode(env, space, 'neuf', mail) : json({ error: 'adresse mail invalide' }, 400);
}
async function confirmAddress({ env, space, b, to, log, alert }) {
  const r = await useCode(env, space, 'neuf', digits(b?.code));
  if (r.stop) return r.stop;
  await env.DB.prepare('INSERT INTO csm_owner_mail (one, mail, at) VALUES (1, ?1, ?2) ON CONFLICT(one) DO UPDATE SET mail = ?1, at = ?2').bind(r.mail, Date.now()).run();
  log('adresse mail de l’administration changée'); alert('adresse mail de l’administration changée');
  await warn(env, to, 'L’administration de Kalyxo envoie maintenant ses codes à une autre adresse.');
  return json({ ok: true, mail: hidden(r.mail) });
}
async function renewRescue({ env, to, log, alert }) {
  const rescue = await newRescue(env);
  log('codes de secours de l’administration refaits'); alert('codes de secours de l’administration refaits');
  await warn(env, to, 'Les codes de secours de l’administration de Kalyxo ont été refaits. Les anciens ne marchent plus.');
  return json({ rescue });
}
// ---- code par mail pour confirmer un geste fait dans Kalyxo (ouvrir une session depuis une autre, lib/mailcode.js) : l'application ne reçoit
// jamais le code, elle le fait vérifier ici. Pour le Kalyxo hébergé seulement, avec une clé qui ne sert qu'à ça (ACTION_MAIL_KEY) ; sur un
// ordinateur, Kalyxo demande à l'écran.
// POST /account/action/mail  { id, session, name, folder, start, mode } → { ok, mail }   code envoyé (10 min, 5 essais). Le texte du mail est
// fixe ; de la session, seulement ces quelques mots, courts, sans adresse web, présentés comme écrits par elle
//   text, length : demande écrite par la session, montrée en entier jusqu'à TEXT_MAX, sinon le mail dit qu'elle est coupée
//   machine, path, type : la session s'ouvrira sur cet ordinateur du propriétaire. Demande figée ici (texte toujours entier), prête une fois le
//   code donné. Ce code-là est celui du téléphone : ni choisi ni vérifié ici, seulement transmis à l'ordinateur, qui le vérifie avec un secret
//   qu'il est seul à avoir (lib/phonecode.js). Le mail montre ce qui sera ouvert, avec un mot de quatre lettres que la session ne connaît pas :
//   donné avec le code, il lie l'accord à la demande lue. Sans lui, une session piégée ferait servir à une autre demande le code donné pour une première
// POST /account/action/check { id, code, word } → { ok }   une seule fois ; word : mot du mail, pour un ordinateur
// POST /open-requests (clé de machine) → { list }          demandes accompagnées de leur code, pour cette machine, données une seule fois, 10 min au plus
const ACTION_ID = /^[0-9a-f]{32}$/, ACTIONS_PER_HOUR = 60, ACTIONS_PER_DAY = 200; // borne contre une session qui enverrait des mails en boucle, pas une limite d'usage
// mot par mot : une adresse web (http://…, www.…, site.fr/…) est retirée
const isLink = w => w.includes('://') || w.toLowerCase().includes('www.') || (w.includes('/') && w.split('/')[0].includes('.'));
const words = (v, max) => plain(String(v ?? '').slice(0, 2000).split(/\s+/).map(w => (isLink(w) ? '[adresse retirée]' : w)).join(' ')).trim().slice(0, max);
const ASKS_NOTHING = { bypassPermissions: 'Elle travaillera sans te demander d’autorisation.', auto: 'Elle travaillera en mode automatique.' };
const TEXT_MAX = 2000, OWN = 'ouvertures', ASKED = 'demande:', READY = 'prete:';
// ce qui est montré est ce qui sera exécuté : ni caractère invisible, ni inversion de sens
// (même règle dans lib/peers.js) ; ni longue suite de lignes vides, qui repousserait la fin du texte hors de l'écran
const visible = v => String(v ?? '').slice(0, 20000).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[^\P{C}\n\t]|\p{Default_Ignorable_Code_Point}|\u2800/gu, '').replace(/\n\s*\n\s*\n/g, '\n\n').trim();
const oneLine = (v, max) => visible(v).replace(/\s+/g, ' ').slice(0, max);
const noLink = v => v.replaceAll('://', '[:]//').replace(/www\./gi, 'www[.]'); // jamais cliquable dans le mail
function openText(b) {
  const text = visible(b.text), path = oneLine(b.path, 1000), from = words(b.session, 60), name = words(b.name, 60), type = words(b.type, 80), machine = oneLine(b.machine, 80);
  if (!text || !path || !from || !machine) return { error: 'action à décrire' };
  if (text.length > TEXT_MAX) return { error: `texte trop long pour un autre ordinateur : ${TEXT_MAX} caractères au plus` };
  const kind = type ? `, type « ${type} »` : '';
  return { machine, open: { text, path, from, name, type }, shown: text, fixed: `Une session de ton serveur demande à en ouvrir une autre sur ton ordinateur « ${words(machine, 80)} ».`,
    said: `Session « ${from} », nouvelle session « ${name || 'sans nom'} »${kind}, dossier « ${noLink(path)} »` };
}
function actionText(b) {
  if (b?.machine) return openText(b);
  const full = visible(b?.text), from = words(b?.session, 60), name = words(b?.name, 60), folder = words(b?.folder, 80), start = words(full || b?.start, 120);
  if (!from || !folder || !start) return { error: 'action à décrire' };
  const long = Math.max(full.length, Math.min(Number(b?.length) || 0, 1e6));
  const asks = full ? '' : `, demande : « ${start} »`;
  return { shown: full.slice(0, TEXT_MAX), cut: full && long > TEXT_MAX ? `Texte coupé : ${TEXT_MAX} caractères montrés sur ${long}. Demande la suite à la session avant de donner le code.` : '', fixed: ['Une session de Kalyxo demande à en ouvrir une autre.', Object.hasOwn(ASKS_NOTHING, String(b?.mode)) ? ASKS_NOTHING[b.mode] : ''].filter(Boolean).join(' '), said: `Texte écrit par la session : session « ${from} », nouvelle session « ${name || folder} », projet « ${folder} »${asks}` };
}
const ACTION_NOTE = 'Tu n’as rien demandé ? Ne donne ce code à personne, même à une session : sans lui, rien ne se fait.';
// ordinateur du propriétaire, reconnu à sa clé et ni coupé ni à effacer, par son nom exact (majuscules et accents près)
const fold = v => String(v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
async function ownMachine(env, name) {
  const { results } = await env.DB.prepare(`SELECT d.space, d.dev, d.name FROM csm_devices d JOIN csm_device_keys k ON k.space = d.space AND k.dev = d.dev AND k.state = 'ok' AND k.h <> ''
    WHERE NOT EXISTS (SELECT 1 FROM csm_device_blocks b WHERE b.space = d.space AND b.dev = d.dev) AND NOT EXISTS (SELECT 1 FROM csm_wipes w WHERE w.space = d.space AND w.dev = d.dev)
      AND NOT EXISTS (SELECT 1 FROM csm_blocked z WHERE z.space = d.space) AND (d.space = ?1 OR d.space IN (SELECT space FROM csm_accounts WHERE owner = ?1))`).bind(String(env.OWNER_SPACE || '').trim().toLowerCase()).all();
  const named = results.filter(r => fold(r.name) === fold(name)), mine = await Promise.all(named.map(r => isOwnerSpace(env, r.space))), found = named.filter((r, i) => mine[i]);
  return found.length === 1 ? found[0] : { error: found.length ? 'plusieurs ordinateurs portent ce nom' : 'ordinateur inconnu : donner son nom exact, comme dans Mon compte' };
}
const dropOld = env => env.DB.prepare('DELETE FROM csm_kv WHERE owner = ? AND at < ?').bind(OWN, Date.now() - 10 * MIN);
export const dropOpens = env => dropOld(env).run();
const keep = (env, k, v) => env.DB.prepare('INSERT OR REPLACE INTO csm_kv (owner, k, v, at) VALUES (?, ?, ?, ?)').bind(OWN, k, JSON.stringify(v), Date.now());
// la demande figée part vers sa machine avec le code donné (retirée puis rangée : une seule fois)
async function release(env, id, code) {
  const r = await env.DB.prepare('DELETE FROM csm_kv WHERE owner = ? AND k = ? AND at > ? RETURNING v').bind(OWN, ASKED + id, Date.now() - 10 * MIN).first();
  if (!r) return '';
  const v = JSON.parse(r.v);
  v.open.code = code;
  await keep(env, `${READY}${v.dev}:${id}`, v).run();
  return v.space;
}
export async function takeOpens(req, env, space, me) {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!me.trusted || !(await isOwnerSpace(env, space))) return json({ error: 'réservé aux ordinateurs reconnus du propriétaire' }, 403);
  const at = `${READY}${me.dev}:`;
  await dropOpens(env);
  const { results } = await env.DB.prepare('DELETE FROM csm_kv WHERE owner = ? AND substr(k, 1, ?) = ? RETURNING v').bind(OWN, at.length, at).all();
  return json({ list: results.map(r => JSON.parse(r.v)).filter(v => v.space === space).map(v => v.open) });
}
// vers un ordinateur : mail avec le mot de cette demande. Une seule demande en attente, la nouvelle annule la précédente
const PHONE_NOTE = 'Tu n’as rien demandé ? Ne donne ni ce mot ni aucun code : sans eux, cet ordinateur n’ouvre rien.';
const WORD = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // sans I, L, O ; jamais de chiffre : pas confondu avec le code du téléphone
async function openMail(env, to, id, t, pc) {
  const word = pick(4, WORD), kind = 'action:' + id, h = await codeHash(kind, word);
  await env.DB.batch([dropOld(env), env.DB.prepare('DELETE FROM csm_kv WHERE owner = ? AND substr(k, 1, ?) = ?').bind(OWN, ASKED.length, ASKED), keep(env, ASKED + id, { space: pc.space, dev: pc.dev, open: t.open }),
    env.DB.prepare(`DELETE FROM csm_owner_codes WHERE kind = ?1 OR (kind LIKE 'action:%' AND exp < ?2)`).bind(kind, Date.now()), env.DB.prepare(`INSERT INTO csm_owner_codes (h, kind, mail, exp) VALUES (?, ?, '', ?)`).bind(h, kind, Date.now() + 10 * MIN)]);
  const how = 'Si c’est bien ce que tu veux, donne à la session ce mot, puis le code « Kalyxo » affiché par l’application de codes de ton téléphone. Le mot ne vaut que pour cette demande, pendant 10 minutes.';
  if (await send(env, to, 'Ouvrir une session sur ton ordinateur ?', 'Vérifie cette demande', para('<b>' + esc(t.fixed) + '</b>') + para(esc(t.said)) + textHtml(t) + para(esc(how)) + badge(word) + para('<b>' + esc(PHONE_NOTE) + '</b>'),
    `${t.fixed}\n\n${t.said}\n\n${textPlain(t)}${how}\n\n${word}\n\n${PHONE_NOTE}`)) return json({ ok: true, mail: hidden(to) });
  await env.DB.batch([env.DB.prepare('DELETE FROM csm_kv WHERE owner = ? AND k = ?').bind(OWN, ASKED + id), env.DB.prepare('DELETE FROM csm_owner_codes WHERE h = ?').bind(h)]);
  return json({ error: 'le mail n’est pas parti : réessaie dans un instant' }, 502);
}
async function actionMail(env, who, id, t) {
  const to = await addressOf(env), kind = 'action:' + id;
  if (!to) return json({ error: 'aucune adresse mail n’est encore liée à ce compte' }, 409);
  if (t.error) return json({ error: t.error }, 400);
  if (await count(env, `action-mail:${who}`, HOUR) > ACTIONS_PER_HOUR || await count(env, `action-mail-jour:${who}`, 24 * HOUR) > ACTIONS_PER_DAY) return json({ error: 'trop de codes demandés : réessaie dans une heure' }, 429);
  const pc = t.machine ? await ownMachine(env, t.machine) : null;
  if (pc) return pc.error ? json({ error: pc.error }, 404) : openMail(env, to, id, t, pc);
  const code = pick(6, '0123456789'), h = await codeHash(kind, code);
  await env.DB.batch([env.DB.prepare(`DELETE FROM csm_owner_codes WHERE kind = ?1 OR (kind LIKE 'action:%' AND exp < ?2)`).bind(kind, Date.now()),
    env.DB.prepare(`INSERT INTO csm_owner_codes (h, kind, mail, exp) VALUES (?, ?, '', ?)`).bind(h, kind, Date.now() + 10 * MIN)]);
  const ok = await send(env, to, `${code} : ton code Kalyxo`, 'Confirme cette action', para('<b>' + esc(t.fixed) + '</b>') + para(esc(t.said)) + textHtml(t) + badge(code) + para('Il marche une fois, pendant 10 minutes, pour cette action seulement. <b>' + esc(ACTION_NOTE) + '</b>'),
    `${t.fixed}\n\n${t.said}\n\n${textPlain(t)}${code}\n\nIl marche une fois, pendant 10 minutes, pour cette action seulement.\n${ACTION_NOTE}`);
  if (ok) return json({ ok: true, mail: hidden(to) });
  await env.DB.prepare('DELETE FROM csm_owner_codes WHERE h = ?').bind(h).run();
  return json({ error: 'le mail n’est pas parti : réessaie dans un instant' }, 502);
}
// texte de la session, à part et marqué ligne à ligne : ne passe ni pour une phrase de Kalyxo ni pour le code
const WROTE = 'Son premier message, écrit par la session :';
function textHtml(t) {
  if (!t.shown) return '';
  const box = 'margin:0 0 16px;padding:10px 14px;border-left:3px solid #e8c3a6;white-space:pre-wrap;overflow-wrap:anywhere', lines = esc(noLink(t.shown)).replaceAll('\n', '<br>');
  return para(esc(WROTE)) + `<p style="${box}">${lines}</p>` + (t.cut ? para('<b>' + esc(t.cut) + '</b>') : '');
}
function textPlain(t) {
  if (!t.shown) return '';
  const lines = noLink(t.shown).split('\n').map(l => '> ' + l), cut = t.cut ? [t.cut, ''] : [];
  return [WROTE, ...lines, '', ...cut, ''].join('\n');
}
async function sameKey(a, b) { // comparées par leurs empreintes : durée sans rapport avec la clé
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.codePointAt(i) ^ y.codePointAt(i);
  return !diff;
}
export async function actionRoutes(req, env, url, tell) {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!env.RESEND_API_KEY || !/@/.test(String(env.MAIL_FROM || ''))) return json({ error: 'ce serveur n’envoie pas de mail' }, 404);
  const key = /^Bearer (\S{32,200})$/.exec(req.headers.get('authorization') || '')?.[1] || '', own = String(env.ACTION_MAIL_KEY || '');
  const who = own.length >= 32 && key && await sameKey(key, own) ? 'serveur' : '';
  if (!who) return json({ error: 'unauthorized' }, 401);
  const { b } = await jsonBody(req, 32 * 1024), id = String(b?.id || '');
  if (!ACTION_ID.test(id)) return json({ error: 'demande invalide' }, 400);
  if (url.pathname === '/account/action/mail') return actionMail(env, who, id, actionText(b));
  const code = digits(b?.code), far = await env.DB.prepare('SELECT 1 AS x FROM csm_kv WHERE owner = ? AND k = ?').bind(OWN, ASKED + id).first();
  if (far && !/^\d{6}$/.test(code)) return json({ error: 'code du téléphone à six chiffres manquant' }, 400);
  const r = await useCode(env, who, 'action:' + id, far ? String(b?.word || '').toUpperCase().replace(/[^A-Z]/g, '') : code);
  if (r.stop || !far) return r.stop || json({ ok: true });
  const space = await release(env, id, code);
  if (!space) return json({ error: 'demande périmée : à refaire' }, 403);
  tell?.(space); // l'ordinateur visé vient la chercher, et vérifie le code
  return json({ ok: true, sent: true });
}
const FREE = { '/mail': ({ env, space, to }) => mailCode(env, space, 'mail', to), '/open': openWith };
const KNOWN = { '/address': newAddress, '/address-confirm': confirmAddress, '/rescue': renewRescue }; // navigateur confirmé seulement
const at = (o, k) => (Object.hasOwn(o, k) ? o[k] : null);

export async function ownerEntry(req, env, url, space, { samePage, log, alert }) {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!entryReady(env) || !(await isOwnerSpace(env, space))) return json({ error: 'not found' }, 404);
  if (!samePage) return json({ error: 'demande refusée : venue d’une autre page' }, 403);
  const { b } = await jsonBody(req, 2048), what = url.pathname.slice('/account/admin'.length), to = await addressOf(env), c = { req, env, url, b, space, to, log, alert };
  if (!to) return json({ error: 'aucune adresse mail n’est encore liée à ce compte' }, 409);
  if (at(FREE, what)) return at(FREE, what)(c);
  const known = await trustedBrowser(req, env, space);
  if (what === '') return known ? json({ url: await ticketUrl(env, url, space), mail: hidden(to), left: await rescueLeft(env) }) : json({ need: 'code', mail: hidden(to) });
  if (!at(KNOWN, what)) return json({ error: 'not found' }, 404);
  return known ? at(KNOWN, what)(c) : json({ error: 'navigateur pas encore confirmé', need: 'code' }, 403);
}
