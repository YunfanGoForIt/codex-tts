$ErrorActionPreference = 'Stop'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$valueName = 'CodexMosiTTS'

if (Get-ItemProperty -Path $runKey -Name $valueName -ErrorAction SilentlyContinue) {
    Remove-ItemProperty -Path $runKey -Name $valueName
}

& (Join-Path $PSScriptRoot 'stop.ps1')
Write-Output "Autostart removed for the current Windows user: $valueName"
