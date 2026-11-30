import commands from "../commands.cjs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { request as requestHttp } from "node:http";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  buildScheduledTaskXml,
  queryScheduledTaskXml,
  parseWindowsTaskExecAction,
  buildWindowsTaskActionForLauncher,
  windowsHiddenHostLauncherPath,
} from "../../../src/service/platforms/windows";
import { serviceLabelFor, windowsTaskName } from "../../../src/service/label";
import {
  cliInstallHomeDir,
  cliLogPath,
  cliManifestPath,
  cliSharedHomeDir,
  hostHomeDir,
  hostInstallDir,
} from "../../../src/store/paths";
import {
  writeAndCheckProofInstall,
  proofLauncher,
  proofHostVersion,
  proofStagedCliVersion as stagedVersion,
  writeProofCliEvidence,
} from "./first-start-fixture";
import { writeCliManifest } from "../../../src/manifest/cli-manifest";
import {
  readHostPidMetadata,
  type HostPidMetadata,
} from "../../../src/host/pid-metadata";
import { getPublishedProcessIdentityVerdict } from "../../../src/store/process-identity";
import { probeHostReady } from "@traycer-clients/shared/host-client/host-activity-probe";
import { isJsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import { acquireUpdateAttemptLock } from "@traycer-clients/shared/host-update";
import {
  WINDOWS_RESTART_RECOVERY_ADMISSION_MS,
  WINDOWS_RESTART_STOP_WAIT_MS,
  WINDOWS_RESTART_RECOVERY_MS,
} from "../../../src/upgrade/finalize-helper";
import {
  WINDOWS_RESTORE_RECEIPT_WRITE_WARNING,
  WINDOWS_RESTORE_UNCONFIRMED,
} from "../../../src/service/windows-task-restoration";
import { proveOrdinaryRecoveryWithRunningTask } from "./ordinary-recovery-running-proof";

const flags = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i],
    value = process.argv[i + 1];
  if (
    key === undefined ||
    !key.startsWith("--") ||
    value === undefined ||
    flags.has(key)
  ) {
    throw new Error("Invalid proof arguments");
  }
  flags.set(key, value);
}
function flag(name: string): string {
  const value = flags.get(name);
  if (value === undefined || value === "")
    throw new Error("Missing proof argument");
  return value;
}
const root = resolve(flag("--root"));
const id = readFileSync(join(root, "fixture.id"), "utf8");
const mode = flag("--mode");
const proofCase = flag("--case");
const cli = resolve(flag("--cli"));
const oldCli = flags.get("--old-cli");
const holdPreparedSupervisorExit = flags.get("--hold-first-supervisor-exit");
if (
  process.platform !== "win32" ||
  !/^[a-f0-9]{32}$/.test(id) ||
  !root.endsWith(`traycer-win-restore-${id}`) ||
  !["Logon", "Boot"].includes(mode) ||
  (proofCase === "legacy"
    ? mode !== "Logon" || !oldCli
    : oldCli !== undefined) ||
  (holdPreparedSupervisorExit !== undefined &&
    (holdPreparedSupervisorExit !== "true" ||
      proofCase !== "prepare" ||
      mode !== "Boot")) ||
  ![
    "cold",
    "legacy",
    "prepare",
    "in-job",
    "busy-release",
    "busy-deadline",
    "disabled",
    "receipt",
    "hold-lock",
    "instance-guid",
    "ordinary-running",
  ].includes(proofCase)
) {
  throw new Error("A disposable Windows logon or boot fixture is required");
}

const slot = `restoreproof-${id}`;
process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.DEV_DESKTOP_SLOT = slot;
const windows = process.env.SystemRoot ?? "C:\\Windows";
const powershell = join(
  windows,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const whoami = join(windows, "System32", "whoami.exe");
const label = serviceLabelFor("dev");
const task = windowsTaskName(label);
if (!task.endsWith(id) || task !== flag("--task"))
  throw new Error("Task does not match fixture");
const version = proofHostVersion;
const installedExe = join(hostInstallDir("dev"), "traycer-host.exe");
const hostPath = join(hostHomeDir("dev"), "pid.json");
const proofHost = join(dirname(cli), "traycer-win-restore-test-host.exe");
const liveCli = join(root, "traycer.exe");
const scratch = join(root, "scratch");
const supervisorStderr = join(root, "supervisor.stderr");
const cliHome = cliInstallHomeDir("dev");
const hostHome = hostHomeDir("dev");
for (const path of [cliHome, hostHome, cliSharedHomeDir()]) {
  if (
    !resolve(path)
      .toLowerCase()
      .startsWith(root.toLowerCase() + sep)
  ) {
    throw new Error("The Traycer fixture must use its disposable home");
  }
}
process.env.TEMP = scratch;
process.env.TMP = scratch;
const stagedCli = join(root, "staged-traycer.exe");

function command(path: string, args: string[]): string {
  const result = spawnSync(path, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 25_000,
  });
  if (result.status !== 0) {
    const detail = result.error?.message ?? result.stderr.trim();
    throw new Error(
      `Disposable command ${path} failed (exit ${result.status}): ${detail}`,
    );
  }
  return result.stdout;
}
function changeFixtureTask(action: "register" | "disable"): void {
  command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(dirname(cli), "Set-ProofTask.ps1"),
    "-Action",
    action,
    "-Root",
    root,
  ]);
}

const initialVersion = "1.4.0";
const initialCli = join(dirname(cli), "traycer-live.exe");
const armedProgress = "windows-restart-helper-armed";
const parentFallbackProgress = "windows-restart-helper-parent-fallback";
const armProofDurations = [
  "elapsedMs",
  "entryCheckedMs",
  "incumbentCheckedMs",
  "launcherSpawnedMs",
  "launcherExitedMs",
  "sentinelsCheckedMs",
  "armedSentinelMs",
  "refusalSentinelMs",
  "pipeConnectedMs",
  "beginConfirmedMs",
] as const;
const armProofFlags = [
  "launcherExited",
  "launcherSucceeded",
  "armedSentinelObserved",
  "refusalSentinelObserved",
] as const;

function printArmProof(message: string): void {
  const snapshot: unknown = JSON.parse(message);
  if (snapshot === null || typeof snapshot !== "object") return;
  const fields = new Map<string, number | boolean | null>();
  for (const key of armProofDurations) {
    const value: unknown = Reflect.get(snapshot, key);
    if (
      value === null ||
      (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    )
      fields.set(key, value);
  }
  for (const key of armProofFlags) {
    const value: unknown = Reflect.get(snapshot, key);
    if (typeof value === "boolean") fields.set(key, value);
  }
  if (fields.size === armProofDurations.length + armProofFlags.length)
    console.log(`CLI arm proof: ${JSON.stringify(Object.fromEntries(fields))}`);
}
const sha256 = (path: string): string =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

function signal(name: string): void {
  writeFileSync(join(root, name), "1");
}

async function waitFor<T>(
  explanation: string,
  timeoutMs: number,
  observe: () => T | null | Promise<T | null>,
): Promise<T> {
  const end = performance.now() + timeoutMs;
  do {
    const value = await observe();
    if (performance.now() >= end) break;
    if (value !== null) return value;
    await delay(50);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${explanation}`);
}

interface ScheduledInstanceSnapshot {
  readonly guid: string;
  readonly enginePid: number;
}

interface ScheduledTaskSnapshot {
  readonly taskState: number;
  readonly instances: readonly ScheduledInstanceSnapshot[];
}

interface FixtureProcessIdentity {
  readonly pid: number;
  readonly processStartIdentity: string;
}

interface LimitedObserverResult {
  readonly tokenLimited: boolean;
  readonly taskRunning: boolean;
  readonly instanceVisible: boolean;
  readonly stopAttempted: boolean;
  readonly stopAllowed: boolean;
}

interface TaskInstanceAncestryProof {
  readonly exactLauncherActionOnHostToEnginePath: boolean;
  readonly productionPinEligible: boolean;
  readonly exactWrapperParentAction: boolean;
  readonly rawUnquotedExecutableMatches: boolean;
  readonly rawQuotedExecutableMatches: boolean;
  readonly engineReachedOnHostPath: boolean;
  readonly engineRelation: string;
  readonly engineIsWrapper: boolean;
  readonly engineIsWrapperParent: boolean;
  readonly engineIsLauncherParent: boolean;
  readonly taskDefinitionUnchanged: true;
  readonly sameInstanceReRead: true;
}

function parseScheduledTaskSnapshot(output: string): ScheduledTaskSnapshot {
  const parsed: unknown = JSON.parse(output);
  if (!isJsonObject(parsed) || typeof parsed.taskState !== "number") {
    throw new Error("Task Scheduler returned an invalid fixture snapshot");
  }
  const values = Array.isArray(parsed.instances) ? parsed.instances : [];
  const instances = values.map((value): ScheduledInstanceSnapshot => {
    if (
      !isJsonObject(value) ||
      typeof value.guid !== "string" ||
      typeof value.enginePid !== "number"
    ) {
      throw new Error("Task Scheduler returned an invalid instance snapshot");
    }
    return { guid: value.guid, enginePid: value.enginePid };
  });
  return { taskState: parsed.taskState, instances };
}

function parseLimitedObserverResult(output: string): LimitedObserverResult {
  const parsed: unknown = JSON.parse(output);
  if (
    !isJsonObject(parsed) ||
    typeof parsed.tokenLimited !== "boolean" ||
    typeof parsed.taskRunning !== "boolean" ||
    typeof parsed.instanceVisible !== "boolean" ||
    typeof parsed.stopAttempted !== "boolean" ||
    typeof parsed.stopAllowed !== "boolean"
  ) {
    throw new Error("The limited observer returned an invalid proof result");
  }
  return {
    tokenLimited: parsed.tokenLimited,
    taskRunning: parsed.taskRunning,
    instanceVisible: parsed.instanceVisible,
    stopAttempted: parsed.stopAttempted,
    stopAllowed: parsed.stopAllowed,
  };
}

function psLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function runPowerShell(script: string): string {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    encoded,
  ]);
}

function taskSnapshot(): ScheduledTaskSnapshot {
  const taskLeaf = task.split("\\").at(-1);
  if (taskLeaf === undefined || taskLeaf === "") {
    throw new Error("The disposable task name is invalid");
  }
  const script = `
$ErrorActionPreference = 'Stop'
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$registered = $scheduler.GetFolder('\\Traycer').GetTask(${psLiteral(taskLeaf)})
$collection = $registered.GetInstances(0)
$items = [Collections.Generic.List[object]]::new()
for ($index = 1; $index -le $collection.Count; $index++) {
  $instance = $collection.Item($index)
  $items.Add(@{ guid = [string]$instance.InstanceGuid; enginePid = [int]$instance.EnginePID })
}
[Console]::Out.Write((ConvertTo-Json -InputObject @{ taskState = [int]$registered.State; instances = $items.ToArray() } -Compress -Depth 4))
`;
  return parseScheduledTaskSnapshot(runPowerShell(script));
}

interface ScheduledTaskPrincipalSnapshot {
  readonly logonType: number;
  readonly runLevel: number;
}

function taskPrincipalSnapshot(): ScheduledTaskPrincipalSnapshot {
  const taskLeaf = task.split("\\").at(-1);
  if (taskLeaf === undefined || taskLeaf === "") {
    throw new Error("The disposable task name is invalid");
  }
  const script = `
$ErrorActionPreference = 'Stop'
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$registered = $scheduler.GetFolder('\\Traycer').GetTask(${psLiteral(taskLeaf)})
[Console]::Out.Write("$([int]$registered.Definition.Principal.LogonType),$([int]$registered.Definition.Principal.RunLevel)")
`;
  const values = runPowerShell(script).trim().split(",");
  const logonType = Number(values[0]);
  const runLevel = Number(values[1]);
  if (
    values.length !== 2 ||
    !Number.isSafeInteger(logonType) ||
    !Number.isSafeInteger(runLevel)
  ) {
    throw new Error("The registered task principal was not readable");
  }
  return { logonType, runLevel };
}

function taskXmlElementValue(xml: string, element: string): string | null {
  return (
    new RegExp(`<${element}>\\s*([^<\\s]+)\\s*</${element}>`, "u").exec(
      xml,
    )?.[1] ?? null
  );
}

function readFixtureProcessIdentity(role: string): FixtureProcessIdentity {
  const pattern = new RegExp(`^${role}\\.([1-9][0-9]*)\\.json$`, "u");
  const matches = readdirSync(root).filter((name) => pattern.test(name));
  if (matches.length !== 1) {
    throw new Error(`The fixture did not record exactly one ${role} process`);
  }
  const file = join(root, matches[0] ?? "");
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !isRecord(value) ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    typeof value.processStartIdentity !== "string"
  ) {
    throw new Error(`The fixture ${role} identity is invalid`);
  }
  return { pid: value.pid, processStartIdentity: value.processStartIdentity };
}

function fixtureProcessRecordCount(role: string): number {
  const pattern = new RegExp(`^${role}\\.[1-9][0-9]*\\.json$`, "u");
  return readdirSync(root).filter((name) => pattern.test(name)).length;
}

function stopFixtureRuntime(runtime: ServingRuntime): Promise<void> {
  return new Promise<void>((resolveStop, rejectStop) => {
    void readHostPidMetadata("dev")
      .then((metadata) => {
        if (metadata === null || metadata.pid !== runtime.pid) {
          throw new Error(
            "The fixture stop did not target the current runtime",
          );
        }
        const endpoint = new URL(metadata.websocketUrl);
        const request = requestHttp(
          {
            hostname: endpoint.hostname,
            port: Number(endpoint.port),
            method: "POST",
            path: "/proof-stop",
            timeout: 5000,
          },
          (response) => {
            response.resume();
            if (response.statusCode !== 202) {
              rejectStop(
                new Error("The fixture runtime refused its controlled stop"),
              );
              return;
            }
            resolveStop();
          },
        );
        request.once("error", rejectStop);
        request.once("timeout", () =>
          request.destroy(new Error("The fixture stop request timed out")),
        );
        request.end();
      })
      .catch(rejectStop);
  });
}

function taskInstanceAncestry(
  capturedGuid: string,
  enginePid: number,
  definitionSha256: string,
  wrapper: FixtureProcessIdentity,
  supervisor: FixtureProcessIdentity,
  runtime: ServingRuntime,
): TaskInstanceAncestryProof {
  const taskLeaf = task.split("\\").at(-1);
  if (taskLeaf === undefined || taskLeaf === "") {
    throw new Error("The disposable task name is invalid");
  }
  const action = buildWindowsTaskActionForLauncher(
    windowsHiddenHostLauncherPath(label),
  );
  const script = `
$ErrorActionPreference = 'Stop'
function Get-ExactProcess([int] $Id) {
  Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$Id" -OperationTimeoutSec 15
}
function Test-RecordedStart([int] $ProcessId, [string] $Identity) {
  $match = [regex]::Match($Identity, '^win32:(.+)$')
  if (-not $match.Success) { return $false }
  $expected = [DateTimeOffset]::Parse($match.Groups[1].Value).UtcDateTime
  $listed = Get-ExactProcess $ProcessId
  if ($null -eq $listed) { return $false }
  return [Math]::Abs(($listed.CreationDate.ToUniversalTime() - $expected).TotalMilliseconds) -lt 1
}
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$registered = $scheduler.GetFolder('\\Traycer').GetTask(${psLiteral(taskLeaf)})
$sha = [Security.Cryptography.SHA256]::Create()
$digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$registered.Xml))).Replace('-', '')
if ($digest -ne '${definitionSha256.toUpperCase()}') { throw 'The disposable task definition changed during ancestry verification.' }
$collection = $registered.GetInstances(0)
$matching = @()
for ($index = 1; $index -le $collection.Count; $index++) {
  $instance = $collection.Item($index)
  if ([Guid]::Parse($instance.InstanceGuid) -eq [Guid]::Parse(${psLiteral(capturedGuid)})) { $matching += $instance }
}
if ($registered.State -ne 4 -or $collection.Count -ne 1 -or $matching.Count -ne 1 -or [int]$matching[0].EnginePID -ne ${enginePid}) {
  throw 'The captured fixture task instance changed during ancestry verification.'
}
$expectedLauncher = ${psLiteral(action.command)}
$expectedArgumentsLine = ${psLiteral(action.argumentsLine)}
$expectedCommandLine = $expectedLauncher + ' ' + $expectedArgumentsLine
$expectedQuotedCommandLine = '"' + $expectedLauncher + '" ' + $expectedArgumentsLine
if (-not ('ProofCommandLineArguments' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ProofCommandLineArguments {
    [DllImport("shell32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr CommandLineToArgvW(string commandLine, out int count);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr LocalFree(IntPtr memory);
}
'@
}
function Get-CommandLineArguments([string] $CommandLine) {
  $count = 0
  $memory = [ProofCommandLineArguments]::CommandLineToArgvW($CommandLine, [ref]$count)
  if ($memory -eq [IntPtr]::Zero) { throw 'Windows could not parse the recorded command line.' }
  try {
    $values = [string[]]::new($count)
    for ($index = 0; $index -lt $count; $index++) {
      $pointer = [Runtime.InteropServices.Marshal]::ReadIntPtr($memory, $index * [IntPtr]::Size)
      $values[$index] = [Runtime.InteropServices.Marshal]::PtrToStringUni($pointer)
    }
    return ,$values
  } finally {
    [void][ProofCommandLineArguments]::LocalFree($memory)
  }
}
function Test-ExactLauncherAction($Process, [string] $ExpectedExecutable, [string] $ExpectedCommandLine) {
  if ($null -eq $Process -or [string]$Process.ExecutablePath -ne $ExpectedExecutable -or $null -eq $Process.CommandLine) { return $false }
  $actual = Get-CommandLineArguments ([string]$Process.CommandLine)
  $expected = Get-CommandLineArguments $ExpectedCommandLine
  if ($actual.Length -ne $expected.Length -or $actual.Length -lt 1) { return $false }
  for ($index = 0; $index -lt $actual.Length; $index++) {
    if (-not [string]::Equals($actual[$index], $expected[$index], [StringComparison]::OrdinalIgnoreCase)) { return $false }
  }
  return $true
}
$wrapperProcess = Get-ExactProcess ${wrapper.pid}
if ($null -eq $wrapperProcess -or $wrapperProcess.Name -ne 'powershell.exe') {
  throw 'The recorded fixture wrapper is not the expected PowerShell process.'
}
$wrapperParent = Get-ExactProcess ([int]$wrapperProcess.ParentProcessId)
$wrapperParentActionMatches = $false
$rawUnquotedExecutableMatches = $false
$rawQuotedExecutableMatches = $false
if ($null -ne $wrapperParent -and $null -ne $wrapperParent.CreationDate -and $wrapperParent.CreationDate -lt $wrapperProcess.CreationDate) {
  $wrapperParentActionMatches = Test-ExactLauncherAction $wrapperParent $expectedLauncher $expectedCommandLine
  $rawUnquotedExecutableMatches = [string]::Equals([string]$wrapperParent.CommandLine, $expectedCommandLine, [StringComparison]::OrdinalIgnoreCase)
  $rawQuotedExecutableMatches = [string]::Equals([string]$wrapperParent.CommandLine, $expectedQuotedCommandLine, [StringComparison]::OrdinalIgnoreCase)
}
$launcherPidOnHostPath = 0
$current = Get-ExactProcess ${runtime.pid}
if ($null -eq $current -or $current.ExecutablePath -ne ${psLiteral(installedExe)}) {
  throw 'The recorded process chain does not match the disposable host fixture.'
}
$lineage = [Collections.Generic.HashSet[int]]::new()
$engineDepth = -1
$launcherDepth = -1
for ($depth = 0; $depth -lt 16 -and $null -ne $current; $depth++) {
  if ($null -eq $current.CreationDate -or -not $lineage.Add([int]$current.ProcessId)) {
    throw 'The host-to-engine process ancestry was incomplete or repeated.'
  }
  if ([int]$current.ProcessId -eq ${wrapper.pid} -and $current.Name -ne 'powershell.exe') {
    throw 'The fixture wrapper PID no longer identifies PowerShell.'
  }
  if ([int]$current.ProcessId -eq ${supervisor.pid} -and $current.CommandLine.IndexOf(${psLiteral(liveCli)}, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
    throw 'The recorded supervisor command changed.'
  }
  if ([int]$current.ProcessId -eq ${runtime.pid} -and -not (Test-RecordedStart ${runtime.pid} ${psLiteral(runtime.processStartIdentity)})) {
    throw 'The recorded runtime process identity changed.'
  }
  if ([int]$current.ProcessId -eq ${wrapper.pid} -and -not (Test-RecordedStart ${wrapper.pid} ${psLiteral(wrapper.processStartIdentity)})) {
    throw 'The recorded wrapper process identity changed.'
  }
  if ([int]$current.ProcessId -eq ${supervisor.pid} -and -not (Test-RecordedStart ${supervisor.pid} ${psLiteral(supervisor.processStartIdentity)})) {
    throw 'The recorded supervisor process identity changed.'
  }
  if (Test-ExactLauncherAction $current $expectedLauncher $expectedCommandLine) {
    if ($launcherPidOnHostPath -ne 0) { throw 'The exact task launcher action appeared more than once on the host ancestry.' }
    $launcherPidOnHostPath = [int]$current.ProcessId
    $launcherDepth = $depth
  }
  if ([int]$current.ProcessId -eq ${enginePid}) {
    $engineDepth = $depth
  }
  $parentId = [int]$current.ParentProcessId
  if ($parentId -le 0) { break }
  $parent = Get-ExactProcess $parentId
  if ($null -eq $parent -or $null -eq $parent.CreationDate) { break }
  if ($parent.CreationDate -ge $current.CreationDate) { throw 'The host ancestry did not have kernel-validated parent creation order.' }
  $current = $parent
}
$engineReached = $engineDepth -ge 0
if (-not $lineage.Contains(${runtime.pid}) -or -not $lineage.Contains(${wrapper.pid}) -or -not $lineage.Contains(${supervisor.pid})) {
  throw 'The recorded host, supervisor, and wrapper were not on one process ancestry.'
}
$engineRelation = if (${enginePid} -eq ${runtime.pid}) { 'host' } elseif (${enginePid} -eq ${supervisor.pid}) { 'supervisor' } elseif (${enginePid} -eq ${wrapper.pid}) { 'wrapper' } elseif ($wrapperParentActionMatches -and ${enginePid} -eq [int]$wrapperParent.ProcessId) { 'wscript' } elseif ($wrapperParentActionMatches -and ${enginePid} -eq [int]$wrapperParent.ParentProcessId) { 'wscript-parent' } elseif ($engineReached) { 'ancestor' } else { 'outside-host-ancestry' }
$engine = Get-ExactProcess ${enginePid}
if ($null -eq $engine) { throw 'The scheduler engine process disappeared before the task reread.' }
$engineIsWrapperParent = [int]$engine.ProcessId -eq [int](Get-ExactProcess ${wrapper.pid}).ParentProcessId
$engineIsLauncherParent = $wrapperParentActionMatches -and [int]$engine.ProcessId -eq [int]$wrapperParent.ParentProcessId
$currentInstances = $registered.GetInstances(0)
if ([int]$registered.State -ne 4 -or $currentInstances.Count -ne 1 -or [Guid]::Parse($currentInstances.Item(1).InstanceGuid) -ne [Guid]::Parse(${psLiteral(capturedGuid)}) -or [int]$currentInstances.Item(1).EnginePID -ne ${enginePid}) {
  throw 'The captured running instance changed after ancestry verification.'
}
[Console]::Out.Write((ConvertTo-Json -InputObject @{ exactLauncherActionOnHostToEnginePath = ($engineReached -and $launcherDepth -ge 0 -and $launcherDepth -le $engineDepth); exactWrapperParentAction = $wrapperParentActionMatches; rawUnquotedExecutableMatches = $rawUnquotedExecutableMatches; rawQuotedExecutableMatches = $rawQuotedExecutableMatches; engineReachedOnHostPath = $engineReached; engineRelation = $engineRelation; engineIsWrapper = (${enginePid} -eq ${wrapper.pid}); engineIsWrapperParent = $engineIsWrapperParent; engineIsLauncherParent = $engineIsLauncherParent; taskDefinitionUnchanged = $true; sameInstanceReRead = $true } -Compress))
`;
  const parsed: unknown = JSON.parse(runPowerShell(script));
  if (
    !isJsonObject(parsed) ||
    typeof parsed.exactLauncherActionOnHostToEnginePath !== "boolean" ||
    typeof parsed.exactWrapperParentAction !== "boolean" ||
    typeof parsed.rawUnquotedExecutableMatches !== "boolean" ||
    typeof parsed.rawQuotedExecutableMatches !== "boolean" ||
    typeof parsed.engineReachedOnHostPath !== "boolean" ||
    typeof parsed.engineRelation !== "string" ||
    typeof parsed.engineIsWrapper !== "boolean" ||
    typeof parsed.engineIsWrapperParent !== "boolean" ||
    typeof parsed.engineIsLauncherParent !== "boolean" ||
    parsed.taskDefinitionUnchanged !== true ||
    parsed.sameInstanceReRead !== true
  ) {
    throw new Error("The disposable scheduler ancestry proof was incomplete");
  }
  return {
    exactLauncherActionOnHostToEnginePath:
      parsed.exactLauncherActionOnHostToEnginePath,
    productionPinEligible: parsed.exactLauncherActionOnHostToEnginePath,
    exactWrapperParentAction: parsed.exactWrapperParentAction,
    rawUnquotedExecutableMatches: parsed.rawUnquotedExecutableMatches,
    rawQuotedExecutableMatches: parsed.rawQuotedExecutableMatches,
    engineReachedOnHostPath: parsed.engineReachedOnHostPath,
    engineRelation: parsed.engineRelation,
    engineIsWrapper: parsed.engineIsWrapper,
    engineIsWrapperParent: parsed.engineIsWrapperParent,
    engineIsLauncherParent: parsed.engineIsLauncherParent,
    taskDefinitionUnchanged: true,
    sameInstanceReRead: true,
  };
}

function observeLimitedTaskStop(): LimitedObserverResult {
  const output = command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(dirname(cli), "Set-ProofTask.ps1"),
    "-Action",
    "observe-limited-stop",
    "-Root",
    root,
  ]);
  return parseLimitedObserverResult(output);
}

function stopCapturedTaskInstance(): void {
  const output = command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(dirname(cli), "Set-ProofTask.ps1"),
    "-Action",
    "stop-instance",
    "-Root",
    root,
  ]);
  if (output.trim() !== "stopped") {
    throw new Error("The captured task instance did not report a direct stop");
  }
}

async function waitForTaskReady(
  timeoutMs: number,
): Promise<ScheduledTaskSnapshot> {
  return waitFor("the disposable task to reach READY", timeoutMs, () => {
    const snapshot = taskSnapshot();
    return snapshot.taskState === 3 && snapshot.instances.length === 0
      ? snapshot
      : null;
  });
}

async function waitForFixtureProcessExit(
  identity: FixtureProcessIdentity,
): Promise<void> {
  await waitFor("the captured fixture wrapper to exit", 15_000, () => {
    const script = `
$process = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=${identity.pid}" -OperationTimeoutSec 15
if ($null -eq $process) { [Console]::Out.Write('gone'); return }
$identity = [regex]::Match('${identity.processStartIdentity}', '^win32:(.+)$')
if (-not $identity.Success) { throw 'The fixture wrapper identity is invalid.' }
$expected = [DateTimeOffset]::Parse($identity.Groups[1].Value).UtcDateTime
$same = [Math]::Abs(($process.CreationDate.ToUniversalTime() - $expected).TotalMilliseconds) -lt 1
[Console]::Out.Write($(if ($same) { 'same' } else { 'replaced' }))
`;
    const result = runPowerShell(script).trim();
    return result === "gone" || result === "replaced" ? true : null;
  });
}

interface HeldTaskInvocation {
  readonly captured: ScheduledInstanceSnapshot;
  readonly wrapper: FixtureProcessIdentity;
  readonly ancestry: TaskInstanceAncestryProof;
}

async function holdTaskInvocation(
  incumbent: ServingRuntime,
): Promise<HeldTaskInvocation> {
  const xml = await registrationXml();
  const registeredAction = parseWindowsTaskExecAction(xml);
  const expectedAction = buildWindowsTaskActionForLauncher(
    windowsHiddenHostLauncherPath(label),
  );
  if (
    registeredAction?.command.toLowerCase() !==
      expectedAction.command.toLowerCase() ||
    registeredAction.argumentsLine.trim() !== expectedAction.argumentsLine
  ) {
    throw new Error(
      "The registered proof task did not retain its exact launcher action",
    );
  }
  const expectedLogonType = mode === "Boot" ? "S4U" : "InteractiveToken";
  const expectedRunLevel =
    mode === "Boot" ? "HighestAvailable" : "LeastPrivilege";
  const actualLogonType = taskXmlElementValue(xml, "LogonType");
  const actualRunLevel = taskXmlElementValue(xml, "RunLevel");
  const principal = taskPrincipalSnapshot();
  const expectedComLogonType = mode === "Boot" ? 2 : 3;
  const expectedComRunLevel = mode === "Boot" ? 1 : 0;
  console.log(
    `Registered proof principal: XML LogonType=${actualLogonType ?? "omitted"}; XML RunLevel=${actualRunLevel ?? "omitted"}; COM LogonType=${principal.logonType}; COM RunLevel=${principal.runLevel}`,
  );
  if (
    !/<UseUnifiedSchedulingEngine>\s*true\s*<\/UseUnifiedSchedulingEngine>/u.test(
      xml,
    )
  ) {
    throw new Error(
      "The isolated task did not enable the unified scheduler engine",
    );
  }
  if (
    actualLogonType !== expectedLogonType ||
    (actualRunLevel !== expectedRunLevel &&
      !(
        mode === "Logon" &&
        actualRunLevel === null &&
        principal.runLevel === 0
      )) ||
    principal.logonType !== expectedComLogonType ||
    principal.runLevel !== expectedComRunLevel
  ) {
    throw new Error(
      "The isolated task principal did not retain its proof defaults",
    );
  }
  const original = await waitFor(
    "the unique running disposable task instance",
    15_000,
    () => {
      const snapshot = taskSnapshot();
      return snapshot.taskState === 4 && snapshot.instances.length === 1
        ? snapshot
        : null;
    },
  );
  const captured = original.instances[0];
  if (
    captured === undefined ||
    !/^\{[0-9a-fA-F-]{36}\}$/u.test(captured.guid) ||
    !Number.isSafeInteger(captured.enginePid)
  ) {
    throw new Error(
      "The running disposable task did not expose one exact instance",
    );
  }
  await waitFor("the first proof wrapper to start", 15_000, () =>
    existsSync(join(root, "first-wrapper-started")) ? true : null,
  );
  await waitFor("the first proof supervisor identity", 15_000, () =>
    fixtureProcessRecordCount("supervisor") === 1 ? true : null,
  );
  writeFileSync(
    join(root, "captured-instance.json"),
    JSON.stringify({ guid: captured.guid, enginePid: captured.enginePid }),
    { flag: "wx" },
  );
  const wrapper = readFixtureProcessIdentity("supervisor-wrapper");
  const supervisor = readFixtureProcessIdentity("supervisor");
  const ancestry = taskInstanceAncestry(
    captured.guid,
    captured.enginePid,
    createHash("sha256").update(xml, "utf8").digest("hex"),
    wrapper,
    supervisor,
    incumbent,
  );
  if (ancestry.exactWrapperParentAction !== true) {
    throw new Error(
      "The exact generated launcher action did not parent the fixture wrapper",
    );
  }
  writeFileSync(
    join(root, "instance-binding-proof.json"),
    JSON.stringify({
      guid: captured.guid,
      enginePid: captured.enginePid,
      unifiedSchedulingEngine: true,
      wrapperPid: wrapper.pid,
      supervisorPid: supervisor.pid,
      runtimePid: incumbent.pid,
      exactLauncherActionOnHostToEnginePath:
        ancestry.exactLauncherActionOnHostToEnginePath,
      productionPinEligible: ancestry.productionPinEligible,
      rawUnquotedExecutableMatches: ancestry.rawUnquotedExecutableMatches,
      rawQuotedExecutableMatches: ancestry.rawQuotedExecutableMatches,
      engineReachedOnHostPath: ancestry.engineReachedOnHostPath,
      engineRelation: ancestry.engineRelation,
      engineIsWrapper: ancestry.engineIsWrapper,
      engineIsWrapperParent: ancestry.engineIsWrapperParent,
      engineIsLauncherParent: ancestry.engineIsLauncherParent,
    }),
    { flag: "wx" },
  );

  await stopFixtureRuntime(incumbent);
  await waitForFixtureRuntimeExit(incumbent);
  await waitFor("the first supervisor exit marker", 30_000, () =>
    existsSync(join(root, "first-supervisor-exited")) ? true : null,
  );
  const held = taskSnapshot();
  if (
    held.taskState !== 4 ||
    held.instances.length !== 1 ||
    held.instances[0]?.guid !== captured.guid ||
    held.instances[0]?.enginePid !== captured.enginePid
  ) {
    throw new Error(
      "The held task no longer exposes the captured running instance",
    );
  }
  return { captured, wrapper, ancestry };
}

async function runInstanceGuidProof(incumbent: ServingRuntime): Promise<void> {
  const { captured, wrapper, ancestry } = await holdTaskInvocation(incumbent);

  let observer: LimitedObserverResult = {
    tokenLimited: false,
    taskRunning: false,
    instanceVisible: false,
    stopAttempted: false,
    stopAllowed: false,
  };
  try {
    observer = await observeLimitedTaskStop();
  } catch {
    console.log(
      "Limited observer unavailable: its disposable InteractiveToken task did not return a result",
    );
  }
  let stopResult = observer.stopAttempted && observer.stopAllowed;
  if (observer.taskRunning && !observer.instanceVisible) {
    console.log(
      "Limited observer fail-closed: task State was RUNNING, exact instance was not visible, Stop was not attempted",
    );
  } else if (!observer.tokenLimited) {
    console.log(
      "Limited observer unavailable: the scheduled process did not receive a genuinely Limited token",
    );
  } else if (observer.stopAttempted && !observer.stopAllowed) {
    console.log(
      "Limited observer could see the exact instance but Task Scheduler denied Stop",
    );
  }
  if (!stopResult) {
    const current = taskSnapshot();
    if (
      current.taskState === 4 &&
      current.instances.length === 1 &&
      current.instances[0]?.guid === captured.guid
    ) {
      stopCapturedTaskInstance();
      stopResult = true;
    } else {
      signal("release-first-wrapper");
    }
  }
  if (stopResult) {
    signal("release-first-wrapper");
    await waitForFixtureProcessExit(wrapper);
  } else {
    console.log(
      "Exact instance Stop unavailable: the held instance was not visible to the proof caller; the fixture wrapper was released to drain naturally",
    );
  }
  await waitForTaskReady(15_000);

  const schtasks = join(windows, "System32", "schtasks.exe");
  command(schtasks, ["/Run", "/TN", task]);
  const replacement = await waitFor(
    "a different exact fixture runtime answering ready",
    30_000,
    () => serving(incumbent.pid),
  );
  const replacementTask = await waitFor(
    "the replacement task instance",
    15_000,
    () => {
      const snapshot = taskSnapshot();
      return snapshot.taskState === 4 && snapshot.instances.length === 1
        ? snapshot
        : null;
    },
  );
  if (
    replacement.pid === incumbent.pid ||
    replacement.processStartIdentity === incumbent.processStartIdentity ||
    replacementTask.instances[0]?.guid === captured.guid ||
    runtimePids().length !== 2 ||
    fixtureProcessRecordCount("supervisor-wrapper") !== 2 ||
    fixtureProcessRecordCount("supervisor") !== 2
  ) {
    throw new Error(
      "The exact scheduler demand did not produce one distinct ready runtime",
    );
  }
  const replacementInstance = replacementTask.instances[0];
  if (replacementInstance === undefined) {
    throw new Error("The replacement task instance was not captured");
  }
  writeFileSync(
    join(root, "replacement-instance.json"),
    JSON.stringify({
      guid: replacementInstance.guid,
      enginePid: replacementInstance.enginePid,
    }),
    { flag: "wx" },
  );

  const readyDrainStarted = performance.now();
  await stopFixtureRuntime(replacement);
  await waitForFixtureRuntimeExit(replacement);
  await waitForTaskReady(15_000);
  const readyDrainMs = Math.round(performance.now() - readyDrainStarted);
  console.log(
    `PASS exact task-instance stop (${stopResult ? "observed" : "unavailable; natural drain"}); Limited token=${observer.tokenLimited}; task RUNNING=${observer.taskRunning}; exact GUID visible=${observer.instanceVisible}; Stop attempted=${observer.stopAttempted}; Stop allowed=${observer.stopAllowed}; one /Run; distinct ready runtime; exact launcher on host-to-EnginePID path=${ancestry.exactLauncherActionOnHostToEnginePath}; production pin eligible=${ancestry.productionPinEligible}; raw unquoted executable=${ancestry.rawUnquotedExecutableMatches}; raw quoted executable=${ancestry.rawQuotedExecutableMatches}; EnginePID relation=${ancestry.engineRelation}; equals wrapper=${ancestry.engineIsWrapper}; equals wrapper parent=${ancestry.engineIsWrapperParent}; equals wscript parent=${ancestry.engineIsLauncherParent}; normal READY drain ${readyDrainMs} ms`,
  );
}

async function runOrdinaryRecoveryRunningProof(
  incumbent: ServingRuntime,
): Promise<void> {
  const { captured } = await holdTaskInvocation(incumbent);
  let invocationReleased = false;
  await proveOrdinaryRecoveryWithRunningTask({
    label,
    taskIsRunning: async () => taskSnapshot().taskState === 4,
    releaseInvocation: async () => {
      if (invocationReleased) {
        throw new Error(
          "The ordinary recovery fixture released its wrapper twice",
        );
      }
      invocationReleased = true;
      signal("release-first-wrapper");
    },
    runtimeCount: () => runtimePids().length,
    waitForReadySuccessor: async () => {
      await waitFor("the ordinary recovery ready successor", 30_000, () =>
        serving(incumbent.pid),
      );
    },
  });

  const successor = await waitFor(
    "the ordinary recovery exact successor task instance",
    15_000,
    () => {
      const snapshot = taskSnapshot();
      return snapshot.taskState === 4 && snapshot.instances.length === 1
        ? snapshot
        : null;
    },
  );
  if (
    successor.instances[0]?.guid === captured.guid ||
    runtimePids().length !== 2 ||
    fixtureProcessRecordCount("supervisor-wrapper") !== 2 ||
    fixtureProcessRecordCount("supervisor") !== 2
  ) {
    throw new Error(
      "Ordinary recovery did not replace the held scheduler instance",
    );
  }
  const readyRuntime = await waitFor(
    "the exact ordinary recovery runtime ready",
    30_000,
    () => serving(incumbent.pid),
  );
  const readyDrainStarted = performance.now();
  await stopFixtureRuntime(readyRuntime);
  await waitForFixtureRuntimeExit(readyRuntime);
  await waitForTaskReady(15_000);
  const readyDrainMs = Math.round(performance.now() - readyDrainStarted);
  console.log(
    `PASS ordinary recovery held-instance retirement and one ready successor; normal READY drain ${readyDrainMs} ms`,
  );
}

function fixtureProcess(
  binary: string,
  args: string[],
  observeLine: ((line: string) => void) | null,
): { child: ChildProcess; done: Promise<number | null> } {
  const child = spawn(binary, args, {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const done = new Promise<number | null>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("close", resolveExit);
  });
  void done.catch(() => undefined);
  let partial = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    const lines = (partial + chunk).split(/\r?\n/u);
    partial = lines.pop() ?? "";
    for (const line of lines) {
      observeLine?.(line);
      try {
        const event = JSON.parse(line);
        if (event?.type === "result" && event.status === "ok") {
          console.log("CLI result: ok");
        } else if (event?.type === "result" && event.status === "error") {
          console.error(
            `CLI result: ${event.error.code}: ${event.error.message}`,
          );
        } else if (
          event?.type === "progress" &&
          event.stage === "windows-restart-arm-proof" &&
          typeof event.message === "string"
        ) {
          printArmProof(event.message);
        } else if (
          event?.type === "progress" &&
          typeof event.stage === "string" &&
          event.stage.startsWith("windows-restart-helper-")
        ) {
          console.log(`CLI decision: ${event.stage}`);
        }
      } catch {}
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    console.error(chunk.trimEnd());
  });
  return { child, done };
}

function runCli(args: string[], observeLine: ((line: string) => void) | null) {
  return fixtureProcess(liveCli, args, observeLine);
}

interface ServingRuntime {
  readonly pid: number;
  readonly processStartIdentity: HostPidMetadata["processStartIdentity"];
}

async function serving(
  afterPid: number | null,
): Promise<ServingRuntime | null> {
  const metadata = await readHostPidMetadata("dev");
  if (
    metadata === null ||
    metadata.pid === afterPid ||
    (await getPublishedProcessIdentityVerdict(
      metadata.pid,
      metadata.processStartIdentity,
    )) !== "current"
  )
    return null;
  return (await probeHostReady(metadata.websocketUrl, 1000))
    ? { pid: metadata.pid, processStartIdentity: metadata.processStartIdentity }
    : null;
}

async function waitForFixtureRuntimeExit(
  runtime: ServingRuntime,
): Promise<void> {
  await waitFor("the original runtime to exit", 30_000, async () => {
    const verdict = await getPublishedProcessIdentityVerdict(
      runtime.pid,
      runtime.processStartIdentity,
    );
    return verdict === "dead" || verdict === "mismatch" ? true : null;
  });
}

async function registrationXml(): Promise<string> {
  const result = await queryScheduledTaskXml(task);
  if (result.kind !== "xml")
    throw new Error(`The registered task XML was not readable: ${result.kind}`);
  return result.xml;
}

function fixtureReceiptPath(parentPid: number): string | null {
  const prefix = /^traycer-cli-finalize-dev-[0-9]+-([0-9]+)-[a-f0-9]+\.ps1$/u;
  for (const name of readdirSync(scratch)) {
    if (prefix.exec(name)?.[1] !== String(parentPid)) continue;
    const script = join(scratch, name);
    if (!existsSync(script.replace(/\.ps1$/u, ".armed"))) continue;
    const receiptName =
      /post-finalize\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json/u.exec(
        readFileSync(script, "utf8"),
      )?.[0];
    if (receiptName !== undefined) return join(cliHome, receiptName);
  }
  return null;
}

function helperControl(action: "suspend" | "resume", parentPid: number): void {
  command(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(dirname(cli), "Set-ProofTask.ps1"),
    "-Action",
    action,
    "-Root",
    root,
    "-RestartPid",
    String(parentPid),
  ]);
}

async function holdFixtureLock(): Promise<void> {
  signal("lock-holder-ready");
  await waitFor("the restart to begin stopping", 60_000, () =>
    existsSync(join(root, "contend-lock")) ? true : null,
  );
  const lock = await acquireUpdateAttemptLock({
    hostHomeDir: hostHome,
    reason: "host-restart",
    waitMs: 15_000,
    pollIntervalMs: 50,
  });
  if (lock.kind !== "acquired")
    throw new Error("The disposable update lock was not acquired");
  try {
    signal("lock-held");
    await waitFor(
      "release of the disposable lock",
      WINDOWS_RESTART_STOP_WAIT_MS + WINDOWS_RESTART_RECOVERY_MS,
      () => (existsSync(join(root, "release-lock")) ? true : null),
    );
  } finally {
    await lock.handle.release();
  }
}

async function writePendingUpgrade(): Promise<void> {
  copyFileSync(cli, stagedCli);
  if (oldCli !== undefined) {
    if (
      resolve(oldCli) !==
      join(dirname(cli), "traycer-win-restore-legacy-writer.exe")
    )
      throw new Error("The legacy writer does not belong to this proof kit");
    command(oldCli, [root, liveCli, stagedCli]);
    return;
  }

  await writeProofCliEvidence(stagedCli, root);
  const now = new Date().toISOString();
  await writeCliManifest("dev", {
    version: initialVersion,
    installedAt: now,
    binaryPath: liveCli,
    source: "manual",
    pendingUpgrade: {
      version: stagedVersion,
      stagedBinaryPath: stagedCli,
      stagedAt: now,
      reason: "binary-locked",
      allowDowngrade: false,
      windowsEvidence: "signed-feed-v1",
    },
  });
}

async function prepareTask(): Promise<void> {
  mkdirSync(dirname(installedExe), { recursive: true });
  mkdirSync(dirname(windowsHiddenHostLauncherPath(label)), { recursive: true });
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(root, "fixture-runtime.path"), installedExe);
  copyFileSync(proofHost, installedExe);
  copyFileSync(initialCli, liveCli);
  if (
    sha256(initialCli) === sha256(cli) ||
    command(liveCli, ["--version"]).trim() !== initialVersion ||
    command(cli, ["--version"]).trim() !== stagedVersion
  )
    throw new Error(
      "The live and staged CLI fixtures do not have distinct build identities",
    );
  writeFileSync(
    join(dirname(installedExe), "t18-fixture.json"),
    JSON.stringify({
      root,
      pidFile: hostPath,
      hostVersion: version,
      powerShellPath: powershell,
    }),
  );
  await writeAndCheckProofInstall(installedExe);
  const user = command(whoami, ["/user", "/fo", "csv", "/nh"]).match(
    /S-1(?:-\d+){3,}/,
  )?.[0];
  if (user === undefined)
    throw new Error("The ordinary Windows principal was not confirmed");
  const argumentsForCli = {
    command: liveCli,
    args: commands.supervisor,
  };
  const launcherPath = windowsHiddenHostLauncherPath(label);
  const fixtureVariables = [
    ["HOME", root],
    ["USERPROFILE", root],
    ["DEV_DESKTOP_SLOT", slot],
    ["TEMP", scratch],
    ["TMP", scratch],
  ] as const;
  writeFileSync(
    launcherPath,
    proofLauncher({
      cli: argumentsForCli,
      label,
      fixtureVariables,
      supervisorStderr,
      powerShellPath: powershell,
      holdFirstSupervisorExit:
        holdPreparedSupervisorExit === "true" ||
        proofCase === "instance-guid" ||
        proofCase === "ordinary-running",
    }),
  );
  const taskXmlPath = join(root, "task.xml");
  const taskXml = buildScheduledTaskXml(
    {
      label,
      cli: argumentsForCli,
      windowsBootRunLevel: mode === "Boot" ? "HighestAvailable" : null,
    },
    user,
    true,
  );
  writeFileSync(taskXmlPath, `\uFEFF${taskXml}`, "utf16le");
}

let ownsTask = false;
let parent: ChildProcess | null = null;
let locker: { child: ChildProcess; done: Promise<number | null> } | null = null;
let suspendedParent: number | null = null;
const suspendedHelperMarker = join(root, "suspended-helper-restart.pid");

function resumeFixtureHelper(parentPid: number): void {
  helperControl("resume", parentPid);
  rmSync(suspendedHelperMarker, { force: true });
}

async function run(): Promise<void> {
  console.log(`Preparing ${proofCase} ${mode}: ${root}`);
  if (proofCase === "hold-lock") return holdFixtureLock();
  if (proofCase === "prepare") return prepareTask();
  if (mode === "Logon") {
    await prepareTask();
    changeFixtureTask("register");
  } else {
    const xml = await registrationXml();
    const action = parseWindowsTaskExecAction(xml);
    const expected = buildWindowsTaskActionForLauncher(
      windowsHiddenHostLauncherPath(label),
    );
    const bootTrigger = /<BootTrigger(?:\s[^>]*)?>/u.test(xml);
    if (
      !bootTrigger ||
      action?.command.toLowerCase() !== expected.command.toLowerCase() ||
      action.argumentsLine.trim() !== expected.argumentsLine
    ) {
      console.error(
        `Boot task action: ${JSON.stringify(action)} (BootTrigger: ${bootTrigger})`,
      );
      console.error(`Intended launcher action: ${JSON.stringify(expected)}`);
      throw new Error("The boot task does not match its disposable launcher");
    }
  }
  ownsTask = true;
  const first = runCli(commands.serviceStart, null);
  parent = first.child;
  if ((await first.done) !== 0)
    throw new Error("The original service did not start");
  const incumbent = await waitFor("original serving runtime", 30_000, () =>
    serving(null),
  );
  if (proofCase === "instance-guid") {
    return runInstanceGuidProof(incumbent);
  }
  if (proofCase === "ordinary-running") {
    return runOrdinaryRecoveryRunningProof(incumbent);
  }
  const stagedDigest = sha256(cli);
  await writePendingUpgrade();

  const busy = proofCase === "busy-release" || proofCase === "busy-deadline";
  if (busy) {
    locker = fixtureProcess(
      process.execPath,
      [
        "--case",
        "hold-lock",
        "--mode",
        mode,
        "--root",
        root,
        "--cli",
        cli,
        "--task",
        task,
      ],
      null,
    );
    await waitFor("the external holder to be ready to contend", 15_000, () =>
      existsSync(join(root, "lock-holder-ready")) ? true : null,
    );
  }

  let helperPath: string | null = null;
  const startedAt = performance.now();
  const restart = runCli(commands.restart, (line) => {
    try {
      const event = JSON.parse(line);
      if (
        busy &&
        event.type === "progress" &&
        event.stage === "lifecycle-wait" &&
        event.message === "stopping the host service for a restart"
      )
        signal("contend-lock");
      if (
        event.type === "progress" &&
        typeof event.stage === "string" &&
        event.stage.startsWith("windows-restart-helper-")
      )
        helperPath = event.stage;
    } catch {}
  });
  parent = restart.child;
  const pid = parent.pid;
  if (pid === undefined) throw new Error("The real host restart did not start");
  if (proofCase === "in-job") {
    if ((await restart.done) !== 0 || helperPath !== parentFallbackProgress)
      throw new Error(
        `The real restart did not take the in-job parent fallback: ${helperPath ?? "no helper decision"}`,
      );
    await waitFor("a new runtime after the in-job parent restart", 30_000, () =>
      serving(incumbent.pid),
    );
    const manifest = JSON.parse(readFileSync(cliManifestPath("dev"), "utf8"));
    await waitForFixtureRuntimeExit(incumbent);
    if (
      runtimePids().length !== 2 ||
      manifest.pendingUpgrade?.version !== stagedVersion ||
      sha256(liveCli) !== sha256(initialCli) ||
      command(liveCli, ["--version"]).trim() !== initialVersion
    )
      throw new Error(
        "The in-job parent fallback did not preserve the pending upgrade",
      );
    console.log(
      `PASS in-job ${mode} parent stopped and started once, upgrade pending in ${Math.round(performance.now() - startedAt)} ms`,
    );
    return;
  }
  const receiptPath = await waitFor(
    "the completed stop taken by the real helper",
    60_000,
    () => {
      if (helperPath !== null && helperPath !== armedProgress)
        throw new Error(`The real restart did not arm: ${helperPath}`);
      if (parent?.exitCode !== null && helperPath === null)
        throw new Error(
          "The real host restart exited before confirming an owner",
        );
      return helperPath === armedProgress ? fixtureReceiptPath(pid) : null;
    },
  );
  if (proofCase === "disabled" || proofCase === "receipt") {
    writeFileSync(suspendedHelperMarker, String(pid), { flag: "wx" });
    console.log(
      `Suspending the identified helper for restart PID ${pid} in ${root}`,
    );
    suspendedParent = pid;
    helperControl("suspend", pid);
  }

  const exit = await restart.done;
  if (exit !== 0) throw new Error(`The real restart command exited ${exit}`);

  if (busy) {
    await waitFor("external update lock", 15_000, () =>
      existsSync(join(root, "lock-held")) ? true : null,
    );
    if (
      existsSync(receiptPath) ||
      sha256(liveCli) !== sha256(initialCli) ||
      runtimePids().length !== 1
    )
      throw new Error(
        "The external lock did not win admission before recovery",
      );
    if (proofCase === "busy-release") {
      // Exercise waiting beyond the old independent 30-second lock timeout.
      await delay(WINDOWS_RESTART_RECOVERY_ADMISSION_MS + 5_000);
      if (existsSync(receiptPath))
        throw new Error("The helper gave up before the external lock released");
      signal("release-lock");
      if (locker === null || (await locker.done) !== 0)
        throw new Error("The disposable lock holder did not release cleanly");
    }
  } else if (proofCase === "disabled") {
    changeFixtureTask("disable");
  } else if (proofCase === "receipt") {
    // A directory at the generated receipt pathname prevents file publication.
    mkdirSync(receiptPath);
  }
  if (suspendedParent !== null) {
    resumeFixtureHelper(suspendedParent);
    suspendedParent = null;
  }

  if (proofCase === "receipt") {
    await waitFor(
      "the bounded receipt-write warning",
      WINDOWS_RESTART_RECOVERY_MS,
      () =>
        existsSync(cliLogPath("dev")) &&
        readFileSync(cliLogPath("dev"), "utf8").includes(
          WINDOWS_RESTORE_RECEIPT_WRITE_WARNING,
        )
          ? true
          : null,
    );
    if (!statSync(receiptPath).isDirectory())
      throw new Error("An unwritable receipt was published");
  } else {
    const receipt = await waitFor(
      "the real coordinator's receipt",
      WINDOWS_RESTART_STOP_WAIT_MS + WINDOWS_RESTART_RECOVERY_MS,
      () =>
        existsSync(receiptPath)
          ? JSON.parse(readFileSync(receiptPath, "utf8"))
          : null,
    );
    const swapDeferred = proofCase === "busy-deadline";
    const expectedStatus = swapDeferred ? "start-only" : "swapped";
    const failedStart = proofCase === "disabled" || swapDeferred;
    if (
      receipt.status !== expectedStatus ||
      receipt.serviceStartError !==
        (failedStart ? WINDOWS_RESTORE_UNCONFIRMED : null) ||
      receipt.serviceObservation?.status !==
        (failedStart ? "not-ready" : "endpoint-ready") ||
      (!failedStart &&
        (receipt.serviceObservation.metadataRuntimeVersion !== version ||
          receipt.serviceObservation.pidRecordCurrentBeforeAndAfter !== true))
    )
      throw new Error(
        `Unexpected terminal receipt for ${proofCase}: ${receipt.status}, ${JSON.stringify(receipt.serviceObservation)}`,
      );
    if (failedStart) {
      if (
        proofCase === "disabled" &&
        !/<Settings>[\s\S]*?<Enabled>false<\/Enabled>[\s\S]*?<\/Settings>/u.test(
          await registrationXml(),
        )
      )
        throw new Error("The recovery changed the disabled task");
      if (
        swapDeferred &&
        (locker?.child.exitCode !== null ||
          performance.now() - startedAt <
            WINDOWS_RESTART_STOP_WAIT_MS +
              WINDOWS_RESTART_RECOVERY_ADMISSION_MS)
      )
        throw new Error(
          "The external lock was not held through the admission deadline",
        );
      if ((await serving(null)) !== null || runtimePids().length !== 1)
        throw new Error("A recovery runtime started despite the refusal");
      const manifest = JSON.parse(readFileSync(cliManifestPath("dev"), "utf8"));
      if (
        swapDeferred
          ? manifest.pendingUpgrade?.version !== stagedVersion ||
            sha256(liveCli) !== sha256(initialCli)
          : manifest.pendingUpgrade !== null || sha256(liveCli) !== stagedDigest
      )
        throw new Error(
          "The separate swap outcome did not match the installed CLI",
        );
      console.log(`PASS ${proofCase} ${mode} refused with a terminal receipt`);
      return;
    }
  }

  await waitFor(
    "a different runtime answering ready after recovery",
    30_000,
    () => serving(incumbent.pid),
  );
  await waitForFixtureRuntimeExit(incumbent);
  if (runtimePids().length !== 2) {
    throw new Error("The recovery spawned more than one replacement");
  }
  const manifest = JSON.parse(readFileSync(cliManifestPath("dev"), "utf8"));
  if (manifest.pendingUpgrade !== null)
    throw new Error(
      "The coordinator applied the wrong pending upgrade outcome",
    );
  if (
    sha256(liveCli) !== stagedDigest ||
    command(liveCli, ["--version"]).trim() !== stagedVersion
  )
    throw new Error(
      "The installed CLI did not change to the staged bytes and version",
    );
  const elapsedMs = Math.round(performance.now() - startedAt);
  console.log(
    `PASS ${proofCase} ${mode} replacement answered ready in ${elapsedMs} ms`,
  );
}

function runtimePids(): string[] {
  return readdirSync(root).filter((name) =>
    /^runtime\.[0-9]+\.json$/u.test(name),
  );
}

export const proofRun = run()
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "The restoration fixture failed",
    );
    if (ownsTask) {
      const cliLog = cliLogPath("dev");
      console.error(`Fixture CLI log: ${cliLog}`);
      if (existsSync(cliLog)) {
        for (const line of readFileSync(cliLog, "utf8")
          .trim()
          .split(/\r?\n/u)
          .slice(-50)) {
          try {
            const entry = JSON.parse(line);
            if (typeof entry.message === "string")
              console.error(`Fixture CLI: ${entry.message}`);
            if (typeof entry.error?.message === "string")
              console.error(`Fixture CLI error: ${entry.error.message}`);
          } catch {}
        }
      }
      console.error(`Fixture supervisor stderr: ${supervisorStderr}`);
      if (existsSync(supervisorStderr))
        console.error(readFileSync(supervisorStderr, "utf8").trimEnd());
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    if (proofCase === "hold-lock" || proofCase === "prepare") return;
    try {
      if (proofCase === "instance-guid" || proofCase === "ordinary-running") {
        signal("release-first-wrapper");
      }
      if (suspendedParent !== null) resumeFixtureHelper(suspendedParent);
    } finally {
      if (parent?.exitCode === null) parent.kill();
      if (locker?.child.exitCode === null) {
        signal("contend-lock");
        signal("release-lock");
      }
      if (locker !== null && (await locker.done) !== 0)
        throw new Error("The disposable lock holder did not release cleanly");
    }
  })
  .catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : "The restoration fixture could not clean up",
    );
    process.exitCode = 1;
  });
