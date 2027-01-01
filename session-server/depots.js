'use strict';
// Guichet des dépôts : seul passage du Kalyxo en ligne vers GitHub, sous un autre compte Linux. Les sessions lui parlent en git ordinaire ; il tient la
// clé, qu'elles ne voient jamais, et applique les droits choisis par l'utilisateur dans Mon compte, dépôt par dépôt : 0 aucun, 1 lire, 2 proposer
// (branches kalyxo/…), 3 écrire. Droits relus à chaque demande : un retrait compte tout de suite. Dépôt inconnu, droits illisibles : refusé.
// Un envoi n'est jamais relayé tel quel : il est reçu dans un dossier jetable, jugé sur ce qu'il contient vraiment (branches, historique), puis renvoyé.
// Les sessions se présentent avec une clé à elles (réglages git écrits ici) : un autre programme du serveur, ou l'espace d'un proche, n'obtient rien.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), crypto = require('node:crypto');
const { spawn } = require('node:child_process'), { pipeline } = require('node:stream/promises'), { Readable, Transform } = require('node:stream');

const GIT = process.platform === 'win32' ? 'git' : '/usr/bin/git', NAME = /^[A-Za-z0-9][\w.-]{0,99}$/, SHA = /^[0-9a-f]{40}$/, ZERO = '0'.repeat(40);
const ROUTE = /^\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const PROPOSE = /^refs\/heads\/kalyxo\/[A-Za-z0-9][\w./-]{0,120}$/, HEADS = /^refs\/heads\/[A-Za-z0-9][\w./#@+-]{0,200}$/;
const ASK_MAX = 32 * 1024 * 1024, PUSH_MAX = 512 * 1024 * 1024, REFS_MAX = 20, BIG = 'core.bigFileThreshold=50m', /* gros fichiers lus par morceaux, pas en mémoire */ FREE_MIN = 5 * 1024 ** 3, AT_ONCE = 2;
const refuse = (status, message) => Object.assign(new Error(message), { status });

// droits d'un dépôt ; tout ce qui n'est pas exactement attendu vaut « aucun »
function rightOf(all, repo) {
  const key = Object.keys(all || {}).find(k => k.toLowerCase() === repo.toLowerCase()), x = key ? all[key] : null;
  const level = [1, 2, 3].includes(x?.level) ? x.level : 0, full = level === 3;
  return { level, main: full && x.main === true, force: full && x.force === true, del: full && x.del === true };
}
// début d'un envoi git : « ancien nouveau référence » par ligne, jusqu'à la ligne vide. → [{ old, now, ref }], caps
function commandsOf(buf) {
  const out = []; let at = 0, caps = '';
  for (;;) {
    const n = Number.parseInt(buf.toString('latin1', at, at + 4), 16);
    if (n === 0) return { list: out, caps, end: at + 4 };
    if (Number.isNaN(n) || n <= 4 || at + n > buf.length || out.length >= REFS_MAX) throw refuse(400, 'envoi illisible, ou trop de branches à la fois');
    const [line, more] = buf.toString('utf8', at + 4, at + n).replace(/\n$/, '').split('\0'), [old, now, ref, ...rest] = line.split(' ');
    if (!SHA.test(old) || !SHA.test(now) || !ref || rest.length) throw refuse(400, 'envoi illisible'); // « push-cert », « shallow » : refusés aussi
    if (more) caps = more;
    out.push({ old, now, ref }); at += n;
  }
}
// pourquoi cette branche ne peut pas changer ainsi ; '' : permis. main : branche principale du dépôt
function verdict({ old, now, ref }, right, main) {
  if (ref.includes('..') || ref.includes('//') || /(?:\.lock|[./])$/.test(ref)) return 'nom de branche refusé';
  if (right.level === 2) return PROPOSE.test(ref) && now !== ZERO ? '' : 'droit « Proposer » : seulement des branches kalyxo/…, jamais supprimées';
  if (right.level !== 3) return 'envoi non permis pour ce dépôt';
  if (!HEADS.test(ref)) return 'seules les branches s’envoient (les étiquettes publient une version)';
  if (now === ZERO && !right.del) return 'suppression de branche non permise';
  if (ref === `refs/heads/${main}` && !right.main) return 'branche principale protégée';
  return old === now ? 'rien à changer' : '';
}
const pkt = s => { const b = Buffer.from(s); return Buffer.concat([Buffer.from((b.length + 4).toString(16).padStart(4, '0')), b]); };
// réponse git à un envoi : une raison lisible par branche, dans le terminal de la session
function report(list, caps, why) {
  const body = Buffer.concat([pkt('unpack ok\n'), ...list.map(c => pkt(why[c.ref] ? `ng ${c.ref} ${why[c.ref]}\n` : `ok ${c.ref}\n`)), Buffer.from('0000')]);
  if (!/\bside-band-64k\b/.test(caps)) return body;
  const parts = []; for (let i = 0; i < body.length; i += 60000) parts.push(pkt(Buffer.concat([Buffer.from([1]), body.subarray(i, i + 60000)])));
  return Buffer.concat([...parts, Buffer.from('0000')]);
}

// o : { state (copies), key (clé des sessions), host (adresse écoutée), rights(dépôt) → { 'proprio/depot': { level, main, force, del } }, access(dépôt, écrire) → accès d'une heure à ce seul dépôt, upstream, log }
function createDepots(o) {
  const upstream = (o.upstream || 'https://github.com').replace(/\/$/, ''), log = o.log || (() => { }), queue = new Map(); // une écriture à la fois par dépôt
  const auth = token => (token ? `Basic ${Buffer.from('x-access-token:' + token).toString('base64')}` : '');
  const env = (token, url) => ({ PATH: '/usr/bin:/bin', HOME: o.state, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    ...(token ? { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: `http.${url}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: ${auth(token)}`, GIT_CONFIG_KEY_1: 'http.followRedirects', GIT_CONFIG_VALUE_1: 'false' } : {}) }); // jamais dans la commande ni un fichier
  function git(args, { token = '', url = '', input = null, from = 0, max = 16 * 1024 * 1024 } = {}) {
    return new Promise((resolve, reject) => {
      const p = spawn(o.git || GIT, args, { env: env(token, url), stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] }), out = []; let n = 0, err = '';
      const late = setTimeout(() => p.kill('SIGKILL'), 10 * 60e3);
      p.stdout.on('data', d => { n += d.length; if (n <= max) out.push(d); else p.kill('SIGKILL'); }); p.stderr.on('data', d => { err = (err + d).slice(-2000); });
      p.on('error', reject); p.on('close', code => { clearTimeout(late); if (code === 0) resolve(Buffer.concat(out)); else reject(Object.assign(new Error(`git ${args.find(a => !a.startsWith('-'))} : code ${code}`), { err })); });
      if (input) pipeline(typeof input === 'string' ? fs.createReadStream(input, { start: from }) : Readable.from([input]), p.stdin).catch(() => { });
    });
  }
  const serial = (key, run) => { const next = (queue.get(key) || Promise.resolve()).catch(() => { }).then(run); queue.set(key, next); const clear = () => { if (queue.get(key) === next) queue.delete(key); }; next.then(clear, clear); return next; };
  const allowed = async (repo, need) => {
    let all; try { all = await o.rights(repo); } catch { throw refuse(503, 'droits illisibles pour l’instant : rien ne passe'); }
    const r = rightOf(all, repo);
    if (r.level < need) throw refuse(403, need === 1 ? `Kalyxo : aucun droit sur ${repo}. Il se règle dans Mon compte › Mes machines.` : `Kalyxo : ${repo} est en lecture seule ici. Le droit se change dans Mon compte › Mes machines.`);
    return r;
  };
  // lecture, et liste des branches : relayées, avec un accès qui n'en permet pas plus
  // open : sans droit, donc sans accès : ce que tout le monde peut lire, pas plus. Jamais de redirection : git y enverrait la clé des sessions
  async function relay(req, res, repo, what, { service = '', write = false, open = false } = {}) {
    const url = `${upstream}/${repo}.git/${what}${what === 'info/refs' ? '?service=' + service : ''}`, h = { 'user-agent': 'git/kalyxo', authorization: open ? '' : auth(await o.access(repo, write)) };
    for (const k of ['content-type', 'content-encoding', 'accept', 'git-protocol']) if (typeof req.headers[k] === 'string') h[k] = req.headers[k].slice(0, 200);
    if (!h.authorization) delete h.authorization;
    let n = 0; const cap = new Transform({ transform(c, _, next) { n += c.length; next(n > ASK_MAX ? new Error('demande trop longue') : null, c); } });
    const body = req.method === 'POST' ? Readable.toWeb(req.pipe(cap)) : undefined;
    const r = await fetch(url, { method: req.method, headers: h, body, ...(body ? { duplex: 'half' } : {}), redirect: 'error' }); // NOSONAR hôte fixe ; nom du dépôt contrôlé par NAME, « .. » refusé (handle)
    if (r.status === 401 || r.status === 404) throw refuse(404, open ? `Kalyxo : aucun droit sur ${repo}, et il n’est pas public. Le droit se règle dans Mon compte › Mes machines.` : `${repo} : introuvable, ou pas ouvert à Kalyxo sur GitHub`);
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    if (r.body) await pipeline(Readable.fromWeb(r.body), res); else res.end();
  }
  let receiving = 0;
  async function receive(req, res, repo) {
    const right = await allowed(repo, 2);
    if (receiving >= AT_ONCE) throw refuse(503, 'Kalyxo : d’autres envois sont en cours, réessaie dans un instant');
    const disk = fs.statfsSync(o.state); if (disk.bavail * disk.bsize < (o.free ?? FREE_MIN)) throw refuse(507, 'Kalyxo : plus assez de place sur le serveur');
    const box = fs.mkdtempSync(path.join(o.state, 'recu-')), tmp = path.join(box, 'envoi'); receiving++; // compté une fois le dossier créé
    try {
      let n = 0; const cap = new Transform({ transform(c, _, next) { n += c.length; next(n > PUSH_MAX ? refuse(413, 'envoi trop gros (512 Mo au plus)') : null, c); } });
      await pipeline([req, ...(req.headers['content-encoding'] === 'gzip' ? [zlib.createGunzip()] : []), cap, fs.createWriteStream(tmp, { mode: 0o600 })]);
      const head = Buffer.alloc(Math.min(n, 65536)), fd = fs.openSync(tmp, 'r'); try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
      const sent = { ...commandsOf(head), file: tmp, size: n, box };
      const answer = await serial(repo.toLowerCase(), () => judge(repo, right, sent));
      res.writeHead(200, { 'Content-Type': 'application/x-git-receive-pack-result', 'Cache-Control': 'no-cache' }); res.end(answer);
    } finally { receiving--; fs.rmSync(box, { recursive: true, force: true }); }
  }
  // dépôt vide, entier ou pas du tout : coupé en route, il ne bloque pas les envois suivants
  async function create(dir) {
    const t = `${dir}.${crypto.randomUUID()}.neuf`;
    await git(['init', '-q', '--bare', t]); fs.rmSync(dir, { recursive: true, force: true }); fs.renameSync(t, dir);
  }
  async function pull(dir, url, at) {
    if (!fs.existsSync(path.join(dir, 'HEAD'))) await create(dir);
    await git(['-C', dir, 'fetch', '-q', '--prune', '--no-tags', '--force', url, '+refs/heads/*:refs/heads/*'], at);
  }
  // abîmée par un arrêt brutal ? verrou resté là, réglages ou objets illisibles ; une coupure de réseau ne la fait pas repartir de zéro
  const sick = async dir => fs.readdirSync(dir).some(f => f.endsWith('.lock')) || !await git(['-C', dir, 'fsck', '--connectivity-only', '--no-dangling', '--no-progress']).then(() => true, () => false);
  // copie d'ici remise à l'état de GitHub ; rend la branche principale, '' si inconnue. Abîmée : refaite une fois
  async function refresh(dir, url, at) {
    const head = await git(['ls-remote', '--symref', url, 'HEAD'], at);
    try { await pull(dir, url, at); } catch (e) {
      if (!await sick(dir)) throw e;
      await create(dir);
      await pull(dir, url, at);
    }
    return /^ref: refs\/heads\/(\S+)\tHEAD/m.exec(head.toString())?.[1] || '';
  }
  // objets reçus dans un dépôt jetable qui voit ceux de la copie : refusés, il n'en reste rien. git vérifie chaque objet, et que rien ne manque.
  // → { work, why } ; why : { branche: raison } (branche changée entre-temps, historique réécrit)
  async function take(dir, right, { list, file, size, end, box }) {
    const work = path.join(box, 'depot.git'), why = {}; await git(['init', '-q', '--bare', work]);
    fs.writeFileSync(path.join(work, 'objects', 'info', 'alternates'), path.join(dir, 'objects') + '\n');
    if (size > end) await git(['-C', work, '-c', BIG, 'index-pack', '--stdin', '--fix-thin', '--strict'], { input: file, from: end });
    const refs = (await git(['-C', dir, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads'])).toString().split('\n').filter(Boolean).map(l => l.split(' ')), here = new Map(refs.map(([sha, ref]) => [ref, sha]));
    const one = async c => {
      if ((here.get(c.ref) || ZERO) !== c.old) { why[c.ref] = 'branche changée entre-temps : récupère-la d’abord'; return; }
      if (c.now === ZERO) return;
      await git(['-C', work, 'rev-list', '--objects', '--quiet', '--stdin'], { input: Buffer.from([c.now, '--not', ...refs.map(x => x[0])].join('\n') + '\n') }); // tout est là
      if (c.old !== ZERO && !right.force && !await git(['-C', work, 'merge-base', '--is-ancestor', c.old, c.now]).then(() => true, () => false)) why[c.ref] = 'historique réécrit : envoi forcé non permis';
    };
    await list.reduce((before, c) => before.then(() => one(c)), Promise.resolve());
    return { work, why };
  }
  const refusals = (list, right, main) => Object.fromEntries(list.map(c => [c.ref, verdict(c, right, main)]).filter(x => x[1]));
  async function judge(repo, right, sent) {
    const { list, caps } = sent, all = (reason, why = {}) => report(list, caps, Object.fromEntries(list.map(c => [c.ref, why[c.ref] || reason]))), some = why => Object.keys(why).length > 0; // tout ou rien
    if (!list.length) return report(list, caps, {});
    const url = `${upstream}/${repo}.git`, token = await o.access(repo, true), dir = path.join(o.state, repo.toLowerCase().replace('/', '__') + '.git'), at = { token, url }, fail = (what, e) => log(what, repo, e.err || e.message), OTHER = 'refusé avec le reste de l’envoi';
    let main; try { main = await refresh(dir, url, at); } catch (e) { fail('lecture', e); return all('GitHub ne répond pas : réessaie'); }
    if (!main && list.some(c => !PROPOSE.test(c.ref))) return all('branche principale inconnue : rien n’est envoyé');
    const no = refusals(list, right, main); if (some(no)) return all(OTHER, no);
    let got; try { got = await take(dir, right, sent); } catch (e) { fail('réception', e); return all('envoi abîmé ou incomplet'); }
    if (some(got.why)) return all(OTHER, got.why);
    // droits relus au dernier moment : baissés pendant un long envoi, ils comptent
    let late; try { late = await allowed(repo, 2); } catch (e) { return all(e.message); }
    const gone = refusals(list, late, main); if (some(gone)) return all(OTHER, gone);
    if (right.force && !late.force) return all('droit changé pendant l’envoi : recommence');
    const side = c => (c.now === ZERO ? '' : c.now), lease = c => `--force-with-lease=${c.ref}:${c.old === ZERO ? '' : c.old}`;
    try { await git(['-C', got.work, '-c', BIG, 'push', '-q', '--atomic', ...list.map(lease), url, ...list.map(c => `${side(c)}:${c.ref}`)], at); } catch (e) { fail('envoi', e); return all('refusé par GitHub'); }
    log('envoyé', repo, list.map(c => c.ref).join(' '));
    return report(list, caps, {});
  }
  const print = v => crypto.createHash('sha256').update(String(v)).digest(), mine = req => !!o.key && crypto.timingSafeEqual(print(req.headers.authorization || ''), print(`Basic ${Buffer.from('kalyxo:' + o.key).toString('base64')}`));
  async function handle(req, res) {
    if (!mine(req)) throw refuse(403, 'Kalyxo : réservé aux sessions de ton Kalyxo en ligne');
    if (o.host && req.headers.host !== o.host) throw refuse(421, 'adresse inconnue'); // page piégée ouverte par un navigateur du serveur
    const u = new URL(req.url, 'http://x'), m = ROUTE.exec(u.pathname);
    if (!m || !NAME.test(m[1]) || !NAME.test(m[2]) || m[2].includes('..')) throw refuse(404, 'adresse inconnue');
    const repo = `${m[1]}/${m[2]}`, what = m[3], service = u.searchParams.get('service');
    const canRead = () => allowed(repo, 1).then(() => true, e => {
      if (e.status === 403) return false;
      throw e;
    });
    if (what === 'info/refs') {
      if (req.method !== 'GET' || !['git-upload-pack', 'git-receive-pack'].includes(service)) throw refuse(403, 'demande refusée');
      if (service === 'git-receive-pack') { await allowed(repo, 2); return relay(req, res, repo, what, { service, write: true }); }
      return relay(req, res, repo, what, { service, open: !await canRead() });
    }
    if (req.method !== 'POST') throw refuse(405, 'demande refusée');
    if (req.headers['content-type'] !== `application/x-${what}-request`) throw refuse(415, 'demande refusée');
    if (what === 'git-receive-pack') return receive(req, res, repo);
    return relay(req, res, repo, what, { open: !await canRead() });
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch(e => {
      log(req.method, req.url.split('?')[0], e.status || '', e.message);
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(e.status || 502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end((e.status ? e.message : 'Kalyxo : GitHub ne répond pas') + '\n');
    });
  });
  server.requestTimeout = 30 * 60e3;
  return server;
}
// droits et accès demandés au serveur de synchro (sync-worker/src/depots.js), qui tient la clé GitHub
function asker({ url, token }) {
  const ask = async b => {
    const r = await fetch(new URL('/porte/depots', url), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(b) });
    if (!r.ok) throw new Error(`synchro ${r.status}`);
    return r.json();
  };
  return { rights: async repo => ({ [repo]: await ask({ repo }) }), list: async () => (await ask({ list: true })).repos,
    access: async (repo, write) => {
      const { token: given } = await ask({ repo, write, token: true });
      if (!given) throw new Error('accès refusé');
      return given;
    } };
}
// réglages git des sessions, avec leur clé : les dépôts réglés passent par le guichet, les autres vont droit à GitHub
function gitconfig(list, base, key) {
  const line = v => `\tinsteadOf = ${v}\n`, names = repo => [...new Set([repo, repo.toLowerCase()])];
  return `# écrit par le guichet des dépôts de Kalyxo\n[http "${base}/"]\n\textraHeader = Authorization: Basic ${Buffer.from('kalyxo:' + key).toString('base64')}\n`
    + list.filter(x => /^[\w.-]+\/[\w.-]+$/.test(x?.repo || '')).flatMap(x => names(x.repo)).map(repo => `[url "${base}/github.com/${repo}"]\n` + ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].map(h => line(h + repo)).join('')).join('');
}
module.exports = { createDepots, rightOf, commandsOf, verdict, asker, gitconfig };

if (require.main === module) {
  const e = process.env;
  for (const k of ['STATE_DIRECTORY', 'RUNTIME_DIRECTORY', 'CREDENTIALS_DIRECTORY', 'LISTEN_HOST', 'LISTEN_PORT', 'SYNC']) if (!e[k]) { console.error(`variable manquante : ${k}`); process.exit(1); }
  if (!e.SYNC.startsWith('https://')) { console.error('SYNC : https exigé'); process.exit(1); }
  // clé des sessions : tirée à chaque démarrage, écrite seulement dans leurs réglages git (dossier lisible par leur compte et le nôtre)
  const a = asker({ url: e.SYNC, token: fs.readFileSync(path.join(e.CREDENTIALS_DIRECTORY, 'jeton'), 'utf8').trim() }), file = path.join(e.RUNTIME_DIRECTORY, 'gitconfig'), key = crypto.randomBytes(32).toString('hex'), host = `${e.LISTEN_HOST}:${e.LISTEN_PORT}`, log = (...x) => console.log(...x.map(v => String(v).replace(/\s+/g, ' ').slice(0, 300)));
  for (const f of fs.readdirSync(e.STATE_DIRECTORY)) if (f.startsWith('recu-') || f.endsWith('.neuf')) fs.rmSync(path.join(e.STATE_DIRECTORY, f), { recursive: true, force: true }); // envois coupés par un arrêt
  const refresh = async () => {
    try { const text = gitconfig(await a.list(), `http://${host}`, key); fs.writeFileSync(file + '.tmp', text, { mode: 0o640 }); fs.chmodSync(file + '.tmp', 0o640); fs.renameSync(file + '.tmp', file); } catch (error_) { console.error('dépôts permis :', error_.message); } // l'ancien reste : chaque demande est jugée à part
  };
  void refresh(); setInterval(refresh, 60e3).unref();
  createDepots({ state: e.STATE_DIRECTORY, key, host, ...a, log }).listen(Number(e.LISTEN_PORT), e.LISTEN_HOST, () => log('guichet des dépôts prêt'));
}
