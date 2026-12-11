import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { RunResult } from "../../process-runner";
import {
  probeWindowsJobProcess,
  waitForWindowsCallerExit,
  windowsJobRefusesBreakaway,
} from "../../windows-job-process";
import {
  renderWindowsLauncherScript,
  WINDOWS_NATIVE_EMIT_SCRIPT,
} from "../../windows-native-emit";
import {
  buildWindowsHandleBoundKillScript,
  buildWindowsSlotProcessDetailScanScript,
  buildWindowsSlotProcessTableScanScript,
  type ProcessRunner,
  windowsHandoffTaskState,
} from "../windows";

// Windows PowerShell 5.1 does not parse a statement used as a hashtable value
// when another key follows it ("The hash literal was incomplete"), and no
// PowerShell runs where these tests do. So no generated hashtable literal may
// assign a statement to a key.
const STATEMENT_VALUE =
  /(?:^|[;\n{])[ \t]*(?:'[^'\n]*'|"[^"\n]*"|[\w.-]+)[ \t]*=\s*(?:if|switch|foreach|for|while|do|try)(?![\w-])/giu;

interface HashLiteralScan {
  // The text between each `@{` and its closing `}`.
  readonly literals: readonly string[];
  readonly statementValues: readonly string[];
}

function scanHashLiterals(script: string): HashLiteralScan {
  const literals: string[] = [];
  for (
    let open = script.indexOf("@{");
    open !== -1;
    open = script.indexOf("@{", open + 2)
  ) {
    let depth = 1;
    let end = open + 2;
    for (; end < script.length; end += 1) {
      if (script[end] === "{") depth += 1;
      if (script[end] === "}") depth -= 1;
      if (depth === 0) break;
    }
    if (depth !== 0) throw new Error("a hashtable literal never closes");
    literals.push(script.slice(open + 2, end));
  }
  return {
    literals,
    statementValues: literals.flatMap((body) =>
      [...body.matchAll(STATEMENT_VALUE)].map((match) =>
        match[0].replace(/^[;\n{]/u, "").trim(),
      ),
    ),
  };
}

function expectParsableLiterals(script: string, literalCount: number): void {
  const scan = scanHashLiterals(script);
  // The count keeps a script whose literals the scan missed from passing.
  expect(scan.literals).toHaveLength(literalCount);
  expect(scan.statementValues).toEqual([]);
}

const HOST_HOME = "C:\\Users\\Traycer Dev\\.traycer\\host";
const CALLER_PID = 4321;

function ok(stdout: string): RunResult {
  return { stdout, stderr: "", exitCode: 0 };
}

function argumentAfter(args: readonly string[], flag: string): string {
  const value = args[args.indexOf(flag) + 1];
  if (!args.includes(flag) || value === undefined)
    throw new Error(`no ${flag} argument`);
  return value;
}

function decodedCommand(args: readonly string[]): string {
  return Buffer.from(argumentAfter(args, "-EncodedCommand"), "base64").toString(
    "utf16le",
  );
}

async function jobProbeScript(
  stdout: string,
  probe: (run: ProcessRunner) => Promise<unknown>,
): Promise<string> {
  const scripts: string[] = [];
  await probe((_command, args) => {
    scripts.push(decodedCommand(args));
    return Promise.resolve(ok(stdout));
  });
  const [script] = scripts;
  if (script === undefined) throw new Error("the probe ran no script");
  return script;
}

async function breakawayScripts(): Promise<{
  readonly launcher: string;
  readonly probe: string;
}> {
  const captured: { launcher: string; probe: string }[] = [];
  await windowsJobRefusesBreakaway(async (_command, args) => {
    const launcher = decodedCommand(args);
    const path = /'([^']*probe\.ps1)' \+ '"'/u.exec(launcher)?.[1] ?? "";
    const probe = await readFile(path, "utf8");
    const answer = /WriteAllText\('([^']*)'/u.exec(probe)?.[1];
    if (answer === undefined) throw new Error("the trial names no answer file");
    await writeFile(answer, "True");
    captured.push({ launcher, probe });
    return ok("");
  });
  const [scripts] = captured;
  if (scripts === undefined) throw new Error("the trial launched nothing");
  return scripts;
}

describe("no generated PowerShell hashtable assigns a statement to a key", () => {
  // Regression: the caller form of the process-table scan as it shipped, which
  // made every caller-side scan return no table.
  const CALLER_SCAN_ROW_WITH_IF_VALUE = [
    "    [pscustomobject]@{",
    "      ProcessId = [int]$_.ProcessId",
    "      ParentProcessId = $parentId",
    "      ClaimedParentProcessId = [int]$_.ParentProcessId",
    "      Created = $createdMicros",
    `      CallerStartIdentity = if ($_.ProcessId -eq ${CALLER_PID}) { $callerStartIdentity }`,
    "      Slot = $hostMatch",
    "    }",
  ].join("\n");

  it("catches the caller-scan row that did not parse", () => {
    expect(scanHashLiterals(CALLER_SCAN_ROW_WITH_IF_VALUE)).toMatchObject({
      statementValues: ["CallerStartIdentity = if"],
    });
  });

  it.each(["if", "SWITCH", "ForEach", "for", "while", "do", "try"])(
    "catches `%s` as a value, however it is spaced or nested",
    (statement) => {
      expect(
        scanHashLiterals(`@( @{Name='x';Value=${statement}($a) { 1 }} )`)
          .statementValues,
      ).toEqual([`Value=${statement}`]);
    },
  );

  it("allows a statement outside a literal, and a value that only starts like one", () => {
    expectParsableLiterals(
      "$a = if ($b) { 1 }\n@{ Format = format-list; Value = $a }",
      1,
    );
  });

  it("computes the caller's start identity above the row literal", () => {
    const script = buildWindowsSlotProcessTableScanScript(
      HOST_HOME,
      CALLER_PID,
    );

    expectParsableLiterals(script, 2);
    expect(scanHashLiterals(script).literals).toContainEqual(
      expect.stringContaining("CallerStartIdentity = $rowCallerStart"),
    );
    const assigned = script.indexOf(
      `if ($_.ProcessId -eq ${CALLER_PID}) { $rowCallerStart = $callerStartIdentity }`,
    );
    expect(assigned).toBeGreaterThan(-1);
    expect(assigned).toBeLessThan(script.indexOf("[pscustomobject]@{"));
  });

  it("projects no caller field when the scan has no caller", () => {
    const script = buildWindowsSlotProcessTableScanScript(HOST_HOME, null);

    expectParsableLiterals(script, 2);
    expect(script).not.toContain("CallerStartIdentity");
    expect(script).not.toContain("$rowCallerStart");
  });

  it("holds for the process detail scan", () => {
    expectParsableLiterals(
      buildWindowsSlotProcessDetailScanScript({
        hostHome: HOST_HOME,
        currentPid: CALLER_PID,
      }),
      0,
    );
  });

  it.each(["probe", "kill"] as const)(
    "holds for the handle-bound %s script, its targets and its result row",
    (action) => {
      expectParsableLiterals(
        buildWindowsHandleBoundKillScript(
          [
            { processId: 1, created: 1 },
            { processId: 2, created: 2 },
          ],
          action,
        ),
        3,
      );
    },
  );

  it("holds for the job membership probe", async () => {
    const script = await jobProbeScript("outside:1", (run) =>
      probeWindowsJobProcess(run, CALLER_PID),
    );

    // The native emit script has none; the three method specs are the literals.
    expectParsableLiterals(script, 3);
  });

  it("treats a caller exiting while its handle opens as gone only in the wait form", async () => {
    const wait = await jobProbeScript("gone", (run) =>
      waitForWindowsCallerExit(run, CALLER_PID, "1"),
    );
    const probe = await jobProbeScript("outside:1", (run) =>
      probeWindowsJobProcess(run, CALLER_PID),
    );
    const handler =
      "try { $handle = $p.Handle } catch [System.InvalidOperationException] { [Console]::WriteLine('gone'); exit 0 }";
    expect(wait).toContain(handler);
    expect(probe).not.toContain(handler);
    expect(probe).toContain("$handle = $p.Handle");
  });

  it("holds for the caller exit wait", async () => {
    const script = await jobProbeScript("gone", (run) =>
      waitForWindowsCallerExit(run, CALLER_PID, "1"),
    );

    expectParsableLiterals(script, 3);
  });

  it("holds for the breakaway trial's launcher and probe", async () => {
    const { launcher, probe } = await breakawayScripts();

    expectParsableLiterals(launcher, 2);
    expectParsableLiterals(probe, 1);
  });

  it("holds for the native emit script and the launcher built on it", () => {
    expectParsableLiterals(WINDOWS_NATIVE_EMIT_SCRIPT, 0);
    expectParsableLiterals(
      renderWindowsLauncherScript("C:\\a\\b.ps1", "C:\\a\\refused"),
      2,
    );
  });

  it.each([true, false])(
    "holds for the hand-off task state read (run history required: %s)",
    async (requireRun) => {
      const scripts: string[] = [];

      await windowsHandoffTaskState(
        "123e4567-e89b-42d3-a456-426614174000",
        "<Task/>",
        (_command, args) => {
          scripts.push(argumentAfter(args, "-Command"));
          return Promise.resolve(ok("3"));
        },
        requireRun,
      );

      expect(scripts).toHaveLength(1);
      expectParsableLiterals(scripts[0] ?? "", 0);
    },
  );
});
