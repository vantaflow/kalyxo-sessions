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
// droit rangé, lu strictement : toute autre forme vaut « aucun »
const clean = x => { const level = [1, 2, 3].includes(x?.level) ? x.level : 0, full = level === 3; return { level, main: full && x.main === true, force: full && x.force === true, del: full && x.del === true }; };
async function rights(env) {
  const r = await env.DB.prepare('SELECT v FROM csm_online WHERE k = ?').bind(K).first(), all = r ? JSON.parse(r.v) : {};
  return Object.fromEntries(Object.entries(all && typeof all === 'object' ? all : {}).filter(([k]) => REPO.test(k)).map(([k, v]) => [k.toLowerCase(), clean(v)]));
}
// dépôts où le propriétaire a installé l'application : il n'y a qu'eux à régler
async function repos(env) {
  const jwt = await appToken(env), out = [];
  for (const i of (await gh(jwt, 'GET', '/app/installations?per_page=20')).filter(x => !x.suspended_at)) {
    const { token } = await gh(jwt, 'POST', `/app/installations/${Number(i.id)}/access_tokens`, { permissions: { metadata: 'read' } });
    for (let page = 1; page <= PAGES; page++) {
      const part = (await gh(token, 'GET', `/installation/repositories?per_page=100&page=${page}`)).repositories || [];
      out.push(...part.filter(r => REPO.test(r.full_name || '')).map(r => ({ repo: r.full_name, closed: r.private === true }))); if (part.length < 100) break;
    }
  }
  return out.sort((a, b) => a.repo.localeCompare(b.repo));
}
export async function depotsList(env) {
  const [all, mine] = await Promise.all([repos(env), rights(env)]);
  return { repos: all.map(r => ({ ...r, ...(mine[r.repo.toLowerCase()] || clean(null)) })) };
}
const more = (a, b) => b.level > a.level || ['main', 'force', 'del'].some(k => b[k] && !a[k]);
// trusted : navigateur confirmé par mail. Sans lui, un droit ne peut que baisser : une session qui connaît le code de synchro ne s'en donne pas
export async function setDepot(env, b, trusted) {
  const repo = String(b?.repo || ''), next = clean(b);
  if (!REPO.test(repo) || ![0, 1, 2, 3].includes(b.level)) return { status: 400, error: 'réglage inconnu' };
  const all = await rights(env), key = repo.toLowerCase(), was = all[key] || clean(null), up = more(was, next);
  if (up && !trusted) return { status: 403, need: 'navigateur', error: 'confirme d’abord ce navigateur' };
  if (up && !(await repos(env)).some(r => r.repo.toLowerCase() === key)) return { status: 404, error: 'ce dépôt n’est pas ouvert à Kalyxo sur GitHub' };
  if (next.level) all[key] = next; else delete all[key];
  if (Object.keys(all).length > KEPT) return { status: 409, error: 'trop de dépôts réglés' };
  await env.DB.prepare('INSERT INTO csm_online (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(K, JSON.stringify(all), Date.now()).run();
  return { ok: true, repo, ...next, up };
}
// demande du guichet : { list: true } → dépôts permis ; { repo, write } → { level, main, force, del, token }
export async function depotsGate(req, env, b) {
  const given = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') || '')?.[1] || '';
  if (await sha(given) !== await sha(env.DEPOTS_TOKEN)) return { status: 401, error: 'jeton refusé' };
  const all = await rights(env);
  if (b?.list === true) return { ok: true, repos: Object.entries(all).filter(([, v]) => v.level).map(([repo, v]) => ({ repo, level: v.level })) };
  const repo = String(b?.repo || ''), right = REPO.test(repo) ? all[repo.toLowerCase()] || clean(null) : clean(null), write = b?.write === true;
  if (b?.token !== true) return { ok: true, ...right };
  if (right.level < (write ? 2 : 1)) return { status: 403, error: 'droit insuffisant' };
  const jwt = await appToken(env), { id } = await gh(jwt, 'GET', `/repos/${repo}/installation`);
  const t = await gh(jwt, 'POST', `/app/installations/${Number(id)}/access_tokens`, { repositories: [repo.split('/')[1]], permissions: { contents: write ? 'write' : 'read' } });
  return { ok: true, ...right, token: t.token };
}
