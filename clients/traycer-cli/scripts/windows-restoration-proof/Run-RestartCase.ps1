[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('cold', 'legacy', 'in-job', 'busy-release', 'busy-deadline', 'disabled', 'receipt', 'instance-guid', 'ordinary-running')] [string] $Case,
    [Parameter(Mandatory)] [ValidateSet('Logon', 'Boot')] [string] $Mode,
    [Parameter(Mandatory)] [string] $Kit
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
$id = [Guid]::NewGuid().ToString('N')
$root = Join-Path ([IO.Path]::GetTempPath()) "traycer-win-restore-$id"
$task = "\Traycer\Host-Dev-Restoreproof-$id"
if ([IO.Directory]::Exists($root)) { throw 'The disposable fixture path already exists.' }
[void][IO.Directory]::CreateDirectory($root)
[IO.File]::WriteAllText((Join-Path $root 'fixture.id'), $id)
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
    Invoke-ProofProcess -File $proof -Arguments $arguments -Case "$Case $Mode" -TimeoutMilliseconds $proofCaseTimeoutMilliseconds
} catch {
    $caseFailure = $_
}
try {
    $pendingResume = Join-Path $root 'suspended-helper-restart.pid'
    if ([IO.File]::Exists($pendingResume)) {
        $restartPid = [int][IO.File]::ReadAllText($pendingResume)
        & (Join-Path $kitPath 'Set-ProofTask.ps1') -Action resume -Root $root -RestartPid $restartPid -WaitForHelperExit
    }
    & (Join-Path $kitPath 'Set-ProofTask.ps1') -Action remove -Root $root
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
        throw "Could not remove fixture $root ($description): $($removalFailure.Exception.Message)"
    }
} catch {
    if ($null -eq $caseFailure) { throw }
    [Console]::Error.WriteLine("Fixture cleanup failed for $root")
    [Console]::Error.WriteLine($_.Exception.Message)
}
if ($null -ne $caseFailure) { throw $caseFailure }
