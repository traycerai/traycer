import * as spool from "@traycer/protocol/config/crash-report-spool";
import { describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

import { startsSupervisor } from "../../../__tests__/support/cli-sea-choice";
import { buildWindowsHiddenHostLauncher } from "../windows";
import type { ServiceLabel } from "../../label";

vi.mock("../../../host/pid-metadata", () => ({
  readHostPidMetadata: vi.fn(),
  removeHostPidMetadata: vi.fn(),
}));

/**
 * The Windows Scheduled Task launcher, decoded the way Windows decodes it.
 *
 * WHAT THIS FILE CANNOT DO: it never runs the script, because Linux and macOS
 * have no Windows Script Host. What it DOES do is execute the two decode steps
 * the OS performs before any process starts - VBScript string-literal
 * un-doubling, then `CommandLineToArgvW` - and assert the resulting argv
 * exactly.
 *
 * Every line the launcher runs is a hidden `shell.Run` of the CLI itself, which
 * takes those argv rules. `cmd.exe` takes others, and where the `DisableCMD`
 * policy is set it waits for a key that nobody can press.
 */

/**
 * VBScript string literal -> the string the interpreter yields. The only
 * escape inside a `"..."` literal is a doubled quote.
 */
function decodeVbsStringLiteral(literal: string): string {
  if (!literal.startsWith('"') || !literal.endsWith('"')) {
    throw new Error(`not a VBScript string literal: ${literal}`);
  }
  const body = literal.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] ?? "";
    if (ch === '"') {
      if (body[i + 1] !== '"') {
        throw new Error(`unescaped quote inside VBScript literal: ${literal}`);
      }
      out += '"';
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Reference `CommandLineToArgvW`, post-argv[0]. Rules, per Microsoft's
 * "Parsing C++ Command-Line Arguments":
 *   - a run of `2n` backslashes before `"` -> `n` backslashes, quote toggles;
 *   - a run of `2n+1` backslashes before `"` -> `n` backslashes + a literal
 *     `"`, quote does not toggle;
 *   - backslashes not followed by `"` are literal;
 *   - unquoted whitespace separates arguments.
 * Pinned against the documented examples in the first test below, so a bug
 * in this decoder cannot quietly agree with a bug in the emitter.
 */
function commandLineToArgv(commandLine: string): readonly string[] {
  const argv: string[] = [];
  let current = "";
  let inQuotes = false;
  let started = false;
  let backslashes = 0;

  const flushBackslashes = (count: number): void => {
    current += "\\".repeat(count);
  };

  for (const ch of commandLine) {
    if (ch === "\\") {
      backslashes += 1;
      started = true;
      continue;
    }
    if (ch === '"') {
      flushBackslashes(Math.floor(backslashes / 2));
      if (backslashes % 2 === 1) {
        current += '"';
      } else {
        inQuotes = !inQuotes;
      }
      backslashes = 0;
      started = true;
      continue;
    }
    flushBackslashes(backslashes);
    backslashes = 0;
    if ((ch === " " || ch === "\t") && !inQuotes) {
      if (started) {
        argv.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += ch;
    started = true;
  }
  flushBackslashes(backslashes);
  if (started) argv.push(current);
  return argv;
}

function label(id: string): ServiceLabel {
  return {
    id,
    displayName: "Traycer Host",
    environment: "production",
    devSlot: null,
  };
}

/** The single argument of the `shell.Run(<literal>, 0, True)` call matching `marker`. */
function shellRunLiteral(script: string, marker: string): string {
  const line = script
    .split("\r\n")
    .find((candidate) => candidate.includes(marker));
  if (line === undefined) {
    throw new Error(`no line containing ${marker}:\n${script}`);
  }
  const open = line.indexOf("shell.Run(");
  const literal = line.slice(open + "shell.Run(".length);
  const end = literal.lastIndexOf(", 0, True)");
  if (end < 0) throw new Error(`malformed shell.Run call: ${line}`);
  return literal.slice(0, end);
}

function trimmedLines(script: string): readonly string[] {
  return script.split("\r\n").map((line) => line.trim());
}

/** Evaluates a `commandLine = ...` RHS (string literal or `commandLine & <literal>`). */
function evaluateCommandLineRhs(
  rhs: string,
  currentCommandLine: string,
): string {
  const trimmed = rhs.trim();
  const prefix = "commandLine & ";
  if (trimmed.startsWith(prefix)) {
    return (
      currentCommandLine +
      decodeVbsStringLiteral(trimmed.slice(prefix.length).trim())
    );
  }
  return decodeVbsStringLiteral(trimmed);
}

describe("reference CommandLineToArgvW", () => {
  // Microsoft's own documented examples. If these drift, every assertion in
  // this file is worthless, so they are checked first.
  it.each([
    ['"a b c" d e', ["a b c", "d", "e"]],
    ['"ab\\"c" "\\\\" d', ['ab"c', "\\", "d"]],
    ['a\\\\\\b d"e f"g h', ["a\\\\\\b", "de fg", "h"]],
    ['a\\\\\\"b c d', ['a\\"b', "c", "d"]],
    ['a\\\\\\\\"b c" d e', ["a\\\\b c", "d", "e"]],
  ])("parses %s", (commandLine, expected) => {
    expect(commandLineToArgv(commandLine)).toEqual(expected);
  });
});

describe("Windows hidden host launcher — decoded as Windows decodes it", () => {
  const cli = {
    command: "C:\\Users\\Traycer Dev\\.traycer\\cli\\bin\\traycer.exe",
    args: [],
  };
  const serviceLabel = label("ai.traycer.host.prod");

  it("probes host-start-finds-adoption and service-label directly via shell.Run(..., 0, True)", () => {
    const script = buildWindowsHiddenHostLauncher(cli, serviceLabel);
    expect(
      commandLineToArgv(
        decodeVbsStringLiteral(
          shellRunLiteral(script, "findsAdoptionStatus ="),
        ),
      ),
    ).toEqual([
      cli.command,
      "host",
      "capabilities",
      "--has",
      "host-start-finds-adoption",
    ]);
    expect(
      commandLineToArgv(
        decodeVbsStringLiteral(shellRunLiteral(script, "probeStatus =")),
      ),
    ).toEqual([cli.command, "host", "capabilities", "--has", "service-label"]);
  });

  it("keeps cmd.exe, shell.Exec, nonce files, FileSystemObject, findstr and --help out of personal launchers", () => {
    const script = buildWindowsHiddenHostLauncher(cli, serviceLabel);
    expect(script).not.toMatch(/cmd\.exe/i);
    expect(script).not.toMatch(/\.Exec\b/);
    expect(script).not.toContain("host-start-nonce-");
    expect(script).not.toContain("Scripting.FileSystemObject");
    expect(script).not.toContain("findstr");
    expect(script).not.toContain("--help");
  });

  it("preserves commandLine = '<cli> host start' as the first commandLine assignment inside Do", () => {
    const script = buildWindowsHiddenHostLauncher(cli, serviceLabel);
    const lines = trimmedLines(script);
    const doIndex = lines.indexOf("Do");
    const firstProbeIndex = lines.findIndex((line) =>
      line.startsWith("findsAdoptionStatus ="),
    );
    const firstCommandLineIndex = lines.findIndex((line) =>
      line.startsWith("commandLine ="),
    );
    expect(doIndex).toBeGreaterThan(-1);
    expect(firstCommandLineIndex).toBeGreaterThan(doIndex);
    expect(firstCommandLineIndex).toBeLessThan(firstProbeIndex);

    const firstLine = lines[firstCommandLineIndex] ?? "";
    const rhs = firstLine.slice(firstLine.indexOf("=") + 1).trim();
    expect(commandLineToArgv(decodeVbsStringLiteral(rhs))).toEqual([
      cli.command,
      "host",
      "start",
    ]);
  });

  it("selects --find-adoption-nonce when findsAdoptionStatus = 0 and appends --launcher-retry when attempts < 2 inside the bounded retry loop", () => {
    const script = buildWindowsHiddenHostLauncher(cli, serviceLabel);
    const loopStart = script.indexOf("\r\nDo\r\n");
    const run = script.indexOf("exitCode = shell.Run(commandLine, 0, True)");
    const loopEnd = script.indexOf(
      "Loop While (exitCode = 75 Or (exitCode = 80 And retryAllowed)) And attempts < 3",
    );
    expect(loopStart).toBeGreaterThan(-1);
    expect(run).toBeGreaterThan(loopStart);
    expect(loopEnd).toBeGreaterThan(run);

    const attemptsInit = script.indexOf("attempts = 0");
    const attemptsInc = script.indexOf("attempts = attempts + 1", run);
    expect(attemptsInit).toBeGreaterThan(-1);
    expect(attemptsInit).toBeLessThan(loopStart);
    expect(attemptsInc).toBeGreaterThan(run);
    expect(attemptsInc).toBeLessThan(loopEnd);

    const retryReset = script.indexOf("retryAllowed = False", loopStart);
    const findsProbe = script.indexOf(
      "findsAdoptionStatus = shell.Run(",
      loopStart,
    );
    const findsBranch = script.indexOf(
      "If findsAdoptionStatus = 0 Then",
      findsProbe,
    );
    const elseBranch = script.indexOf("\r\nElse\r\n", findsBranch);
    const labelProbe = script.indexOf("probeStatus = shell.Run(", elseBranch);
    const endIf = script.indexOf("\r\nEnd If\r\n", labelProbe);

    expect(retryReset).toBeGreaterThan(loopStart);
    expect(findsProbe).toBeGreaterThan(retryReset);
    expect(findsBranch).toBeGreaterThan(findsProbe);
    expect(elseBranch).toBeGreaterThan(findsBranch);
    expect(labelProbe).toBeGreaterThan(elseBranch);
    expect(endIf).toBeGreaterThan(labelProbe);
    expect(run).toBeGreaterThan(endIf);

    const retryGuard = script.indexOf("If attempts < 2 Then", findsBranch);
    const retryAppend = script.indexOf(
      'commandLine = commandLine & " --launcher-retry"',
      retryGuard,
    );
    const retryAllow = script.indexOf("retryAllowed = True", retryAppend);
    expect(retryGuard).toBeGreaterThan(findsBranch);
    expect(retryGuard).toBeLessThan(elseBranch);
    expect(retryAppend).toBeGreaterThan(retryGuard);
    expect(retryAllow).toBeGreaterThan(retryAppend);
    expect(retryAllow).toBeLessThan(elseBranch);
  });

  it("decodes every commandLine branch to the exact argv, including leading invocation args", () => {
    const leadingCli = {
      command: "C:\\Program Files\\Traycer\\traycer.exe",
      args: ["--entry=cli-entry.js"],
    };
    const script = buildWindowsHiddenHostLauncher(leadingCli, serviceLabel);
    const directAssignments = trimmedLines(script).filter(
      (line) =>
        line.startsWith("commandLine =") && !line.includes("commandLine &"),
    );
    // Three direct assignments: unlabelled default, --find-adoption-nonce, and
    // the < 2.0.0 Else fallback (--service-label without --find-adoption-nonce).
    expect(directAssignments).toHaveLength(3);
    const decodeDirect = (line: string | undefined): readonly string[] => {
      if (line === undefined) throw new Error("missing commandLine assignment");
      return commandLineToArgv(
        decodeVbsStringLiteral(line.slice(line.indexOf("=") + 1).trim()),
      );
    };

    expect(decodeDirect(directAssignments[0])).toEqual([
      leadingCli.command,
      "--entry=cli-entry.js",
      "host",
      "start",
    ]);
    expect(decodeDirect(directAssignments[1])).toEqual([
      leadingCli.command,
      "--entry=cli-entry.js",
      "host",
      "start",
      "--service-label",
      "ai.traycer.host.prod",
      "--find-adoption-nonce",
    ]);
    expect(decodeDirect(directAssignments[2])).toEqual([
      leadingCli.command,
      "--entry=cli-entry.js",
      "host",
      "start",
      "--service-label",
      "ai.traycer.host.prod",
    ]);
  });

  describe("which program each start line runs", () => {
    /** Every command line the launcher can start the host with, as its argv. */
    function startArgs(id: string): readonly (readonly string[])[] {
      const script = buildWindowsHiddenHostLauncher(cli, label(id));
      let commandLine = "";
      return trimmedLines(script)
        .filter((line) => line.startsWith("commandLine ="))
        .map((line) => {
          commandLine = evaluateCommandLineRhs(
            line.slice("commandLine =".length),
            commandLine,
          );
          return commandLineToArgv(commandLine).slice(1);
        });
    }

    it.each([
      "ai.traycer.host",
      "ai.traycer.host.staging",
      "ai.traycer.host.dev.slot-1",
    ])(
      "runs the supervisor for attempts < 2, attempts = 2, and the < 2.0.0 Else fallback (%s)",
      (id) => {
        const labelled = ["host", "start", "--service-label", id];
        const findsAdoption = [...labelled, "--find-adoption-nonce"];
        const findsAdoptionRetry = [...findsAdoption, "--launcher-retry"];
        const starts = startArgs(id);

        expect(starts).toEqual([
          ["host", "start"],
          findsAdoption,
          findsAdoptionRetry,
          labelled,
        ]);
        // The first is the unlabelled pre-capability fallback. The remaining
        // three are attempts = 2, attempts < 2, and the < 2.0.0 Else branch.
        expect(starts.map((args) => startsSupervisor(args))).toEqual([
          false,
          true,
          true,
          true,
        ]);
      },
    );
  });

  it("wraps both capability probes in On Error Resume Next so unlaunchable images degrade to the unlabelled start", () => {
    const script = buildWindowsHiddenHostLauncher(cli, serviceLabel);
    const lines = trimmedLines(script);
    const firstCommandLine = lines.findIndex((line) =>
      line.startsWith("commandLine ="),
    );

    const assertGuardedProbe = (
      statusVar: "findsAdoptionStatus" | "probeStatus",
    ): void => {
      const probeLine = lines.findIndex((line) =>
        line.startsWith(`${statusVar} = shell.Run(`),
      );
      expect(probeLine).toBeGreaterThan(firstCommandLine);
      expect(lines[probeLine - 1]).toBe("On Error Resume Next");
      expect(lines[probeLine + 1]).toBe(
        `If Err.Number <> 0 Then ${statusVar} = 1`,
      );
      expect(lines[probeLine + 2]).toBe("Err.Clear");
      expect(lines[probeLine + 3]).toBe("On Error Goto 0");
    };

    assertGuardedProbe("findsAdoptionStatus");
    assertGuardedProbe("probeStatus");
  });

  it("emits CRLF-terminated VBScript with a trailing newline", () => {
    const script = buildWindowsHiddenHostLauncher(cli, serviceLabel);
    expect(script.startsWith("Option Explicit\r\n")).toBe(true);
    expect(script.endsWith("WScript.Quit exitCode\r\n")).toBe(true);
    expect(script).not.toMatch(/[^\r]\n/);
  });

  it.each([
    ["personal", false],
    ["sandbox", true],
  ])(
    "declares every variable the %s launcher assigns, so Option Explicit cannot reject the script",
    (_name, sandbox) => {
      const marker = vi
        .spyOn(spool, "isSandboxHostDataDir")
        .mockReturnValue(sandbox);
      const lines = buildWindowsHiddenHostLauncher(cli, serviceLabel).split(
        "\r\n",
      );
      marker.mockRestore();
      const declared = lines
        .filter((line) => line.startsWith("Dim "))
        .flatMap((line) => line.slice("Dim ".length).split(", "));
      const assigned = lines.flatMap(
        (line) => /^\s*(?:Set )?(\w+) = /.exec(line)?.slice(1) ?? [],
      );
      expect([...new Set(assigned)].sort()).toEqual([...declared].sort());
      expect(declared.includes("fileSystem")).toBe(sandbox);
    },
  );
});
