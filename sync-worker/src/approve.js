// « À approuver » (page Mon compte) : propositions préparées par les sessions du serveur (session-server/brouillons.js), mises en ligne
// par le propriétaire. Une application GitHub à part fusionne ; sa clé reste ici. Réglages : APPROVE_REPO, APPROVE_APP_ID, APPROVE_KEY
// (PKCS8 DER en base64). Navigateur confirmé exigé (src/owner-entry.js). Tout est revérifié au moment de fusionner : branche « vps/… » du
// même dépôt, vers main, commit exactement affiché, tests verts.
// Les fichiers changés viennent de GitHub, jamais du texte de la proposition : c'est ce que le propriétaire regarde avant d'approuver.
// → list(env) : { pulls: [{ n, title, sha, at, done, more, warn, files: { n, risky, others } ou null, state }], drafts: [{ name, state }], release: { tag, sha, done, more, state } ou null } ; merge(env, n, sha),
// publish(env, tag, sha) : { ok } ou { error }
import { plain } from './limits.js';
import { reviews, verdict } from './relecture.js';

const API = 'https://api.github.com', BRANCH = /^vps\/[a-z0-9][a-z0-9-]{0,48}$/, SHA = /^[0-9a-f]{40}$/, VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, MAX = 10;
export const approveReady = env => /^[\w.-]+\/[\w.-]+$/.test(env.APPROVE_REPO || '') && /^\d+$/.test(env.APPROVE_APP_ID || '') && !!env.APPROVE_KEY;
const b64u = b => btoa(String.fromCodePoint(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

async function gh(token, method, path, body, raw) {
  const r = await fetch(API + path, { method, redirect: 'manual', signal: AbortSignal.timeout(12000), body: body && JSON.stringify(body),
    headers: { authorization: 'Bearer ' + token, accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'user-agent': 'kalyxo-serveur', ...(body ? { 'content-type': 'application/json' } : {}) } });
  const j = await (raw ? r.text() : r.json()).catch(() => null);
  if (!r.ok) throw Object.assign(new Error(`GitHub ${r.status}`), { status: r.status, why: String(j?.message || '') });
  return j;
}
let kept = { id: '', token: '', until: 0 }; // accès d'une heure, limité à ce dépôt ; en mémoire seulement
async function access(env) {
  if (kept.id === env.APPROVE_APP_ID && kept.until > Date.now()) return kept.token;
  const enc = new TextEncoder(), now = Math.floor(Date.now() / 1000), part = o => b64u(enc.encode(JSON.stringify(o)));
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(env.APPROVE_KEY), c => c.codePointAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: env.APPROVE_APP_ID })}`;
  const jwt = `${text}.${b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(text)))}`;
  const { id } = await gh(jwt, 'GET', `/repos/${env.APPROVE_REPO}/installation`);
  const t = await gh(jwt, 'POST', `/app/installations/${id}/access_tokens`, { repositories: [env.APPROVE_REPO.split('/')[1]], permissions: { contents: 'write', pull_requests: 'write', checks: 'read' } });
  kept = { id: env.APPROVE_APP_ID, token: t.token, until: Date.now() + 50 * 60e3 };
  return t.token;
}
// tests d'un commit, d'après GitHub Actions seul : verts quand la proposition a été faite (elle attend tous les autres). Une branche ne
// peut pas changer ces contrôles : .github est refusé au serveur
const runsOf = async (token, repo, sha) => ((await gh(token, 'GET', `/repos/${repo}/commits/${sha}/check-runs?per_page=100`)).check_runs || []).filter(r => r.app?.slug === 'github-actions'), broken = r => ['failure', 'timed_out'].includes(r.conclusion);
async function checks(token, repo, sha) {
  const runs = await runsOf(token, repo, sha), done = runs.find(r => r.name === 'proposition' && r.conclusion === 'success');
  if (runs.some(broken)) return { state: 'rouge' };
  return done ? { state: 'vert', greenAt: Date.parse(done.completed_at) || 0 } : { state: 'en cours' };
}
const tests = async (token, repo, sha) => (await checks(token, repo, sha)).state;
const mine = (p, repo) => p?.state === 'open' && !p.draft && p.base?.ref === 'main' && p.head?.repo?.full_name === repo && p.base?.repo?.full_name === repo && BRANCH.test(p.head?.ref || '') && SHA.test(p.head?.sha || '');
// fichiers qui comptent double : installés sur les ordinateurs, publiés, signés, ou qui jugent la proposition elle-même
const RISKY = [/^\.github\//i, /^electron\//i, /^(sync-worker\/)?package(-lock)?\.json$/i, /^scripts\//i, /^test\//i, /^sync-worker\//i, /^session-server\//i, /^docs\/boutique\//i, /^lib\/(ext|update|remote|vault|phonecode|serverlink|sandbox)/i, /(^|\/)\.(claude|git)/i];
const FILES_MAX = 300, SHOWN = 60, DONE_MAX = 12;
async function filesOf(token, repo, n) {
  const all = [];
  try {
    for (let page = 1; page <= FILES_MAX / 100; page++) {
      const part = await gh(token, 'GET', `/repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`);
      all.push(...part.map(f => String(f.filename || '').slice(0, 200))); if (part.length < 100) break;
    }
  } catch { return null; } // liste inconnue : la page n'offre pas d'approuver
  const risky = all.filter(f => RISKY.some(r => r.test(f)));
  return { n: all.length, risky: risky.slice(0, SHOWN), others: all.filter(f => !risky.includes(f)).slice(0, SHOWN) };
}
const clear = s => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&#96;', '`').replaceAll('&amp;', '&'); // échappés pour GitHub ; la page les échappe à son tour
// résumé écrit par .github/workflows/brouillon.yml à partir du code
function summary(body) {
  const text = String(body || ''), part = (text.split('### Ce qui a été fait')[1] || '').split('\n### ')[0];
  const done = part.split('\n').filter(l => l.startsWith('- ')).map(l => clear(l.slice(2)).slice(0, 200));
  return { done: done.slice(0, DONE_MAX), more: Math.max(0, done.length - DONE_MAX), warn: text.split('\n').filter(l => l.startsWith('⚠️')).map(l => l.replace(/[*\u26A0]/g, '').replaceAll('\uFE0F', '').trim().slice(0, 200)).slice(0, 5) };
}
// version du code officiel pas encore publiée sur les ordinateurs : numéro de package.json sans étiquette. Verte quand le travail « publication »
// de .github/workflows/brouillon.yml a réussi sur ce commit : il attend tous les tests, Mac compris
async function release(token, repo) {
  const sha = (await gh(token, 'GET', `/repos/${repo}/git/ref/heads/main`)).object?.sha;
  if (!SHA.test(sha || '')) return null;
  const file = f => gh(token, 'GET', `/repos/${repo}/contents/${f}?ref=${sha}`, null, true), { version } = JSON.parse(await file('package.json'));
  if (!VERSION.test(version || '')) return null;
  const tag = 'v' + version, tags = await gh(token, 'GET', `/repos/${repo}/git/matching-refs/tags/${tag}`);
  if (tags.some(r => r.ref === `refs/tags/${tag}`)) return null;
  const runs = await runsOf(token, repo, sha), ready = runs.some(r => r.name === 'publication' && r.conclusion === 'success') ? 'vert' : 'en cours';
  const text = (await file('CHANGELOG.md')).split(`\n## [${version}]`)[1]?.split('\n## [')[0] || '', done = text.split('\n').filter(l => l.startsWith('- ')).map(l => l.slice(2, 302));
  return { tag, sha, done: done.slice(0, DONE_MAX), more: Math.max(0, done.length - DONE_MAX), state: runs.some(broken) ? 'rouge' : ready };
}
// publiée sur les ordinateurs : étiquette sur le commit affiché, exactement comme le lien de GitHub. Tout est relu ici
export async function publish(env, tag, sha) {
  if (!VERSION.test(String(tag || '').slice(1)) || !SHA.test(sha || '')) return { status: 400, error: 'version inconnue' };
  const repo = env.APPROVE_REPO, token = await access(env), r = await release(token, repo);
  if (r?.tag !== tag) return { status: 409, error: 'cette version est déjà publiée, ou n’est plus celle du code officiel' };
  if (r.sha !== sha) return { status: 409, error: 'le code officiel a changé depuis l’affichage : relis' };
  if (r.state !== 'vert') return { status: 409, error: 'ses tests ne sont pas verts' };
  try { await gh(token, 'POST', `/repos/${repo}/releases`, { tag_name: tag, target_commitish: sha, name: tag, prerelease: true, draft: false }); } catch (e) {
    return { status: 502, error: [403, 404, 422].includes(e.status) ? 'GitHub refuse la publication : droit manquant, ou version déjà publiée' : 'GitHub ne répond pas : vérifie sur GitHub avant de recommencer' };
  }
  return { ok: true };
}
// propositions entièrement contenues dans une autre plus récente et verte (branche faite par-dessus) : approuver celle-là suffit. → { n: n° de l'autre }
const PAIRS_MAX = 5; // au-delà, trop de questions à GitHub pour une simple indication
async function inside(token, repo, pulls) {
  if (pulls.length < 2 || pulls.length > PAIRS_MAX) return {};
  const pairs = pulls.flatMap(a => pulls.filter(b => b.n > a.n && b.state === 'vert').map(b => [a, b]));
  const found = await Promise.all(pairs.map(async ([a, b]) => (await gh(token, 'GET', `/repos/${repo}/compare/${a.sha}...${b.sha}?per_page=1`).catch(() => null))?.status === 'ahead' ? [a.n, b.n] : null));
  return Object.fromEntries(found.filter(Boolean)); // la plus récente l'emporte
}
export async function list(env) {
  const repo = env.APPROVE_REPO, token = await access(env);
  const [all, refs, next] = await Promise.all([gh(token, 'GET', `/repos/${repo}/pulls?state=open&base=main&per_page=50`), gh(token, 'GET', `/repos/${repo}/git/matching-refs/heads/vps/`), release(token, repo).catch(e => { console.error('version à publier :', e.message); return null; })]);
  const open = all.filter(p => mine(p, repo)).slice(0, MAX), has = new Set(open.map(p => p.head.ref));
  const pulls = await Promise.all(open.map(async p => ({ n: p.number, title: String(p.title || '').slice(0, 160), sha: p.head.sha, at: Date.parse(p.created_at) || 0, ...summary(p.body), files: await filesOf(token, repo, p.number), branch: p.head.ref, ...await checks(token, repo, p.head.sha) })));
  const drafts = await Promise.all(refs.map(r => ({ name: r.ref.slice('refs/heads/'.length), sha: r.object?.sha })).filter(r => BRANCH.test(r.name) && !has.has(r.name)).slice(0, MAX).map(async r => ({ name: r.name.slice(4), sha: r.sha, state: await tests(token, repo, r.sha) })));
  const [within, read] = await Promise.all([inside(token, repo, pulls), reviews(env)]);
  return { pulls: pulls.map(p => ({ ...p, ...(within[p.n] ? { inside: within[p.n] } : {}), ...(read ? { review: verdict(read, p.sha) } : {}) })), drafts, release: next };
}
// à relire par les autres IA : propositions et branches du serveur, sans attendre la fin de leurs essais ; rouges exceptées, leur code va changer
export async function toReview(env) {
  const { pulls, drafts } = await list(env);
  return [...pulls.filter(p => !p.inside), ...drafts].filter(x => x.state !== 'rouge' && SHA.test(x.sha || '')).map(x => ({ sha: x.sha, title: x.title || x.name }));
}
// pourquoi des tests ont échoué : annotations laissées par les tests (test/tools/annonce.js), sans la ligne que GitHub ajoute toujours
async function reason(token, repo, sha) {
  const bad = (await runsOf(token, repo, sha)).filter(broken).slice(0, 3), all = await Promise.all(bad.map(c => gh(token, 'GET', `/repos/${repo}/check-runs/${Number(c.id)}/annotations?per_page=30`).catch(() => [])));
  const said = all.flat().filter(a => a?.annotation_level === 'failure' && !String(a.message || '').startsWith('Process completed with exit code'));
  if (!said.length) return `étape « ${plain(bad[0]?.name || 'inconnue')} »`;
  const more = said.length - 1, others = more > 1 ? 'autres' : 'autre', first = plain(String(said[0].message || '').split('\n')[0]);
  return `${plain(said[0].title || 'Test')} : ${first}` + (more ? ` (et ${more} ${others})` : '');
}
// à annoncer au propriétaire (minuterie, src/index.js) : proposition prête, tests en échec d'une branche du serveur ou du code officiel.
// key : proposition ou branche, et commit ; annoncé une fois. known(key) évite de demander la raison d'un échec déjà annoncé
const SLOW = 3600e3, NAMES = { mistral: 'Mistral', gemini: 'Gemini' };
// relue par d'autres IA (src/relecture.js) : encore en cours, rien à dire avant une heure ; arrêtée, ou Mistral n'a pas pu relire : dit une fois. Le quart d'heure ne part qu'après un « bon »
function heldNews(p, at) {
  if (p.review.state === 'attente') return p.greenAt && Date.now() - p.greenAt > SLOW ? [{ key: `lente ${p.n} ${p.sha}`, text: `Proposition n° ${p.n} : toujours pas relue une heure après ses tests. La relecture du serveur est peut-être arrêtée ; elle attend, ou ton clic.${at}` }] : [];
  const no = p.review.avis.find(a => a.v === 'bloquant'); // le texte de l'avis reste à l'écran : il vient d'une IA, jamais dans une notification
  return [{ key: `relue ${p.n} ${p.sha}`, text: no ? `Proposition n° ${p.n} à l’arrêt. ${NAMES[no.who]} a trouvé un problème grave, expliqué à l’écran.${at}` : `Proposition n° ${p.n} : Mistral n’a pas pu la relire, elle attend ton clic.${at}` }];
}
export async function news(env, known, auto = false) {
  const repo = env.APPROVE_REPO, token = await access(env), { pulls, drafts, release: next } = await list(env), at = /^https:\/\/[\w.-]+$/.test(env.ACCOUNT_URL || '') ? ` ${env.ACCOUNT_URL}/?vers=approuver` : '', out = [];
  for (const p of pulls.filter(x => x.state === 'vert' && !x.inside)) if (auto && p.review && p.review.state !== 'bon') out.push(...heldNews(p, at)); else out.push({ key: `verte ${p.n} ${p.sha}`, text: auto ? `Proposition n° ${p.n} : ${plain(p.title)}. Tests verts, mise en ligne seule dans 15 minutes. Pour l’arrêter :${at}` : `Proposition n° ${p.n} à approuver : ${plain(p.title)}. Tests verts.${at}` });
  if (next?.state === 'vert') out.push({ key: `version ${next.tag} ${next.sha}`, text: auto ? `Version ${next.tag.slice(1)} : tests verts, Mac compris, publiée seule dans 15 minutes. Pour l’arrêter :${at}` : `Version ${next.tag.slice(1)} prête à publier sur tes ordinateurs. Tests verts, Mac compris.${at}` });
  const main = (await gh(token, 'GET', `/repos/${repo}/git/ref/heads/main`)).object?.sha, red = [...pulls.map(p => ({ ...p, name: p.branch.slice(4) })), ...drafts].filter(x => x.state === 'rouge').map(x => ({ sha: x.sha, what: `Tests en échec pour « ${x.name} »` }));
  if (SHA.test(main || '') && await tests(token, repo, main) === 'rouge') red.push({ sha: main, what: 'Tests en échec pour le code officiel : rien ne sera installé' });
  const told = await Promise.all(red.map(x => known(`rouge ${x.sha}`))), fresh = red.filter((x, i) => !told[i]);
  out.push(...await Promise.all(fresh.map(async x => ({ key: `rouge ${x.sha}`, text: `${x.what}. ${await reason(token, repo, x.sha)}` }))));
  return out;
}
// plusieurs à la suite : juste après une fusion, GitHub refuse la suivante le temps de recalculer (« Base branch was modified »)
async function settle(run, tries = 4) {
  try { return await run(); } catch (e) {
    if (tries < 2 || ![405, 409].includes(e.status) || !/base branch was modified|try the merge again|not mergeable yet/i.test(e.why || '')) throw e;
    await new Promise(r => setTimeout(r, 1500));
    return settle(run, tries - 1);
  }
}
export async function merge(env, n, sha) {
  if (!Number.isInteger(n) || n < 1 || !SHA.test(sha || '')) return { status: 400, error: 'proposition inconnue' };
  const repo = env.APPROVE_REPO, token = await access(env), p = await gh(token, 'GET', `/repos/${repo}/pulls/${n}`);
  if (p?.merged === true && p.head?.sha === sha) return { ok: true, title: String(p.title || '').slice(0, 160), already: true }; // contenue dans une autre, fusionnée juste avant
  if (!mine(p, repo)) return { status: 409, error: 'cette proposition n’est plus ouverte' };
  if (p.head.sha !== sha) return { status: 409, error: 'elle a changé depuis l’affichage : relis-la' };
  if (await tests(token, repo, sha) !== 'vert') return { status: 409, error: 'ses tests ne sont pas verts' };
  try { await settle(() => gh(token, 'PUT', `/repos/${repo}/pulls/${n}/merge`, { sha, merge_method: 'merge' })); } catch (e) {
    return { status: 502, error: e.status === 405 || e.status === 409 ? 'GitHub refuse la fusion : conflit avec le code officiel, ou droit manquant' : 'GitHub ne répond pas : réessaie dans un instant' };
  }
  return { ok: true, title: String(p.title || '').slice(0, 160) };
}

// ---- « Approuver tout seul », allumé une fois par le propriétaire dans l'administration : tests verts, annonce sur son téléphone, puis un quart
// d'heure pour l'arrêter (held : commits bloqués par lui). Les mêmes contrôles que son clic : merge et publish relisent tout. Éteint au départ
export const alertReady = env => String(env.ALERT_WEBHOOK || '').startsWith('https://'); // sans adresse de notification, rien ne part seul
const AUTO = 'approbation', AUTO_MS = 15 * 60e3, WORKFLOWS = /^\.github\//i;
export async function autoConf(env) {
  const r = await env.DB.prepare('SELECT v FROM csm_online WHERE k = ?').bind(AUTO).first();
  const v = r ? JSON.parse(r.v) : {};
  return { on: v.on === true, since: Number(v.since) || 0, held: Array.isArray(v.held) ? v.held.filter(x => SHA.test(x)) : [] };
}
const keep = (env, v) => env.DB.prepare('INSERT INTO csm_online (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(AUTO, JSON.stringify(v), Date.now()).run();
export async function setAuto(env, { on, hold, sha }) {
  const c = await autoConf(env);
  if (on === true && !alertReady(env)) return { status: 409, error: 'règle d’abord les notifications du serveur : sans elles, rien ne peut partir tout seul' };
  if (typeof on === 'boolean') { if (on !== c.on) Object.assign(c, { on, since: Date.now() }); } else if (typeof hold === 'boolean' && SHA.test(sha || '')) c.held = [...c.held.filter(x => x !== sha), ...(hold ? [sha] : [])].slice(-50);
  else return { status: 400, error: 'réglage inconnu' };
  await keep(env, c);
  return { ok: true, ...c };
}
// code officiel : 'vert' (essais et travail « publication » réussis), 'rouge', ou 'en cours'
async function mainState(token, repo) {
  const sha = (await gh(token, 'GET', `/repos/${repo}/git/ref/heads/main`)).object?.sha, runs = SHA.test(sha || '') ? await runsOf(token, repo, sha) : [];
  if (runs.some(broken)) return 'rouge';
  return runs.every(r => r.conclusion) && runs.some(r => r.name === 'publication' && r.conclusion === 'success') ? 'vert' : 'en cours';
}
// pour l'écran : réglage, et ce que le code officiel fait attendre (lu seulement si c'est allumé ; '' : pas su)
export async function autoView(env) {
  const c = await autoConf(env); if (!c.on) return c;
  return { ...c, main: await access(env).then(t => mainState(t, env.APPROVE_REPO)).catch(e => { console.error('code officiel :', e.message); return ''; }) };
}
// since(clé) : heure de l'annonce vraiment partie vers le propriétaire, ou 0 ; jamais annoncée, jamais mise en ligne. Une seule à la fois : la suivante est
// relue sur le nouveau code. → ce qui a été fait, ou ce qui n'a pas pu l'être : { key, text } (key : dit une fois), ou null
export async function autoRun(env, since, now = Date.now()) {
  const c = await autoConf(env); if (!c.on || !alertReady(env)) return null;
  const due = async key => { const at = await since(key); return at > 0 && now - Math.max(at, c.since) >= AUTO_MS; };
  // code officiel entièrement vert, sinon on attend : en essais, la proposition suivante s'ajouterait à un code pas encore vérifié ; rouge (essais ou
  // publication ratés), tout s'arrête de soi-même jusqu'à sa correction, acceptée d'un clic
  if (await mainState(await access(env), env.APPROVE_REPO) !== 'vert') return null;
  const { pulls, release: next } = await list(env), ready = pulls.filter(p => p.state === 'vert' && !p.inside && p.files && !c.held.includes(p.sha)).sort((a, b) => a.n - b.n);
  for (const p of ready) {
    if ((p.review && p.review.state !== 'bon') || !await due(`verte ${p.n} ${p.sha}`)) continue;
    const r = await merge(env, p.n, p.sha);
    if (r.ok) return { key: `seule ${p.n} ${p.sha}`, text: `Proposition n° ${p.n} mise en ligne toute seule : ${plain(p.title)}` };
    if (await since(`bloquée ${p.n} ${p.sha}`)) continue; // déjà dit : elle n'arrête pas les suivantes
    const rules = [...p.files.risky, ...p.files.others].some(f => WORKFLOWS.test(f));
    return { key: `bloquée ${p.n} ${p.sha}`, text: `Proposition n° ${p.n} pas mise en ligne : ${rules ? 'elle change les règles de GitHub, que seul ton compte GitHub peut accepter' : r.error}` };
  }
  if (next?.state !== 'vert' || c.held.includes(next.sha) || !await due(`version ${next.tag} ${next.sha}`) || await since(`bloquée ${next.tag} ${next.sha}`)) return null;
  const r = await publish(env, next.tag, next.sha);
  return r.ok ? { key: `seule ${next.tag} ${next.sha}`, text: `Version ${next.tag.slice(1)} publiée toute seule : elle arrive sur les ordinateurs dans environ 30 minutes` } : { key: `bloquée ${next.tag} ${next.sha}`, text: `Version ${next.tag.slice(1)} pas publiée : ${r.error}` };
}
