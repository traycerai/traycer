import type {
  SpawnSyncOptionsWithStringEncoding,
  SpawnSyncReturns,
} from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  proofFixtureProcessHasExited,
  readProofTaskSnapshot,
  runProofPowerShell,
  waitFor,
  type FixtureProcessIdentity,
} from "./proof-observers";

const powershell =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const heldWrapper: FixtureProcessIdentity = {
  pid: 4123,
  processStartIdentity: "win32:2026-11-30T13:00:00.000Z",
};

interface NativeRow {
  readonly name: string;
  readonly taskState: number;
}

const nativeRows: readonly NativeRow[] = [
  { name: "ordinary-running Logon", taskState: 4 },
  { name: "ordinary-running Boot", taskState: 4 },
  { name: "instance-guid Logon", taskState: 4 },
  { name: "instance-guid Boot", taskState: 4 },
];
const exactInstanceRows = nativeRows.filter((row) =>
  row.name.startsWith("instance-guid"),
);

function useFractionalClock(first: number): void {
  const values = [first, first + 0.0012];
  vi.spyOn(performance, "now").mockImplementation(
    () => values.shift() ?? first + 1,
  );
}

function recordingRunner(taskState: number): {
  readonly runPowerShell: (
    script: string,
    timeoutMs: number | undefined,
  ) => string;
  readonly scripts: string[];
  readonly timeouts: Array<number | undefined>;
} {
  const timeouts: Array<number | undefined> = [];
  const scripts: string[] = [];
  const recordSpawn = (
    _path: string,
    args: string[],
    options: SpawnSyncOptionsWithStringEncoding,
  ): SpawnSyncReturns<string> => {
    timeouts.push(options.timeout);
    const encoded = args[args.indexOf("-EncodedCommand") + 1];
    if (encoded === undefined) {
      throw new Error("PowerShell did not receive its encoded script");
    }
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    scripts.push(script);
    const stdout = script.includes("ConvertTo-Json")
      ? JSON.stringify({ taskState, instances: [] })
      : "gone";
    return {
      pid: 1,
      output: ["", stdout, ""],
      stdout,
      stderr: "",
      status: 0,
      signal: null,
    };
  };
  return {
    runPowerShell: (script, timeoutMs) =>
      runProofPowerShell(powershell, script, timeoutMs, recordSpawn),
    scripts,
    timeouts,
  };
}

async function expectTaskSnapshotTimeout(
  taskState: number,
  clockStart: number,
): Promise<void> {
  useFractionalClock(clockStart);
  const runner = recordingRunner(taskState);
  const snapshot = await waitFor(
    "the native row task snapshot",
    15_000,
    (remainingMs) => {
      const value = readProofTaskSnapshot(
        "\\Traycer\\windows-proof-timeout",
        Math.min(25_000, remainingMs),
        runner.runPowerShell,
      );
      return value.taskState === taskState ? value : null;
    },
  );

  expect(snapshot.taskState).toBe(taskState);
  expect(runner.timeouts).toEqual([14_999]);
  expect(runner.scripts).toHaveLength(1);
  expect(runner.scripts[0]).toContain("Schedule.Service");
}

describe("Windows restoration proof subprocess timeouts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(nativeRows)(
    "$name held-task observer keeps the real child_process timeout integral",
    async ({ taskState }) => {
      await expectTaskSnapshotTimeout(taskState, 1_000.25);
    },
  );

  it.each(exactInstanceRows)(
    "$name READY observer keeps the real child_process timeout integral",
    async () => {
      await expectTaskSnapshotTimeout(3, 2_000.5);
    },
  );

  it.each(exactInstanceRows)(
    "$name wrapper-exit snapshot keeps the real child_process timeout integral",
    async () => {
      useFractionalClock(2_000.5);
      const runner = recordingRunner(3);
      const wrapperExited = await waitFor(
        "the captured native row wrapper to exit",
        15_000,
        (remainingMs) =>
          proofFixtureProcessHasExited(
            heldWrapper,
            remainingMs,
            runner.runPowerShell,
          )
            ? true
            : null,
      );

      expect(wrapperExited).toBe(true);
      expect(runner.timeouts).toEqual([14_999]);
      expect(runner.scripts).toHaveLength(1);
      expect(runner.scripts[0]).toContain("Win32_Process");
    },
  );
});
