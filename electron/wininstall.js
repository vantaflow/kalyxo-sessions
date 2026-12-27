'use strict';
// Installation d'une mise à jour sous Windows : fenêtre « installation en cours » (install-window.ps1), app rouverte
// pendant ce temps, résultat de l'installeur, réveil récent de l'ordinateur. 27/12 : premier essai raté sans aucune
// trace, quelques secondes après un réveil ; l'installeur silencieux abandonne sans rien dire s'il ne peut pas fermer
// un programme de Kalyxo, et ne rouvre pas l'app.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execFile, spawn } = require('node:child_process');
const { psEnv } = require('../lib/psenv');

const REOPEN_MS = 10 * 60e3; // au-delà, une installation encore notée « en cours » n'empêche plus d'ouvrir l'app
const files = dir => ({ config: path.join(dir, 'update-window.json'), result: path.join(dir, 'update-result.json'), signal: path.join(dir, 'update-show'), attempt: path.join(dir, 'update-attempt.json') });
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
const powershell = () => path.join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const system32 = name => path.join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32', name);

const TEXTS = {
  fr: v => ({ title: `Installation de la version ${v}…`, body: 'Kalyxo va se rouvrir tout seul. Cela peut prendre quelques minutes.', quitBody: 'Kalyxo sera à jour à sa prochaine ouverture. Cela peut prendre quelques minutes.',
    failTitle: 'La mise à jour n’a pas abouti', failBody: 'Tes sessions sont intactes. Kalyxo reste dans sa version actuelle et réessaiera plus tard.', brokenBody: 'L’installation est relancée pour réparer Kalyxo. Tes sessions sont intactes.',
    stuckBody: 'L’installation semble bloquée. Redémarre l’ordinateur, puis ouvre Kalyxo. Tes sessions sont intactes.', alone: 'Une mise à jour de Kalyxo est en cours. Ouvre-le de nouveau dans quelques minutes.\n\nSi ce message revient, redémarre l’ordinateur.' }),
  en: v => ({ title: `Installing version ${v}…`, body: 'Kalyxo will reopen by itself. This can take a few minutes.', quitBody: 'Kalyxo will be up to date next time you open it. This can take a few minutes.',
    failTitle: 'The update did not complete', failBody: 'Your sessions are safe. Kalyxo stays on its current version and will try again later.', brokenBody: 'The installer is starting again to repair Kalyxo. Your sessions are safe.',
    stuckBody: 'The installation seems stuck. Restart the computer, then open Kalyxo. Your sessions are safe.', alone: 'A Kalyxo update is in progress. Open it again in a few minutes.\n\nIf this message comes back, restart the computer.' }),
};

// Fenêtre lancée à part (elle survit à la fermeture de l'app). Un échec ici n'arrête jamais l'installation.
function showWindow({ dir, version, installer, exe, relaunch, lang, quiet = false, headless = false, armMs = 6 * 60e3, startMs = 60e3, maxMs = 20 * 60e3 }) {
  const f = files(dir), { quitBody, ...text } = (TEXTS[lang] || TEXTS.fr)(version);
  for (const x of [f.result, f.signal]) fs.rmSync(x, { force: true });
  fs.writeFileSync(f.config, JSON.stringify({ version, installer, exe, dir: path.dirname(exe), relaunch: !!relaunch, quiet, headless, armMs, startMs, maxMs, attempt: f.attempt, askedAt: Date.now(), result: f.result, signal: f.signal, mutex: 'KalyxoInstallWindow-' + crypto.createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 12), text: relaunch ? text : { ...text, body: quitBody } }));
  // Par « start » : PowerShell lancé « detached » (sans console) s'arrête aussitôt, et un fils direct de l'app est fermé avec
  // elle. Hors du dossier de l'app, qui va être remplacé. Chemins entre guillemets (un nom Windows n'en contient jamais).
  const q = s => `"${s}"`;
  const cmd = `start "" /b ${q(powershell())} -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -File ${q(path.join(__dirname, 'install-window.ps1'))} -Config ${q(f.config)}`;
  const p = spawn(system32('cmd.exe'), ['/d', '/s', '/c', q(cmd)], { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, cwd: os.tmpdir(), env: psEnv() });
  p.on('error', () => { /* PowerShell interdit : installation sans fenêtre */ });
  p.unref();
  return p;
}

const isRunning = name => { try { return execFileSync(system32('tasklist.exe'), ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 5000, windowsHide: true }).toLowerCase().includes(name.toLowerCase().slice(0, 25)); } catch { return false; } };

// installeur de la dernière tentative encore en cours : un second ne ferait rien, app fermée pour rien
const stillInstalling = (dir, running = isRunning) => { const a = readJson(files(dir).attempt); return !!a?.installer && running(a.installer); };

// L'app vient d'être ouverte pendant que l'installeur la remplace : elle doit se refermer tout de suite (ouverte, elle
// le ferait échouer). 'shown' : la fenêtre d'installation est passée devant ; 'alone' : pas de fenêtre (PowerShell
// interdit), l'app le dit elle-même ; '' : pas d'installation en cours, l'app s'ouvre.
function reopenedDuringInstall({ dir, version, running = isRunning, now = Date.now(), waitMs = 3000 }) {
  const f = files(dir), a = readJson(f.attempt);
  if (!a?.installer || a.from !== version || !(now - a.at >= 0 && now - a.at < REOPEN_MS)) return '';
  if (readJson(f.result)?.version === a.version || !running(a.installer)) return ''; // terminée, réussie ou non
  try { fs.writeFileSync(f.signal, ''); } catch { return 'alone'; }
  for (let t = 0; t < waitMs; t += 100) { // la fenêtre efface la demande en la lisant
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    if (!fs.existsSync(f.signal)) return 'shown';
  }
  fs.rmSync(f.signal, { force: true });
  return 'alone';
}

// résultat de la dernière installation, en une phrase pour le journal ; lu une fois
function takeResult(dir, version) {
  const f = files(dir), r = readJson(f.result);
  if (r?.version !== version) return '';
  fs.rmSync(f.result, { force: true });
  const why = { ok: 'terminée', failed: 'fichiers non remplacés', timeout: 'installeur toujours en cours, suivi abandonné', 'not-started': 'installeur jamais démarré' }[r.why] || String(r.why).slice(0, 200);
  // réussie : l'app se fermait encore au départ de l'installeur, la liste n'apprend rien
  const left = r.ok ? [] : [r.left].flat().filter(Boolean);
  const open = left.length ? ", programmes de Kalyxo encore ouverts (* : après l'échec) : " + left.join(', ').slice(0, 600) : '';
  return `${why}, code de sortie ${r.code ?? 'inconnu'}, ${r.seconds} s${open}`;
}

// dernier réveil de l'ordinateur (journal de Windows : l'app n'était pas forcément ouverte) ; 0 si inconnu
const lastWake = () => new Promise(resolve => {
  execFile(powershell(), ['-NoProfile', '-NonInteractive', '-Command',
    "$e = Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-Power';Id=107,507} -MaxEvents 1 -ErrorAction Stop; [DateTimeOffset]::new($e.TimeCreated).ToUnixTimeMilliseconds()"],
  { env: psEnv(), timeout: 15e3, windowsHide: true, encoding: 'utf8' }, (err, out) => resolve(err ? 0 : Number(String(out).trim()) || 0));
});

module.exports = { showWindow, reopenedDuringInstall, stillInstalling, takeResult, lastWake, isRunning, files, TEXTS };
