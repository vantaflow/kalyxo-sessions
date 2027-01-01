'use strict';
// Ouvre l'application fabriquée, comme un utilisateur, avant de la publier : la fenêtre s'affiche, la page répond, c'est la bonne version, son serveur
// s'arrête avec elle. Les essais lancent le code du dépôt ; ici, c'est le programme livré (fichier oublié au paquet, module natif d'un autre système).
// Usage : node scripts/ouvre-app.js [programme] [arguments] ; sans argument, celui que electron-builder laisse dans dist/. Rien de l'ordinateur n'est
// touché : dossiers, port et réglages à part.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), { spawn } = require('node:child_process');
const { version, build } = require('../package.json');

const nap = ms => new Promise(r => { setTimeout(r, ms); });
const freePort = () => new Promise((ok, ko) => { const s = net.createServer(); s.once('error', ko); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
// dist/win-unpacked/<programme>.exe ; dist/mac… et dist/mac-arm64/<application>.app : celle de ce processeur d'abord
const inside = (d, end = '') => { try { return fs.readdirSync(d).filter(f => f.endsWith(end)).map(f => path.join(d, f)); } catch { return []; } };
function built(dir = path.join(__dirname, '..', 'dist'), platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return [path.join(dir, 'win-unpacked', `${build.win?.executableName || build.productName}.exe`)].find(f => fs.existsSync(f)) || '';
  if (platform !== 'darwin') return '';
  return (arch === 'arm64' ? ['mac-arm64', 'mac'] : ['mac']).flatMap(d => inside(path.join(dir, d), '.app')).flatMap(app => inside(path.join(app, 'Contents', 'MacOS')))[0] || '';
}
async function until(what, ms, fn) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { if (e.fatal) throw e; last = e.message; } await nap(300); } // l'une après l'autre : on attend
  throw new Error(`${what} : rien après ${Math.round(ms / 1000)} s${typeof last === 'string' ? ` (${last.slice(0, 200)})` : ''}`);
}
async function open(exe, args = []) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kalyxo-ouvre-'))), home = path.join(root, 'home'), data = path.join(root, 'data'); for (const d of [home, data]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ onboarded: true, autoUpdate: false }));
  const port = await freePort(), cdp = await freePort(), env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), CSM_PORT: String(port), CSM_DATA: data, CSM_SECRETS_FILE_ONLY: '1', CSM_NO_RTK: '1', CSM_NO_PLUGIN_INSTALL: '1' };
  for (const k of ['ELECTRON_RUN_AS_NODE', 'CSM_SERVER', 'CSM_ID', 'CSM_TOKEN']) delete env[k];
  let said = '', ended = null, browser = null;
  const app = spawn(exe, [...args, `--remote-debugging-port=${cdp}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [app.stdout, app.stderr]) s.on('data', c => { said = (said + c).slice(-4000); }); app.on('error', e => { ended = e.message; }); app.on('exit', c => { ended ??= `arrêtée (code ${c})`; });
  const alive = () => { if (ended) throw Object.assign(new Error(`l'application s'est arrêtée toute seule : ${ended}`), { fatal: true }); };
  const pid = () => { try { return Number(fs.readFileSync(path.join(data, 'server.pid'), 'utf8')); } catch { return 0; } };
  try {
    browser = await until('fenêtre', 90000, async () => { alive(); return require('playwright-core').chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { timeout: 5000 }); });
    const page = await until('page de Kalyxo', 90000, () => { alive(); return browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith(`http://127.0.0.1:${port}/`)); });
    await until('page prête', 90000, async () => { alive(); return await page.evaluate(() => document.documentElement.dataset.ready) === '1'; });
    const got = await page.evaluate(() => api('GET', '/api/version').then(v => v.version)), shown = await page.evaluate(() => window.csmNative?.appVersion?.());
    if (got !== version || shown !== version) throw new Error(`version attendue ${version}, serveur ${got}, application ${shown}`);
    if (!pid()) throw new Error('serveur non noté dans ses données');
    return `Kalyxo ${version} s'ouvre : fenêtre, page et serveur bons`;
  } catch (e) { throw new Error(`${e.message}\n--- ce qu'elle a dit ---\n${said.trim().split('\n').slice(-12).join('\n')}`); } finally {
    await browser?.close().catch(() => { }); app.kill(); const s = pid(); if (s) try { process.kill(s); } catch { /* déjà arrêté avec elle */ }
    await nap(1500); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
module.exports = { built, open };
if (require.main === module) {
  const [exe = built(), ...args] = process.argv.slice(2);
  if (!exe) { console.error('aucune application fabriquée dans dist/'); process.exit(1); }
  open(exe, args).then(m => { console.log(m); process.exit(0); }, e => { console.error(`::error::${e.message.split('\n')[0]}`); console.error(e.message); process.exit(1); });
}
