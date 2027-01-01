'use strict';
// Guichet des dépôts : seul passage du Kalyxo en ligne vers GitHub, sous un autre compte Linux. Les sessions lui parlent en git ordinaire ; il tient la
// clé, qu'elles ne voient jamais, et applique les droits choisis par l'utilisateur dans Mon compte, dépôt par dépôt : 0 aucun, 1 lire, 2 proposer
// (branches kalyxo/… ou vps/…), 3 écrire. Droits relus à chaque demande : un retrait compte tout de suite. Dépôt inconnu, droits illisibles : refusé.
// Un envoi n'est jamais relayé tel quel : il est reçu dans une copie d'ici, jugé sur ce qu'il contient vraiment (branches, historique), puis renvoyé.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), crypto = require('node:crypto');
const { spawn } = require('node:child_process'), { pipeline } = require('node:stream/promises'), { Readable, Transform } = require('node:stream');

const GIT = process.platform === 'win32' ? 'git' : '/usr/bin/git', NAME = /^[A-Za-z0-9][\w.-]{0,99}$/, SHA = /^[0-9a-f]{40}$/, ZERO = '0'.repeat(40);
const ROUTE = /^\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const PROPOSE = /^refs\/heads\/(?:kalyxo|vps)\/[A-Za-z0-9][\w./-]{0,120}$/, HEADS = /^refs\/heads\/[A-Za-z0-9][\w./#@+-]{0,200}$/;
const ASK_MAX = 32 * 1024 * 1024, PUSH_MAX = 512 * 1024 * 1024, REFS_MAX = 20;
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
    if (n === 0) return { list: out, caps };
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

// o : { state (copies), rights(dépôt) → { 'proprio/depot': { level, main, force, del } }, access(dépôt, écrire) → accès d'une heure à ce seul dépôt, upstream, log }
function createDepots(o) {
  const upstream = (o.upstream || 'https://github.com').replace(/\/$/, ''), log = o.log || (() => { }), queue = new Map(); // une écriture à la fois par dépôt
  const auth = token => (token ? `Basic ${Buffer.from('x-access-token:' + token).toString('base64')}` : '');
  const env = (token, url) => ({ PATH: '/usr/bin:/bin', HOME: o.state, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    ...(token ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `http.${url}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: ${auth(token)}` } : {}) }); // jamais dans la commande ni un fichier
  function git(args, { token = '', url = '', input = null, max = 16 * 1024 * 1024 } = {}) {
    return new Promise((resolve, reject) => {
      const p = spawn(o.git || GIT, args, { env: env(token, url), stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] }), out = []; let n = 0, err = '';
      const late = setTimeout(() => p.kill('SIGKILL'), 10 * 60e3);
      p.stdout.on('data', d => { n += d.length; if (n <= max) out.push(d); else p.kill('SIGKILL'); }); p.stderr.on('data', d => { err = (err + d).slice(-2000); });
      p.on('error', reject); p.on('close', code => { clearTimeout(late); if (code === 0) resolve(Buffer.concat(out)); else reject(Object.assign(new Error(`git ${args.find(a => !a.startsWith('-'))} : code ${code}`), { err })); });
      if (input) pipeline(fs.createReadStream(input), p.stdin).catch(() => { });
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
  async function relay(req, res, repo, what, service, write) {
    const url = `${upstream}/${repo}.git/${what}${what === 'info/refs' ? '?service=' + service : ''}`, h = { 'user-agent': 'git/kalyxo', authorization: auth(await o.access(repo, write)) };
    for (const k of ['content-type', 'content-encoding', 'accept', 'git-protocol']) if (typeof req.headers[k] === 'string') h[k] = req.headers[k].slice(0, 200);
    if (!h.authorization) delete h.authorization;
    let n = 0; const cap = new Transform({ transform(c, _, next) { n += c.length; next(n > ASK_MAX ? new Error('demande trop longue') : null, c); } });
    const body = req.method === 'POST' ? Readable.toWeb(req.pipe(cap)) : undefined;
    const r = await fetch(url, { method: req.method, headers: h, body, ...(body ? { duplex: 'half' } : {}), redirect: 'error' });
    if (r.status === 401 || r.status === 404) throw refuse(404, `${repo} : introuvable, ou pas ouvert à Kalyxo sur GitHub`);
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    if (r.body) await pipeline(Readable.fromWeb(r.body), res); else res.end();
  }
  async function receive(req, res, repo) {
    const right = await allowed(repo, 2), tmp = path.join(o.state, `recu-${crypto.randomUUID()}`);
    try {
      let n = 0; const cap = new Transform({ transform(c, _, next) { n += c.length; next(n > PUSH_MAX ? refuse(413, 'envoi trop gros (512 Mo au plus)') : null, c); } });
      await pipeline([req, ...(req.headers['content-encoding'] === 'gzip' ? [zlib.createGunzip()] : []), cap, fs.createWriteStream(tmp, { mode: 0o600 })]);
      const head = Buffer.alloc(Math.min(n, 65536)), fd = fs.openSync(tmp, 'r'); try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
      const { list, caps } = commandsOf(head);
      const answer = await serial(repo.toLowerCase(), () => judge(repo, right, list, caps, tmp));
      res.writeHead(200, { 'Content-Type': 'application/x-git-receive-pack-result', 'Cache-Control': 'no-cache' }); res.end(answer);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  // copie d'ici remise à l'état de GitHub ; rend la branche principale, '' si inconnue
  async function refresh(dir, url, at) {
    if (!fs.existsSync(dir)) await git(['init', '-q', '--bare', dir]);
    await git(['-C', dir, 'fetch', '-q', '--prune', '--no-tags', '--force', url, '+refs/heads/*:refs/heads/*'], at);
    const head = await git(['-C', dir, 'ls-remote', '--symref', url, 'HEAD'], at);
    return /^ref: refs\/heads\/(\S+)\tHEAD/m.exec(head.toString())?.[1] || '';
  }
  // reçu dans la copie d'ici : git lui-même refuse un historique réécrit, une suppression ou un objet abîmé. → { branche: raison } de ce qui n'est pas passé
  async function take(dir, right, list, file) {
    await git(['-C', dir, '-c', `receive.denyNonFastForwards=${!right.force}`, '-c', `receive.denyDeletes=${!right.del}`, '-c', 'receive.denyDeleteCurrent=ignore', '-c', 'receive.fsckObjects=true', '-c', 'receive.autogc=false', '-c', 'core.hooksPath=/dev/null', 'receive-pack', '--stateless-rpc', dir], { input: file });
    const late = right.force ? 'la branche a changé entre-temps : récupère-la d’abord' : 'historique réécrit, ou branche changée entre-temps : récupère-la d’abord';
    const here = async ref => (await git(['-C', dir, 'rev-parse', '-q', '--verify', ref]).catch(() => '')).toString().trim() || ZERO;
    const now = await Promise.all(list.map(c => here(c.ref)));
    return Object.fromEntries(list.filter((c, i) => now[i] !== c.now).map(c => [c.ref, late]));
  }
  const refusals = (list, right, main) => Object.fromEntries(list.map(c => [c.ref, verdict(c, right, main)]).filter(x => x[1]));
  async function judge(repo, right, list, caps, file) {
    const all = (reason, why = {}) => report(list, caps, Object.fromEntries(list.map(c => [c.ref, why[c.ref] || reason]))); // tout ou rien
    if (!list.length) return report(list, caps, {});
    const url = `${upstream}/${repo}.git`, token = await o.access(repo, true), dir = path.join(o.state, repo.toLowerCase().replace('/', '__') + '.git'), at = { token, url }, fail = (what, e) => log(what, repo, e.err || e.message);
    let main; try { main = await refresh(dir, url, at); } catch (e) { fail('lecture', e); return all('GitHub ne répond pas : réessaie'); }
    if (!main && list.some(c => !PROPOSE.test(c.ref))) return all('branche principale inconnue : rien n’est envoyé');
    let why = refusals(list, right, main);
    if (Object.keys(why).length) return all('refusé avec le reste de l’envoi', why);
    try { why = await take(dir, right, list, file); } catch (e) { fail('réception', e); return all('envoi abîmé'); }
    if (Object.keys(why).length) return all('refusé avec le reste de l’envoi', why);
    const side = c => (c.now === ZERO ? '' : c.now), lease = c => `--force-with-lease=${c.ref}:${c.old === ZERO ? '' : c.old}`;
    try { await git(['-C', dir, 'push', '-q', '--atomic', ...list.map(lease), url, ...list.map(c => `${side(c)}:${c.ref}`)], at); } catch (e) { fail('envoi', e); return all('refusé par GitHub'); }
    log('envoyé', repo, list.map(c => c.ref).join(' '));
    return report(list, caps, {});
  }
  async function handle(req, res) {
    const u = new URL(req.url, 'http://x'), m = ROUTE.exec(u.pathname);
    if (!m || !NAME.test(m[1]) || !NAME.test(m[2]) || m[2].includes('..')) throw refuse(404, 'adresse inconnue');
    const repo = `${m[1]}/${m[2]}`, what = m[3], service = u.searchParams.get('service');
    if (what === 'info/refs') {
      if (req.method !== 'GET' || !['git-upload-pack', 'git-receive-pack'].includes(service)) throw refuse(403, 'demande refusée');
      const write = service === 'git-receive-pack'; await allowed(repo, write ? 2 : 1);
      return relay(req, res, repo, what, service, write);
    }
    if (req.method !== 'POST') throw refuse(405, 'demande refusée');
    if (what === 'git-receive-pack') return receive(req, res, repo);
    await allowed(repo, 1);
    return relay(req, res, repo, what, '', false);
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
// réglages git des sessions : les dépôts réglés passent par le guichet, les autres (publics) vont droit à GitHub
function gitconfig(list, base) {
  const line = v => `\tinsteadOf = ${v}\n`;
  return '# écrit par le guichet des dépôts de Kalyxo\n' + list.filter(x => /^[\w.-]+\/[\w.-]+$/.test(x?.repo || '')).map(({ repo }) => `[url "${base}/github.com/${repo}"]\n` + ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].map(h => line(h + repo)).join('')).join('');
}
module.exports = { createDepots, rightOf, commandsOf, verdict, asker, gitconfig };

if (require.main === module) {
  const e = process.env;
  for (const k of ['STATE_DIRECTORY', 'CREDENTIALS_DIRECTORY', 'LISTEN_HOST', 'LISTEN_PORT', 'SYNC']) if (!e[k]) { console.error(`variable manquante : ${k}`); process.exit(1); }
  if (!e.SYNC.startsWith('https://')) { console.error('SYNC : https exigé'); process.exit(1); }
  const a = asker({ url: e.SYNC, token: fs.readFileSync(path.join(e.CREDENTIALS_DIRECTORY, 'jeton'), 'utf8').trim() }), file = path.join(e.STATE_DIRECTORY, 'gitconfig'), log = (...x) => console.log(...x.map(v => String(v).replace(/\s+/g, ' ').slice(0, 300)));
  for (const f of fs.readdirSync(e.STATE_DIRECTORY)) if (f.startsWith('recu-')) fs.rmSync(path.join(e.STATE_DIRECTORY, f), { force: true }); // envois coupés par un arrêt
  const refresh = async () => {
    try { const text = gitconfig(await a.list(), `http://${e.LISTEN_HOST}:${e.LISTEN_PORT}`); fs.writeFileSync(file + '.tmp', text, { mode: 0o644 }); fs.renameSync(file + '.tmp', file); } catch (error_) { console.error('dépôts permis :', error_.message); } // l'ancien reste : chaque demande est jugée à part
  };
  void refresh(); setInterval(refresh, 60e3).unref();
  createDepots({ state: e.STATE_DIRECTORY, ...a, log }).listen(Number(e.LISTEN_PORT), e.LISTEN_HOST, () => log('guichet des dépôts prêt'));
}
