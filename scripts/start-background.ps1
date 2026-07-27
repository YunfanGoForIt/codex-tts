$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$runtimeDir = Join-Path $projectRoot '.runtime'
$pidPath = Join-Path $runtimeDir 'bridge.pid.json'
$readyPath = Join-Path $runtimeDir 'bridge.ready.json'
$cliPath = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'src\cli.js'))
. (Join-Path $PSScriptRoot 'windows-bridge-processes.ps1')

New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null

$registeredPid = 0
if (Test-Path -LiteralPath $pidPath) {
    try {
        $state = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json
        $existing = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$state.pid)" -ErrorAction Stop
        $registeredMatches = @(Get-CodexTtsBridgeProcesses -CliPath $cliPath | Where-Object {
            [int]$_.ProcessId -eq [int]$existing.ProcessId
        })
        if ($registeredMatches.Count -eq 1) {
            $registeredPid = [int]$existing.ProcessId
        } else {
            Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
        }
    } catch {
        Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
    }
}

$duplicatePids = [System.Collections.Generic.List[int]]::new()
foreach ($bridge in @(Get-CodexTtsBridgeProcesses -CliPath $cliPath)) {
    if ([int]$bridge.ProcessId -eq $registeredPid) { continue }
    Stop-CodexTtsBridgeProcess -ProcessInfo $bridge -CliPath $cliPath
    [void]$duplicatePids.Add([int]$bridge.ProcessId)
}
if ($duplicatePids.Count -gt 0) {
    Write-Output "Stopped unregistered Codex Mosi TTS instance(s): $($duplicatePids -join ', ')."
}
if ($registeredPid -gt 0) {
    Write-Output "Codex Mosi TTS is already running (PID $registeredPid)."
    exit 0
}

$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$stdoutPath = Join-Path $runtimeDir 'bridge.log'
$stderrPath = Join-Path $runtimeDir 'bridge-error.log'
Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue

$process = Start-Process -FilePath $nodePath `
    -ArgumentList @($cliPath, 'start') `
    -WorkingDirectory $projectRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutPath `
    -RedirectStandardError $stderrPath `
    -PassThru

$deadline = (Get-Date).AddSeconds(30)
do {
    $process.Refresh()
    if ($process.HasExited) {
        $details = if (Test-Path -LiteralPath $stderrPath) { Get-Content -LiteralPath $stderrPath -Raw } else { '' }
        throw "Codex Mosi TTS failed to start. $details"
    }
    if (Test-Path -LiteralPath $readyPath) {
        try {
            $ready = Get-Content -LiteralPath $readyPath -Raw | ConvertFrom-Json
            if ([int]$ready.pid -eq $process.Id) {
                Write-Output "Codex Mosi TTS is ready in background (PID $($process.Id))."
                exit 0
            }
        } catch {
            # The ready file may be between write and rename/flush; retry briefly.
        }
    }
    Start-Sleep -Milliseconds 200
} while ((Get-Date) -lt $deadline)

Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue
$details = if (Test-Path -LiteralPath $stderrPath) { Get-Content -LiteralPath $stderrPath -Raw } else { '' }
throw "Codex Mosi TTS did not become ready within 30 seconds. $details"
