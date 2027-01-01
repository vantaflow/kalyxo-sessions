// Droits du Kalyxo en ligne sur les dépôts GitHub du propriétaire, réglés dans Mon compte › Mes machines. Une application GitHub à part, installée par lui
// sur les dépôts de son choix ; sa clé ne quitte pas ce serveur. Le guichet (session-server/depots.js) demande ici, avec son jeton, un accès d'une heure
// à un seul dépôt, jamais plus que le droit. Réglages : DEPOTS_APP_ID, DEPOTS_KEY (PKCS8 DER en base64), DEPOTS_TOKEN (64 caractères hexadécimaux).
// level : 0 aucun, 1 lire, 2 proposer, 3 écrire ; main, force, del : permis en plus, avec « écrire » seulement
const API = 'https://api.github.com', REPO = /^[A-Za-z0-9][\w.-]{0,99}\/[A-Za-z0-9][\w.-]{0,99}$/, K = 'depots', KEPT = 500, PAGES = 5;
export const depotsReady = env => /^\d+$/.test(env.DEPOTS_APP_ID || '') && !!env.DEPOTS_KEY && /^[0-9a-f]{64}$/.test(env.DEPOTS_TOKEN || '');
const b64u = b => btoa(String.fromCodePoint(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const enc = new TextEncoder(), sha = async v => b64u(await crypto.subtle.digest('SHA-256', enc.encode(v)));

async function gh(token, method, path, body) {
  const r = await fetch(API + path, { method, redirect: 'manual', signal: AbortSignal.timeout(12000), body: body && JSON.stringify(body), headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'user-agent': 'kalyxo-serveur', ...(body ? { 'content-type': 'application/json' } : {}) } });
  if (!r.ok) throw Object.assign(new Error(`GitHub ${r.status}`), { status: r.status });
  return r.json();
}
async function appToken(env) {
  const now = Math.floor(Date.now() / 1000), part = o => b64u(enc.encode(JSON.stringify(o)));
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(env.DEPOTS_KEY), c => c.codePointAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: env.DEPOTS_APP_ID })}`;
  return `${text}.${b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(text)))}`;
}
// droit lu strictement : toute autre forme vaut « aucun ». Le dépôt de Kalyxo lui-même : lecture au plus, ses changements passent par les brouillons
// (session-server/brouillons.js), qui gardent fermés les fichiers sensibles ; sinon une branche d'ici pourrait être approuvée toute seule
const clean = x => { const level = [1, 2, 3].includes(x?.level) ? x.level : 0, full = level === 3; return { level, main: full && x.main === true, force: full && x.force === true, del: full && x.del === true }; };
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const capped = (env, repo, x) => { const c = clean(x); return same(repo, env.APPROVE_REPO) && c.level > 1 ? clean({ level: 1 }) : c; };
// rangés par identifiant GitHub : un nom repris par un autre dépôt n'hérite de rien. → { text : tel que rangé, all : { id: { repo, level… } } }
async function stored(env) {
  const r = await env.DB.prepare('SELECT v FROM csm_online WHERE k = ?').bind(K).first(), v = r ? JSON.parse(r.v) : {};
  const all = Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([id, x]) => /^\d+$/.test(id) && REPO.test(x?.repo || '')).map(([id, x]) => [id, { repo: x.repo, ...capped(env, x.repo, x) }]));
  return { text: r?.v ?? null, all };
}
const named = (all, repo) => Object.entries(all).find(([, x]) => same(x.repo, repo));
// dépôts où le propriétaire a installé l'application : il n'y a qu'eux à régler
async function repos(env) {
  const jwt = await appToken(env), out = [];
  for (const i of (await gh(jwt, 'GET', '/app/installations?per_page=20')).filter(x => !x.suspended_at)) {
    const { token } = await gh(jwt, 'POST', `/app/installations/${Number(i.id)}/access_tokens`, { permissions: { metadata: 'read' } });
    for (let page = 1; page <= PAGES; page++) {
      const part = (await gh(token, 'GET', `/installation/repositories?per_page=100&page=${page}`)).repositories || [];
      out.push(...part.filter(r => REPO.test(r.full_name || '') && Number.isSafeInteger(r.id)).map(r => ({ id: String(r.id), repo: r.full_name, closed: r.private === true }))); if (part.length < 100) break;
    }
  }
  return out.sort((a, b) => a.repo.localeCompare(b.repo));
}
// trusted : navigateur confirmé par mail. Exigé pour voir la liste (noms de dépôts privés) et pour augmenter un droit ; un droit baisse sans lui
const CONFIRM = { status: 403, need: 'navigateur', error: 'confirme d’abord ce navigateur' };
export async function depotsList(env, trusted) {
  if (!trusted) return CONFIRM;
  const [list, { all }] = await Promise.all([repos(env), stored(env)]);
  return { ok: true, repos: list.map(r => ({ repo: r.repo, closed: r.closed, kalyxo: same(r.repo, env.APPROVE_REPO), ...capped(env, r.repo, all[r.id]) })) };
}
const more = (a, b) => b.level > a.level || ['main', 'force', 'del'].some(k => b[k] && !a[k]);
// dépôts d'aujourd'hui : droits d'un dépôt retiré de l'application oubliés, noms à jour. → identifiant de celui-ci, '' s'il n'est pas ouvert
async function renew(env, all, repo) {
  const list = await repos(env), by = new Map(list.map(r => [r.id, r]));
  for (const id of Object.keys(all)) if (by.has(id)) all[id].repo = by.get(id).repo; else delete all[id];
  return list.find(r => same(r.repo, repo))?.id || '';
}
// écrit seulement si rien n'a changé depuis la lecture : deux réglages à la fois ne s'effacent pas l'un l'autre
async function write(env, was, all) {
  const v = JSON.stringify(all), at = Date.now();
  const q = was === null ? env.DB.prepare('INSERT INTO csm_online (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO NOTHING').bind(K, v, at) : env.DB.prepare('UPDATE csm_online SET v = ?2, at = ?3 WHERE k = ?1 AND v = ?4').bind(K, v, at, was);
  return !!(await q.run()).meta?.changes;
}
// réglage impossible quoi qu'il arrive : la réponse, sinon null
function wrong(env, b) {
  if (!REPO.test(String(b?.repo || '')) || ![0, 1, 2, 3].includes(b.level)) return { status: 400, error: 'réglage inconnu' };
  return same(b.repo, env.APPROVE_REPO) && b.level > 1 ? { status: 409, error: 'le projet Kalyxo se lit seulement ici : ses changements passent déjà par les propositions' } : null;
}
export async function setDepot(env, b, trusted, tries = 4) {
  const no = wrong(env, b); if (no) return no;
  const next = clean(b), { repo } = b, { text, all } = await stored(env), known = named(all, repo), up = more(known?.[1] || clean(null), next);
  if (up && !trusted) return CONFIRM;
  const id = up ? await renew(env, all, repo) : known?.[0];
  if (up && !id) return { status: 404, error: 'ce dépôt n’est pas ouvert à Kalyxo sur GitHub' };
  if (id && next.level) all[id] = { repo, ...next }; else if (id) delete all[id];
  if (Object.keys(all).length > KEPT) return { status: 409, error: 'trop de dépôts réglés' };
  if (await write(env, text, all)) return { ok: true, repo, ...next, up };
  return tries > 1 ? setDepot(env, b, trusted, tries - 1) : { status: 409, error: 'réglage changé en même temps : recommence' };
}
// demande du guichet : { list: true } → dépôts permis ; { repo } → son droit ; { repo, write, token: true } → et un accès
export async function depotsGate(req, env, b) {
  const given = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') || '')?.[1] || '';
  if (await sha(given) !== await sha(env.DEPOTS_TOKEN)) return { status: 401, error: 'jeton refusé' };
  const { all } = await stored(env);
  if (b?.list === true) return { ok: true, repos: Object.values(all).filter(v => v.level).map(({ repo, level }) => ({ repo, level })) };
  const known = named(all, b?.repo), right = clean(known?.[1]), write = b?.write === true;
  if (b?.token !== true) return { ok: true, ...right };
  if (right.level < (write ? 2 : 1)) return { status: 403, error: 'droit insuffisant' };
  const jwt = await appToken(env), { id } = await gh(jwt, 'GET', `/repos/${known[1].repo}/installation`);
  // par identifiant : un autre dépôt qui aurait pris ce nom n'est pas ouvert
  const t = await gh(jwt, 'POST', `/app/installations/${Number(id)}/access_tokens`, { repository_ids: [Number(known[0])], permissions: { contents: write ? 'write' : 'read' } });
  return { ok: true, ...right, token: t.token };
}
