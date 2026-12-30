// Espace en ligne pour une autre personne (Kalyxo hébergé, session-server/) : elle le demande depuis Mon compte, le propriétaire accepte ou
// refuse à la main dans l'administration. Rien ne se crée ici : la porte (index.js, gateAccount) apprend seulement si ce compte a une place, et
// un programme à part, sur le serveur, crée l'espace. Éteint tant que PLACES_MAX (nombre de personnes, propriétaire non compris) n'est pas réglé.
// États : demande (attend l'accord), oui, non (refusée, ou retirée ensuite).
import { count, plain } from './limits.js';

const DAY = 864e5, EXPIRES = 14 * DAY, AGAIN = 30 * DAY, WAITING_MAX = 20, IP_PER_DAY = 3, LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const placesMax = env => Math.min(50, Math.max(0, Math.trunc(Number(env.PLACES_MAX) || 0)));
export const placesReady = env => placesMax(env) > 0;
// code court vu des deux côtés, à se confirmer de vive voix : le nom est écrit par la personne, il ne prouve rien
const shortCode = () => { const c = [...crypto.getRandomValues(new Uint8Array(32))].filter(x => x < 248).slice(0, 8).map(x => LETTERS[x % 31]).join(''); return `${c.slice(0, 4)}-${c.slice(4)}`; };
const row = (env, space) => env.DB.prepare('SELECT name, code, at, state, decided FROM csm_places WHERE space = ?').bind(space).first();
const sweep = env => env.DB.prepare("DELETE FROM csm_places WHERE (state = 'demande' AND at < ?1) OR (state = 'non' AND decided < ?2)").bind(Date.now() - EXPIRES, Date.now() - AGAIN).run();

// ce que la personne voit dans Mon compte : { state: '' | 'demande' | 'oui' | 'non', code, name, at, again }
export async function placeOf(env, space) {
  await sweep(env);
  const r = await row(env, space);
  if (!r) return { state: '' };
  return { state: r.state, name: r.name, at: r.at, ...(r.state === 'demande' ? { code: r.code } : {}), ...(r.state === 'non' ? { again: r.decided + AGAIN } : {}) };
}
// → { ok, place, fresh } ou { status, error }. Demandée deux fois : la même, avec le même code
export async function askPlace(env, space, { name, ip, owner }) {
  if (owner) return { status: 409, error: 'tu as déjà ton propre espace en ligne' };
  const who = plain(name).trim().slice(0, 40), had = await placeOf(env, space);
  if (had.state === 'non') return { status: 409, error: 'demande déjà refusée : tu pourras en refaire une plus tard' };
  if (had.state) return { ok: true, place: had, fresh: false };
  if (!who) return { status: 400, error: 'écris ton nom, pour que la personne qui gère le serveur te reconnaisse' };
  if (await count(env, `place:${ip}`, DAY) > IP_PER_DAY) return { status: 429, error: 'trop de demandes aujourd’hui : réessaie demain' };
  // la limite et l'écriture dans une seule instruction : des demandes lancées ensemble ne passent pas à travers
  const r = await env.DB.prepare(`INSERT INTO csm_places (space, name, code, at, state, decided) SELECT ?1, ?2, ?3, ?4, 'demande', 0
    WHERE (SELECT COUNT(*) FROM csm_places WHERE state = 'demande') < ?5 ON CONFLICT(space) DO NOTHING`).bind(space, who, shortCode(), Date.now(), WAITING_MAX).run();
  const place = await placeOf(env, space);
  if (!place.state) return { status: 503, error: 'trop de demandes en attente : réessaie plus tard' };
  return { ok: true, place, fresh: !!r.meta?.changes };
}
export const cancelPlace = (env, space) => env.DB.prepare("DELETE FROM csm_places WHERE space = ? AND state = 'demande'").bind(space).run();

// administration : demandes et personnes acceptées
export async function placesList(env) {
  await sweep(env);
  const { results } = await env.DB.prepare("SELECT space, name, code, at, state, decided FROM csm_places WHERE state IN ('demande', 'oui') ORDER BY state = 'oui', at").all();
  return { max: placesMax(env), used: results.filter(r => r.state === 'oui').length, list: results.map(r => ({ ...r, code: r.state === 'demande' ? r.code : '' })) };
}
// action : oui (avec le code affiché : c'est bien cette demande-là), non, retirer
export async function decidePlace(env, space, action, code) {
  const now = Date.now(), run = async (sql, ...v) => !!(await env.DB.prepare(sql).bind(...v).run()).meta?.changes;
  await sweep(env);
  if (action === 'non') return await run("UPDATE csm_places SET state = 'non', decided = ?2 WHERE space = ?1 AND state = 'demande'", space, now) ? { ok: true } : { status: 409, error: 'cette demande n’attend plus' };
  if (action === 'retirer') return await run("UPDATE csm_places SET state = 'non', decided = ?2 WHERE space = ?1 AND state = 'oui'", space, now) ? { ok: true } : { status: 409, error: 'cette personne n’a pas d’espace' };
  if (action !== 'oui') return { status: 400, error: 'action inconnue' };
  if (await run(`UPDATE csm_places SET state = 'oui', decided = ?2 WHERE space = ?1 AND state = 'demande' AND code = ?3
    AND (SELECT COUNT(*) FROM csm_places WHERE state = 'oui') < ?4`, space, now, String(code || ''), placesMax(env))) return { ok: true };
  const r = await row(env, space);
  if (r?.state !== 'demande') return { status: 409, error: 'cette demande n’attend plus' };
  return r.code === String(code || '') ? { status: 409, error: 'plus de place sur ce serveur : retire d’abord quelqu’un' } : { status: 409, error: 'la demande a changé depuis l’affichage : relis' };
}
// pour la porte : ce compte a-t-il une place acceptée ?
export const hasPlace = async (env, space) => placesReady(env) && (await row(env, space))?.state === 'oui';
