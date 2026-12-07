# Build Compass Widgets and install it for this Windows user (no admin needed).
#
#   powershell -ExecutionPolicy Bypass -File widgets\install.ps1
#
# -NoBuild      install the exe that is already in src-tauri\target\release
# -NoAutostart  don't start the widgets with Windows
# -Uninstall    remove the app, its shortcut and autostart entry (settings are kept
#               in %APPDATA%\app.compass.widgets; delete that folder to forget them)
param([switch]$NoBuild, [switch]$NoAutostart, [switch]$Uninstall)
$ErrorActionPreference = "Stop"

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:LOCALAPPDATA "Programs\Compass Widgets"
$exe = Join-Path $dest "compass-widgets.exe"
$lnk = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Compass Widgets.lnk"
$run = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"

Get-Process compass-widgets -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 600

if ($Uninstall) {
    Remove-ItemProperty -Path $run -Name "Compass Widgets" -ErrorAction SilentlyContinue
    Remove-Item $lnk -ErrorAction SilentlyContinue
    Remove-Item $dest -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "Compass Widgets removed."
    return
}

if (-not $NoBuild) {
    Push-Location (Join-Path $here "src-tauri")
    try { cargo build --release; if ($LASTEXITCODE -ne 0) { throw "cargo build failed" } }
    finally { Pop-Location }
}

$built = Join-Path $here "src-tauri\target\release\compass-widgets.exe"
if (-not (Test-Path $built)) { throw "No build found at $built" }
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item $built $exe -Force

$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = $exe
$s.WorkingDirectory = $dest
$s.Description = "Compass on your desktop"
$s.Save()

if ($NoAutostart) {
    Remove-ItemProperty -Path $run -Name "Compass Widgets" -ErrorAction SilentlyContinue
} else {
    Set-ItemProperty -Path $run -Name "Compass Widgets" -Value ('"' + $exe + '"')
}

Start-Process $exe
Write-Host "Installed to $exe and started. Look for the compass icon by the clock."
