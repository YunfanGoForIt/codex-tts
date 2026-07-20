$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$startScript = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'start-background.ps1'))
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$valueName = 'CodexMosiTTS'
$command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startScript`""

& $startScript
try {
    New-Item -Path $runKey -Force | Out-Null
    New-ItemProperty -Path $runKey -Name $valueName -PropertyType String -Value $command -Force | Out-Null
} catch {
    & (Join-Path $PSScriptRoot 'stop.ps1')
    throw
}
Write-Output "Autostart installed for the current Windows user: $valueName"
