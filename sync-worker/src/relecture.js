// Relecture de chaque proposition par d'autres IA (Mistral, Gemini), sur le serveur (session-server/relecture.js), avant « Approuver tout seul » : aucune session
// n'a besoin d'être allumée. Un avis vaut pour un commit précis ; le code poussé ensuite est à relire. Un avis ne fait jamais partir plus que ce que les essais
// et l'annonce permettent déjà : il ne peut que retenir. Réglage : RELECTURE_TOKEN (64 caractères hexadécimaux), connu du seul service.
// Règle : aucun « bloquant », le « bon » de Mistral, et plus personne en attente. Gemini peut arrêter, jamais suffire : à l'épreuve (01/01/2027), il a laissé
// passer une version fautive que Mistral bloquait. Gemini en panne (ESSAIS ratés) ne retient plus ; Mistral en panne : le clic du propriétaire
export const WHO = ['mistral', 'gemini'], ESSAIS = 3;
const K = 'relecture', SHA = /^[0-9a-f]{40}$/, KEPT = 60;
export const relectureReady = env => /^[0-9a-f]{64}$/.test(env.RELECTURE_TOKEN || '');
const hash = async v => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(v))))].join();
const line = (v, n) => String(v ?? '').replace(/\p{C}/gu, ' ').trim().slice(0, n);
async function stored(env) {
  const r = await env.DB.prepare('SELECT v FROM csm_online WHERE k = ?').bind(K).first();
  return r ? JSON.parse(r.v) : {};
}
// → { state, avis } ; state : 'bon', 'bloquant', 'attente', 'panne' ; null : relecture pas en service
export function verdict(all, sha) {
  const r = Object.hasOwn(all, sha) ? all[sha] : {}, avis = WHO.map(who => ({ who, v: r[who]?.v || '', notes: r[who]?.notes || [], tries: r[who]?.tries || 0 })), has = v => avis.some(a => a.v === v);
  if (has('bloquant')) return { state: 'bloquant', avis };
  if (avis.some(a => !a.v && a.tries < ESSAIS)) return { state: 'attente', avis };
  return { state: avis.find(a => a.who === 'mistral').v === 'bon' ? 'bon' : 'panne', avis };
}
export const reviews = async env => (relectureReady(env) ? stored(env) : null);
const cleanNotes = l => (Array.isArray(l) ? l : []).slice(0, 5).map(x => ({ file: line(x?.fichier, 120), text: line(x?.probleme, 400), how: line(x?.scenario, 500) })).filter(x => x.text);
// demande du service : { todo: [commits connus de list()] } rendu par l'appelant ; { sha, who, v, notes } : un avis ; v absent : essai raté
export async function relectureGate(req, env, b, commits) {
  const given = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') || '')?.[1] || '';
  if (await hash(given) !== await hash(env.RELECTURE_TOKEN)) return { status: 401, error: 'jeton refusé' };
  const open = await commits(), all = await stored(env);
  if (b?.list === true) {
    const due = open.flatMap(c => WHO.filter(who => { const a = all[c.sha]?.[who]; return !a?.v && (a?.tries || 0) < ESSAIS; }).map(who => ({ sha: c.sha, who, title: c.title })));
    return { ok: true, due };
  }
  if (!SHA.test(b?.sha || '') || !WHO.includes(b?.who) || ![undefined, 'bon', 'bloquant'].includes(b?.v)) return { status: 400, error: 'avis illisible' };
  if (!open.some(c => c.sha === b.sha)) return { status: 409, error: 'ce code n’est plus proposé' };
  const notes = cleanNotes(b.notes), was = all[b.sha]?.[b.who];
  if (was?.v) return { status: 409, error: 'avis déjà donné' }; // un « bloquant » ne devient jamais « bon » sans nouveau code
  if (b.v === 'bloquant' && !notes.length) return { status: 400, error: 'un blocage dit pourquoi' };
  all[b.sha] = { ...all[b.sha], at: Date.now(), [b.who]: b.v ? { v: b.v, notes, tries: was?.tries || 0 } : { tries: (was?.tries || 0) + 1 } };
  const keep = Object.fromEntries(Object.entries(all).sort((x, y) => y[1].at - x[1].at).slice(0, KEPT));
  await env.DB.prepare('INSERT INTO csm_online (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(K, JSON.stringify(keep), Date.now()).run();
  return { ok: true };
}
