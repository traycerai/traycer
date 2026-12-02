[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('cold', 'legacy', 'in-job', 'busy-release', 'busy-deadline', 'disabled', 'receipt', 'instance-guid', 'ordinary-running')] [string] $Case,
    [Parameter(Mandatory)] [ValidateSet('Logon', 'Boot')] [string] $Mode,
    [Parameter(Mandatory)] [string] $Kit,
    [Parameter(Mandatory)] [string] $FixtureRoot
)
$ErrorActionPreference = 'Stop'
if ($Case -eq 'legacy' -and $Mode -ne 'Logon') {
    throw 'A disposable Windows logon or boot fixture is required'
}
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'Proof-Process.ps1')
$kitPath = (Get-Item -LiteralPath $Kit).FullName
$proof = Join-Path $kitPath 'traycer-win-restore-proof.exe'
$cli = Join-Path $kitPath 'traycer.exe'
$root = [IO.Path]::GetFullPath($FixtureRoot)
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
$leaf = [IO.Path]::GetFileName($root)
if (-not $root.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -or
    $leaf -cnotmatch '^traycer-win-restore-([a-f0-9]{32})$') {
    throw 'The parent did not provide a valid disposable fixture root.'
}
$id = $Matches[1]
if (-not [IO.Directory]::Exists($root) -or
    [IO.File]::ReadAllText((Join-Path $root 'fixture.id')).Trim() -cne $id) {
    throw 'The parent fixture-root identity did not match.'
}
$task = "\Traycer\Host-Dev-Restoreproof-$id"
$common = @('--root', $root, '--task', $task, '--mode', $Mode, '--cli', $cli)
$caseFailure = $null
try {
    if ($Mode -eq 'Boot') {
        $prepareArguments = $common + @('--case', 'prepare')
        if ($Case -in @('instance-guid', 'ordinary-running')) {
            $prepareArguments += @('--hold-first-supervisor-exit', 'true')
        }
        Invoke-ProofProcess -File $proof -Arguments $prepareArguments -Case 'prepare boot' -TimeoutMilliseconds $proofBootPrepareTimeoutMilliseconds
        & (Join-Path $kitPath 'Set-ProofTask.ps1') -Action register -Root $root
    }
    $arguments = $common + @('--case', $Case)
    if ($Case -eq 'legacy') {
        $arguments += @('--old-cli', (Join-Path $kitPath 'traycer-win-restore-legacy-writer.exe'))
    }
    Invoke-ProofProcess -File $proof -Arguments $arguments -Case "$Case $Mode" -TimeoutMilliseconds (Get-ProofCaseTimeoutMilliseconds $Case)
} catch {
    $caseFailure = $_
}
 $cleanupFailures = [Collections.Generic.List[string]]::new()
try {
    $pendingResume = Join-Path $root 'suspended-helper-restart.pid'
    if ([IO.File]::Exists($pendingResume)) {
        $restartPid = [int][IO.File]::ReadAllText($pendingResume)
        & (Join-Path $kitPath 'Set-ProofTask.ps1') -Action resume -Root $root -RestartPid $restartPid -WaitForHelperExit
    }
} catch {
    $cleanupFailures.Add("helper resume failed: $($_.Exception.Message)")
}
try {
    & (Join-Path $kitPath 'Set-ProofTask.ps1') -Action remove -Root $root
} catch {
    $cleanupFailures.Add("fixture task cleanup failed: $($_.Exception.Message)")
}
if ($cleanupFailures.Count -eq 0) {
    try {
        Remove-Item -LiteralPath $root -Recurse -Force
    } catch {
        $removalFailure = $_
        try {
            $files = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force |
                ForEach-Object { $_.FullName })
            $holders = @(Get-ProofFileHolders $files)
            $description = if ($holders.Count -gt 0) { $holders -join ', ' } else { 'no file holder confirmed' }
        } catch {
            $description = "file holder lookup failed: $($_.Exception.Message)"
        }
        $cleanupFailures.Add("fixture removal failed ($description): $($removalFailure.Exception.Message)")
    }
}
if ($cleanupFailures.Count -gt 0) {
    [Console]::Error.WriteLine("Fixture cleanup failed for $root")
    foreach ($failure in $cleanupFailures) { [Console]::Error.WriteLine($failure) }
}
if ($null -ne $caseFailure -and $cleanupFailures.Count -gt 0) {
    throw "Case failed: $($caseFailure.Exception.Message); $($cleanupFailures -join '; ')"
}
if ($cleanupFailures.Count -gt 0) { throw ($cleanupFailures -join '; ') }
if ($null -ne $caseFailure) { throw $caseFailure }
