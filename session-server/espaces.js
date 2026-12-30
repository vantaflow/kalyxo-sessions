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
const NEED_MB = 1300, DISK_GB = 10, DISK_SPARE_GB = 10, IDLE_MS = 30 * MIN, TOP = 2;

function createEspaces(o) {
  const now = o.now || Date.now, stateFile = path.join(o.state, 'etat.json');
  const sh = o.sh || ((cmd, args, opt = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 120e3, stdio: ['pipe', 'pipe', 'pipe'], ...opt }));
  const quiet = (...a) => { try { return sh(...a); } catch (e) { console.error('espaces :', String(e.message).split('\n')[0]); return ''; } };
  // état illisible : on s'arrête, sans rien refaire par-dessus
  const read = () => { let t; try { t = fs.readFileSync(stateFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { slots: [], failed: [] }; throw e; } const s = JSON.parse(t); return { slots: s.slots, failed: s.failed || [] }; };
  const save = s => { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(s), { mode: 0o600 }); fs.renameSync(stateFile + '.tmp', stateFile); };
  const say = (title, text) => { console.log(title, text); try { sh('/usr/local/sbin/csm-dire', [title, '3', 'house', text]); } catch { /* alerte facultative */ } };
  const home = n => path.join(o.root, String(n)), image = n => path.join(o.root, 'images', `${n}.img`), cred = n => path.join(o.etc, 'coffre', `${n}.cred`), envFile = n => path.join(o.etc, `${n}.env`), user = n => `kalyxo-e${n}`;
  const unit = { app: n => `kalyxo-espace@${n}.service`, net: n => `kalyxo-espace-reseau@${n}.service`, disk: n => `kalyxo-espace-disque@${n}.service`, socket: n => `kalyxo-espace-relais@${n}.socket`, relay: n => `kalyxo-espace-relais@${n}.service` };
  const ctl = (...a) => sh('systemctl', a), active = u => { try { return ctl('is-active', u).trim() === 'active'; } catch { return false; } };
  const freeMb = o.freeMb || (() => Math.floor(Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1] || 0) / 1024));
  const diskGb = o.diskGb || (() => { const s = fs.statfsSync(o.root); return Math.floor(s.bavail * s.bsize / 1e9); });
  // réponse d'un espace : programme lancé dans son réseau, sous le compte « personne »
  const probe = (n, what = '') => sh('nsenter', [`--net=/run/netns/${user(n)}`, '--', 'setpriv', '--reuid=65534', '--regid=65534', '--clear-groups', '--no-new-privs', process.execPath, '--max-old-space-size=64', path.join(__dirname, 'sonde.js'), ...(what ? [what] : [])], { timeout: what ? 90e3 : 20e3 }).trim();

  async function ask(p, body, auth) {
    const r = await fetch(o.sync + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${o.key}` } : {}) }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`synchro : ${p} ${r.status}`);
    return r.json();
  }
  const ownerKeys = () => fs.readFileSync(o.keysFile, 'utf8').split(/\s+/).filter(k => HEX64.test(k));
  // places accordées, revérifiées une à une. doubt : pas de réponse sûre pour celles-là, on n'ouvre ni ne ferme rien
  async function granted(answer) {
    const out = [], doubt = [], limit = Math.min(TOP, o.addresses.length), mine = ownerKeys(), seen = new Set();
    for (const x of answer.on === true && Array.isArray(answer.list) ? answer.list : []) {
      if (!HEX64.test(x?.space) || !REF.test(x?.ref) || seen.has(x.ref) || seen.has(x.space) || mine.includes(x.space)) continue;
      seen.add(x.ref); seen.add(x.space);
      let a; try { a = await ask('/porte/compte', { space: x.space }); } catch { doubt.push(x.ref); continue; }
      if (a.on === true && a.owner === false && a.place === true && out.length < limit) out.push({ space: x.space, ref: x.ref });
    }
    return { out, doubt };
  }

  // table lue par la porte : espaces prêts seulement ; écrite d'un coup, lisible par elle, modifiable par root seul
  function table(s) {
    const text = JSON.stringify({ espaces: s.slots.filter(x => x.state === 'pret').map(x => ({ k: x.space, app: x.app, host: `10.77.${x.n}.2`, port: 7892 })) }) + '\n';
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
  function exists(u) { try { sh('getent', ['passwd', u]); return true; } catch { return false; } }
  // chaque étape de la création avec sa marche arrière ; celle-ci supporte qu'il n'y ait rien à défaire
  const gone = p => fs.rmSync(p, { force: true });
  const steps = [
    { go: n => sh('useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', home(n), '--shell', '/usr/sbin/nologin', user(n)]), undo: n => { if (exists(user(n))) quiet('userdel', [user(n)]); } },
    { go: n => { sh('fallocate', ['-l', `${DISK_GB}G`, image(n)]); fs.chmodSync(image(n), 0o600); sh('mkfs.ext4', ['-q', '-F', '-m', '0', image(n)]); }, undo: n => gone(image(n)) },
    { go: n => {
      fs.mkdirSync(home(n), { mode: 0o700 }); ctl('start', unit.disk(n));
      for (const d of ['', 'donnees', 'projets', 'fichiers', '.claude']) sh('install', ['-d', '-m', '700', '-o', user(n), '-g', user(n), path.join(home(n), d)]);
    }, undo: n => { quiet('systemctl', ['stop', unit.disk(n)]); try { fs.rmdirSync(home(n)); } catch (e) { if (e.code !== 'ENOENT') throw e; } } }, // rmdir : jamais un dossier plein
    { go: n => sh('systemd-creds', ['encrypt', '--with-key=host', '--name=kalyxo-coffre', '-', cred(n)], { input: crypto.randomBytes(48).toString('base64') }), undo: n => gone(cred(n)) },
    { go: (n, x) => settings(n, x.app), undo: n => gone(envFile(n)) },
    { go: n => start(n), undo: n => quit(n) },
  ];
  const undo = n => { for (const st of [...steps].reverse()) st.undo(n); };
  // numéro jamais réutilisé tant qu'il en reste quelque chose : les données d'une personne ne passent pas à une autre
  function number(s) { for (let n = 1; n < 200; n++) if (!s.slots.some(x => x.n === n) && !fs.existsSync(image(n)) && !fs.existsSync(home(n)) && !exists(user(n))) return n; throw new Error('plus de numéro libre'); }
  const address = s => { const a = o.addresses.find(u => !s.slots.some(x => x.state !== 'ferme' && x.app === u)); if (!a) throw new Error('plus d’adresse libre'); return a; };

  function create(s, w) {
    room(0);
    const n = number(s), x = { n, ref: w.ref, space: w.space, app: address(s), state: 'creation', made: now() };
    s.slots.push(x); save(s); // écrit avant de commencer : coupé en route, on sait quoi défaire
    try { for (const st of steps) st.go(n, x); } catch (e) { undo(n); s.slots.splice(s.slots.indexOf(x), 1); save(s); throw e; }
    x.state = 'pret'; save(s);
    say('Kalyxo : espace prêt', `Une personne acceptée peut entrer dans son espace (n° ${n}).`);
  }
  function reopen(s, x, w) {
    room(x.n); const app = address(s);
    try { ctl('start', unit.disk(x.n)); settings(x.n, app); start(x.n); } catch (e) { stop(x.n); throw e; }
    Object.assign(x, { state: 'pret', app, space: w.space }); delete x.closed; delete x.idle; save(s);
  }
  function close(s, x) {
    x.state = 'ferme'; x.closed = now(); delete x.idle; save(s); table(s); // la porte d'abord : plus personne n'entre pendant l'arrêt
    stop(x.n);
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
  const report = s => ({ free: freeMb(), total: Math.floor(os.totalmem() / 1048576), kept: s.slots.filter(x => x.state === 'ferme').length,
    spaces: [...s.failed.map(f => ({ ref: f.ref, state: 'erreur', error: f.error })), ...s.slots.filter(x => !s.failed.some(f => f.ref === x.ref)).map(x => ({ ref: x.ref, state: x.state === 'creation' ? 'attente' : x.state }))] });
  // ouvre ce qui manque ; un échec est retenté de plus en plus tard, et dit une seule fois
  function serve(s, w) {
    const x = s.slots.find(y => y.ref === w.ref), f = s.failed.find(y => y.ref === w.ref);
    if (x?.state === 'pret' || (f && f.retry > now()) || s.slots.filter(y => y.state === 'pret').length >= TOP) return;
    try { if (x) reopen(s, x, w); else create(s, w); s.failed = s.failed.filter(y => y !== f); } catch (e) {
      const n = (f?.tries || 0) + 1, error = String(e.message).split('\n')[0].slice(0, 200);
      s.failed = [...s.failed.filter(y => y !== f), { ref: w.ref, tries: n, retry: now() + Math.min(360, 5 * 2 ** (n - 1)) * MIN, error }];
      console.error('espaces :', error); if (n === 1) say('Kalyxo : espace pas créé', error);
    }
  }

  async function pass() {
    const s = read();
    for (const x of s.slots.filter(y => y.state === 'creation')) { undo(x.n); s.slots.splice(s.slots.indexOf(x), 1); save(s); }
    let answer; try { answer = await ask('/porte/espaces', report(s), true); } catch (e) { console.error('espaces :', e.message); rest(s); save(s); return; } // synchro injoignable : rien ne change
    const { out, doubt } = await granted(answer);
    for (const x of s.slots.filter(y => y.state === 'pret')) {
      const w = out.find(y => y.ref === x.ref);
      if (w) x.space = w.space; else if (!doubt.includes(x.ref)) close(s, x); // code de synchro changé : la nouvelle empreinte remplace l'ancienne
    }
    s.failed = s.failed.filter(f => out.some(w => w.ref === f.ref) || doubt.includes(f.ref));
    for (const w of out) serve(s, w);
    table(s); rest(s); save(s);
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
