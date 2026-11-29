import { spawnSync } from "node:child_process";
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
  readonly waitForExitMargin: boolean;
  readonly expectedExitMarginMs: number | null;
  readonly elapsedAfterReadinessMs: number;
}): Promise<unknown> {
  const { scheduleFinalizationHelper } =
    await import("../../upgrade/finalize-helper");
  let scriptPath = "";
  let body = "";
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
      now: () => 0,
      sleep: async () => undefined,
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
  const exitMarginMs = /^  \$workerExitUntil = \$startUntil \+ (\d+)$/mu.exec(
    body,
  )?.[1];
  if (
    functions === undefined ||
    initial === undefined ||
    exitMarginMs === undefined
  )
    throw new Error("The coordinator's worker protocol was not rendered");
  if (
    opts.expectedExitMarginMs !== null &&
    Number(exitMarginMs) !== opts.expectedExitMarginMs
  )
    throw new Error(
      `The rendered worker exit margin was ${exitMarginMs}ms, expected ${opts.expectedExitMarginMs}ms`,
    );

  const fixture = join(opts.home, "receipt-worker.cjs");
  writeFileSync(fixture, opts.workerCode);
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "function Read-Remaining([long]$Until) { [int][Math]::Max(0, $Until - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) }",
    functions,
    "$swapMode = 'swap'",
    initial,
    `$startUntil = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 1500 - ${opts.elapsedAfterReadinessMs}`,
    `$workerExitUntil = $startUntil + ${exitMarginMs}`,
    `$scriptPath = ${powershellSingleQuoted(fixture)}`,
    `$info = [Diagnostics.ProcessStartInfo]::new(${powershellSingleQuoted(process.execPath)}, ('"' + $scriptPath + '"'))`,
    "$info.UseShellExecute = $false",
    "$info.RedirectStandardOutput = $true",
    "$info.CreateNoWindow = $true",
    "$info.EnvironmentVariables['PROOF_START_UNTIL'] = [string]$startUntil",
    "$child = [Diagnostics.Process]::Start($info)",
    "try {",
    `  $until = ${opts.waitForExitMargin ? "$workerExitUntil" : "$startUntil"}`,
    "  Read-WorkerOutcome $child $until $restart",
    "  Get-WorkerReceipt $restart | ConvertTo-Json -Compress",
    "} finally {",
    "  if (-not $child.HasExited) { $child.Kill(); $null = $child.WaitForExit(3000) }",
    "  $child.Dispose()",
    "}",
  ].join("\n");
  const proof = spawnSync(
    opts.powerShell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(command, "utf16le").toString("base64"),
    ],
    { encoding: "utf8", timeout: 15_000, windowsHide: true },
  );
  if (proof.error !== undefined) throw proof.error;
  if (proof.status !== 0)
    throw new Error(proof.stderr || `PowerShell exited ${proof.status}`);
  return JSON.parse(proof.stdout);
}
