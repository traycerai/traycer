import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { extractExecStartTokens } from "@traycer-clients/shared/host-lifecycle";
const cooperativeShutdown = vi.hoisted(() => vi.fn());
const strictCooperativeShutdown = vi.hoisted(() => vi.fn());
vi.mock("../desktop-agent-shutdown", () => ({
  requestCooperativeShutdownReporting: cooperativeShutdown,
  requestStrictCooperativeShutdown: strictCooperativeShutdown,
}));
beforeEach(() => {
  cooperativeShutdown.mockReset().mockResolvedValue({ kind: "no-metadata" });
  strictCooperativeShutdown
    .mockReset()
    .mockResolvedValue({ kind: "no-metadata" });
});

const pidMetadata = vi.hoisted(() => ({
  metadata: null as { pid: number } | null,
  gone: false,
  goneCalls: 0,
  // When set, `readHostPidMetadata` answers with this instead once the unit
  // has been signalled - the armed manager's replacement host.
  replacement: null as { pid: number } | null,
  signalled: false,
  goneFor: null as number | null,
  // The third answer the folding reader could not give. `"read"` derives the
  // evidence from `metadata` above, so every test written against the folded
  // reader keeps its exact behaviour; `"unreadable"` is the torn record that
  // used to arrive as `null` and collapse the ladder.
  evidenceKind: "read" as "read" | "unreadable",
  // The start identity `pid.json` carries per pid, for the stop-target
  // scope's comparison. A pid without one publishes none.
  identities: new Map<number, string>(),
}));
const currentPidMetadata = (): { pid: number } | null =>
  pidMetadata.signalled && pidMetadata.replacement !== null
    ? pidMetadata.replacement
    : pidMetadata.metadata;
// The liveness probe a record naming another instance is classified by
// (`restartTargetStillCurrent`). A test that needs a host to publish while it
// runs answers the probe itself; every other call reaches the real one.
const livenessProbe = vi.hoisted(() => ({
  answer: null as
    | ((
        pid: number,
      ) => "dead" | "current" | "mismatch" | "indeterminate" | null)
    | null,
}));
vi.mock(
  "@traycer-clients/shared/host-lock/process-identity",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-lock/process-identity")
      >();
    return {
      ...actual,
      getPublishedProcessIdentityVerdict: async (
        pid: number,
        identity: string | null,
      ) =>
        livenessProbe.answer?.(pid) ??
        actual.getPublishedProcessIdentityVerdict(pid, identity),
    };
  },
);
vi.mock("../../../host/pid-metadata", () => ({
  readHostPidMetadata: async () => currentPidMetadata(),
  readHostPidMetadataEvidence: async () => {
    if (pidMetadata.evidenceKind === "unreadable")
      return { kind: "unreadable", cause: "not valid JSON" };
    const metadata = currentPidMetadata();
    return metadata === null
      ? { kind: "absent" }
      : {
          kind: "read",
          metadata: {
            ...metadata,
            processStartIdentity:
              pidMetadata.identities.get(metadata.pid) ?? null,
          },
        };
  },
  publishedHostProcessGone: (m: { pid: number }) => {
    pidMetadata.goneCalls += 1;
    if (pidMetadata.goneFor !== null) return m.pid === pidMetadata.goneFor;
    return pidMetadata.gone;
  },
}));

// Isolation for the linger-ordering `install()` calls this file adds below
// (the "systemd unit install — linger ordering" describe): `installService`
// resolves `serviceManifestPath` through the real `os.homedir()`
// (`~/.config/systemd/user/<label>.service`), exactly like
// `linux-install-flow.test.ts` documents for its own isolation. Every other
// test in this file only reads the STRING `buildSystemdUnit` returns or
// exercises `start`/`restart`/`relaunchAfterRestart` (none of which touch the
// manifest path), so this mock is scoped to not disturb them - only the
// install-flow describe below calls `controller.install`.
const TEST_UNIT_DIR = mkdtempSync(join(tmpdir(), "traycer-linux-unit-test-"));
vi.mock("../../label", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../label")>();
  return {
    ...actual,
    serviceManifestPath: (label: { readonly id: string }) =>
      join(TEST_UNIT_DIR, `${label.id}.service`),
  };
});

afterAll(async () => {
  await rm(TEST_UNIT_DIR, { recursive: true, force: true });
});

import {
  buildSystemdUnit,
  createLinuxController,
  linuxServiceTeardownSettled,
  linuxUserManagerUnreachable,
  setRestartStopGracesForTests,
  type ProcessRunner,
} from "../linux";

import { SYSTEMD_UNIT_SERVICE_DIRECTIVES } from "../../systemd-unit-directives";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import {
  ProcessRunError,
  ProcessTimeoutError,
  type RunOptions,
  type RunResult,
} from "../../process-runner";
import {
  HARD_EXIT_DEADLINE_MS,
  SHUTDOWN_FORCE_EXIT_MS,
  STOP_EXIT_GRACE_MARGIN_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import { runWithLeaseAtServiceSpawnEdge } from "../../spawn-edge";
import { withStopTarget } from "../../stop-target";
import {
  isServiceMutationAuthorityError,
  ServiceMutationAuthorityError,
  withServiceMutationAuthority,
} from "../../mutation-authority";
import { createVerifyRace } from "../../__tests__/fixtures/verify-race";
import { ownProcessStartIdentity } from "@traycer-clients/shared/host-lock/process-identity";
import {
  CRASH_REPORT_SCAN_TIMEOUT_MS,
  STDERR_END_WAIT_TIMEOUT_MS,
  STDERR_FLUSH_TIMEOUT_MS,
  SYSTEMD_TIMEOUT_STOP_SECONDS,
} from "../../spawn-edge-bounds";
import { serviceLabelFor, type ServiceLabel } from "../../label";
import type { ServiceController } from "../../index";

/**
 * The systemd emitter had NO test file at all: `buildUnit` was covered only by
 * `toContain` substring assertions in `commands/__tests__/host-start.test.ts`.
 * That was proven vacuous twice over during cold review -
 *
 *   * dropping one closing quote from the emitted script left all 31 tests
 *     green while `sh -n` on the extracted `ExecStart` reported
 *     "unexpected EOF"; the Linux host would never have started;
 *   * `expect(unit).toContain("--service-label")` passed even with the label
 *     branch stripped, because the string also appeared in the probe.
 *
 * So everything here goes through the emitted artifact the way systemd would:
 * parse `ExecStart=`, recover the token vector, and EXECUTE the resulting
 * program against stub CLIs. Substring assertions appear only where the claim
 * genuinely is about text (the unit-file scaffolding).
 */

const execFileAsync = promisify(execFile);

it.each([
  { job: "", exitCode: 0, settled: true },
  { job: "503", exitCode: 0, settled: false },
  { job: "", exitCode: -1, settled: false },
])(
  "requires an inactive unit with no queued job ($job, $exitCode)",
  async ({ job, exitCode, settled }) => {
    const run: ProcessRunner = async () => ({
      exitCode,
      stdout: `ActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=${job}\n`,
      stderr: "",
    });
    await expect(
      linuxServiceTeardownSettled(serviceLabelFor("production"), "stop", run),
    ).resolves.toBe(settled);
  },
);

it.each([
  { loadState: "not-found", fileState: "", settled: true },
  { loadState: "loaded", fileState: "enabled", settled: false },
])(
  "Disable verifies that the settled unit is unregistered ($loadState)",
  async ({ loadState, fileState, settled }) => {
    const run: ProcessRunner = async () => ({
      exitCode: 0,
      stdout: `ActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\nLoadState=${loadState}\nUnitFileState=${fileState}\n`,
      stderr: "",
    });
    await expect(
      linuxServiceTeardownSettled(
        labelFor("t21-missing-registration"),
        "disable",
        run,
      ),
    ).resolves.toBe(settled);
  },
);

function labelFor(id: string): ServiceLabel {
  return {
    id,
    displayName: "Traycer Host (test)",
    environment: "dev",
    devSlot: null,
  };
}

/**
 * Recover the argv vector systemd would exec, straight out of the emitted
 * unit. `extractExecStartTokens` is systemd's own quoting/escaping rule as
 * implemented for the world probe, so this exercises the emitter's escaping
 * rather than trusting it.
 */
function execStartOf(unit: string): readonly string[] {
  const tokens = extractExecStartTokens(unit);
  if (tokens === null) throw new Error("unit has no ExecStart= line");
  return tokens;
}

let work = "";

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "traycer-linux-unit-"));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

/**
 * A CLI that predates the capability contract: it has no `host capabilities`
 * subcommand, so commander exits non-zero with a message on stderr. Anything
 * else it is asked to run is recorded, one argument per line.
 */
async function writeLegacyCliStub(recordTo: string): Promise<string> {
  const path = join(work, "legacy-cli.sh");
  await writeFile(
    path,
    `#!/bin/sh
if [ "$1" = "host" ] && [ "$2" = "capabilities" ]; then
  echo "error: unknown command 'capabilities'" >&2
  exit 1
fi
printf '%s\\n' "$@" > ${JSON.stringify(recordTo)}
`,
    "utf8",
  );
  await chmod(path, 0o700);
  return path;
}

/** A current CLI: answers the capability probe with exit 0 and no output. */
async function writeCurrentCliStub(
  recordTo: string,
  leadingArgs: readonly string[],
): Promise<string> {
  const path = join(work, "current-cli.sh");
  const guard = [
    ...leadingArgs,
    "host",
    "capabilities",
    "--has",
    "service-label",
  ]
    .map((arg, index) => `[ "$${index + 1}" = ${JSON.stringify(arg)} ]`)
    .join(" && ");
  await writeFile(
    path,
    `#!/bin/sh
if ${guard}; then exit 0; fi
printf '%s\\n' "$@" > ${JSON.stringify(recordTo)}
`,
    "utf8",
  );
  await chmod(path, 0o700);
  return path;
}

describe("systemd unit ExecStart — executed, not grepped", () => {
  it("parses as a shell program (`sh -n` on exactly what systemd hands /bin/sh)", async () => {
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });
    const [shell, dashC, script] = execStartOf(unit);
    expect(shell).toBe("/bin/sh");
    expect(dashC).toBe("-c");
    expect(script).toBeTypeOf("string");

    // `sh -n` parses without executing. This is the check that caught the
    // dropped closing quote every substring assertion sailed past.
    await expect(
      execFileAsync("/bin/sh", ["-n", "-c", script ?? ""]),
    ).resolves.toMatchObject({ stderr: "" });
  });

  it("starts an N-1 CLI unlabelled and a current CLI with its label, preserving leading invocation args", async () => {
    const legacyArgs = join(work, "legacy-args.txt");
    const currentArgs = join(work, "current-args.txt");
    const legacyCli = await writeLegacyCliStub(legacyArgs);
    const currentCli = await writeCurrentCliStub(currentArgs, [
      "--entry=cli-entry.js",
    ]);

    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: currentCli, args: ["--entry=cli-entry.js"] },
    });
    const tokens = execStartOf(unit);
    const script = tokens[2] ?? "";

    // systemd execs `/bin/sh -c <script> <cli> <args...>`, which is what
    // makes `"$0"`/`"$@"` inside the script resolve to the CLI invocation.
    await execFileAsync("/bin/sh", ["-c", script, legacyCli]);
    await execFileAsync("/bin/sh", [
      "-c",
      script,
      currentCli,
      "--entry=cli-entry.js",
    ]);

    expect(await readFile(legacyArgs, "utf8")).toBe("host\nstart\n");
    expect(await readFile(currentArgs, "utf8")).toBe(
      "--entry=cli-entry.js\nhost\nstart\n--service-label\nai.traycer.host.dev\n",
    );
  });

  it("the emitted ExecStart token vector round-trips the CLI path and args through systemd's quoting", () => {
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: {
        command: "/home/a user/.traycer/cli/bin/traycer",
        args: ["--entry=cli-entry.js"],
      },
    });
    const tokens = execStartOf(unit);

    expect(tokens[0]).toBe("/bin/sh");
    expect(tokens[1]).toBe("-c");
    // A path with a space must survive as ONE token, not two.
    expect(tokens[3]).toBe("/home/a user/.traycer/cli/bin/traycer");
    expect(tokens[4]).toBe("--entry=cli-entry.js");
    expect(tokens).toHaveLength(5);
  });

  it("a label containing a single quote still emits parseable shell and reaches the CLI verbatim", async () => {
    // F7: `shellQuote` used to emit `'ab'\"'\"'cd'`, which is neither the
    // POSIX `'\''` form nor the `'"'"'` one it was reaching for - `sh` died
    // with "unexpected EOF". Unreachable through today's label alphabet, but
    // it is the guard the emitters lean on, so it has to actually hold.
    const currentArgs = join(work, "quoted-args.txt");
    const currentCli = await writeCurrentCliStub(currentArgs, []);
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.ab'cd"),
      cli: { command: currentCli, args: [] },
    });
    const script = execStartOf(unit)[2] ?? "";

    await expect(
      execFileAsync("/bin/sh", ["-n", "-c", script]),
    ).resolves.toMatchObject({ stderr: "" });
    await execFileAsync("/bin/sh", ["-c", script, currentCli]);

    expect(await readFile(currentArgs, "utf8")).toBe(
      "host\nstart\n--service-label\nai.traycer.host.ab'cd\n",
    );
  });

  it("probes the capability contract, never help text or grep", () => {
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });
    const script = execStartOf(unit)[2] ?? "";

    expect(script).toContain("host capabilities --has service-label");
    expect(script).not.toContain("--help");
    // `/usr/bin/grep` does not exist on NixOS; the probe must not need it.
    expect(script).not.toContain("grep");
  });

  it("emits no character systemd mis-parses inside the ExecStart value", () => {
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });
    const line = unit
      .split("\n")
      .find((candidate) => candidate.startsWith("ExecStart="));
    expect(line).toBeDefined();
    // `%` is a specifier introducer and `;` an argument separator; either one
    // inside the value makes systemd read a different program than we wrote.
    expect(line ?? "").not.toMatch(/[%;\t]/);
  });
});

describe("systemd unit — scaffolding and the token guard", () => {
  it("declares the service so a user-session login starts it", () => {
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });
    expect(unit).toContain("[Service]\nType=simple");
    expect(unit).toContain("\nOOMPolicy=continue\n");
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("[Install]\nWantedBy=default.target");
    expect(unit).not.toContain("--environment");
    expect(unit).not.toContain("--bundle");
    expect(unit).not.toContain("--node-bin");
  });

  it("names the journald stream after the label, not the /bin/sh wrapper", () => {
    // journald's default SYSLOG_IDENTIFIER is the basename of the Exec
    // line's first executable - `sh` - and the stdout stream opens BEFORE
    // the wrapper exec's the CLI, so exec never renames it. Without this
    // line every supervisor message the debugging user reads in
    // `journalctl --user -u <unit>` is attributed to `sh[pid]`.
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });
    expect(unit).toContain("\nSyslogIdentifier=ai.traycer.host.dev\n");
  });

  it("gates the start on the CLI binary existing, so a stranded definition goes inert instead of restart-looping", () => {
    // A definition can outlive the CLI it points at (`apt remove
    // traycer-cli` with the unit still enabled). Without the condition,
    // every login exec's a missing $0 → exit 127 → Restart=on-failure loops
    // it into a `failed` unit on every boot. With it, systemd skips the
    // start as "condition not met": visible in status, not failing, and
    // re-evaluated fresh by the next `systemctl start` after a reinstall.
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });
    expect(unit).toContain(
      "\nConditionFileIsExecutable=/home/test/.traycer/cli/bin/traycer\n",
    );
  });

  it("omits the path condition for a non-absolute CLI command", () => {
    // systemd rejects relative paths in Condition*= values; the self-invoke
    // fallback can in principle yield a bare command, which must degrade to
    // "no condition" rather than an invalid unit.
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "traycer", args: [] },
    });
    expect(unit).not.toContain("ConditionFileIsExecutable");
  });

  it("Q13: the shipped unit's restart policy stays outside systemd's start-limit arithmetic", () => {
    // Two numbers the supervisor's design depends on, neither of them stated
    // in the unit, so both are asserted from the emitted artifact.
    //
    // 1. `Restart=on-failure` + `RestartSec=5`, with NO `StartLimitBurst` or
    //    `StartLimitIntervalSec`, so systemd's defaults apply: burst 5 within
    //    a 10s interval. A restart every 5s puts at most two starts in any
    //    window, so the limit never trips and the unit never lands in
    //    `failed`. Cut `RestartSec` below `10 / 5 = 2` seconds and an ordinary
    //    sequence of restarts starts failing the unit outright - which is the
    //    outage this whole area exists to prevent, arriving by arithmetic
    //    rather than by a code change.
    // 2. `Type=simple` with no `TimeoutStartSec`. The supervisor now WAITS on
    //    the attempt lock for up to `SUPERVISOR_ADMISSION_WAIT_MS` before it
    //    spawns anything, and that is only safe while systemd imposes no
    //    start deadline it could cross. `Type=simple` is considered started as
    //    soon as it forks, so no deadline exists.
    //
    //    The TYPE is what carries that, not the absent `TimeoutStartSec`: with
    //    `Type=simple` there is no start-up signal for a `TimeoutStartSec` to
    //    wait for, so adding one alone would not put the wait at risk. A move
    //    to `Type=notify` or `forking` is what creates a deadline - and then
    //    an explicit `TimeoutStartSec`, or systemd's 90s default in its
    //    absence, bounds a healthy wait. Both lines are still pinned, because
    //    the dangerous change arrives as the pair.
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });

    expect(unit).toContain("\nRestart=on-failure\n");
    expect(unit).toContain("\nRestartSec=5\n");
    expect(unit).toContain("\nType=simple\n");
    expect(unit).not.toContain("StartLimitBurst");
    expect(unit).not.toContain("StartLimitIntervalSec");
    expect(unit).not.toContain("StartLimitInterval=");
    expect(unit).not.toContain("TimeoutStartSec");

    // The arithmetic itself, read back off the artifact rather than restated:
    // whatever `RestartSec` says must leave the default burst unreachable.
    const restartSec = /\nRestartSec=(\d+)\n/.exec(unit)?.[1];
    expect(restartSec).toBeDefined();
    const SYSTEMD_DEFAULT_START_LIMIT_INTERVAL_S = 10;
    const SYSTEMD_DEFAULT_START_LIMIT_BURST = 5;
    expect(Number(restartSec)).toBeGreaterThan(
      SYSTEMD_DEFAULT_START_LIMIT_INTERVAL_S /
        SYSTEMD_DEFAULT_START_LIMIT_BURST,
    );
  });

  it("refuses to emit a unit when a CLI path carries a character systemd would mis-parse", () => {
    expect(() =>
      buildSystemdUnit({
        label: labelFor("ai.traycer.host.dev"),
        cli: { command: "/home/test/100%/traycer", args: [] },
      }),
    ).toThrowError(
      expect.objectContaining({ code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED }),
    );
  });
});

describe("Q13: stopForRestart signals the unit instead of stopping it", () => {
  function recordingController(): {
    controller: ServiceController;
    commands: string[][];
  } {
    const commands: string[][] = [];
    const controller = createLinuxController(async (command, args) => {
      commands.push([command, ...args]);
      if (args.includes("kill")) pidMetadata.signalled = true;
      return {
        stdout: args.includes("--property=LoadState") ? "loaded" : "",
        stderr: "",
        exitCode: 0,
      };
    });
    return { controller, commands };
  }

  beforeEach(() => {
    pidMetadata.metadata = null;
    pidMetadata.gone = false;
    pidMetadata.goneCalls = 0;
    pidMetadata.replacement = null;
    pidMetadata.signalled = false;
    pidMetadata.goneFor = null;
    pidMetadata.evidenceKind = "read";
    pidMetadata.identities.clear();
    // Production graces are the host's own force-exit watchdog plus a 10s
    // kill window; letting them elapse is what makes the exhausted-ladder
    // case untestable at real timing.
    setRestartStopGracesForTests({ sigtermMs: 20, sigkillMs: 20 });
  });

  afterEach(() => {
    setRestartStopGracesForTests(null);
  });

  it.each(["stop", "stopForRestart", "restart"] as const)(
    "honors a final busy claim before dispatching a systemd %s",
    async (operation) => {
      cooperativeShutdown.mockResolvedValueOnce({ kind: "busy" });
      const { controller, commands } = recordingController();
      const label = labelFor("ai.traycer.host.dev");
      const stopped =
        operation === "restart"
          ? controller.restart(label)
          : controller[operation](label, { force: false });

      await expect(stopped).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });
      expect(commands.flat()).not.toContain("stop");
      expect(commands.flat()).not.toContain("kill");
      expect(commands.flat()).not.toContain("restart");
      expect(commands.flat()).not.toContain("start");
    },
  );

  it.each([
    {
      label: "busy (commit-denied normalizes to busy)",
      outcome: { kind: "busy" },
    },
    {
      label: "unreachable",
      outcome: { kind: "unreachable", cause: "dial timeout" },
    },
    { label: "no-metadata", outcome: { kind: "no-metadata" } },
    { label: "hung", outcome: { kind: "hung", pid: 4242 } },
  ] as const)(
    "strict update stop defers on $label without signalling or recycling",
    async ({ outcome }) => {
      strictCooperativeShutdown.mockResolvedValueOnce(outcome);
      const { controller, commands } = recordingController();

      await expect(
        controller.stopForRestart(labelFor("ai.traycer.host.dev"), {
          force: false,
          shutdownMode: "require-cooperative",
        }),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_BUSY });

      expect(strictCooperativeShutdown).toHaveBeenCalledWith(
        "dev",
        "restart",
        null,
        undefined,
        undefined,
      );
      expect(commands.flat()).not.toContain("kill");
      expect(commands.flat()).not.toContain("stop");
      expect(commands.flat()).not.toContain("restart");
      expect(commands.flat()).not.toContain("start");
    },
  );

  it("strict update holds at the final claim after manager preflight and defers a newly busy host", async () => {
    const { promise: claim, resolve: releaseClaim } = Promise.withResolvers<{
      readonly kind: "busy";
    }>();
    const { promise: started, resolve: signalStarted } =
      Promise.withResolvers<void>();
    strictCooperativeShutdown.mockImplementationOnce(async () => {
      signalStarted();
      return claim;
    });
    const { controller, commands } = recordingController();

    const stopping = controller.stopForRestart(
      labelFor("ai.traycer.host.dev"),
      { force: false, shutdownMode: "require-cooperative" },
    );
    await started;
    expect(commands.map((call) => call.join(" "))).toEqual([
      "systemctl --user show --property=Version --value",
      "systemctl --user show --property=LoadState --value ai.traycer.host.dev.service",
    ]);
    releaseClaim({ kind: "busy" });
    await expect(stopping).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });
    expect(commands.flat()).not.toContain("kill");
    expect(commands.flat()).not.toContain("stop");
    expect(commands.flat()).not.toContain("restart");
    expect(commands.flat()).not.toContain("start");
  });

  it("strict update accepts a proven no-host and relaunches with systemd start only", async () => {
    strictCooperativeShutdown.mockResolvedValueOnce({ kind: "no-host" });
    const { controller, commands } = recordingController();
    const label = labelFor("ai.traycer.host.dev");

    const stopped = await controller.stopForRestart(label, {
      force: false,
      shutdownMode: "require-cooperative",
    });
    await controller.relaunchAfterRestart(label, stopped);

    expect(stopped).toEqual({
      forcedRecycle: false,
      shutdownMode: "require-cooperative",
    });
    expect(commands.map((call) => call[2])).toEqual([
      "show",
      "show",
      "show",
      "start",
    ]);
    expect(commands.flat()).not.toContain("kill");
    expect(commands.flat()).not.toContain("restart");
    expect(commands.flat()).not.toContain("stop");
  });

  it("strict update starts directly when systemd already runs the successor", async () => {
    strictCooperativeShutdown.mockResolvedValueOnce({ kind: "stopped" });
    const commands: string[][] = [];
    const controller = createLinuxController(async (command, args) => {
      commands.push([command, ...args]);
      if (args.includes("is-active")) {
        throw new ServiceMutationAuthorityError(
          new Error("the replacement supervisor already owns the active unit"),
        );
      }
      return {
        stdout: "",
        stderr: "",
        exitCode: 0,
      };
    });
    const label = labelFor("ai.traycer.host.dev");

    const stopped = await controller.stopForRestart(label, {
      force: false,
      shutdownMode: "require-cooperative",
    });

    expect(stopped).toEqual({
      forcedRecycle: false,
      shutdownMode: "require-cooperative",
      cooperativeExit: true,
    });
    expect(commands.map((call) => call[2])).toEqual(["show", "show"]);

    await controller.relaunchAfterRestart(label, stopped);

    expect(commands).toEqual([
      ["systemctl", "--user", "show", "--property=Version", "--value"],
      [
        "systemctl",
        "--user",
        "show",
        "--property=LoadState",
        "--value",
        "ai.traycer.host.dev.service",
      ],
      [
        "systemctl",
        "--user",
        "show",
        "--property=LoadState",
        "--value",
        "ai.traycer.host.dev.service",
      ],
      ["systemctl", "--user", "start", "ai.traycer.host.dev.service"],
    ]);
    expect(commands.flat()).not.toContain("kill");
    expect(commands.flat()).not.toContain("restart");
  });

  it("keeps a real systemd start failure as SERVICE_CONTROL_FAILED after strict stop", async () => {
    strictCooperativeShutdown.mockResolvedValueOnce({ kind: "stopped" });
    const commands: string[][] = [];
    const controller = createLinuxController(async (command, args) => {
      commands.push([command, ...args]);
      if (args[1] === "start") {
        throw new ProcessRunError(
          "systemctl --user start failed: manager unavailable",
          command,
          args,
          1,
          "",
          "manager unavailable",
        );
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    });
    const label = labelFor("ai.traycer.host.dev");

    const stopped = await controller.stopForRestart(label, {
      force: false,
      shutdownMode: "require-cooperative",
    });
    await expect(
      controller.relaunchAfterRestart(label, stopped),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });

    expect(commands.map((call) => call[2])).toEqual([
      "show",
      "show",
      "show",
      "start",
    ]);
    expect(commands.flat()).not.toContain("restart");
    expect(commands.flat()).not.toContain("kill");
  });

  it("waits for the supervisor after a cooperative stop, then starts without recycling", async () => {
    cooperativeShutdown.mockResolvedValueOnce({ kind: "stopped" });
    const unitStates = ["active", "inactive"];
    const commands: string[][] = [];
    const controller = createLinuxController(async (command, args) => {
      commands.push([command, ...args]);
      return {
        stdout: args.includes("is-active")
          ? (unitStates.shift() ?? "")
          : args.includes("--property=LoadState")
            ? "loaded"
            : "",
        stderr: "",
        exitCode: 0,
      };
    });
    const label = labelFor("ai.traycer.host.dev");

    const stopped = await controller.stopForRestart(label, { force: false });
    await controller.relaunchAfterRestart(label, stopped);

    expect(stopped).toEqual({ forcedRecycle: false });
    expect(commands.slice(-4).map((command) => command[2])).toEqual([
      "is-active",
      "is-active",
      "show",
      "start",
    ]);
    expect(commands.flat()).not.toContain("restart");
    expect(commands.flat()).not.toContain("kill");
  });

  it("never issues the manager's stop verb, and never asks the unit whether it is down", async () => {
    // The whole outage in one assertion. `systemctl stop` puts the unit in
    // `inactive`, and `Restart=` does not apply to a unit stopped that way -
    // this file relies on that in `cancelScheduledAutoRestart`, which uses a
    // stop BECAUSE it cancels a scheduled relaunch. So the update's pre-swap
    // stop disarmed the service manager, and the only thing that re-armed it
    // was the CLI that had just promised the restart.
    //
    // `is-active` is pinned absent for the second half of the same fact: with
    // the manager armed the unit never settles to `inactive`, so a
    // confirmation read from unit state would either never complete or answer
    // about a supervisor the manager started, not the host we signalled.
    pidMetadata.metadata = { pid: 4242 };
    pidMetadata.gone = true;
    const { controller, commands } = recordingController();

    await controller.stopForRestart(labelFor("ai.traycer.host.dev"), {
      force: false,
    });

    const flat = commands.map((c) => c.join(" "));
    expect(flat.some((c) => c.includes("kill --signal=SIGTERM"))).toBe(true);
    expect(flat.some((c) => /systemctl --user stop\b/.test(c))).toBe(false);
    expect(flat.some((c) => c.includes("is-active"))).toBe(false);
  });

  it("escalates to SIGKILL when the signalled instance is not provably gone, and says so", async () => {
    // The ladder is the SOLE deadline on this path: `systemctl kill` runs no
    // stop job, so `TimeoutStopSec` does not apply and nothing but this
    // escalates. Remove the escalation and a host that ignores SIGTERM is
    // never killed and never confirmed.
    pidMetadata.metadata = { pid: 4242 };
    pidMetadata.gone = false;
    const { controller, commands } = recordingController();

    const stopped = await controller.stopForRestart(
      labelFor("ai.traycer.host.dev"),
      { force: false },
    );

    const flat = commands.map((c) => c.join(" "));
    expect(flat.some((c) => c.includes("kill --signal=SIGTERM"))).toBe(true);
    expect(flat.some((c) => c.includes("kill --signal=SIGKILL"))).toBe(true);
    // Cold review B's one token, and it makes H2 direct instead of
    // incidental. Without it, swapping the confirmation for a health probe
    // still reddens this row - but on `forcedRecycle`, i.e. "you got the wrong
    // answer", not "you asked the wrong question". Asserting the identity
    // predicate was consulted at all means any substitution of the
    // confirmation MECHANISM reddens here, which is what instance-binding is
    // about. The null-identity row below already asserts the mirror
    // (`goneCalls === 0`); this is the same shape on the other side.
    expect(pidMetadata.goneCalls).toBeGreaterThan(0);
    // Not proven gone, so the relaunch must RECYCLE rather than kickstart: a
    // kickstart of an already-running job is treated as satisfied and no-ops,
    // which would leave the host up on the old bytes after a "successful"
    // restart.
    expect(stopped.forcedRecycle).toBe(true);
  });

  it("a host that published no identity is UNPROVABLE, never silently gone", async () => {
    // The Q14 shape: a pre-stamp `pid.json`, or a platform whose identity
    // probe returned nothing. There is no instance to prove anything about,
    // so this must fall to the safe side. A needless recycle costs a restart;
    // a false "gone" activates over a host that is still running.
    pidMetadata.metadata = null;
    const { controller } = recordingController();

    const stopped = await controller.stopForRestart(
      labelFor("ai.traycer.host.dev"),
      { force: false },
    );

    expect(stopped.forcedRecycle).toBe(true);
    // And it did not consult the identity predicate at all - there was
    // nothing to consult it about.
    expect(pidMetadata.goneCalls).toBe(0);
  });

  it("an UNREADABLE record pays the whole ladder; an ABSENT one pays none of it", async () => {
    // CodeRabbit #1773 round 2. Both used to arrive here as one `null` from
    // the folding `readHostPidMetadata`, and `null` returned from the wait
    // instantly - so SIGTERM and SIGKILL landed in the SAME TICK. A host whose
    // `pid.json` was being rewritten as the signal arrived was killed outright
    // instead of draining inside the watchdog this grace is derived from.
    //
    // Nothing about the RESULT changes, which is why this went unnoticed and
    // why the assertions below are shaped the way they are: both rows return
    // `forcedRecycle: true`, both issue SIGTERM and then SIGKILL, and neither
    // ever consults the identity predicate. Every observable is identical
    // except elapsed time, so elapsed time is what this pins.
    //
    // The two thresholds are one grace apart and the code cannot satisfy both
    // by accident: fold the two answers back together and BOTH rows finish
    // instantly (the torn row fails); serve the grace unconditionally and BOTH
    // pay it (the absent row fails).
    const graceMs = 120;
    setRestartStopGracesForTests({ sigtermMs: graceMs, sigkillMs: graceMs });

    pidMetadata.metadata = null;
    pidMetadata.evidenceKind = "unreadable";
    const torn = recordingController();
    const tornStartedAt = Date.now();
    const tornStop = await torn.controller.stopForRestart(
      labelFor("ai.traycer.host.dev"),
      { force: false },
    );
    const tornElapsedMs = Date.now() - tornStartedAt;

    pidMetadata.signalled = false;
    pidMetadata.evidenceKind = "read";
    const gone = recordingController();
    const goneStartedAt = Date.now();
    const goneStop = await gone.controller.stopForRestart(
      labelFor("ai.traycer.host.dev"),
      { force: false },
    );
    const goneElapsedMs = Date.now() - goneStartedAt;

    for (const { commands } of [torn, gone]) {
      const flat = commands.map((c) => c.join(" "));
      expect(flat.some((c) => c.includes("kill --signal=SIGTERM"))).toBe(true);
      expect(flat.some((c) => c.includes("kill --signal=SIGKILL"))).toBe(true);
    }
    expect(tornStop.forcedRecycle).toBe(true);
    expect(goneStop.forcedRecycle).toBe(true);
    expect(pidMetadata.goneCalls).toBe(0);

    // Unreadable serves both rungs; absent serves neither. The bounds sit
    // inside the gap rather than on it, so ordinary scheduler jitter cannot
    // move a row across.
    expect(tornElapsedMs).toBeGreaterThanOrEqual(graceMs);
    expect(goneElapsedMs).toBeLessThan(graceMs);
  });

  it("confirms the instance it SIGNALLED, not whatever the armed manager started in its place", async () => {
    // The hazard this design creates, and the reason the confirmation cannot
    // be a fresh read. With the unit left armed, systemd starts a replacement
    // supervisor `RestartSec` after the signal - so by the time the stop is
    // confirming, `pid.json` may already name a DIFFERENT live host. Reading
    // the instance after signalling would ask "is that replacement gone",
    // answer no, escalate SIGKILL at it, and report a forced recycle over a
    // host that came up exactly as intended.
    //
    // The old host (4242) is gone; the replacement (5353) is live.
    pidMetadata.metadata = { pid: 4242 };
    pidMetadata.replacement = { pid: 5353 };
    pidMetadata.goneFor = 4242;
    const { controller, commands } = recordingController();

    const stopped = await controller.stopForRestart(
      labelFor("ai.traycer.host.dev"),
      { force: false },
    );

    // Proven gone from the identity captured BEFORE the signal.
    expect(stopped.forcedRecycle).toBe(false);
    const flat = commands.map((c) => c.join(" "));
    expect(flat.some((c) => c.includes("kill --signal=SIGKILL"))).toBe(false);
  });

  // A stop confirmed for one host process (`withStopTarget`) asks again at
  // each unit-scoped signal. The unit's cgroup is wider than the host the
  // person confirmed: a host the armed manager starts after the SIGTERM is
  // in it, and the SIGKILL would reach that one.
  describe("inside a scope for one confirmed host", () => {
    const CONFIRMED_HOST = { pid: 4242, startIdentity: "linux:boot-a 4242" };

    function stageConfirmedHostSurvivingSigterm(): void {
      pidMetadata.metadata = { pid: CONFIRMED_HOST.pid };
      pidMetadata.identities.set(
        CONFIRMED_HOST.pid,
        CONFIRMED_HOST.startIdentity,
      );
      pidMetadata.gone = false;
    }

    function stopInScope(controller: ServiceController): Promise<unknown> {
      return withStopTarget("host restart", "dev", CONFIRMED_HOST, () =>
        controller.stopForRestart(labelFor("ai.traycer.host.dev"), {
          force: false,
        }),
      );
    }

    it("never issues the SIGKILL, and refuses E_HOST_RESTART_TARGET_CHANGED, when a live host is published as the SIGTERM lands", async () => {
      stageConfirmedHostSurvivingSigterm();
      // The manager's replacement host, published once the unit is signalled:
      // this test process stands in for it, a live process under its own
      // identity.
      pidMetadata.replacement = { pid: process.pid };
      const replacementIdentity = ownProcessStartIdentity();
      if (replacementIdentity !== null) {
        pidMetadata.identities.set(process.pid, replacementIdentity);
      }
      const { controller, commands } = recordingController();

      await expect(stopInScope(controller)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
      });

      const flat = commands.map((c) => c.join(" "));
      expect(flat.some((c) => c.includes("kill --signal=SIGTERM"))).toBe(true);
      expect(flat.some((c) => c.includes("kill --signal=SIGKILL"))).toBe(false);
    });

    // The authority check in front of every service call awaits lock
    // verification, and a host the supervisor admitted earlier can publish
    // during that await. The stop-target read therefore has to come after it:
    // a read taken before leaves the destructive call to run against a host
    // that was not the one confirmed.
    describe("a host published while the last authority check is awaited", () => {
      function publishReplacement(): void {
        pidMetadata.metadata = { pid: process.pid };
        const replacementIdentity = ownProcessStartIdentity();
        if (replacementIdentity !== null) {
          pidMetadata.identities.set(process.pid, replacementIdentity);
        }
      }

      // A record naming an instance that is neither the confirmed host nor
      // running. Classifying it takes a liveness probe, and the replacement
      // publishes while that probe runs.
      const STALE_INSTANCE = {
        pid: 31337,
        startIdentity: "linux:boot-z 31337",
      };

      function publishStaleInstance(): void {
        pidMetadata.metadata = { pid: STALE_INSTANCE.pid };
        pidMetadata.identities.set(
          STALE_INSTANCE.pid,
          STALE_INSTANCE.startIdentity,
        );
      }

      async function stopAndObserve(
        publishAt: number | null,
        publishAtLastCheck: () => void,
      ): Promise<{
        readonly commands: string[][];
        readonly verifiesAtCall: number[];
        readonly settled: { readonly error: unknown };
      }> {
        pidMetadata.metadata = { pid: CONFIRMED_HOST.pid };
        pidMetadata.identities.clear();
        pidMetadata.identities.set(
          CONFIRMED_HOST.pid,
          CONFIRMED_HOST.startIdentity,
        );
        pidMetadata.gone = true;
        pidMetadata.signalled = false;
        const race = createVerifyRace(publishAt, publishAtLastCheck);
        const commands: string[][] = [];
        const verifiesAtCall: number[] = [];
        const controller = createLinuxController(async (command, args) => {
          commands.push([command, ...args]);
          verifiesAtCall.push(race.verifyCount());
          if (args.includes("kill")) pidMetadata.signalled = true;
          return { stdout: "", stderr: "", exitCode: 0 };
        });
        const settled = await withServiceMutationAuthority(race.verify, () =>
          stopInScope(controller),
        ).then(
          () => ({ error: null }),
          (error: unknown) => ({ error }),
        );
        return { commands, verifiesAtCall, settled };
      }

      it("never issues the unit's SIGTERM, and refuses as a mutation-authority failure", async () => {
        // The unscoped-by-publication dry run finds which authority check is
        // the last one before the SIGTERM.
        const dry = await stopAndObserve(null, publishReplacement);
        const sigtermAt = dry.commands.findIndex((command) =>
          command.includes("--signal=SIGTERM"),
        );
        expect(sigtermAt).toBeGreaterThanOrEqual(0);
        expect(dry.settled.error).toBeNull();

        const raced = await stopAndObserve(
          dry.verifiesAtCall[sigtermAt] ?? null,
          publishReplacement,
        );

        expect(raced.settled.error).toMatchObject({
          code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
        });
        expect(isServiceMutationAuthorityError(raced.settled.error)).toBe(true);
        expect(raced.commands.some((c) => c.includes("kill"))).toBe(false);
      });

      // The last check finds a stale record, not the confirmed host, and the
      // probe that classifies it as dead is when the replacement publishes.
      afterEach(() => {
        livenessProbe.answer = null;
      });

      it("never issues the unit's SIGTERM when a host is published while a stale record's liveness probe runs", async () => {
        livenessProbe.answer = (pid) => {
          if (pid !== STALE_INSTANCE.pid) return null;
          publishReplacement();
          return "dead";
        };
        const dry = await stopAndObserve(null, publishStaleInstance);
        const sigtermAt = dry.commands.findIndex((command) =>
          command.includes("--signal=SIGTERM"),
        );
        expect(dry.settled.error).toBeNull();

        const raced = await stopAndObserve(
          dry.verifiesAtCall[sigtermAt] ?? null,
          publishStaleInstance,
        );

        expect(raced.settled.error).toMatchObject({
          code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
        });
        expect(raced.commands.some((c) => c.includes("kill"))).toBe(false);
      });

      it("still issues the unit's SIGTERM when the stale record stays the stale record across its probe", async () => {
        livenessProbe.answer = (pid) =>
          pid === STALE_INSTANCE.pid ? "dead" : null;
        const dry = await stopAndObserve(null, publishStaleInstance);
        const sigtermAt = dry.commands.findIndex((command) =>
          command.includes("--signal=SIGTERM"),
        );

        const raced = await stopAndObserve(
          dry.verifiesAtCall[sigtermAt] ?? null,
          publishStaleInstance,
        );

        expect(raced.settled.error).toBeNull();
        expect(raced.commands.some((c) => c.includes("kill"))).toBe(true);
      });
    });

    // The relaunch is held to the confirmed host up to its own launch. The
    // call that launches publishes a host of its own, which the scope would
    // otherwise read as a replacement on the next call.
    it("holds nothing once its own launch has returned: the host that launch publishes is not a replacement", async () => {
      pidMetadata.metadata = { pid: CONFIRMED_HOST.pid };
      pidMetadata.identities.set(
        CONFIRMED_HOST.pid,
        CONFIRMED_HOST.startIdentity,
      );
      const commands: string[][] = [];
      const controller = createLinuxController(async (command, args) => {
        commands.push([command, ...args]);
        if (args.includes("start")) {
          // The unit's supervisor comes up and publishes its host while the
          // launch call is still returning.
          pidMetadata.metadata = { pid: process.pid };
          const launchedIdentity = ownProcessStartIdentity();
          if (launchedIdentity !== null) {
            pidMetadata.identities.set(process.pid, launchedIdentity);
          }
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      });

      await withStopTarget("host restart", "dev", CONFIRMED_HOST, async () => {
        await controller.relaunchAfterRestart(labelFor("ai.traycer.host.dev"), {
          forcedRecycle: false,
        });
        // A later service call in the same scope, against the host the launch
        // brought up.
        await controller.start(labelFor("ai.traycer.host.dev"));
      });

      const starts = commands.filter((c) =>
        /systemctl --user start\b/.test(c.join(" ")),
      );
      expect(starts).toHaveLength(2);
    });

    it("still escalates to the SIGKILL while the published host is the confirmed one", async () => {
      stageConfirmedHostSurvivingSigterm();
      const { controller, commands } = recordingController();

      const stopped = await stopInScope(controller);

      const flat = commands.map((c) => c.join(" "));
      expect(flat.some((c) => c.includes("kill --signal=SIGKILL"))).toBe(true);
      expect(stopped).toEqual({ forcedRecycle: true });
    });

    it("leaves the same stop unscoped, with a host published as the SIGTERM lands, to escalate as before", async () => {
      stageConfirmedHostSurvivingSigterm();
      pidMetadata.replacement = { pid: process.pid };
      const { controller, commands } = recordingController();

      const stopped = await controller.stopForRestart(
        labelFor("ai.traycer.host.dev"),
        { force: false },
      );

      const flat = commands.map((c) => c.join(" "));
      expect(flat.some((c) => c.includes("kill --signal=SIGKILL"))).toBe(true);
      expect(stopped).toEqual({ forcedRecycle: true });
    });
  });

  it("the user-facing `host stop` still uses the manager's stop verb - this round does not change that path", async () => {
    // Repointed from a vacuous assertion (cold review B): the unit's
    // `TimeoutStopSec` is not a ceiling the update's ladder sits under, since
    // `systemctl kill` runs no stop job. It IS a live dependency of the plain
    // `host stop` path, which keeps `systemctl stop` and therefore keeps
    // depending on the unit's stop bound. Pinning that the two paths diverged
    // is the true proposition.
    const { controller, commands } = recordingController();

    await controller.stop(labelFor("ai.traycer.host.dev"), { force: false });

    const flat = commands.map((c) => c.join(" "));
    expect(flat.some((c) => /systemctl --user stop\b/.test(c))).toBe(true);
    expect(flat.some((c) => c.includes("kill --signal="))).toBe(false);
  });

  it("the post-swap relaunch is a START, which converges with a waiting supervisor instead of racing it", async () => {
    // Convergence, the half that is pinnable here.
    //
    // Leaving the unit armed means the executor is no longer the only thing
    // that can start a host. Two triggers now aim at the same unit: systemd's
    // own `Restart=on-failure` relaunch `RestartSec` after the signal, and
    // this call at the end of the swap. The supervisor systemd starts arrives
    // while the executor still holds the attempt lock and WAITS on it, so at
    // the moment this relaunch runs, the unit's slot is already occupied by a
    // process that intends to launch the host as soon as it is admitted.
    //
    // `start` is what makes that safe: systemd no-ops a start job against an
    // active unit, so the executor's relaunch does not produce a second
    // supervisor beside the waiter - the waiter launches the host, the
    // executor's verify leg sees it, and exactly one host exists throughout.
    //
    // `restart` would tear the waiter down mid-wait and start another one
    // from scratch, throwing away a wait that was about to be admitted and
    // re-entering the loop this round exists to remove. A direct spawn would
    // be worse: a host the manager does not own, beside a supervisor that is
    // still going to launch its own.
    const { controller, commands } = recordingController();

    await controller.relaunchAfterRestart(labelFor("ai.traycer.host.dev"), {
      forcedRecycle: false,
    });

    const flat = commands.map((c) => c.join(" "));
    expect(flat.some((c) => /systemctl --user start\b/.test(c))).toBe(true);
    expect(flat.some((c) => /systemctl --user restart\b/.test(c))).toBe(false);
    expect(flat.some((c) => c.includes("kill --signal="))).toBe(false);
  });

  it("RECYCLES rather than starts when the stop could not prove the old instance gone", async () => {
    // Cold review B found the failure this closes, and it is on the one
    // platform this round changed.
    //
    // A plain `systemctl --user start` no-ops against a unit systemd still
    // considers active - the same no-op `forcedRecycle` was invented to name
    // on macOS. So a stop that reported `forcedRecycle: true` (SIGKILL could
    // not prove the instance gone, or `systemctl kill` itself failed, which
    // this path cannot see because `killUnit` tolerates a non-zero exit and
    // never reads it) would issue a start that does nothing, and the update
    // would proceed to ACTIVATION over a host still serving the pre-swap
    // bytes.
    //
    // Before this, `forcedRecycle` had exactly one consumer in the tree -
    // `kickstartDesktopAgent` on macOS - so the value the Linux stop computes
    // so carefully was read by nobody.
    const { controller, commands } = recordingController();

    await controller.relaunchAfterRestart(labelFor("ai.traycer.host.dev"), {
      forcedRecycle: true,
    });

    const flat = commands.map((c) => c.join(" "));
    expect(flat.some((c) => /systemctl --user restart\b/.test(c))).toBe(true);
    expect(flat.some((c) => /systemctl --user start\b/.test(c))).toBe(false);
  });

  it("but never leaves the unit INACTIVE - the recycle is a restart job, not a stop", async () => {
    // The recycle has to undo the old instance without recreating the very
    // hazard this round exists to remove. `systemctl restart` is a stop job
    // followed by a start job and the unit ends ACTIVE, so `Restart=` is never
    // left disarmed. A `stop` here - or a `kill` with no follow-up - would
    // reintroduce Q13 on the recovery path, where it would be hardest to see.
    const { controller, commands } = recordingController();

    await controller.relaunchAfterRestart(labelFor("ai.traycer.host.dev"), {
      forcedRecycle: true,
    });

    const flat = commands.map((c) => c.join(" "));
    expect(flat.some((c) => /systemctl --user stop\b/.test(c))).toBe(false);
  });
});

// The recycle timeout fix: `systemctl restart`/`start` wait for the job
// they queue, and a `restart` job's stop half can run the whole
// `TimeoutStopSec` before the start even begins - so the runner timeout for
// these calls must outlive that bound, not the old flat 15s. A runner
// TIMEOUT past the new budget is reported unconfirmed (`systemctlJobFailure`),
// never as a failed restart/start, because killing `systemctl` withdraws
// nothing systemd already queued.
describe("recycle timeout (systemctl restart / start)", () => {
  interface RecordedRunCall {
    readonly command: string;
    readonly args: readonly string[];
    readonly options: RunOptions;
  }

  function stageRecycleRunner(
    verb: "restart" | "start",
    behavior: (
      args: readonly string[],
      options: RunOptions,
    ) => Promise<RunResult>,
  ): { calls: RecordedRunCall[]; controller: ServiceController } {
    const calls: RecordedRunCall[] = [];
    const runner: ProcessRunner = async (command, args, options) => {
      calls.push({ command, args, options });
      if (command === "systemctl" && args[1] === verb)
        return behavior(args, options);
      return { stdout: "", stderr: "", exitCode: 0 };
    };
    return { calls, controller: createLinuxController(runner) };
  }

  async function resolveSuccess(): Promise<RunResult> {
    return { stdout: "", stderr: "", exitCode: 0 };
  }

  // (b) A simulated duration between the old 15s bound and the new one.
  async function simulatedTwentySeconds(
    args: readonly string[],
    options: RunOptions,
  ): Promise<RunResult> {
    const simulatedDurationMs = 20_000;
    if (simulatedDurationMs > options.timeoutMs) {
      throw new ProcessRunError(
        `systemctl ${args.join(" ")} timed out after ${options.timeoutMs}ms (killed via SIGTERM): `,
        "systemctl",
        args,
        -1,
        "",
        "",
      );
    }
    return { stdout: "", stderr: "", exitCode: 0 };
  }

  // (c) CONTROL: systemd's own answer, not a timeout.
  async function genuineFailure(
    verb: string,
    unit: string,
    args: readonly string[],
  ): Promise<RunResult> {
    throw new ProcessRunError(
      `systemctl ${args.join(" ")} exited with code 1: Job for ${unit} failed.\n`,
      "systemctl",
      args,
      1,
      "",
      `Job for ${unit} failed.\n`,
    );
  }

  // (e) PAST THE BOUND: the runner's own timer killed systemctl.
  async function pastTheBound(args: readonly string[]): Promise<RunResult> {
    throw new ProcessTimeoutError(
      `systemctl ${args.join(" ")} timed out after 62000ms (killed via SIGTERM): `,
      "systemctl",
      args,
      -1,
      "",
      "",
      62_000,
    );
  }

  // Built from the protocol's own terms, the hard-exit watchdog's SIGKILL of a
  // host that outlives `process.exit` included.
  const independentFloorMs =
    SHUTDOWN_FORCE_EXIT_MS +
    HARD_EXIT_DEADLINE_MS +
    STDERR_END_WAIT_TIMEOUT_MS +
    STDERR_FLUSH_TIMEOUT_MS +
    CRASH_REPORT_SCAN_TIMEOUT_MS +
    STOP_EXIT_GRACE_MARGIN_MS +
    15_000;
  const pinnedTimeoutMs = SYSTEMD_TIMEOUT_STOP_SECONDS * 1_000 + 15_000;

  describe("controller.restart / relaunchAfterRestart(forcedRecycle: true)", () => {
    it("gives systemctl restart a timeout past the stop-job bound", async () => {
      const { calls, controller } = stageRecycleRunner(
        "restart",
        resolveSuccess,
      );

      await expect(
        controller.restart(labelFor("ai.traycer.host.dev")),
      ).resolves.toBeUndefined();

      const restartCall = calls.find(
        (c) => c.command === "systemctl" && c.args[1] === "restart",
      );
      expect(restartCall?.args).toEqual([
        "--user",
        "restart",
        "ai.traycer.host.dev.service",
      ]);
      const timeoutMs = restartCall?.options.timeoutMs;
      // Independent floor, built only from symbols that exist on the
      // unmodified code (protocol lifecycle constants + crash-diagnostics
      // waits + the 15s the start half always had).
      expect(timeoutMs).toBeGreaterThanOrEqual(independentFloorMs);
      expect(timeoutMs).toBe(pinnedTimeoutMs);
    });

    it("relaunchAfterRestart(forcedRecycle: true) gives systemctl restart the same timeout", async () => {
      const { calls, controller } = stageRecycleRunner(
        "restart",
        resolveSuccess,
      );

      await expect(
        controller.relaunchAfterRestart(labelFor("ai.traycer.host.dev"), {
          forcedRecycle: true,
        }),
      ).resolves.toBeUndefined();

      const restartCall = calls.find(
        (c) => c.command === "systemctl" && c.args[1] === "restart",
      );
      const timeoutMs = restartCall?.options.timeoutMs;
      expect(timeoutMs).toBeGreaterThanOrEqual(independentFloorMs);
      expect(timeoutMs).toBe(pinnedTimeoutMs);
    });

    it("a restart slower than the old 15s bound but inside the new one still resolves", async () => {
      const { controller } = stageRecycleRunner(
        "restart",
        simulatedTwentySeconds,
      );

      await expect(
        controller.restart(labelFor("ai.traycer.host.dev")),
      ).resolves.toBeUndefined();
    });

    it("a genuine systemd failure still reports the restart as failed", async () => {
      const { controller } = stageRecycleRunner("restart", (args) =>
        genuineFailure("restart", "ai.traycer.host.dev.service", args),
      );

      await expect(
        controller.restart(labelFor("ai.traycer.host.dev")),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("systemctl restart failed for"),
      });
    });

    it("a runner timeout past the new bound reports the restart as unconfirmed, not failed", async () => {
      const { controller } = stageRecycleRunner("restart", pastTheBound);

      const rejection: unknown = await controller
        .restart(labelFor("ai.traycer.host.dev"))
        .then(() => null)
        .catch((error: unknown) => error);
      expect(rejection).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("did not return within 62000ms"),
      });
      expect(rejection).toMatchObject({
        message: expect.stringContaining("unconfirmed"),
      });
      expect(rejection).not.toMatchObject({
        message: expect.stringContaining("failed for"),
      });
      expect(rejection).toMatchObject({
        details: expect.objectContaining({ timedOut: true, timeoutMs: 62_000 }),
      });
    });
  });

  describe("controller.start", () => {
    it("gives systemctl start the same timeout as restart", async () => {
      const { calls, controller } = stageRecycleRunner("start", resolveSuccess);

      await expect(
        controller.start(labelFor("ai.traycer.host.dev")),
      ).resolves.toBeUndefined();

      const startCall = calls.find(
        (c) => c.command === "systemctl" && c.args[1] === "start",
      );
      expect(startCall?.args).toEqual([
        "--user",
        "start",
        "ai.traycer.host.dev.service",
      ]);
      const timeoutMs = startCall?.options.timeoutMs;
      expect(timeoutMs).toBeGreaterThanOrEqual(independentFloorMs);
      expect(timeoutMs).toBe(pinnedTimeoutMs);
    });

    it("a start slower than the old 15s bound but inside the new one still resolves", async () => {
      const { controller } = stageRecycleRunner(
        "start",
        simulatedTwentySeconds,
      );

      await expect(
        controller.start(labelFor("ai.traycer.host.dev")),
      ).resolves.toBeUndefined();
    });

    it("a genuine systemd failure still reports the start as failed", async () => {
      const { controller } = stageRecycleRunner("start", (args) =>
        genuineFailure("start", "ai.traycer.host.dev.service", args),
      );

      await expect(
        controller.start(labelFor("ai.traycer.host.dev")),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("systemctl start failed for"),
      });
    });

    it("a runner timeout past the new bound reports the start as unconfirmed, not failed", async () => {
      const { controller } = stageRecycleRunner("start", pastTheBound);

      const rejection: unknown = await controller
        .start(labelFor("ai.traycer.host.dev"))
        .then(() => null)
        .catch((error: unknown) => error);
      expect(rejection).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("did not return within 62000ms"),
      });
      expect(rejection).toMatchObject({
        message: expect.stringContaining("unconfirmed"),
      });
      expect(rejection).not.toMatchObject({
        message: expect.stringContaining("failed for"),
      });
      expect(rejection).toMatchObject({
        details: expect.objectContaining({ timedOut: true, timeoutMs: 62_000 }),
      });
    });
  });
});

// UNIT-TEXT PIN: the exact `[Service]` directives `buildSystemdUnit` emits,
// in emission order. The internal host's unit reader
// (`traycer-host/src/domain/update/cli-invocation/legacy-linux.ts`
// `EMITTED_SERVICE_KEYS` / `EMITTED_SERVICE_VALUES`) mirrors this list and
// admits nothing else, so a change here needs the same change there.
describe("systemd unit — [Service] directive pin", () => {
  it("buildSystemdUnit emits TimeoutStopSec=47 inside [Service]", () => {
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });

    expect(unit).toContain("\nTimeoutStopSec=47\n");

    const serviceSection = unit
      .split(/\n\[Service\]\n/)[1]
      ?.split(/\n\[Install\]/)[0];
    expect(serviceSection).toBeDefined();
    const keys = (serviceSection ?? "")
      .split("\n")
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .map((line) => line.split("=")[0]);

    expect(keys).toEqual([
      "Type",
      "SyslogIdentifier",
      "Environment",
      "ExecStart",
      "OOMPolicy",
      "Restart",
      "RestartSec",
      "TimeoutStopSec",
    ]);
  });

  it("SYSTEMD_UNIT_SERVICE_DIRECTIVES pins the fixed values and their order", () => {
    expect(SYSTEMD_UNIT_SERVICE_DIRECTIVES).toEqual({
      Type: "simple",
      SyslogIdentifier: null,
      ExecStart: null,
      OOMPolicy: "continue",
      Restart: "on-failure",
      RestartSec: "5",
      TimeoutStopSec: "47",
    });
    expect(Object.keys(SYSTEMD_UNIT_SERVICE_DIRECTIVES)).toEqual([
      "Type",
      "SyslogIdentifier",
      "ExecStart",
      "OOMPolicy",
      "Restart",
      "RestartSec",
      "TimeoutStopSec",
    ]);
  });

  // The two tests above pin two DIFFERENT things - the emitted text, and the
  // constant object - and neither one alone proves the emitter actually
  // reads the constant rather than carrying its own parallel copy that
  // happens to agree today. This one parses the REAL `buildSystemdUnit`
  // output's `[Service]` section (skipping blanks and `#` comments) and
  // pins the fixed directives directly against
  // `SYSTEMD_UNIT_SERVICE_DIRECTIVES`: same order, and - for every directive
  // whose pinned value is not `null` (the per-install directives,
  // `SyslogIdentifier`/`ExecStart`) - the exact emitted value. The dynamic
  // `Environment` entry is pinned by the emitter golden and install-flow
  // assertions. A drift between the emitter and the constant, in either the
  // key order or a fixed value, reddens here even if both of the narrower
  // pins above were each individually kept in sync by hand.
  it("the emitted [Service] section parses back to exactly SYSTEMD_UNIT_SERVICE_DIRECTIVES, keys in order and every fixed value", () => {
    const unit = buildSystemdUnit({
      label: labelFor("ai.traycer.host.dev"),
      cli: { command: "/home/test/.traycer/cli/bin/traycer", args: [] },
    });

    const serviceSection = unit
      .split(/\n\[Service\]\n/)[1]
      ?.split(/\n\[Install\]/)[0];
    expect(serviceSection).toBeDefined();
    const entries = (serviceSection ?? "")
      .split("\n")
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .map((line) => {
        const eq = line.indexOf("=");
        return [line.slice(0, eq), line.slice(eq + 1)] as const;
      });

    expect(entries.map(([key]) => key)).toEqual([
      "Type",
      "SyslogIdentifier",
      "Environment",
      ...Object.keys(SYSTEMD_UNIT_SERVICE_DIRECTIVES).slice(2),
    ]);
    const pinned = new Map<string, string | null>(
      Object.entries(SYSTEMD_UNIT_SERVICE_DIRECTIVES),
    );
    for (const [key, value] of entries) {
      const fixed = pinned.get(key);
      if (fixed !== undefined && fixed !== null) {
        expect(value).toBe(fixed);
      }
    }
  });
});

describe("Linux controller — spawn-edge placement", () => {
  const label = labelFor("ai.traycer.host.dev");

  // The publish spy and the runner push into ONE shared log, in the order
  // they actually happen.
  function makeSharedLog(): {
    readonly log: string[];
    readonly publish: () => Promise<null>;
  } {
    const log: string[] = [];
    const publish = vi.fn(async (): Promise<null> => {
      log.push("publish");
      return null;
    });
    return { log, publish };
  }

  function loggingRunner(log: string[]): ProcessRunner {
    return async (_command, args) => {
      log.push(args.join(" "));
      return { stdout: "", stderr: "", exitCode: 0 };
    };
  }

  // `systemctl --user <verb> <unit>` - the verb is always the second token.
  function verbOf(entry: string): string {
    return entry.split(" ")[1] ?? "";
  }

  function expectPublishImmediatelyPrecedes(
    log: readonly string[],
    verb: string,
  ): void {
    expect(log.filter((entry) => entry === "publish")).toHaveLength(1);
    const publishIndex = log.indexOf("publish");
    expect(publishIndex).toBeGreaterThanOrEqual(0);
    expect(
      log.slice(0, publishIndex).some((entry) => verbOf(entry) === verb),
    ).toBe(false);
    const next = log[publishIndex + 1];
    expect(next).toBeDefined();
    expect(next !== undefined && verbOf(next) === verb).toBe(true);
  }

  it("start: publish is immediately before the systemctl start verb", async () => {
    const { log, publish } = makeSharedLog();
    const controller = createLinuxController(loggingRunner(log));

    await runWithLeaseAtServiceSpawnEdge(publish, () =>
      controller.start(label),
    );

    expectPublishImmediatelyPrecedes(log, "start");
  });

  it("restart: publish is immediately before the systemctl restart verb", async () => {
    const { log, publish } = makeSharedLog();
    const controller = createLinuxController(loggingRunner(log));

    await runWithLeaseAtServiceSpawnEdge(publish, () =>
      controller.restart(label),
    );

    expectPublishImmediatelyPrecedes(log, "restart");
  });

  it("relaunchAfterRestart (forced recycle): publish is immediately before the systemctl restart verb", async () => {
    const { log, publish } = makeSharedLog();
    const controller = createLinuxController(loggingRunner(log));

    await runWithLeaseAtServiceSpawnEdge(publish, () =>
      controller.relaunchAfterRestart(label, { forcedRecycle: true }),
    );

    expectPublishImmediatelyPrecedes(log, "restart");
  });

  it("relaunchAfterRestart (not forced): publish is immediately before the systemctl start verb", async () => {
    const { log, publish } = makeSharedLog();
    const controller = createLinuxController(loggingRunner(log));

    await runWithLeaseAtServiceSpawnEdge(publish, () =>
      controller.relaunchAfterRestart(label, { forcedRecycle: false }),
    );

    expectPublishImmediatelyPrecedes(log, "start");
  });

  it("relaunchAfterRestart: a refused publication propagates raw, by identity - a restart intent means the manager owes the comeback", async () => {
    const runner: ProcessRunner = async () => ({
      stdout: "",
      stderr: "",
      exitCode: 0,
    });
    const controller = createLinuxController(runner);
    const publishError = new Error("proof write failed");
    const publish = vi.fn(async (): Promise<null> => {
      throw publishError;
    });

    const rejection: unknown = await runWithLeaseAtServiceSpawnEdge(
      publish,
      () => controller.relaunchAfterRestart(label, { forcedRecycle: true }),
    ).catch((cause: unknown) => cause);

    expect(rejection).toBe(publishError);
  });
});

// The mechanism, not just the diff: `loginctl enable-linger` runs BEFORE the
// install edge now, not after `enable --now` - see linux.ts `installService`'s
// doc comment (linger held the controller call open past the launch, pushing
// the host-start lease end past HOST_START_ADOPTION_MAX_AGE_MS's 140s cap:
// 72s + 30s + 50s = 152s). One shared ordered log, exactly like the
// spawn-edge-placement describe above, so the assertion is about the actual
// sequence of runner calls plus the publish - not two separately-kept
// counters that could each look right while disagreeing about order.
describe("systemd unit install — linger ordering (the mechanism)", () => {
  const label = labelFor("ai.traycer.host.dev");

  // Local copy of the "Linux controller — spawn-edge placement" describe's
  // helper (function-scoped to that block, not reachable from here): the
  // publish spy and the runner push into ONE shared log, in the order they
  // actually happen.
  function makeSharedLog(): {
    readonly log: string[];
    readonly publish: () => Promise<null>;
  } {
    const log: string[] = [];
    const publish = vi.fn(async (): Promise<null> => {
      log.push("publish");
      return null;
    });
    return { log, publish };
  }

  function loggingRunner(log: string[]): ProcessRunner {
    return async (command, args) => {
      log.push(`${command} ${args.join(" ")}`);
      return { stdout: "", stderr: "", exitCode: 0 };
    };
  }

  function installWith(
    runner: ProcessRunner,
    publish: () => Promise<null>,
    enableLinger: boolean,
  ): Promise<void> {
    const controller = createLinuxController(runner);
    return runWithLeaseAtServiceSpawnEdge(publish, () =>
      controller.install({
        windowsBootRunLevel: null,
        label,
        cli: { command: "/usr/local/bin/traycer", args: [] },
        enableLinger,
      }),
    );
  }

  afterEach(async () => {
    await rm(join(TEST_UNIT_DIR, `${label.id}.service`), { force: true });
    vi.unstubAllEnvs();
  });

  it("enableLinger: true - loginctl enable-linger runs after the manager-version probe and BEFORE the install-edge publish, and enable --now is the LAST runner call", async () => {
    // Best-effort linger only fires when a USER identity is available
    // (`tryEnableLinger` no-ops on an empty string); stub it so the
    // assertion doesn't depend on the ambient environment this suite
    // happens to run in.
    vi.stubEnv("USER", "golden-user");
    const { log, publish } = makeSharedLog();
    const runner = loggingRunner(log);

    await installWith(runner, publish, true);

    const reachabilityIndex = log.findIndex((entry) =>
      entry.startsWith("systemctl --user show --property=Version --value"),
    );
    const lingerIndex = log.findIndex((entry) =>
      entry.startsWith("loginctl enable-linger"),
    );
    const publishIndex = log.indexOf("publish");

    expect(reachabilityIndex).toBeGreaterThanOrEqual(0);
    expect(lingerIndex).toBeGreaterThan(reachabilityIndex);
    expect(publishIndex).toBeGreaterThan(lingerIndex);
    // `enable --now` is the last runner call the successful install issues -
    // linger already ran, off the grant's clock, before the edge.
    expect(log[log.length - 1]).toBe(
      `systemctl --user enable --now ${label.id}.service`,
    );
  });

  it("enableLinger: false - loginctl is never called", async () => {
    vi.stubEnv("USER", "golden-user");
    const { log, publish } = makeSharedLog();
    const runner = loggingRunner(log);

    await installWith(runner, publish, false);

    expect(log.some((entry) => entry.startsWith("loginctl"))).toBe(false);
  });
});

describe("linuxUserManagerUnreachable", () => {
  interface RecordedRun {
    readonly command: string;
    readonly args: readonly string[];
    readonly options: RunOptions;
  }

  function runnerAnswering(answer: () => Promise<RunResult>): {
    readonly calls: RecordedRun[];
    readonly run: ProcessRunner;
  } {
    const calls: RecordedRun[] = [];
    const run: ProcessRunner = async (command, args, options) => {
      calls.push({ command, args, options });
      return await answer();
    };
    return { calls, run };
  }

  it("exit 0 is reachable", async () => {
    const { run } = runnerAnswering(async () => ({
      exitCode: 0,
      stdout: "255.4\n",
      stderr: "",
    }));

    await expect(linuxUserManagerUnreachable(run, 4_000)).resolves.toBe(false);
  });

  it("a non-zero exit (no bus) is unreachable", async () => {
    const { run } = runnerAnswering(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "Failed to connect to bus: No such file or directory",
    }));

    await expect(linuxUserManagerUnreachable(run, 4_000)).resolves.toBe(true);
  });

  it("the runner's -1 (spawn failure or timeout) is unreachable", async () => {
    const { run } = runnerAnswering(async () => ({
      exitCode: -1,
      stdout: "",
      stderr: "",
    }));

    await expect(linuxUserManagerUnreachable(run, 4_000)).resolves.toBe(true);
  });

  it("a thrown runner error is unreachable", async () => {
    const { run } = runnerAnswering(async () => {
      throw new Error("systemctl could not be spawned (ENOENT)");
    });

    await expect(linuxUserManagerUnreachable(run, 4_000)).resolves.toBe(true);
  });

  it("a lost mutation authority is rethrown, not read as unreachable", async () => {
    const authorityLost = new ServiceMutationAuthorityError(
      new Error("lock was lost"),
    );
    const { run } = runnerAnswering(async () => {
      throw authorityLost;
    });

    await expect(linuxUserManagerUnreachable(run, 4_000)).rejects.toBe(
      authorityLost,
    );
  });

  it("asks for the manager version in the inherited environment with the caller's timeout", async () => {
    const { calls, run } = runnerAnswering(async () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
    }));

    await linuxUserManagerUnreachable(run, 1_234);

    expect(calls).toEqual([
      {
        command: "systemctl",
        args: ["--user", "show", "--property=Version", "--value"],
        options: {
          env: undefined,
          cwd: undefined,
          timeoutMs: 1_234,
          tolerateNonZeroExit: true,
        },
      },
    ]);
  });
});
