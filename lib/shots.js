'use strict';
// Aperçu en images (panneau Aperçu) : la page locale d'une session, prise en téléphone et en ordinateur par le navigateur déjà installé
// sur la machine (Chrome, Edge ou Chromium ; rien n'est téléchargé). Sur un Kalyxo hébergé, c'est le seul aperçu possible : l'adresse
// « localhost » du téléphone n'est pas celle du serveur. Seulement une adresse locale, jamais Kalyxo lui-même ; profil de navigateur neuf
// et jeté, images rendues sans être gardées.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

const VIEWS = [{ name: 'phone', width: 390, height: 844, scale: 2, mobile: true }, { name: 'desktop', width: 1280, height: 800, scale: 1, mobile: false }];
const MAX_MS = 75e3, SETTLE_MS = 1500, LOAD_MS = 12e3;
const wait = ms => new Promise(r => { setTimeout(r, ms); });

function candidates(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  if (platform === 'win32') return [env['ProgramFiles'], env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean).flatMap(d => [path.win32.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.win32.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]);
  return ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
}
const browser = () => (process.env.CSM_BROWSER ? [process.env.CSM_BROWSER] : candidates()).find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || '';

// adresse locale à prendre, ou '' ; own : port de Kalyxo
function localUrl(v, own) {
  let u; try { u = new URL(String(v)); } catch { return ''; }
  const port = Number(u.port);
  if (!['http:', 'https:'].includes(u.protocol) || !['localhost', '127.0.0.1'].includes(u.hostname) || !port || port === Number(own) || u.username || u.password) return '';
  return u.href;
}

// dialogue avec le navigateur (protocole DevTools) sur un port tiré au hasard, local
async function connect(dir, alive) {
  const file = path.join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 300; i++) {
    if (!alive()) throw new Error('le navigateur ne démarre pas');
    let port = ''; try { [port] = fs.readFileSync(file, 'utf8').split('\n'); } catch { /* pas encore */ }
    if (port) {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    }
    await wait(100);
  }
  throw new Error('le navigateur ne répond pas');
}
async function take(url, bin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kalyxo-images-'));
  // serveur Linux sans espaces de noms : le bac à sable du navigateur n'y démarre pas ; page locale de l'utilisateur seulement
  const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--disable-extensions', '--disable-background-networking', '--disable-gpu', '--mute-audio', '--ignore-certificate-errors', ...(process.env.CSM_SERVER === '1' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), 'about:blank'];
  const unix = process.platform !== 'win32', p = spawn(bin, args, { stdio: 'ignore', windowsHide: true, detached: unix }); let up = true, ws = null;
  // le navigateur et tous ses processus (groupe à part sous macOS et Linux)
  const kill = sig => { try { if (unix) process.kill(-p.pid, sig); else p.kill(sig); } catch { /* déjà fini */ } };
  const ended = new Promise(r => { for (const ev of ['exit', 'error']) p.on(ev, () => { up = false; r(); }); });
  const stop = setTimeout(() => { kill('SIGKILL'); }, MAX_MS);
  try {
    ws = new WebSocket(await connect(dir, () => up), { maxPayload: 64e6 });
    const waits = new Map(); let n = 0, loaded = () => { };
    const fail = () => {
      for (const w of waits.values()) w.no(new Error('navigateur arrêté'));
      waits.clear();
    };
    ws.on('message', m => { const d = JSON.parse(m); const w = waits.get(d.id); if (w) { waits.delete(d.id); if (d.error) w.no(new Error(d.error.message)); else w.ok(d.result); } else if (d.method === 'Page.loadEventFired') loaded(); });
    ws.on('close', fail); ws.on('error', fail);
    await new Promise((ok, no) => { ws.once('open', ok); ws.once('error', no); });
    const cdp = (method, params = {}) => new Promise((ok, no) => { const id = ++n; waits.set(id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
    await cdp('Page.enable');
    async function view(v) {
      await cdp('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.scale, mobile: v.mobile });
      await cdp('Emulation.setTouchEmulationEnabled', { enabled: v.mobile });
      const ready = new Promise(r => { loaded = r; }), nav = await cdp('Page.navigate', { url });
      if (nav.errorText) throw new Error('la page ne répond pas : lance d’abord l’application');
      await Promise.race([ready, wait(LOAD_MS)]); await wait(SETTLE_MS);
      const wide = (await cdp('Runtime.evaluate', { expression: 'document.documentElement.scrollWidth', returnByValue: true })).result?.value || 0;
      const shot = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
      return { name: v.name, width: v.width, height: v.height, overflow: v.mobile && wide > v.width + 1 ? wide : 0, image: 'data:image/jpeg;base64,' + shot.data };
    }
    const out = [];
    for (const v of VIEWS) out.push(await view(v)); // une taille après l'autre : une seule page
    return out;
  } finally {
    clearTimeout(stop); try { ws?.terminate(); } catch { /* déjà fermé */ }
    kill('SIGTERM'); await Promise.race([ended, wait(2000)]);
    kill('SIGKILL'); await wait(100);
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* dossier temporaire encore tenu : nettoyé par le système */ }
  }
}

module.exports = function shots(ctx) {
  let busy = false;
  ctx.route('POST', /^\/api\/sessions\/(\w+)\/preview\/shots$/, async ({ req, res, m }) => {
    if (!ctx.sessions.has(m[1])) return ctx.json(res, 404, { error: 'session inconnue' });
    const s = ctx.sessions.get(m[1]);
    if (s.hookOnly || ctx.collabOf?.(s)) return ctx.json(res, 403, { error: 'indisponible dans une session partagée avec un contact' }); // navigateur hors du bac à sable
    const url = localUrl((await ctx.readBody(req))?.url, ctx.PORT);
    if (!url) return ctx.json(res, 400, { error: 'seulement une adresse locale (http(s)://localhost:port)' });
    const bin = browser();
    if (!bin) return ctx.json(res, 409, { error: 'aucun navigateur trouvé sur cette machine (Chrome, Edge ou Chromium)' });
    if (busy) return ctx.json(res, 429, { error: 'des images sont déjà en cours' });
    busy = true;
    try { ctx.json(res, 200, { url, shots: await take(url, bin) }); } catch (e) { ctx.json(res, 502, { error: e.message }); } finally { busy = false; }
  });
};
Object.assign(module.exports, { candidates, localUrl, take, browser });
