import { releaseFeedTarget } from "../../../src/config";
import { trustedKeysOverlayPath } from "../../../src/registry/trusted-keys";
import {
  createFeedSigningKey,
  feedPayload,
  signFeedPayload,
} from "../../../src/registry/__tests__/signed-feed-test-helpers";
import { saveWindowsCliEvidence } from "../../../src/upgrade/windows-cli-publication";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { hostInstallRecordSchema } from "@traycer/protocol/config/installation-records";
import { readHostInstallRecordAtPath } from "@traycer/protocol/config/installation";
import { writeHostInstallRecordAt } from "../../../src/manifest/host-install";
import { buildWindowsHiddenHostLauncherBytes } from "../../../src/service/platforms/windows";
import type { ServiceLabel } from "../../../src/service/label";

export const proofHostVersion = "1.5.0";
export const proofStagedCliVersion = "1.5.0";

export async function writeProofCliEvidence(
  binary: string,
  fixtureHome: string,
): Promise<string> {
  const key = createFeedSigningKey();
  const overlay = trustedKeysOverlayPath();
  const fromFixture = relative(fixtureHome, overlay);
  if (
    fromFixture === "" ||
    fromFixture === ".." ||
    fromFixture.startsWith(`..${sep}`) ||
    isAbsolute(fromFixture)
  ) {
    throw new Error("The proof trust overlay is outside its disposable home");
  }
  await mkdir(dirname(overlay), { recursive: true });
  await writeFile(overlay, key.publicKeyText);
  const bytes = await readFile(binary);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const envelope = signFeedPayload(
    JSON.stringify(
      feedPayload({
        feed: "cli",
        target: releaseFeedTarget(),
        latest: proofStagedCliVersion,
        versions: [
          {
            version: proofStagedCliVersion,
            releaseNotesUrl: "https://example.test/cli-release",
            platforms: {
              "win32-x64": {
                available: true,
                unavailableReason: null,
                url: "https://example.test/cli.exe",
                sha256,
                sizeBytes: bytes.length,
                signatureUrl: "https://example.test/cli.exe.minisig",
                signatureAlgorithm: "minisign",
                publicKeyId: key.keyId,
              },
            },
          },
        ],
      }),
    ),
    key,
  );
  await saveWindowsCliEvidence(binary, envelope);
  return sha256;
}

export async function writeAndCheckProofInstall(
  executablePath: string,
): Promise<void> {
  const installDir = dirname(executablePath);
  const installedAt = new Date().toISOString();
  const record = hostInstallRecordSchema.parse({
    version: proofHostVersion,
    runtimeVersion: null,
    platform: "win32",
    arch: "x64",
    installId: "t18-disposable",
    installedAt,
    source: { kind: "local-file", value: executablePath },
    archiveSha256: null,
    executableSha256: createHash("sha256")
      .update(await readFile(executablePath))
      .digest("hex"),
    signatureVerifiedAt: installedAt,
    signatureKeyId: "local-file:unsigned",
    sizeBytes: (await stat(executablePath)).size,
    executablePath,
  });
  await writeHostInstallRecordAt(installDir, record);
  const readBack = await readHostInstallRecordAtPath(
    join(installDir, "install.json"),
  );
  if (
    readBack?.executablePath !== executablePath ||
    readBack.executableSha256 !== record.executableSha256
  )
    throw new Error(
      "The production reader did not round-trip the proof install record",
    );
}

const createShell = 'Set shell = CreateObject("WScript.Shell")';
const runChild = "  exitCode = shell.Run(commandLine, 0, True)";

export function proofLauncher(opts: {
  readonly cli: { readonly command: string; readonly args: string[] };
  readonly label: ServiceLabel;
  readonly fixtureVariables: readonly (readonly [string, string])[];
  readonly supervisorStderr: string;
  readonly powerShellPath: string;
  readonly holdFirstSupervisorExit: boolean;
  readonly supervisorExitTimeoutMs: number;
}): Buffer {
  const production = buildWindowsHiddenHostLauncherBytes(opts.cli, opts.label);
  const source = production.toString("utf16le");
  const vbsString = (value: string): string =>
    `"${value.replaceAll('"', '""')}"`;
  const instrumentedShell = [
    createShell,
    ...opts.fixtureVariables.map(
      ([key, value]) =>
        `shell.Environment("Process").Item("${key}") = ${vbsString(value)}`,
    ),
  ].join("\r\n");
  if (!source.includes(createShell) || !source.includes(runChild))
    throw new Error(
      "The production launcher no longer has the expected shell and runtime call",
    );
  const wrapper = `
$ErrorActionPreference = 'Stop'
$command = $env:TRAYCER_PROOF_SUPERVISOR_COMMAND
if ($command -match '^"([^"]+)"[ ]+(.*)$') {
  $executable = $Matches[1]
  $arguments = $Matches[2]
} elseif ($command -match '^([^ ]+)[ ]+(.*)$') {
  $executable = $Matches[1]
  $arguments = $Matches[2]
} else {
  throw 'The fixture supervisor command has no executable and arguments.'
}
function Write-ProcessIdentity([string] $role, [Diagnostics.Process] $process) {
  $root = [IO.Path]::GetDirectoryName($env:TRAYCER_PROOF_SUPERVISOR_STDERR)
  $record = Join-Path $root "$role.$($process.Id).json"
  $identity = 'win32:' + $process.StartTime.ToUniversalTime().ToString('o')
  $json = @{ pid = $process.Id; processStartIdentity = $identity } | ConvertTo-Json -Compress
  $scratch = [IO.Path]::ChangeExtension($record, '.tmp')
  [IO.File]::WriteAllText($scratch, $json)
  [IO.File]::Move($scratch, $record)
}
function Write-CimProcessIdentity([string] $role, $process) {
  $root = [IO.Path]::GetDirectoryName($env:TRAYCER_PROOF_SUPERVISOR_STDERR)
  $record = Join-Path $root "$role.$([int]$process.ProcessId).json"
  $created = $process.CreationDate.ToUniversalTime().ToString('o')
  $json = @{ pid = [int]$process.ProcessId; processStartIdentity = 'win32:' + $created } | ConvertTo-Json -Compress
  $scratch = [IO.Path]::ChangeExtension($record, '.tmp')
  [IO.File]::WriteAllText($scratch, $json)
  [IO.File]::Move($scratch, $record)
}
function Stop-DisposableProcessTree([Diagnostics.Process] $process) {
  if ($process.HasExited) { return }
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
  $info = [Diagnostics.ProcessStartInfo]::new($taskkill, "/PID $($process.Id) /T /F")
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $terminator = [Diagnostics.Process]::Start($info)
  try {
    if (-not $terminator.WaitForExit([Math]::Max(0, 10000 - $clock.ElapsedMilliseconds))) {
      $terminator.Kill()
      $remaining = [Math]::Max(0, 10000 - $clock.ElapsedMilliseconds)
      if ($remaining -gt 0) { $null = $terminator.WaitForExit([int]$remaining) }
      throw 'The fixture process-tree terminator exceeded its deadline.'
    }
    if ($terminator.ExitCode -ne 0) {
      throw "taskkill could not terminate the fixture process tree (exit $($terminator.ExitCode))."
    }
  } finally { $terminator.Dispose() }
  $remaining = [Math]::Max(0, 10000 - $clock.ElapsedMilliseconds)
  if ($remaining -le 0 -or -not $process.WaitForExit([int]$remaining)) {
    throw 'The fixture process tree remained active after termination.'
  }
}
$wrapper = [Diagnostics.Process]::GetCurrentProcess()
try {
  Write-ProcessIdentity 'supervisor-wrapper' $wrapper
  if ($env:TRAYCER_PROOF_HOLD_FIRST_SUPERVISOR_EXIT -eq '1') {
    $wrapperCim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$($wrapper.Id)" -OperationTimeoutSec 3
    if ($null -eq $wrapperCim) { throw 'The held proof wrapper process could not be identified.' }
    $launcherCim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$([int]$wrapperCim.ParentProcessId)" -OperationTimeoutSec 3
    if ($null -eq $launcherCim -or $launcherCim.Name -ne 'wscript.exe') {
      throw 'The generated VBS launcher was not the held proof wrapper parent.'
    }
    Write-CimProcessIdentity 'task-launcher' $launcherCim
  }
} finally { $wrapper.Dispose() }
$root = [IO.Path]::GetDirectoryName($env:TRAYCER_PROOF_SUPERVISOR_STDERR)
$firstRun = $false
if ($env:TRAYCER_PROOF_HOLD_FIRST_SUPERVISOR_EXIT -eq '1') {
  try {
    $firstRunStream = [IO.File]::Open((Join-Path $root 'first-wrapper-started'), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    $firstRunStream.Dispose()
    $firstRun = $true
  } catch [IO.IOException] { }
}
$process = Start-Process -FilePath $executable -ArgumentList $arguments -RedirectStandardError $env:TRAYCER_PROOF_SUPERVISOR_STDERR -NoNewWindow -PassThru
try {
  $null = $process.Handle
  Write-ProcessIdentity 'supervisor' $process
  if (-not $process.WaitForExit(${opts.supervisorExitTimeoutMs})) {
    Stop-DisposableProcessTree $process
    throw 'The disposable supervisor exceeded the row-specific exit bound.'
  }
  if ($firstRun) {
    [IO.File]::WriteAllText((Join-Path $root 'first-supervisor-exited'), [DateTime]::UtcNow.ToString('o'))
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (-not [IO.File]::Exists((Join-Path $root 'release-first-wrapper')) -and $clock.Elapsed.TotalSeconds -lt 180) {
      Start-Sleep -Milliseconds 50
    }
    if (-not [IO.File]::Exists((Join-Path $root 'release-first-wrapper'))) {
      [IO.File]::WriteAllText((Join-Path $root 'first-wrapper-barrier-expired'), [DateTime]::UtcNow.ToString('o'))
      throw 'The disposable first-wrapper barrier expired before fixture release.'
    }
  }
  exit $process.ExitCode
} catch {
  if (-not $process.HasExited) {
    Stop-DisposableProcessTree $process
  }
  throw
} finally { $process.Dispose() }
`;
  const encoded = Buffer.from(wrapper, "utf16le").toString("base64");
  const command = vbsString(
    `"${opts.powerShellPath}" -NoProfile -NonInteractive -EncodedCommand ${encoded}`,
  );
  const instrumentedRun = [
    '  shell.Environment("Process").Item("TRAYCER_PROOF_SUPERVISOR_COMMAND") = commandLine',
    `  shell.Environment("Process").Item("TRAYCER_PROOF_SUPERVISOR_STDERR") = ${vbsString(opts.supervisorStderr)}`,
    `  shell.Environment("Process").Item("TRAYCER_PROOF_HOLD_FIRST_SUPERVISOR_EXIT") = ${vbsString(opts.holdFirstSupervisorExit ? "1" : "0")}`,
    `  exitCode = shell.Run(${command}, 0, True)`,
  ].join("\r\n");
  const bytes = Buffer.from(
    source
      .replace(createShell, () => instrumentedShell)
      .replace(runChild, () => instrumentedRun),
    "utf16le",
  );
  const recovered = Buffer.from(
    bytes
      .toString("utf16le")
      .replace(instrumentedRun, () => runChild)
      .replace(instrumentedShell, () => createShell),
    "utf16le",
  );
  if (bytes[0] !== 0xff || bytes[1] !== 0xfe || !recovered.equals(production))
    throw new Error(
      "The proof launcher changed the production script outside its fixture instrumentation",
    );
  return bytes;
}
