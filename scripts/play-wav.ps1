param(
    [Parameter(Mandatory = $true)]
    [string]$Path,

    [ValidateRange(0.5, 2.0)]
    [double]$Rate = 1.0
)

$ErrorActionPreference = 'Stop'
$resolved = [System.IO.Path]::GetFullPath($Path)
if (-not [System.IO.File]::Exists($resolved)) {
    throw "Audio file does not exist: $resolved"
}

if ([Math]::Abs($Rate - 1.0) -lt 0.001) {
    $soundPlayer = New-Object System.Media.SoundPlayer
    try {
        $soundPlayer.SoundLocation = $resolved
        $soundPlayer.Load()
        $soundPlayer.PlaySync()
    } finally {
        $soundPlayer.Dispose()
    }
    exit 0
}

[void][Windows.Media.Playback.MediaPlayer, Windows.Media, ContentType = WindowsRuntime]
[void][Windows.Media.Core.MediaSource, Windows.Media, ContentType = WindowsRuntime]

$mediaPlayer = $null
$mediaSource = $null
try {
    $mediaSource = [Windows.Media.Core.MediaSource]::CreateFromUri([Uri]::new($resolved))
    $mediaPlayer = [Windows.Media.Playback.MediaPlayer]::new()
    $mediaPlayer.AutoPlay = $false
    $mediaPlayer.Volume = 1.0
    $mediaPlayer.SystemMediaTransportControls.IsEnabled = $false
    $mediaPlayer.Source = $mediaSource

    $openDeadline = (Get-Date).AddSeconds(10)
    while ($mediaPlayer.NaturalDuration.TotalMilliseconds -le 0 -and (Get-Date) -lt $openDeadline) {
        Start-Sleep -Milliseconds 40
    }
    $durationMs = $mediaPlayer.NaturalDuration.TotalMilliseconds
    if ($durationMs -le 0) {
        throw 'Windows MediaPlayer could not load the WAV within 10 seconds.'
    }

    $mediaPlayer.PlaybackRate = $Rate
    if ([Math]::Abs([double]$mediaPlayer.PlaybackRate - $Rate) -gt 0.01) {
        throw "Windows MediaPlayer rejected playback rate $Rate."
    }
    $mediaPlayer.Play()

    $startDeadline = (Get-Date).AddSeconds(10)
    while (
        [string]$mediaPlayer.CurrentState -ne 'Playing' -and
        $mediaPlayer.Position.TotalMilliseconds -le 0 -and
        (Get-Date) -lt $startDeadline
    ) {
        Start-Sleep -Milliseconds 25
    }
    if ([string]$mediaPlayer.CurrentState -ne 'Playing' -and $mediaPlayer.Position.TotalMilliseconds -le 0) {
        throw "Windows MediaPlayer did not start playback (state=$($mediaPlayer.CurrentState))."
    }

    $lastPositionMs = $mediaPlayer.Position.TotalMilliseconds
    $lastProgressAt = Get-Date
    $playbackDeadline = (Get-Date).AddMilliseconds(($durationMs / $Rate) + 10000)
    while ((Get-Date) -lt $playbackDeadline) {
        Start-Sleep -Milliseconds 30
        $positionMs = $mediaPlayer.Position.TotalMilliseconds
        $state = [string]$mediaPlayer.CurrentState
        if ($positionMs -gt $lastPositionMs + 5) {
            $lastPositionMs = $positionMs
            $lastProgressAt = Get-Date
        }
        if ($positionMs -ge $durationMs - 25) {
            Start-Sleep -Milliseconds 40
            break
        }
        if ($state -eq 'Stopped' -and $lastPositionMs -ge $durationMs * 0.9) { break }
        if (((Get-Date) - $lastProgressAt).TotalSeconds -gt 5) {
            throw "Windows MediaPlayer stopped progressing (state=$state, positionMs=$([Math]::Round($positionMs)))."
        }
    }
    if ($lastPositionMs -lt $durationMs * 0.9) {
        throw "Windows MediaPlayer ended early (positionMs=$([Math]::Round($lastPositionMs)), durationMs=$([Math]::Round($durationMs)))."
    }
} finally {
    if ($null -ne $mediaPlayer) {
        try { $mediaPlayer.Pause() } catch {}
        $mediaPlayer.Dispose()
    }
    if ($null -ne $mediaSource) { $mediaSource.Dispose() }
}
