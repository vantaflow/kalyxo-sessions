'use strict';
// Espaces d'autres personnes sur ce serveur, en root, chaque minute. La synchro dit quelles places le propriétaire a accordées (interrupteur de
// l'administration, éteint au départ) ; ici, chacune est revérifiée puis tenue : compte Linux, disque à taille fixe, réseau, coffre et service à
// elle seule. La porte n'apprend un espace qu'une fois prêt (table SPACES_FILE). Retiré ou éteint : fermé, jamais effacé.
// Rien de ce que la personne a écrit n'entre ici : le numéro, le compte Linux et l'adresse sont choisis par ce programme.
// Relançable : une création coupée en route est défaite au passage suivant. Seul ce qu'une création ratée vient de poser est retiré.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const dns = require('node:dns').promises;
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const HEX64 = /^[0-9a-f]{64}$/, LABEL = /^(?!.*--)[a-z0-9]([a-z0-9-]{1,28}[a-z0-9])$/, REF = /^[0-9a-f]{24}$/, MIN = 60e3;
const NEED_MB = 1300, DISK_GB = 10, DISK_SPARE_GB = 10, IDLE_MS = 30 * MIN, KEPT_MS = 30 * 864e5;
// nombre de personnes : calculé (capacity), puis annoncé seulement s'il tient dans la durée (steady). SEATS : ce que kalyxo-espaces.slice permet d'origine
const PLACE_MB = 1024, MAX_PLACES = 50, SEATS = 2, NUMBERS = 199, MARGIN_MB = 400, STEADY = 5, LOOSE_MB = 512, SLICE = 'kalyxo-espaces.slice';
const CERT_MS = 15 * MIN; // certificat toujours absent au bout de ce délai : dit au propriétaire, sans arrêter d'essayer
// adresse sans certificat : visites de plus en plus espacées, l'autorité limite les échecs par heure. Un peu moins que la minute, pour ne pas sauter un passage
const CERT_TRY = [1, 2, 5, 15].map(m => m * MIN - 10e3), CERT = ['live', 'waits', 'late', 'tries', 'next'];
const SILENT_MS = 60 * MIN; // synchro muette : au bout d'une heure sans confirmation, l'espace d'une autre personne se ferme ; il se rouvre seul à la première réponse

// combien de personnes ce serveur peut tenir, celles déjà acceptées comprises, même endormies : toutes doivent pouvoir se réveiller ensemble.
// free, used : mémoire libre, et celle que leurs espaces occupent déjà ; reserve : ce que le Kalyxo du propriétaire et la synchro peuvent encore prendre ;
// disk : Go libres ; disks : disques déjà réservés pour elles ; numbers : adresses réseau encore libres
function capacity({ free, used, reserve, disk, disks, numbers }) {
  const memory = Math.floor((free + used - reserve) / NEED_MB), room = disks + Math.max(0, Math.floor((disk - DISK_SPARE_GB) / DISK_GB));
  return Math.max(0, Math.min(memory, room, disks + numbers, MAX_PLACES));
}
// nombre annoncé : il ne bouge qu'après plusieurs passages d'accord, et ne monte qu'avec de la marge. low : calcul du moment ; high : le même, marge ôtée
function steady(s, low, high) {
  if (!Number.isInteger(s.top)) { s.top = high; return; }
  const way = Math.sign(low < s.top ? -1 : high - s.top), want = way < 0 ? low : high;
  if (way <= 0 && low >= s.top) { delete s.drift; return; }
  const d = s.drift?.way === way ? s.drift : { way, n: 0, to: want };
  d.n++; d.to = way < 0 ? Math.max(d.to, want) : Math.min(d.to, want); s.drift = d; // le plus prudent des changements vus
  if (d.n >= STEADY) { s.top = d.to; delete s.drift; }
}
// l'un après l'autre : ni le DNS ni le serveur web ne reçoivent tout d'un coup
const oneByOne = (list, f) => list.reduce((before, x) => before.then(() => f(x)), Promise.resolve());
// adresses extérieures de ce serveur
const ownIps = () => Object.values(os.networkInterfaces()).flat().filter(a => a && !a.internal && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|fe80:|f[cd])/i.test(a.address)).map(a => a.address);
function publicDns() {
  const r = new dns.Resolver({ timeout: 3000, tries: 2 });
  r.setServers(String(process.env.DNS_PUBLICS || '1.1.1.1 9.9.9.9').split(/\s+/)); // NOSONAR serveurs DNS publics connus, réglables
  return (name, type) => r.resolve(name, type);
}

// Adresses des personnes : un seul enregistrement générique (*.domaine), posé une fois ; le serveur web demande un certificat à la première visite,
// si la porte dit que l'adresse est bien celle d'un espace ouvert (porte.js, ASK_PORT). Aucune clé du DNS n'est ici : on lui pose des questions.
function createNames(o) {
  const ask = o.resolve || publicDns(), ips = o.ips || ownIps, none = new Set(['ENODATA', 'ENOTFOUND']);
  const look = async (name, type) => { try { return (await ask(name, type)).map(x => JSON.stringify(x)).sort((a, b) => a.localeCompare(b)); } catch (e) {
    if (none.has(e.code)) return [];
    throw e;
  } };
  // tout ce que le DNS dit d'un nom ; un enregistrement à lui, même vers ce serveur, le distingue presque toujours de l'adresse générique
  const print = async label => JSON.stringify(await Promise.all(['A', 'AAAA', 'CNAME', 'MX', 'TXT'].map(t => look(`${label}.${o.domain}`, t))));
  const nobody = () => 'libre-' + crypto.randomBytes(8).toString('hex');
  const web = () => o.web.map(f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }).join('\n').split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
  // sous-domaines nommés dans la configuration du serveur web : jamais donnés à quelqu'un
  const dots = o.domain.replaceAll('.', String.raw`\.`);
  function taken() { const re = new RegExp(String.raw`([a-z0-9_-]+)\.${dots}(?![a-z0-9-])`, 'gi'); return [...new Set([...web().matchAll(re)].map(m => m[1].toLowerCase()))]; }
  // '' : une adresse au hasard mène à ce serveur, et le serveur web sait quoi en faire ; 'dns' ou 'web' : ce qui manque. was : dernier avis, gardé si le DNS se tait
  async function wild(was) {
    try {
      const n = `${nobody()}.${o.domain}`, [a, six, login] = await Promise.all([look(n, 'A'), look(n, 'AAAA'), look(new URL(o.loginUrl).hostname, 'A')]), own = new Set([...ips().map(x => JSON.stringify(x)), ...(ips().some(x => net.isIPv4(x)) ? [] : login)]);
      if (!a.length || !a.every(x => own.has(x)) || !six.every(x => own.has(x))) return 'dns';
    } catch { return was ?? 'dns'; }
    return web().includes(`127.0.0.1:${o.askPort}`) ? '' : 'web';
  }
  // noms demandés : clear, ne répond que par l'adresse générique ; away, a déjà son enregistrement ; ni l'un ni l'autre : pas de réponse sûre
  async function check(list) {
    const clear = [], away = []; if (!list.length) return { clear, away };
    let base; try { base = await print(nobody()); } catch { return { clear, away }; }
    await oneByOne(list, async n => { try { ((await print(n)) === base && !taken().includes(n) ? clear : away).push(n); } catch { /* au prochain passage */ } });
    return { clear, away };
  }
  return { taken, wild, check, ip: () => ips().find(x => net.isIPv4(x)) || '' };
}
// l'adresse répond vraiment, en HTTPS, avec un certificat valable : elle renvoie un inconnu vers Mon compte
async function answers(app, loginUrl) {
  try { const r = await fetch(app + '/', { redirect: 'manual', signal: AbortSignal.timeout(40e3) }); await r.body?.cancel(); return r.status === 302 && String(r.headers.get('location')).startsWith(loginUrl + '/'); } catch { return false; }
}

function createEspaces(o) {
  const names = o.names || createNames(o), live = o.live || answers, now = o.now || Date.now, stateFile = path.join(o.state, 'etat.json');
  const sh = o.sh || ((cmd, args, opt = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 120e3, stdio: ['pipe', 'pipe', 'pipe'], ...opt }));
  const quiet = (...a) => { try { return sh(...a); } catch (e) { console.error('espaces :', String(e.message).split('\n')[0]); return ''; } };
  // état illisible : on s'arrête, sans rien refaire par-dessus
  const read = () => {
    let t; try { t = fs.readFileSync(stateFile, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') { return { slots: [], failed: [], given: {} }; }
      throw e;
    }
    const s = JSON.parse(t); return { slots: s.slots, failed: s.failed || [], given: s.given || {}, wild: s.wild, clear: s.clear, away: s.away, top: s.top, drift: s.drift, refs: s.refs };
  };
  const save = s => { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(s), { mode: 0o600 }); fs.renameSync(stateFile + '.tmp', stateFile); };
  const say = (title, text) => { console.log(title, text); try { sh('/usr/local/sbin/csm-dire', [title, '3', 'house', text]); } catch { /* alerte facultative */ } };
  const home = n => path.join(o.root, String(n)), image = n => path.join(o.root, 'images', `${n}.img`), cred = n => path.join(o.etc, 'coffre', `${n}.cred`), envFile = n => path.join(o.etc, `${n}.env`), user = n => `kalyxo-e${n}`;
  const unit = { app: n => `kalyxo-espace@${n}.service`, net: n => `kalyxo-espace-reseau@${n}.service`, disk: n => `kalyxo-espace-disque@${n}.service`, socket: n => `kalyxo-espace-relais@${n}.socket`, relay: n => `kalyxo-espace-relais@${n}.service` };
  const ctl = (...a) => sh('systemctl', a), active = u => { try { return ctl('is-active', u).trim() === 'active'; } catch { return false; } };
  const freeMb = o.freeMb || (() => Math.floor(Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1] || 0) / 1024));
  // mémoire vraiment prise par un service (hors fichiers en cache, déjà comptés comme libres), et sa limite
  const facts = u => Object.fromEntries(sh('systemctl', ['show', '-p', 'LoadState,ActiveState,MemoryMax,ControlGroup', u]).split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  const heldMb = o.heldMb || (group => { if (!group) { return 0; }
    try { return Math.floor(Number(/^anon (\d+)/m.exec(fs.readFileSync(`/sys/fs/cgroup${group}/memory.stat`, 'utf8'))?.[1] || 0) / 1048576); } catch { return 0; } });
  const usedMb = () => heldMb(facts(SLICE).ControlGroup);
  // ce que les services du propriétaire peuvent encore prendre, jusqu'à leur limite ; sans limite : une part fixe
  const reserveMb = () => o.reserve.map(u => {
    const f = facts(u); if (!f.LoadState) { throw new Error(`${u} : état illisible`); }
    if (f.LoadState !== 'loaded') { return 0; }
    const max = Number(f.MemoryMax); return max > 0 ? Math.max(0, Math.floor(max / 1048576) - heldMb(f.ControlGroup)) : LOOSE_MB;
  }).reduce((a, b) => a + b, 0);
  const diskGb = o.diskGb || (() => { const s = fs.statfsSync(o.root); return Math.floor(s.bavail * s.bsize / 1e9); });
  // réponse d'un espace : programme lancé dans son réseau, sous le compte « personne »
  const probe = (n, what = '') => sh('nsenter', [`--net=/run/netns/espace${n}`, '--', 'setpriv', '--reuid=65534', '--regid=65534', '--clear-groups', '--no-new-privs', process.execPath, '--max-old-space-size=64', path.join(__dirname, 'sonde.js'), ...(what ? [what] : [])], { timeout: what ? 90e3 : 20e3 }).trim();

  // second essai : pendant une création (tout est arrêté ici), la synchro a pu fermer la connexion gardée ouverte
  async function ask(p, body, auth, again = true) {
    let r; try { r = await fetch(o.sync + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${o.key}` } : {}) }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000) }); } catch (e) { if (again) return ask(p, body, auth, false); throw e; }
    if (!r.ok) throw new Error(`synchro : ${p} ${r.status}`);
    return r.json();
  }
  const ownerKeys = () => fs.readFileSync(o.keysFile, 'utf8').split(/\s+/).filter(k => HEX64.test(k));
  // places accordées, revérifiées une à une. doubt : pas de réponse sûre pour celles-là, on n'ouvre ni ne ferme rien
  async function granted(answer) {
    if (answer.on !== true || !Array.isArray(answer.list) || !answer.list.length) return { out: [], doubt: [] }; // éteint : tout se ferme, sans rien lire d'autre
    const out = [], doubt = [], mine = ownerKeys(), seen = new Set();
    for (const x of answer.list) {
      if (!HEX64.test(x?.space) || !REF.test(x?.ref) || typeof x.host !== 'string' || !LABEL.test(x.host) || names.taken().includes(x.host) || seen.has(x.ref) || seen.has(x.space) || mine.includes(x.space)) continue;
      seen.add(x.ref); seen.add(x.space);
      let a; try { a = await ask('/porte/compte', { space: x.space }); } catch { doubt.push(x.ref); continue; }
      if (a.on === true && a.owner === false && a.place === true && out.length < MAX_PLACES) out.push({ space: x.space, ref: x.ref, host: x.host });
    }
    return { out, doubt };
  }

  // table lue par la porte : espaces prêts seulement ; écrite d'un coup, lisible par elle, modifiable par root seul
  function table(s) {
    const text = JSON.stringify({ espaces: s.slots.filter(x => x.state === 'pret').map(x => ({ k: x.space, app: x.app, host: `10.77.${x.n}.2`, port: 7892, ...(x.reused ? { reprise: true } : {}) })) }) + '\n';
    let had = ''; try { had = fs.readFileSync(o.table, 'utf8'); } catch { /* première fois */ }
    if (had === text) return;
    fs.writeFileSync(o.table + '.tmp', text, { mode: 0o640 }); sh('chgrp', [o.gateGroup, o.table + '.tmp']); fs.chmodSync(o.table + '.tmp', 0o640); fs.renameSync(o.table + '.tmp', o.table);
  }
  const room = n => {
    if (freeMb() < NEED_MB) throw new Error(`mémoire insuffisante : ${freeMb()} Mo libres, il en faut ${NEED_MB}`);
    if (!n && diskGb() < DISK_GB + DISK_SPARE_GB) throw new Error(`disque insuffisant : ${diskGb()} Go libres, il en faut ${DISK_GB + DISK_SPARE_GB}`);
    if (!fs.existsSync(o.claude)) throw new Error(`Claude Code absent de ${o.claude}`);
  };
  const settings = (n, app) => fs.writeFileSync(envFile(n), `KALYXO_URL=${app}\nKALYXO_COMPTE=${o.loginUrl}/\n`, { mode: 0o600 });
  const start = n => { ctl('enable', '--now', unit.net(n)); ctl('enable', '--now', unit.socket(n)); ctl('start', unit.app(n)); if (probe(n, 'attendre') !== 'pret') throw new Error('Kalyxo ne répond pas dans cet espace'); };
  function quit(n) {
    quiet('systemctl', ['disable', '--now', unit.socket(n)]); quiet('systemctl', ['stop', unit.relay(n), unit.app(n)]); quiet('systemctl', ['disable', '--now', unit.net(n)]);
  }
  const stop = n => { quit(n); quiet('systemctl', ['stop', unit.disk(n)]); };
  const mounted = n => { try { sh('mountpoint', ['-q', home(n)]); return true; } catch { return false; } };
  function exists(u) { try { sh('getent', ['passwd', u]); return true; } catch { return false; } }
  // mkfs : nodiscard, sinon il rend au disque du serveur les 10 Go qui viennent d'être réservés
  // chaque étape de la création avec sa marche arrière ; celle-ci supporte qu'il n'y ait rien à défaire
  const gone = p => fs.rmSync(p, { force: true });
  const steps = [
    { go: n => sh('useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', path.join(home(n), 'maison'), '--shell', '/usr/sbin/nologin', user(n)]), undo: n => { if (exists(user(n))) quiet('userdel', [user(n)]); } },
    { go: n => { sh('fallocate', ['-l', `${DISK_GB}G`, image(n)]); fs.chmodSync(image(n), 0o600); sh('mkfs.ext4', ['-q', '-F', '-m', '0', '-E', 'nodiscard', image(n)]); }, undo: n => { if (mounted(n)) throw new Error('disque encore occupé'); gone(image(n)); } }, // jamais un disque encore monté
    { go: n => {
      fs.mkdirSync(home(n), { mode: 0o700 }); ctl('start', unit.disk(n));
      // racine du disque à root : elle ne peut pas remplacer par un lien les dossiers que systemd relie en root (kalyxo-espace@.service)
      sh('install', ['-d', '-m', '755', '-o', 'root', '-g', 'root', home(n)]);
      for (const d of ['maison', 'tmp', 'var-tmp', 'maison/donnees', 'maison/projets', 'maison/fichiers', 'maison/.claude']) sh('install', ['-d', '-m', '700', '-o', user(n), '-g', user(n), path.join(home(n), d)]);
    }, undo: n => { quiet('systemctl', ['stop', unit.disk(n)]); if (mounted(n)) throw new Error('disque encore occupé'); try { fs.rmdirSync(home(n)); } catch (e) { if (e.code !== 'ENOENT') throw e; } } }, // rmdir : jamais un dossier plein
    { go: n => sh('systemd-creds', ['encrypt', '--with-key=host', '--name=kalyxo-coffre', '-', cred(n)], { input: crypto.randomBytes(48).toString('base64') }), undo: n => gone(cred(n)) },
    { go: (n, x) => settings(n, x.app), undo: n => gone(envFile(n)) },
    { go: n => start(n), undo: n => quit(n) },
  ];
  // défait à l'envers, et s'arrête à la première étape qui résiste : la suite supprimerait ce qui sert encore. Rend '' ou la raison
  const undo = n => { for (const st of [...steps].reverse()) try { st.undo(n); } catch (e) { return String(e.message).split('\n')[0].slice(0, 200); } return ''; };
  // création coupée ou ratée : retirée de la liste seulement une fois tout défait ; sinon gardée, dite une fois, et reprise au passage suivant
  function clear(s, x) {
    const why = undo(x.n);
    if (why) { if (!x.stuck) say('Kalyxo : une création ratée reste à défaire', `Espace n° ${x.n} : ${why}. Nouvel essai chaque minute ; les autres espaces continuent.`); x.stuck = true; } else s.slots.splice(s.slots.indexOf(x), 1);
    save(s); return !why;
  }
  // une panne ici n'arrête jamais le reste du passage
  const apart = f => { try { f(); } catch (e) { console.error('espaces :', String(e.message).split('\n')[0]); } };
  // numéro jamais réutilisé tant qu'il en reste quelque chose : les données d'une personne ne passent pas à une autre
  function number(s) { for (let n = 1; n < 200; n++) if (!s.slots.some(x => x.n === n) && !fs.existsSync(image(n)) && !fs.existsSync(home(n)) && !exists(user(n))) return n; throw new Error('plus de numéro libre'); }
  // adresse choisie par la personne. Déjà servie à quelqu'un d'autre (après 90 jours) : la porte efface ce que le navigateur en gardait (reused).
  // given : adresse → dernier repère qui l'a eue, jamais oublié
  function address(s, w) {
    const app = `https://${w.host}.${o.domain}`; if (s.slots.some(x => x.state !== 'ferme' && x.ref !== w.ref && x.app === app)) throw new Error('adresse déjà en service');
    const reused = !!s.given[app] && s.given[app] !== w.ref; s.given[app] = w.ref; return { app, reused };
  }
  // l'ancien occupant a pu laisser quelque chose avant elle : le signal reste tant qu'elle garde cette adresse
  const placed = (x, a) => { const again = x.app === a.app && x.reused;
    if (x.app !== a.app) { for (const k of CERT) delete x[k]; }
    x.app = a.app; x.reused = a.reused || again || undefined; };

  // place de quelqu'un : disque à lui, espace ouvert ou fermé. refs : personnes acceptées à la dernière réponse, gardées quand l'option est éteinte
  const kept = s => s.slots.filter(x => (s.refs ? s.refs.includes(x.ref) : x.state === 'pret'));
  function size(s) {
    const disks = kept(s).length, all = { free: freeMb(), used: usedMb(), reserve: reserveMb(), disk: diskGb(), disks, numbers: NUMBERS - s.slots.length };
    steady(s, capacity(all), capacity({ ...all, free: all.free - MARGIN_MB, disk: all.disk - 1 }));
  }
  // mémoire commune à tous les espaces : 1 Go par personne, relevée quand il y en a plus de deux, jamais baissée. Rend le nombre de personnes qu'elle permet
  function widen(n) {
    let has = SEATS; try { const max = facts(SLICE).MemoryMax; has = max === 'infinity' ? MAX_PLACES : Math.floor(Number(max) / 1048576 / PLACE_MB) || SEATS; } catch { /* limite d'origine */ }
    if (n <= has) { return has; }
    try { sh('systemctl', ['set-property', '--runtime', SLICE, `MemoryMax=${n * PLACE_MB}M`, `TasksMax=${n * 512}`]); return n; } catch (e) { console.error('espaces :', String(e.message).split('\n')[0]); return has; }
  }

  function create(s, w) {
    room(0);
    if (kept(s).length >= s.top) throw new Error('le serveur ne peut pas tenir une personne de plus en ce moment');
    const n = number(s), had = { ...s.given }, x = { n, ref: w.ref, space: w.space, ...address(s, w), state: 'creation', made: now() };
    s.slots.push(x); save(s); // écrit avant de commencer : coupé en route, on sait quoi défaire
    try { for (const st of steps) st.go(n, x); } catch (e) { if (clear(s, x)) { s.given = had; save(s); } throw e; }
    x.state = 'pret'; x.heard = now(); save(s);
    say('Kalyxo : espace prêt', `Une personne acceptée peut entrer dans son espace (n° ${n}).`);
  }
  function reopen(s, x, w) {
    room(x.n); const had = { ...s.given }, a = address(s, w);
    try { ctl('start', unit.disk(x.n)); settings(x.n, a.app); start(x.n); } catch (e) { stop(x.n); s.given = had; throw e; }
    placed(x, a); Object.assign(x, { state: 'pret', heard: now(), space: w.space }); for (const k of ['closed', 'idle', 'told', 'stuck', ...CERT]) { delete x[k]; }
    save(s);
  }
  // autre adresse acceptée : l'ancienne se ferme avec la prochaine table, et l'espace redémarre avec la nouvelle s'il était éveillé
  function move(s, x, w) {
    const had = { ...s.given }, a = address(s, w);
    try { settings(x.n, a.app); } catch (e) { s.given = had; throw e; } // sinon l'essai suivant croirait l'adresse déjà à elle, et le signal se perdrait
    placed(x, a); save(s); quiet('systemctl', ['try-restart', unit.app(x.n)]);
  }
  // adresse prête : seulement quand elle répond de l'extérieur avec un vrai certificat. C'est là que la personne est prévenue
  async function visit(x) {
    if ((x.next || 0) <= now()) {
      if (await live(x.app, o.loginUrl)) {
        for (const k of CERT) { delete x[k]; }
        x.live = x.app; return;
      }
      x.waits ||= now(); x.tries = (x.tries || 0) + 1; x.next = now() + CERT_TRY[Math.min(x.tries, CERT_TRY.length) - 1];
    }
    if (!x.late && now() - x.waits >= CERT_MS) { x.late = true; say('Kalyxo : une adresse ne s’ouvre pas encore', `${x.app} n’a pas encore son certificat. L’espace marche ; nouvel essai tous les quarts d’heure. Regarde le journal du serveur web.`); }
  }
  const certify = s => oneByOne(s.slots.filter(y => y.state === 'pret' && y.live !== y.app), visit);
  function close(s, x) {
    x.state = 'ferme'; x.closed = now(); delete x.idle; save(s); apart(() => table(s)); // la porte d'abord : plus personne n'entre pendant l'arrêt
    stop(x.n);
  }
  // espaces fermés : vraiment arrêtés ? Une étape de l'arrêt a pu échouer. Nouvel essai à chaque passage, dit une fois ; et rappel au bout de 30 jours
  // que leurs données sont toujours là : les effacer reste un geste à la main
  function shut(s) {
    for (const x of s.slots.filter(y => y.state === 'ferme')) {
      const up = () => { const l = Object.values(unit).map(f => f(x.n)).filter(active); return mounted(x.n) && !l.includes(unit.disk(x.n)) ? [...l, 'disque encore monté'] : l; };
      if (up().length) stop(x.n);
      const left = up(); if (left.length && !x.stuck) say('Kalyxo : un espace fermé ne s’arrête pas', `Espace n° ${x.n} : ${left.join(', ')}. Plus personne n’y entre, mais il tourne encore.`);
      if (left.length) x.stuck = true; else delete x.stuck;
      if (!x.told && now() - x.closed >= KEPT_MS) { x.told = true; say('Kalyxo : données encore gardées', `L’espace n° ${x.n} est fermé depuis 30 jours. Ses données sont toujours sur le disque ; rien ne sera effacé sans toi.`); }
    }
  }
  // au repos : ni connexion ouverte (le relais s'arrête seul), ni session qui travaille. La prochaine ouverture le relance (prise du relais)
  function isBusy(n) {
    if (active(unit.relay(n))) return true;
    try { return probe(n, 'dormir') === 'oui'; } catch { return false; } // ne répond plus : compté comme au repos
  }
  function rest(s) {
    for (const x of s.slots.filter(y => y.state === 'pret')) {
      if (!active(unit.app(x.n)) || isBusy(x.n)) { delete x.idle; continue; }
      x.idle ||= now();
      if (now() - x.idle >= IDLE_MS) { quiet('systemctl', ['stop', unit.app(x.n)]); delete x.idle; }
    }
  }
  const stateOf = x => {
    if (x.state === 'creation') return 'attente';
    return x.state === 'pret' && x.live !== x.app ? 'certificat' : x.state;
  };
  // top : nombre de personnes que ce serveur peut tenir ; l'administration n'en accepte pas plus
  const report = s => ({ top: s.top ?? 0, domain: o.domain, ip: names.ip(), wild: s.wild ?? 'dns', taken: names.taken(), clear: s.clear || [], away: s.away || [], free: freeMb(), total: Math.floor(os.totalmem() / 1048576), kept: s.slots.filter(x => x.state === 'ferme').map(x => ({ n: x.n, since: x.closed, ...(x.stuck ? { stuck: true } : {}) })),
    spaces: [...s.failed.map(f => ({ ref: f.ref, state: 'erreur', error: f.error })), ...s.slots.filter(x => !s.failed.some(f => f.ref === x.ref)).map(x => ({ ref: x.ref, host: String(x.app || '').slice(8).split('.')[0], state: stateOf(x), ...(x.late ? { error: 'certificat pas encore obtenu' } : {}) }))] });
  // ouvre ce qui manque ; un échec est retenté de plus en plus tard, et dit une seule fois
  function serve(s, w, seats) {
    const x = s.slots.find(y => y.ref === w.ref), f = s.failed.find(y => y.ref === w.ref);
    if (x?.state === 'pret' && x.app !== `https://${w.host}.${o.domain}`) { apart(() => move(s, x, w)); return; }
    if (x?.state === 'pret' || x?.state === 'creation' || (f && f.retry > now()) || s.slots.filter(y => y.state === 'pret').length >= seats) return;
    try { if (x) reopen(s, x, w); else create(s, w); s.failed = s.failed.filter(y => y !== f); } catch (e) {
      const n = (f?.tries || 0) + 1, error = String(e.message).split('\n')[0].slice(0, 200);
      s.failed = [...s.failed.filter(y => y !== f), { ref: w.ref, tries: n, retry: now() + Math.min(360, 5 * 2 ** (n - 1)) * MIN, error }];
      console.error('espaces :', error); if (n === 1) say('Kalyxo : espace pas créé', error);
    }
  }

  // place plus confirmée depuis trop longtemps : retirée peut-être, on ne le saurait pas. Celui du propriétaire n'est pas concerné
  function silence(s, unsure) {
    for (const x of s.slots.filter(y => y.state === 'pret' && unsure(y))) {
      x.heard ||= now();
      if (now() - x.heard >= SILENT_MS) { apart(() => close(s, x)); say('Kalyxo : espace fermé par prudence', `La synchro ne répond plus depuis une heure : l’espace n° ${x.n} est fermé, rien n’est effacé. Il se rouvrira seul.`); }
    }
  }

  async function pass() {
    const s = read();
    for (const x of s.slots.filter(y => y.state === 'creation')) clear(s, x);
    s.wild = await names.wild(s.wild);
    apart(() => size(s)); // calcul impossible : le dernier nombre reste
    let answer, places; try { answer = await ask('/porte/espaces', report(s), true); places = await granted(answer); } catch (e) { console.error('espaces :', e.message); silence(s, () => true); shut(s); rest(s); save(s); return; } // synchro injoignable : rien ne change pendant une heure
    const { out, doubt } = places; if (answer.on === true) s.refs = [...out.map(w => w.ref), ...doubt];
    for (const x of s.slots.filter(y => y.state === 'pret')) {
      const w = out.find(y => y.ref === x.ref);
      if (w) { x.space = w.space; x.heard = now(); } else if (!doubt.includes(x.ref)) apart(() => close(s, x)); // code de synchro changé : la nouvelle empreinte remplace l'ancienne
    }
    silence(s, x => doubt.includes(x.ref));
    s.failed = s.failed.filter(f => out.some(w => w.ref === f.ref) || doubt.includes(f.ref));
    const seats = widen(out.length + doubt.length); for (const w of out) serve(s, w, seats);
    apart(() => table(s)); shut(s); rest(s); save(s);
    // réponses du DNS et des adresses : à la fin, jamais avant une fermeture. Un nom demandé entre-temps est vu au passage suivant
    Object.assign(s, await names.check((Array.isArray(answer.wish) ? answer.wish : []).filter(n => LABEL.test(n)).slice(0, 50))); await certify(s); save(s);
    try { await ask('/porte/espaces', report(s), true); } catch { /* au prochain passage */ }
  }
  return { pass, read, probe };
}
module.exports = { createEspaces, createNames, answers, capacity, steady, NEED_MB, IDLE_MS, STEADY };

if (require.main === module) {
  const e = process.env;
  for (const k of ['STATE_DIRECTORY', 'SYNC', 'KEYS_FILE', 'SPACES_FILE', 'LOGIN_URL', 'CREDENTIALS_DIRECTORY']) if (!e[k]) { console.error(`variable manquante : ${k}`); process.exit(1); }
  const loginUrl = new URL(e.LOGIN_URL).origin, host = new URL(loginUrl).hostname, domain = String(e.DOMAINE || host.slice(host.indexOf('.') + 1)).toLowerCase(); // domaine : celui de Mon compte, sauf réglage
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) { console.error('DOMAINE : nom de domaine attendu'); process.exit(1); }
  createEspaces({ state: e.STATE_DIRECTORY, sync: e.SYNC, key: fs.readFileSync(path.join(e.CREDENTIALS_DIRECTORY, 'cle'), 'utf8').trim(), keysFile: e.KEYS_FILE, table: e.SPACES_FILE, loginUrl, domain, askPort: Number(e.ASK_PORT) || 7894, web: (e.WEB_CONFIG || '/etc/caddy/Caddyfile').split(/\s+/), root: '/srv/kalyxo-espaces', etc: '/etc/kalyxo-espaces', claude: '/opt/kalyxo-claude/bin/claude', gateGroup: 'kalyxo-porte', reserve: (e.RESERVE_UNITS || 'kalyxo.service csm-sync.service').split(/\s+/).filter(Boolean) })
    .pass().catch(x => { console.error('espaces :', x.message); process.exitCode = 1; });
}
