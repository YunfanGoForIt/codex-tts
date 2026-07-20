param(
    [ValidateRange(10000, 3600000)]
    [int]$MaxHoldMilliseconds = 900000
)

$ErrorActionPreference = 'Stop'

[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$script:AsTaskMethod = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object {
        $_.Name -eq 'AsTask' -and
        $_.IsGenericMethod -and
        $_.GetGenericArguments().Count -eq 1 -and
        $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
    } |
    Select-Object -First 1

if ($null -eq $script:AsTaskMethod) {
    throw 'Could not locate AsTask(IAsyncOperation<T>).'
}

function Wait-WinRt {
    param(
        [Parameter(Mandatory = $true)] $Operation,
        [Parameter(Mandatory = $true)] [Type]$ResultType
    )

    $task = $script:AsTaskMethod.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    $task.GetAwaiter().GetResult()
}

function Write-ProtocolMessage([hashtable]$Message) {
    [Console]::Out.WriteLine(($Message | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}

function Get-MediaFingerprint($Session) {
    try {
        $propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
        $properties = Wait-WinRt ($Session.TryGetMediaPropertiesAsync()) $propertiesType
        [string]::Join([char]0, @(
            [string]$properties.Title,
            [string]$properties.Artist,
            [string]$properties.AlbumTitle,
            [string]$properties.TrackNumber
        ))
    } catch {
        $null
    }
}

$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$pausedSessions = [System.Collections.Generic.List[object]]::new()
$readyWritten = $false

try {
    $manager = Wait-WinRt ($managerType::RequestAsync()) $managerType
    foreach ($session in @($manager.GetSessions())) {
        $playbackInfo = $session.GetPlaybackInfo()
        if ([string]$playbackInfo.PlaybackStatus -ne 'Playing') { continue }
        if (-not $playbackInfo.Controls.IsPauseEnabled) { continue }
        $fingerprint = Get-MediaFingerprint $session
        if (Wait-WinRt ($session.TryPauseAsync()) ([bool])) {
            [void]$pausedSessions.Add(@{
                Session = $session
                Fingerprint = $fingerprint
            })
        }
    }

    $sources = @($pausedSessions | ForEach-Object { $_.Session.SourceAppUserModelId } | Sort-Object -Unique)
    Write-ProtocolMessage @{
        status = 'ready'
        paused = $pausedSessions.Count
        sources = $sources
    }
    $readyWritten = $true

    # The owning Node process keeps stdin open for the duration of the spoken
    # message. A normal release, a parent crash, or the safety timeout all move
    # execution into finally, where only sessions paused above are resumed.
    $releaseSignal = [Console]::In.ReadLineAsync()
    [void]$releaseSignal.Wait($MaxHoldMilliseconds)
} catch {
    if (-not $readyWritten) {
        Write-ProtocolMessage @{
            status = 'error'
            reason = $_.Exception.GetType().Name
        }
    }
} finally {
    $resumed = 0
    foreach ($lease in $pausedSessions) {
        try {
            $session = $lease.Session
            $playbackInfo = $session.GetPlaybackInfo()
            if ([string]$playbackInfo.PlaybackStatus -ne 'Paused') { continue }
            if (-not $playbackInfo.Controls.IsPlayEnabled) { continue }
            if ($null -ne $lease.Fingerprint) {
                $currentFingerprint = Get-MediaFingerprint $session
                if ($null -eq $currentFingerprint -or $currentFingerprint -ne $lease.Fingerprint) { continue }
            }
            if (Wait-WinRt ($session.TryPlayAsync()) ([bool])) { $resumed += 1 }
        } catch {
            # A browser tab may disappear while Codex is speaking. Continue
            # restoring every remaining session that is still available.
        }
    }
    if ($readyWritten) {
        Write-ProtocolMessage @{ status = 'released'; resumed = $resumed }
    }
}
