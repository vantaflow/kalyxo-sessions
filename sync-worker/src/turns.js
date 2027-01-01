// Le tour d'une session : une seule machine de l'espace y fait tourner Claude, jamais deux (deux discussions sous le même nom).
// L'objet de l'espace (Hub) est l'arbitre : il sait quelles machines sont reliées (/live). Le tour reste à celle qui l'a tant qu'elle
// est là ; elle le rend en s'arrêtant, ou le perd après un moment d'absence. Rien à renouveler : une session au repos ne coûte rien.
// Une autre machine y écrit : POST { want: true } le demande à celle qui l'a, qui le passe dès que Claude a fini (DELETE { uids, to }).
// POST /turn { uid, busy } prend le tour ou dit à qui il est (409) ; DELETE /turn { uids } le rend ; GET /turn donne tous les tours.
const WHY = new Set(['ask', 'bg', 'quota', 'send']), WANT_MS = 45e3; // ce qui retient la main ; demande oubliée si elle n'est pas renouvelée
const BODY_MAX = 32 * 1024;
const UID = /^[\w-]{6,80}$/, UIDS_MAX = 200, TURNS_MAX = 2000;
// plus longs que les délais de l'application (lib/turn.js : 85 s et 9 min 30), qui comptent à partir du dernier signe reçu d'ici, 45 s plus tard au plus :
// elle a toujours arrêté son Claude avant qu'une autre machine ne prenne le tour
const GONE_MS = 150e3;           // absente au repos : courte coupure, redémarrage de l'application
const GONE_BUSY_MS = 11 * 60e3;  // absente en plein travail : Claude y continue peut-être, sans ce serveur
export const TURN_KEEP_MS = 180 * 864e5;

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const num = (v, def) => (Number(v) > 0 ? Number(v) : def);

export function createTurns(hub) {
  const grace = busy => (busy ? num(hub.env?.TURN_GONE_BUSY_MS, GONE_BUSY_MS) : num(hub.env?.TURN_GONE_MS, GONE_MS));
  // une demande après l'autre : la base est lue puis écrite, deux machines ne doivent pas s'y croiser
  let last = Promise.resolve();
  const alone = fn => { const p = last.then(fn); last = p.catch(() => { }); return p; };

  // absente depuis quand ? Gardé en base : l'objet peut être endormi, ou le serveur redémarré, entre deux demandes. Jamais vue partir :
  // compté à partir de maintenant, le temps qu'elle se relie
  async function goneSince(dev) {
    if (hub.online().has(dev)) return 0;
    const at = await hub.kvGet('gone:' + dev);
    if (at) return at;
    const from = hub.lastSeen().get(dev) || Date.now(); // endormie sans fermer sa connexion : depuis son dernier signe de vie
    await hub.kvPut('gone:' + dev, from); return from;
  }
  // le tour est à une autre machine : refusé tant qu'elle est là, ou absente depuis trop peu ; null : il est libre
  async function refusal(row, { uid, dev, want }) {
    const gone = await goneSince(row.dev), left = gone ? gone + grace(row.busy) - Date.now() : null, no = { error: 'cette session tourne sur une autre machine', dev: row.dev, busy: row.busy, why: row.why || '' };
    if (left !== null && left <= 0) return null;
    // gardée en base : une machine qui n'écoute pas en direct (absente pour ce serveur) l'apprend à sa prochaine demande
    if (want === true) await hub.kvPut('turn:' + uid, { ...row, want: { dev, at: Date.now() } });
    if (want === true && left === null) hub.tellTurn({ uid, dev: row.dev, want: dev });
    return answer(left === null ? no : { ...no, retry: left }, 409);
  }
  // plafond atteint : les tours des machines absentes laissent la place
  async function room() {
    const rows = await hub.kvList('turn:'), on = hub.online();
    if (rows.length < TURNS_MAX) return true;
    const old = rows.filter(([, v]) => !on.has(v.dev)).sort((a, b) => a[1].since - b[1].since)[0];
    if (old) await hub.kvDel(old[0]);
    return !!old;
  }
  // demande d'une autre machine, encore fraîche
  const wish = row => (row?.want && Date.now() - row.want.at < WANT_MS ? row.want : null);
  async function take(dev, { uid, busy, want, why }) {
    if (!UID.test(uid || '')) return answer({ error: 'session invalide' }, 400);
    const row = await hub.kvGet('turn:' + uid), next = { dev, busy: busy === true, why: WHY.has(why) ? why : '', since: row?.dev === dev ? row.since : Date.now() };
    const other = !!row && row.dev !== dev, no = other ? await refusal(row, { uid, dev, want }) : null;
    if (no) return no;
    if (!row && !await room()) return answer({ error: 'trop de sessions' }, 429);
    const taken = !row || other;
    const asked = taken ? null : wish(row);
    if (asked) next.want = asked;
    if (taken || row.busy !== next.busy || (row.why || '') !== next.why) await hub.kvPut('turn:' + uid, next);
    if (taken) hub.tellTurn({ uid, dev });
    if (!hub.online().has(dev)) await hub.kvPut('gone:' + dev, Date.now()); // pas reliée, mais elle vient de demander : son absence repart de maintenant
    return answer({ ok: true, from: other ? row.dev : '', ...(asked ? { want: asked.dev } : {}) });
  }
  async function drop(dev, { uids, to }) {
    if (!Array.isArray(uids) || uids.length > UIDS_MAX || !uids.every(u => UID.test(u || ''))) return answer({ error: 'sessions invalides' }, 400);
    for (const uid of uids) {
      if ((await hub.kvGet('turn:' + uid))?.dev !== dev) continue;
      // passé à une machine reliée : aucune autre ne peut le prendre au passage
      const next = hub.online().has(to) ? to : '';
      if (next) await hub.kvPut('turn:' + uid, { dev: next, busy: false, since: Date.now() }); else await hub.kvDel('turn:' + uid);
      hub.tellTurn({ uid, dev: next });
    }
    return answer({ ok: true });
  }
  async function list() {
    const on = hub.online();
    return answer({ turns: (await hub.kvList('turn:')).map(([k, v]) => ({ uid: k.slice(5), dev: v.dev, busy: v.busy, since: v.since, on: on.has(v.dev) })) });
  }
  return {
    async route(req, dev) {
      if (req.method === 'GET') return list();
      const raw = Number(req.headers.get('content-length')) > BODY_MAX ? '' : await req.text();
      let b; try { b = raw.length > BODY_MAX ? null : JSON.parse(raw); } catch { b = null; }
      if (!b || typeof b !== 'object') return answer({ error: 'demande invalide' }, 400);
      if (req.method === 'POST') return alone(() => take(dev, b));
      if (req.method === 'DELETE') return alone(() => drop(dev, b));
      return answer({ error: 'method not allowed' }, 405);
    },
    joined: dev => alone(async () => { if (await hub.kvGet('gone:' + dev)) await hub.kvDel('gone:' + dev); }),
    left: dev => alone(async () => { if (!hub.online().has(dev)) await hub.kvPut('gone:' + dev, Date.now()); }),
  };
}
