// Espace en ligne pour une autre personne (Kalyxo hébergé, session-server/) : elle le demande depuis Mon compte, le propriétaire accepte ou
// refuse à la main dans l'administration. Rien ne se crée ici : la porte (index.js, gateAccount) apprend seulement si ce compte a une place, et
// un programme à part, sur le serveur (session-server/espaces.js), crée l'espace. Leur nombre est automatique : ce que le
// serveur annonce pouvoir tenir. PLACES_MAX : limite de sécurité posée par l'installation (personnes, propriétaire non compris) ; sans elle, rien n'existe. Ensuite tout reste éteint jusqu'à ce que le propriétaire allume l'interrupteur de
// l'administration (csm_online), ce qui demande que le programme du serveur se soit signalé et qu'il ait de la place.
// États : demande (attend l'accord), oui, non (refusée, ou retirée ensuite).
// Adresse : choisie par la personne (lea → lea.<domaine>), réservée dès la demande dans csm_place_names. Le domaine, les noms déjà pris par le
// serveur et l'état de l'enregistrement générique (*) viennent du programme du serveur : rien n'est écrit ici. Mails : fin de ce fichier.
import { count, oneByOne, plain } from './limits.js';
import { badge, button, esc, link, para, sendMail, steps } from './mail.js';
import { LINE } from './signup.js';

const DAY = 864e5, EXPIRES = 14 * DAY, AGAIN = 30 * DAY, WAITING_MAX = 20, IP_PER_DAY = 3, LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const placesMax = env => Math.min(50, Math.max(0, Math.trunc(Number(env.PLACES_MAX) || 0)));
// ---------------------------------------------------------------- réglage et signe de vie du serveur
export const NEED_MB = 1300; // une place (1 Go), plus une réserve pour le reste du serveur
const ALIVE = 10 * 60e3, HEX64 = /^[0-9a-f]{64}$/;
const read = async (env, k) => { try { const r = await env.DB.prepare('SELECT v, at FROM csm_online WHERE k = ?').bind(k).first(); return r ? { ...JSON.parse(r.v), at: r.at } : {}; } catch (e) { console.error('espaces en ligne :', e.message); return {}; } }; // table absente : éteint
const write = (env, k, v) => env.DB.prepare('INSERT INTO csm_online (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(k, JSON.stringify(v), Date.now()).run();
// nombre de personnes : ce que le programme du serveur annonce pouvoir tenir, jamais au-dessus de la limite de l'installation
const topOf = (env, v) => (Number.isInteger(v.top) ? Math.min(placesMax(env), Math.max(0, v.top)) : placesMax(env));
// { on, max } : interrupteur du propriétaire, nombre calculé. Une baisse n'enlève sa place à personne : elle arrête seulement les nouvelles demandes
export async function placesSetting(env) {
  if (!placesMax(env)) return { on: false, max: 0 };
  return { on: (await read(env, 'reglage')).on === true, max: topOf(env, await read(env, 'serveur')) };
}
// texte montré à la personne quand tout est pris, à l'écran comme en réponse du serveur
export const FULL = 'Places épuisées. Réessaie plus tard : une place peut se libérer.';
const TAKEN = "(SELECT COUNT(*) FROM csm_places WHERE state = 'oui')";
const takenOf = async env => (await env.DB.prepare(`SELECT ${TAKEN} AS n`).first())?.n || 0;
const freeOf = async (env, set) => Math.max(0, set.max - await takenOf(env));
export const placesOpen = async env => (await placesSetting(env)).on;
// montré à la personne : jamais la raison, qui ne regarde que le propriétaire
export const CLOSED = 'Indisponible pour le moment.';
// ce qui manque sur le serveur avant toute chose ; '' : rien
const notReady = (env, v) => {
  if (!placesMax(env) || !v.at) return 'Les programmes du serveur ne sont pas encore installés.';
  if (Date.now() - v.at > ALIVE) return 'Le programme du serveur ne donne plus signe de vie : regarde le service kalyxo-espaces.';
  if (!v.domain || v.wild === 'dns') return `Une seule fois, chez l’hébergeur de ton nom de domaine : ajoute un enregistrement de type A, nom « * », valeur ${v.ip || 'l’adresse IP de ce serveur'}, sans relais (« DNS seulement »). Ensuite chaque personne a son adresse${v.domain ? ' en .' + v.domain : ''} toute seule.`;
  if (v.wild === 'web') return 'Le serveur web n’est pas encore réglé pour créer les adresses tout seul : ajoute le bloc générique de Caddyfile.exemple.';
  return '';
};
// aucune place possible ; sans nombre annoncé, la mémoire libre décide
const hasRoom = v => (Number.isInteger(v.top) ? v.top > 0 : v.free >= NEED_MB);
const noRoom = v => (hasRoom(v) ? '' : `Ton serveur ne peut accueillir personne d’autre en ce moment : pas assez de mémoire ou de disque. Il reste ${Math.round(v.free || 0)} Mo de mémoire libre.`);
// pourquoi une nouvelle demande est impossible ; '' : elle peut
const cannot = (env, v) => notReady(env, v) || noRoom(v);
// pourquoi l'interrupteur ne peut pas être allumé. Des personnes déjà acceptées retrouvent leur espace même quand il n'y a plus de place pour d'autres
const offReason = async (env, v) => notReady(env, v) || (await takenOf(env) ? '' : noRoom(v));
export async function setPlaces(env, { on }) {
  if (on !== true && on !== false) return { status: 400, error: 'réglage incomplet' };
  if (on) { const why = await offReason(env, await read(env, 'serveur')); if (why) return { status: 409, error: why }; }
  await write(env, 'reglage', { on });
  return { ok: true, ...await placesSetting(env) };
}
// code court vu des deux côtés, à se confirmer de vive voix : le nom est écrit par la personne, il ne prouve rien
const shortCode = () => { const c = [...crypto.getRandomValues(new Uint8Array(32))].filter(x => x < 248).slice(0, 8).map(x => LETTERS[x % 31]).join(''); return `${c.slice(0, 4)}-${c.slice(4)}`; };
const row = (env, space) => env.DB.prepare('SELECT name, code, at, state, decided FROM csm_places WHERE space = ?').bind(space).first();
const hosts = async (env, space) => { const { results } = await env.DB.prepare('SELECT name, state, used FROM csm_place_names WHERE space = ?').bind(space).all(), of = s => results.find(r => r.state === s)?.name || ''; return { host: of('oui'), next: of('demande'), had: results.some(r => r.used) }; };

// ---------------------------------------------------------------- adresse choisie
const FREED = 90 * DAY; // nom libéré : gardé pour la même personne, puis de nouveau à prendre
// noms qui servent ou serviraient à tromper : service, connexion, argent, marques. Un mot suffit (« mon-login »), avec ou sans chiffres à la place des lettres
const RESERVED = new Set(`app admin administration administrateur compte comptes account accounts sync synchro dns status statut etat sessions session www web mail mails email smtp imap pop mx ns ns1 ns2 ftp ssh vpn
  autoconfig autodiscover webmail api cdn static assets img images docs doc aide help blog site home accueil test dev staging demo beta preview login logout connexion signin signup auth oauth sso id identite
  secours support securite security secure verification verify verif password motdepasse code codes token root system systeme server serveur service services officiel official team equipe contact info infos
  noreply postmaster hostmaster webmaster abuse paiement paiements payment pay facture factures billing boutique shop store banque bank paypal stripe creem anthropic claude openai chatgpt google gemini mistral
  apple microsoft github cloudflare ovh kalyxo memoire memory salon salons porte espace espaces invitation invitations cockpit localhost wpad isatap monespace claudeai claudecode`.split(/\s+/));
// refusés aussi au milieu d'un nom (« moncompte-lea ») : aucun prénom ne les contient
const INSIDE = ['kalyxo', 'anthropic', 'openai', 'chatgpt', 'paypal', 'compte', 'connexion'], LEET = { 0: 'o', 1: 'l', 3: 'e', 4: 'a', 5: 's', 7: 't' };
// même réponse pour un nom réservé et un nom pris : rien à apprendre sur les autres personnes
const TAKEN_HOST = 'Cette adresse n’est pas disponible.';
// chiffres de la fin retirés (« app2 »)
const bare = w => {
  let n = w.length; while (n && w[n - 1] >= '0' && w[n - 1] <= '9') { n--; }
  return w.slice(0, n);
};
// '' : nom acceptable ; sinon pourquoi, en clair
export function badHost(name, taken = []) {
  if (!/^[a-z0-9-]*$/.test(name)) return 'Lettres minuscules sans accent, chiffres et tirets seulement.';
  if (name.length < 3 || name.length > 30) return 'De 3 à 30 caractères.';
  if (/^-|-$|--/.test(name)) return 'Pas de tiret au début, à la fin, ni deux de suite.';
  if (/^[0-9-]+$/.test(name)) return 'Mets au moins une lettre.';
  const seen = [name, name.replace(/[013457]/g, c => LEET[c]), name.replace(/[013457]/g, c => (c === '1' ? 'i' : LEET[c]))], forms = [...seen, ...seen.map(f => f.replaceAll('rn', 'm'))], words = forms.flatMap(f => [...f.split('-'), f.replaceAll('-', '')]);
  return taken.includes(name) || words.some(w => RESERVED.has(w) || RESERVED.has(bare(w))) || forms.some(f => INSIDE.some(b => f.replaceAll('-', '').includes(b))) ? TAKEN_HOST : '';
}
// noms réservés par le propriétaire (sous-domaines qui existent ailleurs que dans la configuration de ce serveur)
const ownNames = async env => (await read(env, 'noms')).list || [];
export async function setNames(env, raw) {
  const list = [...new Set(String(raw ?? '').toLowerCase().split(/[\s,;]+/).filter(Boolean))];
  if (list.length > 300 || list.some(x => !/^[a-z0-9_-]{1,63}$/.test(x))) return { status: 400, error: 'des noms seulement, séparés par des virgules (« blog, boutique »), sans le domaine' };
  await write(env, 'noms', { list }); return { ok: true, names: list };
}
const clean = v => String(v ?? '').trim().toLowerCase().slice(0, 64);
const takenBy = (env, name, space) => env.DB.prepare("SELECT 1 AS x FROM csm_place_names WHERE name = ?1 AND (space <> ?2 OR state <> 'libre')").bind(name, space).first();
export async function hostFree(env, space, raw) {
  const name = clean(raw), why = badHost(name, [...(await read(env, 'serveur')).taken || [], ...await ownNames(env)]);
  return why || (await takenBy(env, name, space) ? TAKEN_HOST : '');
}
// demandes sans réponse et refus anciens oubliés ; noms : jamais servi, oublié avec sa demande ; servi, gardé 90 jours
async function sweep(env) {
  const now = Date.now(), LIVE = "EXISTS (SELECT 1 FROM csm_places p WHERE p.space = csm_place_names.space AND p.state IN ('demande', 'oui'))";
  await env.DB.batch([
    env.DB.prepare("DELETE FROM csm_places WHERE (state = 'demande' AND at < ?1) OR (state = 'non' AND decided < ?2)").bind(now - EXPIRES, now - AGAIN),
    env.DB.prepare(`DELETE FROM csm_place_names WHERE used = 0 AND (NOT ${LIVE} OR at < ?1)`).bind(now - EXPIRES),
    env.DB.prepare(`UPDATE csm_place_names SET state = 'libre', freed = ?1 WHERE state <> 'libre' AND (NOT ${LIVE} OR (state = 'demande' AND at < ?2))`).bind(now, now - EXPIRES),
    env.DB.prepare("DELETE FROM csm_place_names WHERE state = 'libre' AND freed < ?1").bind(now - FREED),
    // adresse mail : ne sert qu'à l'espace en ligne, donc s'en va avec lui (une fois le dernier mail parti ou abandonné)
    env.DB.prepare('DELETE FROM csm_place_mail WHERE at < ?1 AND NOT EXISTS (SELECT 1 FROM csm_places p WHERE p.space = csm_place_mail.space) AND NOT EXISTS (SELECT 1 FROM csm_place_news n WHERE n.space = csm_place_mail.space AND n.sent = 0)').bind(now - DAY),
    // adresse jamais confirmée : oubliée avec son code
    env.DB.prepare("UPDATE csm_place_mail SET next = '', h = '' WHERE next <> '' AND exp < ?").bind(now),
    // mail parti : trace gardée tant que la place existe, pour ne jamais le renvoyer
    env.DB.prepare('DELETE FROM csm_place_news WHERE at < ?1 AND NOT EXISTS (SELECT 1 FROM csm_places p WHERE p.space = csm_place_news.space)').bind(now - AGAIN),
  ]);
}
// nom réservé pour cette personne, dans la même transaction que le reste : libre, ou le sien d'avant. Un seul demandé à la fois
const reserve = (env, space, name, at, cond = '1', ...more) => env.DB.prepare(`INSERT INTO csm_place_names (name, space, state, used, at, freed) SELECT ?1, ?2, 'demande', 0, ?3, 0 WHERE ${cond} AND NOT EXISTS (SELECT 1 FROM csm_place_names WHERE space = ?2 AND state = 'demande')
  ON CONFLICT(name) DO UPDATE SET state = 'demande', at = excluded.at, freed = 0 WHERE csm_place_names.space = excluded.space AND csm_place_names.state = 'libre'`).bind(name, space, at, ...more);
const HELD = "EXISTS (SELECT 1 FROM csm_place_names n WHERE n.name = ?1 AND n.space = ?2 AND n.state = 'demande' AND n.at = ?3)";

// repère d'une place pour le programme du serveur : tiré de la demande, il ne change pas quand la personne change de code de synchro
const refOf = async r => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`place:${r.code}:${r.at}`)))].slice(0, 12).map(x => x.toString(16).padStart(2, '0')).join('');
const stateOn = (server, ref) => (Array.isArray(server.spaces) ? server.spaces.find(s => s.ref === ref) : null) || {};

// code préparé et pas encore en service, ou déjà remplacé : la place se demande avec le code du compte, sinon un refus se contournerait. '' : rien à dire
async function wrongCode(env, space) {
  const a = await env.DB.prepare('SELECT prev, replaced FROM csm_accounts WHERE space = ?').bind(space).first();
  if (a?.replaced) return 'ce code de synchro a été remplacé : entre avec le nouveau';
  return a?.prev ? 'ce nouveau code de synchro n’est pas encore en service : ouvre d’abord Kalyxo avec lui sur ton ordinateur' : '';
}
// Mon compte. undefined : fonction jamais installée, pas de carte. state :
// '' (à activer, s'il reste des places), indisponible, demande, preparation, pret, erreur, ferme (accordée puis option éteinte), non (refusée ; was : retirée)
export async function placeSeen(env, space) {
  if (!placesMax(env)) return undefined;
  const set = await placesSetting(env), v = await read(env, 'serveur'), p = await placeOf(env, space, v), open = set.on && !cannot(env, v);
  if (p.state === 'oui') return { ...p, state: set.on ? p.now : 'ferme' };
  if (p.state === 'demande') return { ...p, ...(open ? {} : { waits: true }) };
  if (p.state) return p;
  if (!open || await wrongCode(env, space)) return { state: 'indisponible' };
  return { state: '', left: await freeOf(env, set), domain: v.domain, ...(mailReady(env) ? { mail: hidden(await mailOf(env, space)) } : {}) };
}
const progress = (s, ready) => {
  if (ready) { return 'pret'; }
  return s.state === 'erreur' ? 'erreur' : 'preparation';
};
// { state: '' | 'demande' | 'oui' | 'non', code, name, at, host, next, again, now }
export async function placeOf(env, space, server) {
  await sweep(env);
  const r = await row(env, space); if (!r) return { state: '' };
  const h = await hosts(env, space), v = server || await read(env, 'serveur'), full = n => (n && v.domain ? `${n}.${v.domain}` : n), out = { state: r.state, name: r.name, at: r.at };
  if (r.state === 'demande') return { ...out, code: r.code, host: full(h.next) };
  if (r.state === 'non') return { ...out, again: r.decided + AGAIN, ...(h.had ? { was: true } : {}) };
  const s = stateOn(v, await refOf(r)), ready = s.state === 'pret' && s.host === h.host;
  return { ...out, host: full(h.host), next: full(h.next), domain: v.domain, now: progress(s, ready), ready };
}
const no409 = error => ({ status: 409, error });
const REFUSED = 'demande déjà refusée : tu pourras en refaire une plus tard';
// → { ok, place, fresh } ou { status, error }. Demandée deux fois : la même, avec le même code
export async function askPlace(env, space, { name, host, ip, owner }) {
  if (!placesMax(env)) return { status: 404, error: 'pas de place proposée sur ce serveur' };
  if (owner) return { status: 409, error: 'tu as déjà ton propre espace en ligne' };
  const old = await wrongCode(env, space); if (old) return { status: 409, error: old };
  const set = await placesSetting(env), had = await placeOf(env, space);
  if (!set.on || (had.state !== 'oui' && cannot(env, await read(env, 'serveur')))) return { status: 409, error: CLOSED };
  if (had.state === 'oui') return changeHost(env, space, host, ip);
  if (had.state === 'non') return { status: 409, error: REFUSED };
  if (had.state) return { ok: true, place: had, fresh: false };
  return newPlace(env, space, set, { name, host, ip });
}
async function newPlace(env, space, set, { name, host, ip }) {
  if (!await freeOf(env, set)) return { status: 409, error: FULL };
  const who = plain(name).trim().slice(0, 40), wish = clean(host);
  if (!who) return { status: 400, error: 'écris ton nom, pour que la personne qui gère le serveur te reconnaisse' };
  const no = await hostFree(env, space, wish); if (no) return { status: 409, error: no };
  if (mailReady(env) && !await mailOf(env, space)) return { status: 409, error: 'confirme d’abord ton adresse mail' };
  if (await count(env, `place:${ip}`, DAY) > IP_PER_DAY) return { status: 429, error: 'trop de demandes aujourd’hui : réessaie demain' };
  // nom réservé, limites et demande dans la même transaction : des demandes lancées ensemble ne passent pas à travers. Une demande en attente ne
  // prend pas de place : le compte final se fait à l'accord, de la même façon
  const at = Date.now(), room = `(SELECT COUNT(*) FROM csm_places WHERE state = 'demande') < ?4 AND ${TAKEN} < ?5 AND NOT EXISTS (SELECT 1 FROM csm_places WHERE space = ?2)`;
  const [, r] = await env.DB.batch([reserve(env, space, wish, at, room, WAITING_MAX, set.max),
    env.DB.prepare(`INSERT INTO csm_places (space, name, code, at, state, decided) SELECT ?2, ?6, ?7, ?3, 'demande', 0 WHERE ${HELD} AND ${room} ON CONFLICT(space) DO NOTHING`).bind(wish, space, at, WAITING_MAX, set.max, who, shortCode())]);
  const place = await placeOf(env, space);
  if (place.state) return { ok: true, place, fresh: !!r.meta?.changes };
  if (!await freeOf(env, set)) return { status: 409, error: FULL };
  return await takenBy(env, wish, space) ? { status: 409, error: TAKEN_HOST } : { status: 503, error: 'trop de demandes en attente : réessaie plus tard' };
}
// personne déjà acceptée : autre adresse, qui attend elle aussi l'accord. L'ancienne marche jusque-là
async function changeHost(env, space, host, ip) {
  const wish = clean(host), now = await placeOf(env, space);
  if (now.next) return { ok: true, place: now, fresh: false };
  const no = await hostFree(env, space, wish); if (no) return { status: 409, error: no };
  if (await count(env, `place:${ip}`, DAY) > IP_PER_DAY) return { status: 429, error: 'trop de demandes aujourd’hui : réessaie demain' };
  const r = await reserve(env, space, wish, Date.now(), "EXISTS (SELECT 1 FROM csm_places WHERE space = ?2 AND state = 'oui')").run();
  return r.meta?.changes ? { ok: true, place: await placeOf(env, space), fresh: true, change: true } : { status: 409, error: TAKEN_HOST };
}
// nom demandé rendu : oublié s'il n'a jamais servi, sinon de nouveau gardé 90 jours
const drop = (env, space) => [env.DB.prepare("DELETE FROM csm_place_names WHERE space = ? AND state = 'demande' AND used = 0").bind(space), env.DB.prepare("UPDATE csm_place_names SET state = 'libre', freed = ?2 WHERE space = ?1 AND state = 'demande'").bind(space, Date.now())];
export const cancelPlace = (env, space) => env.DB.batch([env.DB.prepare("DELETE FROM csm_places WHERE space = ? AND state = 'demande'").bind(space), ...drop(env, space)]);

// administration : demandes et personnes acceptées
const mailState = m => {
  if (m.sent) { return m.sent > 0 ? 'parti' : 'échec'; }
  return m.tries ? 'reprise' : 'en cours';
};
const dnsState = (v, name) => {
  if (!name) { return ''; }
  if ((v.away || []).includes(name)) { return 'ailleurs'; }
  return (v.clear || []).includes(name) ? 'ok' : 'attente';
};
const spaceState = (own, host) => ({ space_state: own.state === 'pret' && own.host !== host ? 'attente' : own.state || '', error: own.error || '' });
async function personOf(env, v, r) {
  const yes = r.state === 'oui', own = yes ? stateOn(v, await refOf(r)) : {}, h = await hosts(env, r.space), m = await env.DB.prepare('SELECT kind, sent, tries FROM csm_place_news WHERE space = ? ORDER BY at DESC LIMIT 1').bind(r.space).first();
  return { ...r, code: r.state === 'demande' ? r.code : '', host: h.host || h.next, next: h.host ? h.next : '', dns: dnsState(v, h.next), mail: hidden(await mailOf(env, r.space)), ...(m ? { news: { kind: m.kind, state: mailState(m) } } : {}), ...(yes ? spaceState(own, h.host) : {}) };
}
export async function placesList(env) {
  await sweep(env);
  const { results } = await env.DB.prepare("SELECT space, name, code, at, state, decided FROM csm_places WHERE state IN ('demande', 'oui') ORDER BY state = 'oui', at").all();
  const set = await placesSetting(env), v = await read(env, 'serveur'), list = await Promise.all(results.map(r => personOf(env, v, r)));
  const used = results.filter(r => r.state === 'oui').length;
  // mails de refus ou de retrait qui ne partent pas : la personne n'est plus dans la liste
  const lost = (await env.DB.prepare("SELECT n.space, n.kind, p.name FROM csm_place_news n JOIN csm_places p ON p.space = n.space AND p.state = 'non' WHERE n.sent = -1 AND n.kind <> 'pret' LIMIT 20").all()).results;
  return { ...set, used, left: Math.max(0, set.max - used), waiting: list.filter(x => x.state === 'demande' || x.next).length, list, lost, names: await ownNames(env), mails: mailReady(env), domain: v.domain || '', why: await offReason(env, v), need: NEED_MB, ...(v.at ? { server: { seen: v.at, free: v.free || 0, total: v.total || 0, kept: Array.isArray(v.kept) ? v.kept : [] } } : {}) };
}
const changed = r => !!r.meta?.changes, STALE = 'la demande a changé depuis l’affichage : relis', GONE = 'cette demande n’attend plus';
// refus d'une demande, ou retrait d'une personne acceptée
async function closePlace(env, space, no) {
  const now = Date.now(), [r] = await env.DB.batch([env.DB.prepare("UPDATE csm_places SET state = 'non', decided = ?2 WHERE space = ?1 AND state = ?3").bind(space, now, no ? 'demande' : 'oui'),
    env.DB.prepare("INSERT INTO csm_place_news (space, kind, mark, host, at, due) SELECT space, ?2, ?4, '', ?3, 0 FROM csm_places WHERE space = ?1 AND state = 'non' AND decided = ?3 ON CONFLICT DO NOTHING").bind(space, no ? 'refus' : 'retrait', now, String(now))]);
  if (!changed(r)) return no409(no ? GONE : 'cette personne n’a pas d’espace');
  await sweep(env); return { ok: true };
}
async function mailAgain(env, space) {
  const r = await env.DB.prepare('UPDATE csm_place_news SET sent = 0, tries = 0, due = 0 WHERE space = ? AND sent = -1').bind(space).run();
  return changed(r) ? { ok: true } : no409('aucun mail à renvoyer');
}
async function refuseHost(env, space) {
  const ok = (await row(env, space))?.state === 'oui' && (await env.DB.batch(drop(env, space))).some(changed);
  return ok ? { ok: true } : no409(GONE);
}
// autre adresse d'une personne acceptée ; host : celle qui est affichée
async function acceptHost(env, space, host) {
  const ok = "EXISTS (SELECT 1 FROM csm_place_names d WHERE d.space = ?1 AND d.state = 'demande' AND d.name = ?2) AND EXISTS (SELECT 1 FROM csm_places p WHERE p.space = ?1 AND p.state = 'oui')";
  const [, r] = await env.DB.batch([env.DB.prepare(`UPDATE csm_place_names SET state = 'libre', freed = ?3 WHERE space = ?1 AND state = 'oui' AND ${ok}`).bind(space, host, Date.now()),
    env.DB.prepare(`UPDATE csm_place_names SET state = 'oui', used = 1 WHERE space = ?1 AND state = 'demande' AND name = ?2 AND ${ok}`).bind(space, host)]);
  return changed(r) ? { ok: true } : no409(STALE);
}
// next : nom demandé, que le DNS vient de vérifier. Celui-là et pas un autre
async function acceptPlace(env, space, code, next, max) {
  const now = Date.now(), [r] = await env.DB.batch([env.DB.prepare(`UPDATE csm_places SET state = 'oui', decided = ?2 WHERE space = ?1 AND state = 'demande' AND code = ?3 AND ${TAKEN} < ?4
    AND EXISTS (SELECT 1 FROM csm_place_names n WHERE n.space = ?1 AND n.state = 'demande' AND n.name = ?5)`).bind(space, now, code, max, next),
    env.DB.prepare("UPDATE csm_place_names SET state = 'oui', used = 1 WHERE space = ?1 AND state = 'demande' AND name = ?3 AND EXISTS (SELECT 1 FROM csm_places p WHERE p.space = ?1 AND p.state = 'oui' AND p.decided = ?2)").bind(space, now, next)]);
  if (changed(r)) return { ok: true };
  const x = await row(env, space); if (x?.state !== 'demande') return no409(GONE);
  const same = next && x.code === code && (await hosts(env, space)).next === next;
  return no409(same ? 'plus de place libre : retire d’abord quelqu’un, ou donne plus de mémoire ou de disque au serveur' : STALE);
}
// action : oui (avec le code affiché : c'est bien cette demande-là), non, retirer ; nom-oui, nom-non (host : l'adresse affichée) ; mail (renvoyer)
export async function decidePlace(env, space, action, code, host) {
  const set = await placesSetting(env); await sweep(env);
  if (action === 'non' || action === 'retirer') return closePlace(env, space, action === 'non');
  if (action === 'mail') return mailAgain(env, space);
  if (action === 'nom-non') return refuseHost(env, space);
  if (action !== 'oui' && action !== 'nom-oui') return { status: 400, error: 'action inconnue' };
  if (!set.on) return no409('allume d’abord les espaces en ligne');
  // le serveur a posé la question au DNS : ce nom ne doit répondre que par l'adresse générique
  const { next } = await hosts(env, space), dns = dnsState(await read(env, 'serveur'), next);
  if (dns === 'ailleurs') return no409('cette adresse mène déjà ailleurs : refuse la demande, la personne en choisira une autre');
  if (dns === 'attente') return no409('le serveur vérifie encore cette adresse : réessaie dans une minute');
  if (action === 'nom-oui') return acceptHost(env, space, String(host || ''));
  return next && host && host !== next ? no409(STALE) : acceptPlace(env, space, String(code || ''), next, set.max);
}
// pour la porte : ce compte a-t-il une place acceptée ? Interrupteur éteint : non, donc ses accès se ferment ; rien n'est effacé
export const hasPlace = async (env, space) => await placesOpen(env) && (await row(env, space))?.state === 'oui';
// compte sur le point d'être supprimé : ce qui en restera sur le disque du serveur, à dire au propriétaire. '' : il n'a jamais eu d'espace
export async function spaceLeft(env, space) {
  const r = await env.DB.prepare("SELECT name FROM csm_place_names WHERE space = ? AND used = 1 ORDER BY state = 'oui' DESC, freed DESC LIMIT 1").bind(space).first(); if (!r) return '';
  const { domain } = await read(env, 'serveur'); return domain ? `${r.name}.${domain}` : r.name;
}
// compte supprimé : place, adresse mail et mails en attente effacés ; son nom, s'il a servi, reste réservé 90 jours
export const forgetPlace = (env, space) => [...['csm_places', 'csm_place_mail', 'csm_place_news'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE space = ?`).bind(space)),
  env.DB.prepare('DELETE FROM csm_place_names WHERE space = ? AND used = 0').bind(space), env.DB.prepare("UPDATE csm_place_names SET state = 'libre', freed = ?2 WHERE space = ?1 AND state <> 'libre'").bind(space, Date.now())];
// changement de code, ou son annulation : tout suit. where : condition sur la colonne space ; args : ses paramètres, le nouvel espace en premier.
// La place qui arrive remplace celle du nouvel espace, donc ses noms aussi : jamais servi, oublié ; servi, gardé 90 jours. Sinon le compte en aurait deux
export const movePlace = (env, where, ...args) => {
  const comes = `space = ?1 AND EXISTS (SELECT 1 FROM csm_places WHERE ${where})`;
  return [`DELETE FROM csm_place_names WHERE state = 'demande' AND used = 0 AND ${comes}`, `UPDATE csm_place_names SET state = 'libre', freed = ${Date.now()} WHERE state <> 'libre' AND ${comes}`,
    ...['csm_places', 'csm_place_mail', 'csm_place_news', 'csm_place_names'].map(t => `UPDATE OR REPLACE ${t} SET space = ?1 WHERE ${where}`)].map(q => env.DB.prepare(q).bind(...args));
};

// programme du serveur (session-server/espaces.js), reconnu à sa clé (PLACES_KEY, 32 caractères au moins) : il donne son état et reçoit les places
// à tenir ouvertes. Il revérifie chaque compte auprès de /porte/compte avant de créer quoi que ce soit
const digest = async v => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
export async function serverKnown(env, req) {
  const key = String(env.PLACES_KEY || ''), given = /^Bearer (\S{32,200})$/.exec(req.headers.get('authorization') || '')?.[1] || '';
  if (key.length < 32 || !given) return false;
  const [a, b] = await Promise.all([digest(key), digest(given)]); let d = 0; for (let i = 0; i < 32; i++) d |= a[i] ^ b[i];
  return d === 0;
}
const mb = v => Math.max(0, Math.min(1e7, Math.trunc(Number(v) || 0))), LABEL = /^[a-z0-9_-]{1,63}$/, labels = l => (Array.isArray(l) ? l : []).filter(x => LABEL.test(x)).slice(0, 300);
export async function serverReport(env, b) {
  const spaces = (Array.isArray(b?.spaces) ? b.spaces : []).slice(0, 50).filter(s => /^[0-9a-f]{24}$/.test(s?.ref)).map(s => ({ ref: s.ref, state: ['pret', 'attente', 'certificat', 'erreur', 'ferme'].includes(s.state) ? s.state : 'attente', host: LABEL.test(s.host) ? s.host : '', error: plain(s.error || '').slice(0, 200) }));
  const kept = (Array.isArray(b?.kept) ? b.kept : []).slice(0, 50).filter(k => Number.isInteger(k?.n) && k.n > 0 && k.since > 0).map(k => ({ n: k.n, since: Number(k.since), ...(k.stuck === true ? { stuck: true } : {}) })); // espaces fermés dont les données restent
  await write(env, 'serveur', { free: mb(b?.free), total: mb(b?.total), kept, spaces, ...(Number.isInteger(b?.top) && b.top >= 0 ? { top: Math.min(50, b.top) } : {}),
    domain: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(b?.domain) ? b.domain : '', ip: /^[0-9.]{7,15}$/.test(b?.ip) ? b.ip : '', wild: ['', 'web'].includes(b?.wild) ? b.wild : 'dns', taken: labels(b?.taken), away: labels(b?.away), clear: labels(b?.clear) });
  const set = await placesSetting(env); if (!set.on) return { on: false, max: set.max, list: [] };
  const { results } = await env.DB.prepare("SELECT p.space, p.code, p.at, n.name AS host FROM (SELECT * FROM csm_places WHERE state = 'oui' ORDER BY decided, space LIMIT ?) p JOIN csm_place_names n ON n.space = p.space AND n.state = 'oui' ORDER BY p.decided, p.space").bind(placesMax(env)).all(); // un nombre qui baisse ne retire personne ; la limite compte des personnes, jamais des noms
  const list = await Promise.all(results.filter(r => HEX64.test(r.space)).map(async r => ({ space: r.space, ref: await refOf(r), host: r.host })));
  // espace qui répond vraiment, à l'adresse demandée : le mail part, une fois par adresse et par accord
  await oneByOne(list.filter(x => spaces.some(s => s.ref === x.ref && s.state === 'pret' && s.host === x.host)), x => env.DB.prepare("INSERT INTO csm_place_news (space, kind, mark, host, at, due) VALUES (?1, 'pret', ?2, ?3, ?4, 0) ON CONFLICT DO NOTHING").bind(x.space, `${x.ref}:${x.host}`, x.host, Date.now()).run());
  // noms demandés : le serveur regarde s'ils mènent déjà ailleurs
  const wish = (await env.DB.prepare("SELECT name FROM csm_place_names WHERE state = 'demande' LIMIT 50").all()).results.map(r => r.name);
  return { on: true, max: set.max, wish, list };
}

// ---------------------------------------------------------------- mails à la personne
// Prêt, refus ou retrait, à une adresse confirmée par un code, et à rien d'autre. Un envoi raté se rejoue et ne retient jamais le reste.
const MAIL = /^[^\s@<>"',;]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i, MIN = 60e3, HOUR = 60 * MIN, WAIT = [2, 5, 15, 60, 180, 360].map(m => m * MIN);
export const mailReady = env => !!env.RESEND_API_KEY && /@/.test(String(env.MAIL_FROM || ''));
const hidden = m => String(m || '').replace(/^(.)[^@]*/, '$1•••');
// adresse confirmée ici, sinon celle de l'abonnement : la personne y a reçu le code qui a ouvert son compte
export async function mailOf(env, space) {
  const r = await env.DB.prepare(`SELECT COALESCE((SELECT NULLIF(mail, '') FROM csm_place_mail WHERE space = ?1), (SELECT b.email FROM csm_billing b JOIN csm_invitations i ON i.id = b.invite JOIN csm_billing_mail m ON m.sub = b.sub AND m.sent > 0 WHERE i.used IS NOT NULL AND ${LINE('i.space')} = ${LINE('?1')} ORDER BY b.at DESC LIMIT 1), '') AS mail`).bind(space).first();
  return MAIL.test(r?.mail || '') ? r.mail : '';
}
const hexOf = b => [...b].map(x => x.toString(16).padStart(2, '0')).join(''), codeHash = async (space, code) => hexOf(await digest(`csm-place|${space}|${code}`));
const digits = () => { let out = ''; while (out.length < 6) { for (const x of crypto.getRandomValues(new Uint8Array(12))) { if (x < 250 && out.length < 6) { out += x % 10; } } }
  return out; };
// code envoyé à l'adresse à confirmer : seulement si une demande peut suivre. Borné par compte, par visiteur, par adresse visée (jamais une boîte inondée
// par plusieurs comptes) et en tout : le même envoi de mails sert aux codes d'entrée de l'administration
const MAILS_PER_DAY = 40;
// '' : un code peut partir ; sinon pourquoi
async function whyNoCode(env, space) {
  const set = await placesSetting(env), had = (await placeOf(env, space)).state;
  if (!set.on || cannot(env, await read(env, 'serveur'))) return CLOSED;
  const old = await wrongCode(env, space); if (old) return old;
  if (had) return had === 'non' ? REFUSED : 'demande déjà faite : rien à confirmer';
  return await freeOf(env, set) ? '' : FULL;
}
// compteurs dans l'ordre, arrêtés au premier dépassé : une demande refusée n'use pas le compteur commun
const tooMany = (env, rules) => rules.reduce(async (before, [k, ms, max]) => await before || await count(env, k, ms) > max, false);
export async function askMail(env, space, raw, ip) {
  const mail = String(raw || '').trim().slice(0, 200); if (!mailReady(env)) return { status: 404, error: 'pas de mail sur ce serveur' };
  if (!MAIL.test(mail)) return { status: 400, error: 'adresse mail invalide' };
  const no = await whyNoCode(env, space); if (no) return no409(no);
  const to = hexOf((await digest('csm-place-vers|' + mail.toLowerCase())).slice(0, 12));
  if (await tooMany(env, [[`place-mail:${space}`, HOUR, 5], [`place-mail-jour:${space}`, DAY, 10], [`place-mail-ip:${ip}`, DAY, 15], [`place-mail-vers:${to}`, DAY, 5], ['place-mail-tout', DAY, MAILS_PER_DAY]])) return { status: 429, error: 'trop de codes demandés : réessaie plus tard' };
  const code = digits();
  await env.DB.prepare("INSERT INTO csm_place_mail (space, mail, next, h, exp, tries, at) VALUES (?1, '', ?2, ?3, ?4, 0, ?5) ON CONFLICT(space) DO UPDATE SET next = excluded.next, h = excluded.h, exp = excluded.exp, tries = 0, at = excluded.at").bind(space, mail, await codeHash(space, code), Date.now() + 10 * MIN, Date.now()).run();
  const why = 'Ce code confirme ton adresse mail pour ton Kalyxo en ligne.', s = await sendMail(env, { to: mail, subject: `${code} : ton code Kalyxo`, title: 'Ton code Kalyxo', inner: para(esc(why)) + badge(code) + para('Il marche une fois, pendant 10 minutes. <b>Tu n’as rien demandé ?</b> Ignore ce mail : sans ce code, rien ne sera envoyé à cette adresse.'),
    text: `${why}\n\n${code}\n\nIl marche une fois, pendant 10 minutes.\nTu n'as rien demandé ? Ignore ce mail : sans ce code, rien ne sera envoyé à cette adresse.` });
  return s >= 200 && s < 300 ? { ok: true, mail: hidden(mail) } : { status: 502, error: 'le mail n’est pas parti : réessaie dans un instant' };
}
export async function confirmMail(env, space, code) {
  const t = await env.DB.prepare('UPDATE csm_place_mail SET tries = tries + 1 WHERE space = ? AND exp > ? RETURNING tries').bind(space, Date.now()).first(); // compté avant la vérification
  if (t && t.tries > 5) return { status: 429, error: 'trop d’essais sur ce code : demande-en un nouveau' };
  const r = await env.DB.prepare("UPDATE csm_place_mail SET mail = next, next = '', h = '', exp = 0, tries = 0 WHERE space = ?1 AND h = ?2 AND h <> '' AND exp > ?3").bind(space, await codeHash(space, String(code || '').replace(/\D/g, '')), Date.now()).run();
  return r.meta?.changes ? { ok: true, mail: hidden(await mailOf(env, space)) } : { status: 403, error: 'code faux ou périmé' };
}
// texte de chaque mail ; aucun code de synchro, billet ou lien qui connecte
export function letter(env, v, { kind, host, name }) {
  const contact = MAIL.test(String(env.SIGNUP_CONTACT || '')) ? String(env.SIGNUP_CONTACT) : '', who = contact && ` (${contact})`, hi = `Bonjour ${name},`;
  const html = p => {
    if (p.list) { return steps(p.list.map(esc)); }
    return p.url ? button(p.url, p.label) + para(link(p.url, p.url.replace('https://', ''))) : para(esc(p));
  }, text = p => (p.list ? p.list.map((x, i) => `${i + 1}. ${x}`).join('\n') : p.url || p);
  const both = (subject, title, parts) => ({ subject, title, inner: parts.map(html).join(''), text: parts.map(text).join('\n\n') });
  if (kind === 'refus') return both('Ta demande de Kalyxo en ligne', 'Ta demande n’a pas été acceptée', [hi, 'La personne qui gère le serveur n’a pas accepté ta demande de Kalyxo en ligne. Rien n’a été créé.', 'Ta synchro et tes ordinateurs marchent comme avant. Une question ? Parles-en-lui directement.']);
  if (kind === 'retrait') return both('Ton Kalyxo en ligne est fermé', 'Ton espace en ligne est fermé', [hi, 'La personne qui gère le serveur a fermé ton espace en ligne. Tes données n’y sont pas effacées pour l’instant : si tu en as besoin, demande-les-lui.', 'Ta synchro et tes ordinateurs marchent comme avant.']);
  return both('Ton Kalyxo en ligne est prêt', 'Ton Kalyxo en ligne est prêt', [hi, 'Tes sessions Claude peuvent maintenant tourner ordinateurs éteints, dans un espace à toi :', { url: `https://${host}.${v.domain}`, label: 'Ouvrir mon espace' },
    'Tu y entres avec ton code de synchro, sans autre mot de passe. Si tu n’es pas déjà connecté, la page Mon compte te le demande, puis te ramène à ton espace. Ne le donne à personne : nous ne te le demanderons jamais par mail.', 'Pour commencer :',
    { list: ['Ouvre ton espace, avec ce lien ou le bouton « Ouvrir » de Mon compte.', 'Connecte ton propre compte Claude : Kalyxo te le propose à la première session.', 'Depuis ton ordinateur, « Continuer sur le serveur » y envoie une session.'] },
    'Les limites : environ deux sessions à la fois et 10 Go de fichiers. L’espace s’endort après 30 minutes sans activité et se réveille quand tu l’ouvres.', `Ce serveur est géré par la personne qui a accepté ta demande${who}. Elle peut techniquement lire ce qu’il contient.`]);
}
// un mail en attente. Chaque essai est réservé avant l'appel : deux passages ensemble n'envoient qu'une fois ; même clé de reprise à chaque essai
const THIS_NEWS = 'WHERE space = ? AND kind = ? AND mark = ?', sentOk = s => s >= 200 && s < 300, passing = s => s === 0 || s === 409 || s === 429 || s >= 500;
// à qui l'envoyer ; null : plus d'actualité, ou pas d'adresse
async function readerOf(env, n) {
  const p = await row(env, n.space), to = mailReady(env) ? await mailOf(env, n.space) : '', h = await hosts(env, n.space), ready = n.kind === 'pret';
  if (!p || !to || p.state !== (ready ? 'oui' : 'non')) return null;
  return ready && h.host !== n.host ? null : { name: p.name, to };
}
async function sendNews(env, n, now, log, alert) {
  const id = [n.space, n.kind, n.mark], set = (sql, ...a) => env.DB.prepare(`UPDATE csm_place_news SET ${sql} ${THIS_NEWS} AND sent = 0`).bind(...a, ...id).run();
  const who = await readerOf(env, n); if (!who) { await env.DB.prepare(`DELETE FROM csm_place_news ${THIS_NEWS}`).bind(...id).run(); return; }
  if (!changed(await env.DB.prepare(`UPDATE csm_place_news SET tries = tries + 1, due = ? ${THIS_NEWS} AND sent = 0 AND tries = ?`).bind(now + WAIT[Math.min(n.tries, WAIT.length - 1)], ...id, n.tries).run())) return;
  const key = (await codeHash(n.space, n.kind + n.mark)).slice(0, 32), s = await sendMail(env, { to: who.to, ...letter(env, await read(env, 'serveur'), { ...n, name: who.name }), key: `kalyxo-place-${key}` });
  if (sentOk(s)) { await set('sent = ?', Date.now()); log(`espace en ligne : mail « ${n.kind} » envoyé`, n.space); return; }
  if (n.tries + 1 < WAIT.length && passing(s)) return; // passager : repris plus tard
  await set('sent = -1'); log(`espace en ligne : mail « ${n.kind} » non envoyé (réponse ${s || 'absente'})`, n.space);
  alert(`le mail à ${plain(who.name)} pour son Kalyxo en ligne n’est pas parti : à renvoyer depuis l’administration, Personnes`);
}
// envoie ce qui attend, un mail après l'autre
export async function mailPlaces(env, { log = () => { }, alert = () => { } } = {}) {
  if (!placesMax(env)) return;
  await sweep(env); // tâche planifiée : le ménage n'attend pas l'ouverture d'une page
  const now = Date.now(), { results } = await env.DB.prepare('SELECT space, kind, mark, host, tries FROM csm_place_news WHERE sent = 0 AND due <= ? ORDER BY at LIMIT 10').bind(now).all();
  await oneByOne(results, n => sendNews(env, n, now, log, alert));
}
