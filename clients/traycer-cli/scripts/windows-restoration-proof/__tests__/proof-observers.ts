import type {
  SpawnSyncOptionsWithStringEncoding,
  SpawnSyncReturns,
} from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { isJsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import { WINDOWS_EXACT_RUNNING_TASK_INSTANCES } from "../../../src/service/platforms/windows-task-instances";

type ProofSpawnSync = (
  path: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => SpawnSyncReturns<string>;

type ProofPowerShellRunner = (
  script: string,
  timeoutMs: number | undefined,
) => string;

export function runProofCommand(
  path: string,
  args: string[],
  timeoutMs: number,
  spawn: ProofSpawnSync,
): string {
  const result = spawn(path, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: Math.max(1, timeoutMs),
  });
  if (result.status !== 0) {
    const detail = [
      result.error?.message,
      result.stdout.trim() ? `stdout: ${result.stdout.trim()}` : undefined,
      result.stderr.trim() ? `stderr: ${result.stderr.trim()}` : undefined,
    ]
      .filter((part): part is string => part !== undefined)
      .join("; ");
    throw new Error(
      `Disposable command ${path} failed (exit ${result.status}): ${detail}`,
    );
  }
  return result.stdout;
}

export async function waitFor<T>(
  explanation: string,
  timeoutMs: number,
  observe: (remainingMs: number) => T | null | Promise<T | null>,
): Promise<T> {
  const end = performance.now() + timeoutMs;
  do {
    // Observers use this budget as a child-process timeout. Rounding down
    // keeps it integral without giving the child time beyond the deadline.
    const remainingMs = Math.floor(end - performance.now());
    if (remainingMs < 1_000) break;
    const value = await observe(remainingMs);
    if (value !== null) return value;
    const remainingAfterObservation = Math.floor(end - performance.now());
    if (remainingAfterObservation <= 0) break;
    await delay(Math.min(50, remainingAfterObservation));
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${explanation}`);
}

export interface ScheduledInstanceSnapshot {
  readonly guid: string;
  readonly enginePid: number;
}

export interface ScheduledTaskSnapshot {
  readonly taskState: number;
  readonly instances: readonly ScheduledInstanceSnapshot[];
}

export interface FixtureProcessIdentity {
  readonly pid: number;
  readonly processStartIdentity: string;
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

export function psLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function runProofPowerShell(
  powershell: string,
  script: string,
  timeoutMs: number | undefined,
  spawn: ProofSpawnSync,
): string {
  const encodedScript = Buffer.from(
    `$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\r\n${script}`,
    "utf16le",
  ).toString("base64");
  return runProofCommand(
    powershell,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript],
    timeoutMs ?? 25_000,
    spawn,
  );
}

export function readProofTaskSnapshot(
  task: string,
  timeoutMs: number | undefined,
  runPowerShell: ProofPowerShellRunner,
): ScheduledTaskSnapshot {
  const taskLeaf = task.split("\\").at(-1);
  if (taskLeaf === undefined || taskLeaf === "") {
    throw new Error("The disposable task name is invalid");
  }
  const script = `
$ErrorActionPreference = 'Stop'
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$registered = $scheduler.GetFolder('\\Traycer').GetTask(${psLiteral(taskLeaf)})
${WINDOWS_EXACT_RUNNING_TASK_INSTANCES}
$items = [Collections.Generic.List[object]]::new()
foreach ($instance in (Get-ExactTaskRunningInstances $scheduler $registered.Path)) {
  $items.Add(@{ guid = [string]$instance.InstanceGuid; enginePid = [int]$instance.EnginePID })
}
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::Out.Write((ConvertTo-Json -InputObject @{ taskState = [int]$registered.State; instances = $items.ToArray() } -Compress -Depth 4))
`;
  return parseScheduledTaskSnapshot(
    runPowerShell(script, Math.min(25_000, timeoutMs ?? 25_000)),
  );
}

export function proofFixtureProcessHasExited(
  identity: FixtureProcessIdentity,
  remainingMs: number,
  runPowerShell: ProofPowerShellRunner,
): boolean {
  const script = `
$process = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=${identity.pid}" -OperationTimeoutSec 15
if ($null -eq $process) { [Console]::Out.Write('gone'); return }
$identity = [regex]::Match('${identity.processStartIdentity}', '^win32:(.+)$')
if (-not $identity.Success) { throw 'The fixture wrapper identity is invalid.' }
$expected = [DateTimeOffset]::Parse($identity.Groups[1].Value).UtcDateTime
$same = [Math]::Abs(($process.CreationDate.ToUniversalTime() - $expected).TotalMilliseconds) -lt 1
[Console]::Out.Write($(if ($same) { 'same' } else { 'replaced' }))
`;
  const result = runPowerShell(script, Math.min(25_000, remainingMs)).trim();
  return result === "gone" || result === "replaced";
}
