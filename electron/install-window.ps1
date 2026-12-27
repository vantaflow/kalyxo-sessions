# Fenêtre « installation en cours » (Windows), lancée par electron/wininstall.js juste avant l'installeur. Programme à part :
# elle reste affichée pendant que Kalyxo est fermé et remplacé. Elle suit l'installeur, note son résultat (code de sortie,
# durée, programmes de Kalyxo encore ouverts) et, s'il a échoué, rouvre l'app : l'installeur silencieux ne le fait pas.
# Elle ne lance jamais l'installation elle-même : si elle ne s'affiche pas, la mise à jour se fait quand même.
param([Parameter(Mandatory = $true)][string]$Config)
$ErrorActionPreference = 'Stop'
$c = [IO.File]::ReadAllText($Config, [Text.Encoding]::UTF8) | ConvertFrom-Json
$mutex = New-Object Threading.Mutex($false, $c.mutex)
if (-not $mutex.WaitOne(0)) { exit 0 }

$clock = [Diagnostics.Stopwatch]::StartNew()
$state = @{ phase = 'wait'; proc = $null; handle = $null; code = $null; left = @(); ok = $false; until = 0; installAt = 0; armedAt = -1; relaunch = [bool]$c.relaunch }

function Get-AppVersion {
  try { ([IO.File]::ReadAllText((Join-Path $c.dir 'resources\app\package.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).version } catch { '' }
}
# programmes de Kalyxo encore ouverts : leur nom et le script lancé, jamais la ligne de commande entière
function Get-Leftover {
  try {
    @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($c.dir + '\', 'OrdinalIgnoreCase') } | ForEach-Object {
        if ($_.CommandLine -match '([\w.-]+\.js)\b') { "$($_.Name) ($($Matches[1]))" } else { $_.Name }
      } | Select-Object -First 20)
  } catch { @() }
}
# l'app a lancé l'installeur (essai noté depuis l'ouverture de cette fenêtre, même si elle a mis du temps à démarrer)
function Test-Armed {
  try { ([IO.File]::ReadAllText($c.attempt, [Text.Encoding]::UTF8) | ConvertFrom-Json).at -ge $c.askedAt } catch { $false }
}
function Find-Installer {
  $name = [IO.Path]::GetFileNameWithoutExtension($c.installer)
  Get-Process -Name $name -ErrorAction SilentlyContinue | Select-Object -First 1
}
function Save-Result([string]$why) {
  $r = @{ version = $c.version; ok = $state.ok; code = $state.code; why = $why; left = @($state.left); found = (Get-AppVersion)
    seconds = [Math]::Round(($clock.ElapsedMilliseconds - $state.installAt) / 1000)
  }
  try { [IO.File]::WriteAllText($c.result, ($r | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false))) } catch { }
}

if (-not $c.headless) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  [Windows.Forms.Application]::EnableVisualStyles()
  $form = New-Object Windows.Forms.Form -Property @{
    Text = 'Kalyxo Sessions'; ClientSize = '440,132'; StartPosition = 'CenterScreen'; FormBorderStyle = 'FixedDialog'
    MaximizeBox = $false; MinimizeBox = $true; ControlBox = $true; BackColor = 'White'; AutoScaleMode = 'Dpi'
    Font = (New-Object Drawing.Font('Segoe UI', 10))
  }
  try { $form.Icon = [Drawing.Icon]::ExtractAssociatedIcon($c.installer) } catch { }
  $title = New-Object Windows.Forms.Label -Property @{ Text = $c.text.title; Location = '20,16'; Size = '400,24'; Font = (New-Object Drawing.Font('Segoe UI Semibold', 11)) }
  $body = New-Object Windows.Forms.Label -Property @{ Text = $c.text.body; Location = '20,44'; Size = '400,42' }
  $bar = New-Object Windows.Forms.ProgressBar -Property @{ Style = 'Marquee'; MarqueeAnimationSpeed = 30; Location = '20,96'; Size = '400,14' }
  $form.Controls.AddRange(@($title, $body, $bar))
}
function Set-Text([string]$t, [string]$b) { if ($form) { $title.Text = $t; $body.Text = $b } }
# installation ratée : message, puis app rouverte (une seule instance : si elle l'est déjà, elle passe devant). App à moitié
# remplacée (programme ou version introuvables) : installeur visible, qui la répare.
function Stop-Failed([string]$why) {
  $state.left = @($state.left) + @(Get-Leftover | ForEach-Object { "$_ *" })
  Save-Result $why
  if ($state.proc) { $state.proc.Dispose(); $state.proc = $null; $state.handle = $null }
  $broken = -not (Test-Path -LiteralPath $c.exe) -or -not (Get-AppVersion)
  Set-Text $c.text.failTitle $(if ($broken) { $c.text.brokenBody } else { $c.text.failBody })
  $state.until = $clock.ElapsedMilliseconds + 8000; $state.phase = 'close'
  if (-not (Find-Installer)) {
    if ($broken) { Start-Process -FilePath $c.installer } elseif ($state.relaunch) { Start-Process -FilePath $c.exe }
  }
}
function Stop-Done { $state.ok = $true; Save-Result 'ok'; $state.until = $clock.ElapsedMilliseconds + 30000; $state.phase = 'open' }
function Show-Front { if ($form) { $form.WindowState = 'Normal'; $form.TopMost = $true; $form.Activate(); $form.TopMost = $false } }
function Stop-Watch { $state.phase = 'end'; if ($form) { $form.Close() } }

function Step {
  $now = $clock.ElapsedMilliseconds
  # Kalyxo rouvert pendant l'installation (il s'est refermé aussitôt) : la fenêtre passe devant
  # et la nouvelle version s'ouvrira à la fin, même pour une installation faite en quittant
  if (Test-Path -LiteralPath $c.signal) { Remove-Item -LiteralPath $c.signal -Force -ErrorAction SilentlyContinue; $state.asked = -not $state.relaunch; $state.relaunch = $true; Show-Front }
  switch ($state.phase) {
    'wait' {
      $p = Find-Installer
      if ($p) {
        $state.proc = $p; $state.installAt = $now
        try { $state.handle = $p.Handle } catch { } # gardé ouvert : le code de sortie reste lisible après la fin
        $state.left = @(Get-Leftover)
        $state.phase = 'run'
      } elseif ($state.armedAt -lt 0) {
        # délai compté du lancement de l'installeur (essai noté par l'app), pas de l'arrêt des sessions qui le précède
        if (Test-Armed) { $state.armedAt = $now; $state.installAt = $now }
        elseif ($now -gt $c.armMs) { Stop-Watch } # l'app a renoncé : elle est toujours ouverte
      } elseif ($now - $state.armedAt -gt $c.startMs) {
        if ((Get-AppVersion) -eq $c.version) { Stop-Done } else { Stop-Failed 'not-started' } # bloqué (antivirus…), ou trop bref pour être vu
      }
    }
    'run' {
      if ($state.proc.HasExited) {
        try { $state.code = $state.proc.ExitCode } catch { }
        $state.until = $now + 5000; $state.phase = 'verify'
      } elseif ($now - $state.installAt -gt $c.maxMs) {
        Save-Result 'timeout'; Set-Text $c.text.failTitle $c.text.stuckBody; Show-Front
        $state.until = $now + 60000; $state.phase = 'close'
      }
    }
    'verify' { # version relue quelques secondes : fichier tenu un instant par l'antivirus
      if ((Get-AppVersion) -eq $c.version) { Stop-Done } elseif ($now -gt $state.until) { Stop-Failed 'failed' }
    }
    'open' { # la nouvelle version affiche sa fenêtre
      if ($state.asked) { $state.asked = $false; Start-Process -FilePath $c.exe }
      $shown = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($c.exe)) -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count
      if ($shown -or -not $state.relaunch -or $now -gt $state.until) { Stop-Watch }
    }
    'close' { if ($now -gt $state.until) { Stop-Watch } }
  }
}

try {
  if ($form) {
    $timer = New-Object Windows.Forms.Timer -Property @{ Interval = 250 }
    $timer.Add_Tick({ try { Step } catch { $e = "$_"; if ($state.phase -eq 'close') { Stop-Watch } else { try { Stop-Failed "error: $e" } catch { Stop-Watch } } } })
    # fermée par l'utilisateur : réduite, le suivi continue (jamais un frein à l'arrêt de Windows)
    $form.Add_FormClosing({ param($s, $e) if ($state.phase -ne 'end' -and $e.CloseReason -eq 'UserClosing') { $e.Cancel = $true; $form.WindowState = 'Minimized' } })
    # installation faite en arrière-plan : réduite dans la barre des tâches, sans passer devant ce que tu fais
    if ($c.quiet) { $form.WindowState = 'Minimized' }
    $form.Add_Shown({ $timer.Start(); if (-not $c.quiet) { Show-Front } })
    [void]$form.ShowDialog()
  } else { while ($state.phase -ne 'end') { Step; Start-Sleep -Milliseconds 200 } }
} finally { $mutex.ReleaseMutex(); $mutex.Dispose() }
