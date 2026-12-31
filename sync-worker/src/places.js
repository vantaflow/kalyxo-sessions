// Espace en ligne pour une autre personne (Kalyxo hébergé, session-server/) : elle le demande depuis Mon compte, le propriétaire accepte ou
// refuse à la main dans l'administration. Rien ne se crée ici : la porte (index.js, gateAccount) apprend seulement si ce compte a une place, et
// un programme à part, sur le serveur (session-server/espaces.js), crée l'espace. PLACES_MAX : limite haute posée par l'installation (personnes,
// propriétaire non compris) ; sans elle, rien n'existe. Ensuite tout reste éteint jusqu'à ce que le propriétaire allume l'interrupteur de
// l'administration (csm_online), ce qui demande que le programme du serveur se soit signalé et qu'il reste de la mémoire.
// États : demande (attend l'accord), oui, non (refusée, ou retirée ensuite).
import { count, plain } from './limits.js';

const DAY = 864e5, EXPIRES = 14 * DAY, AGAIN = 30 * DAY, WAITING_MAX = 20, IP_PER_DAY = 3, LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const placesMax = env => Math.min(50, Math.max(0, Math.trunc(Number(env.PLACES_MAX) || 0)));
// ---------------------------------------------------------------- réglage et signe de vie du serveur
export const NEED_MB = 1300; // une place (1 Go), plus une réserve pour le reste du serveur
const ALIVE = 10 * 60e3, HEX64 = /^[0-9a-f]{64}$/;
const read = async (env, k) => { try { const r = await env.DB.prepare('SELECT v, at FROM csm_online WHERE k = ?').bind(k).first(); return r ? { ...JSON.parse(r.v), at: r.at } : {}; } catch (e) { console.error('espaces en ligne :', e.message); return {}; } }; // table absente : éteint
const write = (env, k, v) => env.DB.prepare('INSERT INTO csm_online (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(k, JSON.stringify(v), Date.now()).run();
// limite haute réelle : celle de l'installation, sans dépasser ce que le programme du serveur dit savoir créer
const topOf = async (env, v) => { const n = Math.trunc(Number((v || await read(env, 'serveur')).top)), top = placesMax(env); return n > 0 ? Math.min(top, n) : top; };
// { on, max } : réglage du propriétaire (une seule personne tant qu'il n'a rien choisi), jamais au-dessus de la limite de l'installation
export async function placesSetting(env) {
  if (!placesMax(env)) return { on: false, max: 0 };
  const top = await topOf(env), s = await read(env, 'reglage');
  return { on: s.on === true, max: Math.min(top, Math.max(1, Math.trunc(Number(s.max)) || 1)) };
}
// texte montré à la personne quand tout est pris, à l'écran comme en réponse du serveur
export const FULL = 'Places épuisées. Réessaie plus tard : une place peut se libérer.';
const TAKEN = "(SELECT COUNT(*) FROM csm_places WHERE state = 'oui')";
const freeOf = async (env, set) => Math.max(0, set.max - ((await env.DB.prepare(`SELECT ${TAKEN} AS n`).first())?.n || 0));
export const placesOpen = async env => (await placesSetting(env)).on;
// pourquoi l'interrupteur ne peut pas être allumé ; '' : il peut
const cannot = (env, v) => {
  if (!placesMax(env) || !v.at) return 'Les programmes du serveur ne sont pas encore installés.';
  if (Date.now() - v.at > ALIVE) return 'Le programme du serveur ne donne plus signe de vie : regarde le service kalyxo-espaces.';
  if (!(v.free >= NEED_MB)) return `Il reste ${Math.round(v.free || 0)} Mo de mémoire libre sur le serveur, il en faut ${NEED_MB} pour une place.`;
  return '';
};
export async function setPlaces(env, { on, max }) {
  const top = await topOf(env), n = max === undefined ? (await placesSetting(env)).max : Number(max);
  if (on !== true && on !== false) return { status: 400, error: 'réglage incomplet' };
  if (on) {
    const why = cannot(env, await read(env, 'serveur')); if (why) return { status: 409, error: why };
    if (!Number.isInteger(n) || n < 1 || n > top) return { status: 400, error: `nombre de places : de 1 à ${top}` };
  }
  await write(env, 'reglage', { on, max: Math.max(1, Math.min(top || 1, Math.trunc(n) || 1)) });
  return { ok: true, ...await placesSetting(env) };
}
// code court vu des deux côtés, à se confirmer de vive voix : le nom est écrit par la personne, il ne prouve rien
const shortCode = () => { const c = [...crypto.getRandomValues(new Uint8Array(32))].filter(x => x < 248).slice(0, 8).map(x => LETTERS[x % 31]).join(''); return `${c.slice(0, 4)}-${c.slice(4)}`; };
const row = (env, space) => env.DB.prepare('SELECT name, code, at, state, decided FROM csm_places WHERE space = ?').bind(space).first();
const sweep = env => env.DB.prepare("DELETE FROM csm_places WHERE (state = 'demande' AND at < ?1) OR (state = 'non' AND decided < ?2)").bind(Date.now() - EXPIRES, Date.now() - AGAIN).run();

// repère d'une place pour le programme du serveur : tiré de la demande, il ne change pas quand la personne change de code de synchro
const refOf = async r => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`place:${r.code}:${r.at}`)))].slice(0, 12).map(x => x.toString(16).padStart(2, '0')).join('');
const stateOn = (server, ref) => (Array.isArray(server.spaces) ? server.spaces.find(s => s.ref === ref) : null) || {};

// Mon compte : sa demande, ou le nombre de places encore libres (jamais qui occupe les autres) ; undefined : option éteinte, rien à montrer
export async function placeSeen(env, space) {
  const set = await placesSetting(env); if (!set.on) return undefined;
  const p = await placeOf(env, space);
  return p.state ? p : { ...p, left: await freeOf(env, set) };
}
// ce que la personne voit dans Mon compte : { state: '' | 'demande' | 'oui' | 'non', code, name, at, again, ready }
export async function placeOf(env, space) {
  await sweep(env);
  const r = await row(env, space);
  if (!r) return { state: '' };
  return { state: r.state, name: r.name, at: r.at, ...(r.state === 'demande' ? { code: r.code } : {}), ...(r.state === 'non' ? { again: r.decided + AGAIN } : {}), ...(r.state === 'oui' ? { ready: stateOn(await read(env, 'serveur'), await refOf(r)).state === 'pret' } : {}) };
}
// → { ok, place, fresh } ou { status, error }. Demandée deux fois : la même, avec le même code
export async function askPlace(env, space, { name, ip, owner }) {
  const set = await placesSetting(env); if (!set.on) return { status: 404, error: 'pas de place proposée sur ce serveur' };
  if (owner) return { status: 409, error: 'tu as déjà ton propre espace en ligne' };
  const who = plain(name).trim().slice(0, 40), had = await placeOf(env, space);
  if (had.state === 'non') return { status: 409, error: 'demande déjà refusée : tu pourras en refaire une plus tard' };
  if (had.state) return { ok: true, place: had, fresh: false };
  if (!await freeOf(env, set)) return { status: 409, error: FULL };
  if (!who) return { status: 400, error: 'écris ton nom, pour que la personne qui gère le serveur te reconnaisse' };
  if (await count(env, `place:${ip}`, DAY) > IP_PER_DAY) return { status: 429, error: 'trop de demandes aujourd’hui : réessaie demain' };
  // les limites et l'écriture dans une seule instruction : des demandes lancées ensemble ne passent pas à travers. Une demande en attente ne prend
  // pas de place : le compte final se fait à l'accord, de la même façon
  const r = await env.DB.prepare(`INSERT INTO csm_places (space, name, code, at, state, decided) SELECT ?1, ?2, ?3, ?4, 'demande', 0
    WHERE (SELECT COUNT(*) FROM csm_places WHERE state = 'demande') < ?5 AND ${TAKEN} < ?6 ON CONFLICT(space) DO NOTHING`).bind(space, who, shortCode(), Date.now(), WAITING_MAX, set.max).run();
  const place = await placeOf(env, space);
  if (!place.state && !await freeOf(env, set)) return { status: 409, error: FULL };
  if (!place.state) return { status: 503, error: 'trop de demandes en attente : réessaie plus tard' };
  return { ok: true, place, fresh: !!r.meta?.changes };
}
export const cancelPlace = (env, space) => env.DB.prepare("DELETE FROM csm_places WHERE space = ? AND state = 'demande'").bind(space).run();

// administration : demandes et personnes acceptées
export async function placesList(env) {
  await sweep(env);
  const { results } = await env.DB.prepare("SELECT space, name, code, at, state, decided FROM csm_places WHERE state IN ('demande', 'oui') ORDER BY state = 'oui', at").all();
  const set = await placesSetting(env), v = await read(env, 'serveur'), list = await Promise.all(results.map(async r => {
    const own = r.state === 'oui' ? stateOn(v, await refOf(r)) : {};
    return { ...r, code: r.state === 'demande' ? r.code : '', ...(r.state === 'oui' ? { space_state: own.state || '', error: own.error || '' } : {}) };
  }));
  const used = results.filter(r => r.state === 'oui').length;
  return { ...set, top: placesMax(env) && await topOf(env, v), used, left: Math.max(0, set.max - used), waiting: results.length - used, list, why: cannot(env, v), need: NEED_MB, ...(v.at ? { server: { seen: v.at, free: v.free || 0, total: v.total || 0, kept: Array.isArray(v.kept) ? v.kept : [] } } : {}) };
}
// action : oui (avec le code affiché : c'est bien cette demande-là), non, retirer
export async function decidePlace(env, space, action, code) {
  const now = Date.now(), run = async (sql, ...v) => !!(await env.DB.prepare(sql).bind(...v).run()).meta?.changes;
  await sweep(env);
  if (action === 'non') return await run("UPDATE csm_places SET state = 'non', decided = ?2 WHERE space = ?1 AND state = 'demande'", space, now) ? { ok: true } : { status: 409, error: 'cette demande n’attend plus' };
  if (action === 'retirer') return await run("UPDATE csm_places SET state = 'non', decided = ?2 WHERE space = ?1 AND state = 'oui'", space, now) ? { ok: true } : { status: 409, error: 'cette personne n’a pas d’espace' };
  if (action !== 'oui') return { status: 400, error: 'action inconnue' };
  const set = await placesSetting(env); if (!set.on) return { status: 409, error: 'allume d’abord les espaces en ligne' };
  if (await run(`UPDATE csm_places SET state = 'oui', decided = ?2 WHERE space = ?1 AND state = 'demande' AND code = ?3
    AND ${TAKEN} < ?4`, space, now, String(code || ''), set.max)) return { ok: true };
  const r = await row(env, space);
  if (r?.state !== 'demande') return { status: 409, error: 'cette demande n’attend plus' };
  return r.code === String(code || '') ? { status: 409, error: 'plus de place libre : retire d’abord quelqu’un, ou augmente le nombre de places' } : { status: 409, error: 'la demande a changé depuis l’affichage : relis' };
}
// pour la porte : ce compte a-t-il une place acceptée ? Interrupteur éteint : non, donc ses accès se ferment ; rien n'est effacé
export const hasPlace = async (env, space) => await placesOpen(env) && (await row(env, space))?.state === 'oui';

// programme du serveur (session-server/espaces.js), reconnu à sa clé (PLACES_KEY, 32 caractères au moins) : il donne son état et reçoit les places
// à tenir ouvertes. Il revérifie chaque compte auprès de /porte/compte avant de créer quoi que ce soit
const digest = async v => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
export async function serverKnown(env, req) {
  const key = String(env.PLACES_KEY || ''), given = /^Bearer (\S{32,200})$/.exec(req.headers.get('authorization') || '')?.[1] || '';
  if (key.length < 32 || !given) return false;
  const [a, b] = await Promise.all([digest(key), digest(given)]); let d = 0; for (let i = 0; i < 32; i++) d |= a[i] ^ b[i];
  return d === 0;
}
const mb = v => Math.max(0, Math.min(1e7, Math.trunc(Number(v) || 0)));
export async function serverReport(env, b) {
  const spaces = (Array.isArray(b?.spaces) ? b.spaces : []).slice(0, 50).filter(s => /^[0-9a-f]{24}$/.test(s?.ref)).map(s => ({ ref: s.ref, state: ['pret', 'attente', 'erreur', 'ferme'].includes(s.state) ? s.state : 'attente', error: plain(s.error || '').slice(0, 200) }));
  const kept = (Array.isArray(b?.kept) ? b.kept : []).slice(0, 50).filter(k => Number.isInteger(k?.n) && k.n > 0 && k.since > 0).map(k => ({ n: k.n, since: Number(k.since), ...(k.stuck === true ? { stuck: true } : {}) })); // espaces fermés dont les données restent
  await write(env, 'serveur', { free: mb(b?.free), total: mb(b?.total), kept, spaces, ...(Number.isInteger(b?.top) && b.top > 0 ? { top: Math.min(50, b.top) } : {}) });
  const set = await placesSetting(env); if (!set.on) return { on: false, max: set.max, list: [] };
  const { results } = await env.DB.prepare("SELECT space, code, at FROM csm_places WHERE state = 'oui' ORDER BY decided, space LIMIT ?").bind(placesMax(env)).all(); // baisser le nombre ne retire personne
  return { on: true, max: set.max, list: await Promise.all(results.filter(r => HEX64.test(r.space)).map(async r => ({ space: r.space, ref: await refOf(r) }))) };
}
