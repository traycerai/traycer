import { spawn } from "node:child_process";
import { accessSync, constants, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { powershellSingleQuoted } from "@traycer-clients/shared/platform/powershell-quote";

export const windowsReceiptTestPowerShell =
  process.platform === "win32"
    ? "powershell.exe"
    : process.env.PATH?.split(delimiter)
        .map((dir) => join(dir, "pwsh"))
        .find((path) => {
          try {
            accessSync(path, constants.X_OK);
            return statSync(path).isFile();
          } catch {
            return false;
          }
        });

export async function exerciseWindowsRecoveryReceipt(opts: {
  readonly powerShell: string;
  readonly home: string;
  readonly workerCode: string;
  readonly progressBeforeResult: boolean;
  readonly expectedExitMarginMs: number | null;
  readonly elapsedAfterReadinessMs: number;
  readonly hangAfterProgress: boolean;
}): Promise<unknown> {
  const { scheduleFinalizationHelper } =
    await import("../../upgrade/finalize-helper");
  let scriptPath = "";
  let body = "";
  let armNow = 0;
  const result = await scheduleFinalizationHelper({
    environment: "production",
    platform: "win32",
    parentPid: 4242,
    parentExitTimeoutSeconds: 60,
    livePath: join(opts.home, "traycer.exe"),
    stagedBinaryPath: join(opts.home, "traycer-new.exe"),
    stagedSha256: "a".repeat(64),
    currentWindowsRunner: {
      path: join(opts.home, "runner.exe"),
      sha256: "b".repeat(64),
      legacyDetached: false,
    },
    writeImpl: async (path, content) => {
      scriptPath = path;
      body = content;
    },
    spawnImpl: () => {
      writeFileSync(scriptPath.replace(/\.ps1$/u, ".armed"), "4321");
      return {
        pid: 55000,
        exited: Promise.resolve({ exitCode: 0, errorMessage: null }),
        unref: () => undefined,
        kill: () => undefined,
      };
    },
    armWait: {
      now: () => armNow,
      sleep: async (ms) => {
        armNow += ms;
      },
      waitMs: 10_000,
      pollIntervalMs: 100,
    },
  });
  if (result.status !== "armed") throw new Error("The fixture did not arm");

  const functions =
    /function Read-WorkerOutcome\([\s\S]+?(?=function Invoke-Worker\()/u.exec(
      body,
    )?.[0];
  const initial = /^  \$restart = @\{[\s\S]+?^  \}$/mu.exec(body)?.[0];
  const exitDeadline = /^  \$workerExitUntil = \$startUntil \+ (\d+)$/mu.exec(
    body,
  );
  const invocation = /^    Invoke-Worker \$admission [^\r\n]+$/mu.exec(
    body,
  )?.[0];
  if (
    functions === undefined ||
    initial === undefined ||
    exitDeadline == null ||
    invocation === undefined
  )
    throw new Error("The coordinator's worker protocol was not rendered");
  if (
    opts.expectedExitMarginMs !== null &&
    Number(exitDeadline[1]) !== opts.expectedExitMarginMs
  )
    throw new Error(
      `The rendered worker exit margin was ${exitDeadline[1]}ms, expected ${opts.expectedExitMarginMs}ms`,
    );

  const fixture = join(opts.home, "receipt-worker.cjs");
  writeFileSync(
    fixture,
    [
      'console.log("worker-ready");',
      'const afterReadiness = (emit) => process.stdin.once("data", () => { emit(); process.stdin.destroy(); });',
      opts.workerCode,
    ].join("\n"),
  );
  const command = [
    "$ErrorActionPreference = 'Stop'",
    functions,
    "$swapMode = 'swap'",
    initial,
    "$startAdmitUntil = 100",
    "$startUntil = 1000",
    "$script:workerNow = $startUntil - 1",
    "$script:reads = 0",
    `$resultAt = $startUntil + ${Math.max(350, opts.elapsedAfterReadinessMs)}`,
    `$resultRead = ${opts.progressBeforeResult ? 2 : 1}`,
    `$hangAfterProgress = ${opts.hangAfterProgress ? "$true" : "$false"}`,
    `$hasLateResult = ${opts.elapsedAfterReadinessMs >= 0 ? "$true" : "$false"}`,
    exitDeadline[0],
    "function Read-Remaining([long]$Until) { [int][Math]::Max(0, $Until - $script:workerNow) }",
    // Each wait consumes a logical event or its finite budget. On timeout
    // the task remains pending and the actual zero-budget wait returns false.
    "function Read-FixtureLine {",
    "  $script:reads++",
    "  $at = $script:workerNow",
    "  $late = $hasLateResult -and $script:reads -eq $resultRead",
    "  if ($late) { $at = $resultAt }",
    "  $read = $script:rawOutput.ReadLineAsync()",
    "  $read | Add-Member -NotePropertyMembers @{ At = $at; Late = $late; Pending = ($hangAfterProgress -and $script:reads -gt 1) }",
    "  $read | Add-Member -Force ScriptMethod Wait {",
    "    param([int]$Budget)",
    "    if (-not $PSBoundParameters.ContainsKey('Budget')) { return $this.psbase.Wait() }",
    "    if ($Budget -le 0) { return $this.psbase.Wait($Budget) }",
    "    if ($this.Pending -or $this.At -gt ($script:workerNow + $Budget)) {",
    "      if ($this.IsCompleted) { throw 'The fixture read was expected to be pending' }",
    "      $script:workerNow += $Budget",
    "      return $this.psbase.Wait(0)",
    "    }",
    "    $script:workerNow = $this.At",
    "    if ($this.Late) { $script:child.StandardInput.WriteLine('result'); $script:child.StandardInput.Flush() }",
    "    return $this.psbase.Wait(-1)",
    "  }",
    "  return $read",
    "}",
    "function Invoke-Worker($Mode, $LaunchUntil, $ExitUntil, $Outcome) {",
    "  $inputStream = [pscustomobject]@{}",
    "  $inputStream | Add-Member ScriptMethod ReadLineAsync { Read-FixtureLine }",
    "  $script:rawOutput = $script:child.StandardOutput",
    "  $script:child | Add-Member -Force NoteProperty StandardOutput $inputStream",
    "  Read-WorkerOutcome $script:child $ExitUntil $Outcome",
    "}",
    `$scriptPath = ${powershellSingleQuoted(fixture)}`,
    `$info = [Diagnostics.ProcessStartInfo]::new(${powershellSingleQuoted(process.execPath)}, ('"' + $scriptPath + '"'))`,
    "$info.UseShellExecute = $false",
    "$info.RedirectStandardInput = $true",
    "$info.RedirectStandardOutput = $true",
    "$info.CreateNoWindow = $true",
    "$script:child = [Diagnostics.Process]::Start($info)",
    "try {",
    "  if ($child.StandardOutput.ReadLine() -cne 'worker-ready') { throw 'Worker did not acknowledge startup' }",
    "  [Console]::Error.WriteLine('WORKER-READY')",
    "  $admission = 'fixture'",
    invocation,
    "  Get-WorkerReceipt $restart | ConvertTo-Json -Compress",
    "} finally {",
    "  $child.StandardInput.Close()",
    "  $child.WaitForExit()",
    "  $child.Dispose()",
    "}",
  ].join("\n");
  return new Promise((resolve, reject) => {
    const proof = spawn(
      opts.powerShell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(command, "utf16le").toString("base64"),
      ],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let watchdog: NodeJS.Timeout | undefined;
    let expired = false;
    proof.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    proof.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
      const ready = /^WORKER-READY\r?\n/mu.exec(stderr);
      if (ready === null || watchdog !== undefined) return;
      watchdog = setTimeout(() => {
        expired = true;
        // The owned PowerShell process holds the worker's stdin open.
        // Closing its handles releases the worker without signaling a PID.
        proof.kill("SIGKILL");
      }, 10_000);
    });
    proof.once("error", reject);
    proof.once("close", (code) => {
      clearTimeout(watchdog);
      if (expired) {
        reject(new Error("Windows receipt reader watchdog expired"));
        return;
      }
      if (code !== 0) {
        reject(new Error(stderr || `PowerShell exited ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(error);
      }
    });
  });
}
