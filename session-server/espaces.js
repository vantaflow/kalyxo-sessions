'use strict';
// Espaces d'autres personnes sur ce serveur, en root, chaque minute. La synchro dit quelles places le propriétaire a accordées (interrupteur de
// l'administration, éteint au départ) ; ici, chacune est revérifiée puis tenue : compte Linux, disque à taille fixe, réseau, coffre et service à
// elle seule. La porte n'apprend un espace qu'une fois prêt (table SPACES_FILE). Retiré ou éteint : fermé, jamais effacé.
// Rien de ce que la personne a écrit n'entre ici : le numéro, le compte Linux et l'adresse sont choisis par ce programme.
// Relançable : une création coupée en route est défaite au passage suivant. Seul ce qu'une création ratée vient de poser est retiré.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const HEX64 = /^[0-9a-f]{64}$/, REF = /^[0-9a-f]{24}$/, MIN = 60e3;
const NEED_MB = 1300, DISK_GB = 10, DISK_SPARE_GB = 10, IDLE_MS = 30 * MIN, KEPT_MS = 30 * 864e5, TOP = 2;
const SILENT_MS = 60 * MIN; // synchro muette : au bout d'une heure sans confirmation, l'espace d'une autre personne se ferme ; il se rouvre seul à la première réponse

function createEspaces(o) {
  const now = o.now || Date.now, stateFile = path.join(o.state, 'etat.json');
  const sh = o.sh || ((cmd, args, opt = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 120e3, stdio: ['pipe', 'pipe', 'pipe'], ...opt }));
  const quiet = (...a) => { try { return sh(...a); } catch (e) { console.error('espaces :', String(e.message).split('\n')[0]); return ''; } };
  // état illisible : on s'arrête, sans rien refaire par-dessus
  const read = () => { let t; try { t = fs.readFileSync(stateFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { slots: [], failed: [], given: {} }; throw e; } const s = JSON.parse(t); return { slots: s.slots, failed: s.failed || [], given: s.given || {} }; };
  const save = s => { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(s), { mode: 0o600 }); fs.renameSync(stateFile + '.tmp', stateFile); };
  const say = (title, text) => { console.log(title, text); try { sh('/usr/local/sbin/csm-dire', [title, '3', 'house', text]); } catch { /* alerte facultative */ } };
  const home = n => path.join(o.root, String(n)), image = n => path.join(o.root, 'images', `${n}.img`), cred = n => path.join(o.etc, 'coffre', `${n}.cred`), envFile = n => path.join(o.etc, `${n}.env`), user = n => `kalyxo-e${n}`;
  const unit = { app: n => `kalyxo-espace@${n}.service`, net: n => `kalyxo-espace-reseau@${n}.service`, disk: n => `kalyxo-espace-disque@${n}.service`, socket: n => `kalyxo-espace-relais@${n}.socket`, relay: n => `kalyxo-espace-relais@${n}.service` };
  const ctl = (...a) => sh('systemctl', a), active = u => { try { return ctl('is-active', u).trim() === 'active'; } catch { return false; } };
  const freeMb = o.freeMb || (() => Math.floor(Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1] || 0) / 1024));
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
    const out = [], doubt = [], limit = Math.min(TOP, o.addresses.length), mine = ownerKeys(), seen = new Set();
    for (const x of answer.list) {
      if (!HEX64.test(x?.space) || !REF.test(x?.ref) || seen.has(x.ref) || seen.has(x.space) || mine.includes(x.space)) continue;
      seen.add(x.ref); seen.add(x.space);
      let a; try { a = await ask('/porte/compte', { space: x.space }); } catch { doubt.push(x.ref); continue; }
      if (a.on === true && a.owner === false && a.place === true && out.length < limit) out.push({ space: x.space, ref: x.ref });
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
  // adresse : celle que cette personne avait, sinon une que personne n'a eue. Faute de mieux, celle d'une personne partie ; la porte efface alors ce
  // que le navigateur en gardait (reused). given : adresse → dernier repère qui l'a eue
  function address(s, ref) {
    const free = o.addresses.filter(u => !s.slots.some(x => x.state !== 'ferme' && x.app === u)), app = free.find(u => s.given[u] === ref) || free.find(u => !s.given[u]) || free[0];
    if (!app) throw new Error('plus d’adresse libre');
    const reused = !!s.given[app] && s.given[app] !== ref; s.given[app] = ref; return { app, reused };
  }

  function create(s, w) {
    room(0);
    const n = number(s), had = { ...s.given }, x = { n, ref: w.ref, space: w.space, ...address(s, w.ref), state: 'creation', made: now() };
    s.slots.push(x); save(s); // écrit avant de commencer : coupé en route, on sait quoi défaire
    try { for (const st of steps) st.go(n, x); } catch (e) { if (clear(s, x)) { s.given = had; save(s); } throw e; }
    x.state = 'pret'; x.heard = now(); save(s);
    say('Kalyxo : espace prêt', `Une personne acceptée peut entrer dans son espace (n° ${n}).`);
  }
  function reopen(s, x, w) {
    room(x.n); const had = { ...s.given }, a = address(s, x.ref), again = x.app === a.app && x.reused; // l'ancien occupant a pu laisser quelque chose avant elle
    try { ctl('start', unit.disk(x.n)); settings(x.n, a.app); start(x.n); } catch (e) { stop(x.n); s.given = had; throw e; }
    Object.assign(x, { state: 'pret', heard: now(), app: a.app, reused: a.reused || again || undefined, space: w.space }); for (const k of ['closed', 'idle', 'told', 'stuck']) delete x[k]; save(s);
  }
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
  function isBusy(n) { if (active(unit.relay(n))) return true; try { return probe(n) === 'oui'; } catch { return false; } } // ne répond plus : compté comme au repos
  function rest(s) {
    for (const x of s.slots.filter(y => y.state === 'pret')) {
      if (!active(unit.app(x.n)) || isBusy(x.n)) { delete x.idle; continue; }
      x.idle ||= now();
      if (now() - x.idle >= IDLE_MS) { quiet('systemctl', ['stop', unit.app(x.n)]); delete x.idle; }
    }
  }
  // top : ce que ce programme sait vraiment tenir ; l'administration ne propose pas plus
  const report = s => ({ top: Math.min(TOP, o.addresses.length), free: freeMb(), total: Math.floor(os.totalmem() / 1048576), kept: s.slots.filter(x => x.state === 'ferme').map(x => ({ n: x.n, since: x.closed, ...(x.stuck ? { stuck: true } : {}) })),
    spaces: [...s.failed.map(f => ({ ref: f.ref, state: 'erreur', error: f.error })), ...s.slots.filter(x => !s.failed.some(f => f.ref === x.ref)).map(x => ({ ref: x.ref, state: x.state === 'creation' ? 'attente' : x.state }))] });
  // ouvre ce qui manque ; un échec est retenté de plus en plus tard, et dit une seule fois
  function serve(s, w) {
    const x = s.slots.find(y => y.ref === w.ref), f = s.failed.find(y => y.ref === w.ref);
    if (x?.state === 'pret' || x?.state === 'creation' || (f && f.retry > now()) || s.slots.filter(y => y.state === 'pret').length >= TOP) return;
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
    let answer, places; try { answer = await ask('/porte/espaces', report(s), true); places = await granted(answer); } catch (e) { console.error('espaces :', e.message); silence(s, () => true); shut(s); rest(s); save(s); return; } // synchro injoignable : rien ne change pendant une heure
    const { out, doubt } = places;
    for (const x of s.slots.filter(y => y.state === 'pret')) {
      const w = out.find(y => y.ref === x.ref);
      if (w) { x.space = w.space; x.heard = now(); } else if (!doubt.includes(x.ref)) apart(() => close(s, x)); // code de synchro changé : la nouvelle empreinte remplace l'ancienne
    }
    silence(s, x => doubt.includes(x.ref));
    s.failed = s.failed.filter(f => out.some(w => w.ref === f.ref) || doubt.includes(f.ref));
    for (const w of out) serve(s, w);
    apart(() => table(s)); shut(s); rest(s); save(s);
    try { await ask('/porte/espaces', report(s), true); } catch { /* au prochain passage */ }
  }
  return { pass, read, probe };
}
module.exports = { createEspaces, NEED_MB, IDLE_MS, TOP };

if (require.main === module) {
  const e = process.env;
  for (const k of ['STATE_DIRECTORY', 'SYNC', 'KEYS_FILE', 'SPACES_FILE', 'LOGIN_URL', 'ADRESSES', 'CREDENTIALS_DIRECTORY']) if (!e[k]) { console.error(`variable manquante : ${k}`); process.exit(1); }
  const addresses = e.ADRESSES.split(/\s+/).filter(u => { try { return new URL(u).origin === u && u.startsWith('https://'); } catch { return false; } });
  createEspaces({ state: e.STATE_DIRECTORY, sync: e.SYNC, key: fs.readFileSync(path.join(e.CREDENTIALS_DIRECTORY, 'cle'), 'utf8').trim(), keysFile: e.KEYS_FILE, table: e.SPACES_FILE, loginUrl: new URL(e.LOGIN_URL).origin, addresses, root: '/srv/kalyxo-espaces', etc: '/etc/kalyxo-espaces', claude: '/opt/kalyxo-claude/bin/claude', gateGroup: 'kalyxo-porte' })
    .pass().catch(x => { console.error('espaces :', x.message); process.exitCode = 1; });
}
