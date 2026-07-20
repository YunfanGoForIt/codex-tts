$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$runtimeDir = Join-Path $projectRoot '.runtime'
$pidPath = Join-Path $runtimeDir 'bridge.pid.json'
$readyPath = Join-Path $runtimeDir 'bridge.ready.json'
$tempAudioDir = Join-Path ([System.IO.Path]::GetTempPath()) 'codex-mosi-tts'

function Remove-RuntimeAudio {
    if (-not (Test-Path -LiteralPath $tempAudioDir)) { return }
    Get-ChildItem -LiteralPath $tempAudioDir -File -Filter 'speech-*.wav' -ErrorAction SilentlyContinue | ForEach-Object {
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
    }
}

function Get-DescendantProcessIds([int]$RootProcessId) {
    $result = [System.Collections.Generic.List[int]]::new()
    $pending = [System.Collections.Generic.Queue[int]]::new()
    $pending.Enqueue($RootProcessId)
    while ($pending.Count -gt 0) {
        $parentId = $pending.Dequeue()
        $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $parentId" -ErrorAction SilentlyContinue
        foreach ($child in $children) {
            $childId = [int]$child.ProcessId
            [void]$result.Add($childId)
            $pending.Enqueue($childId)
        }
    }
    $result.ToArray()
}

if (-not (Test-Path -LiteralPath $pidPath)) {
    Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue
    Remove-RuntimeAudio
    Write-Output 'Codex Mosi TTS is not running.'
    exit 0
}

$state = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json
$targetPid = [int]$state.pid
$processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $targetPid" -ErrorAction SilentlyContinue

if ($null -eq $processInfo) {
    Remove-Item -LiteralPath $pidPath -Force
    Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue
    Remove-RuntimeAudio
    Write-Output 'Removed a stale Codex Mosi TTS PID file.'
    exit 0
}

$expectedCli = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'src\cli.js'))
if ($processInfo.Name -notmatch '^node(?:\.exe)?$' -or $processInfo.CommandLine -notlike "*$expectedCli*") {
    throw "PID $targetPid does not belong to this Codex Mosi TTS project; it was not stopped."
}

$descendants = @(Get-DescendantProcessIds -RootProcessId $targetPid)

# Stop the bridge first. Any media-control helper sees its stdin close and gets
# a chance to restore music in its finally block before residual children are
# cleaned up.
Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
$deadline = (Get-Date).AddSeconds(3)
do {
    $remaining = @($descendants | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    if ($remaining.Count -eq 0) { break }
    Start-Sleep -Milliseconds 100
} while ((Get-Date) -lt $deadline)

foreach ($childId in $remaining) {
    Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue
Remove-RuntimeAudio
Write-Output "Codex Mosi TTS stopped (PID $targetPid)."
