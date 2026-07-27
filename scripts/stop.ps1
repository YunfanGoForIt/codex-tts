$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$runtimeDir = Join-Path $projectRoot '.runtime'
$pidPath = Join-Path $runtimeDir 'bridge.pid.json'
$readyPath = Join-Path $runtimeDir 'bridge.ready.json'
$tempAudioDir = Join-Path ([System.IO.Path]::GetTempPath()) 'codex-mosi-tts'
$expectedCli = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'src\cli.js'))
. (Join-Path $PSScriptRoot 'windows-bridge-processes.ps1')

function Remove-RuntimeAudio {
    if (-not (Test-Path -LiteralPath $tempAudioDir)) { return }
    Get-ChildItem -LiteralPath $tempAudioDir -File -Filter 'speech-*.wav' -ErrorAction SilentlyContinue | ForEach-Object {
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
    }
}

if (Test-Path -LiteralPath $pidPath) {
    try {
        $state = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json
        $registeredPid = [int]$state.pid
        $registered = Get-CimInstance Win32_Process -Filter "ProcessId = $registeredPid" -ErrorAction SilentlyContinue
        if ($null -ne $registered) {
            $registeredMatches = @(Get-CodexTtsBridgeProcesses -CliPath $expectedCli | Where-Object {
                [int]$_.ProcessId -eq $registeredPid
            })
            if ($registeredMatches.Count -ne 1) {
                throw "PID $registeredPid does not belong to this Codex Mosi TTS project; it was not stopped."
            }
        }
    } catch {
        if ($_.Exception.Message -match 'does not belong') { throw }
    }
}

$stoppedPids = [System.Collections.Generic.List[int]]::new()
foreach ($bridge in @(Get-CodexTtsBridgeProcesses -CliPath $expectedCli)) {
    Stop-CodexTtsBridgeProcess -ProcessInfo $bridge -CliPath $expectedCli
    [void]$stoppedPids.Add([int]$bridge.ProcessId)
}

Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue
Remove-RuntimeAudio
if ($stoppedPids.Count -gt 0) {
    Write-Output "Codex Mosi TTS stopped (PID(s) $($stoppedPids -join ', '))."
} else {
    Write-Output 'Codex Mosi TTS is not running.'
}
