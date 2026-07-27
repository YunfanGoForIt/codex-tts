function Get-CodexTtsBridgeProcesses {
    param([Parameter(Mandatory = $true)][string]$CliPath)

    $resolvedCli = [System.IO.Path]::GetFullPath($CliPath)
    $pattern = '(?i)(?:^|\s|")' + [Regex]::Escape($resolvedCli) + '(?:"|\s)+start(?:\s|$)'
    @(
        Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -match $pattern }
    )
}

function Get-DescendantProcessIds {
    param([Parameter(Mandatory = $true)][int]$RootProcessId)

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

function Stop-CodexTtsBridgeProcess {
    param(
        [Parameter(Mandatory = $true)]$ProcessInfo,
        [Parameter(Mandatory = $true)][string]$CliPath
    )

    $matches = @(Get-CodexTtsBridgeProcesses -CliPath $CliPath | Where-Object {
        [int]$_.ProcessId -eq [int]$ProcessInfo.ProcessId
    })
    if ($matches.Count -ne 1) {
        throw "PID $($ProcessInfo.ProcessId) does not belong to this Codex Mosi TTS project; it was not stopped."
    }

    $targetPid = [int]$ProcessInfo.ProcessId
    $descendants = @(Get-DescendantProcessIds -RootProcessId $targetPid)

    # Closing the bridge also closes helper stdin, allowing paused media to be
    # restored before any residual child is force-stopped.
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
}
