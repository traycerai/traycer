import { stubHome } from "../../../../../../scripts/test-home";
import { mkdtempSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createLinuxController,
  setRestartStopGracesForTests,
  type ProcessRunner,
} from "../linux";
import { serviceManifestPath, type ServiceLabel } from "../../label";
import {
  ProcessRunError,
  ProcessTimeoutError,
  type RunOptions,
  type RunResult,
} from "../../process-runner";
import {
  SHUTDOWN_FORCE_EXIT_MS,
  STOP_EXIT_GRACE_MARGIN_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import {
  CRASH_REPORT_SCAN_TIMEOUT_MS,
  STDERR_END_WAIT_TIMEOUT_MS,
  STDERR_FLUSH_TIMEOUT_MS,
  SYSTEMD_TIMEOUT_STOP_SECONDS,
} from "../../spawn-edge-bounds";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import { fileExists } from "../../install-binary";
import { runWithLeaseAtServiceSpawnEdge } from "../../spawn-edge";
import {
  isServiceMutationAuthorityError,
  withServiceMutationAuthority,
} from "../../mutation-authority";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// The rollback-failure pins need `rm(unitFile())` itself to reject, which a
// real filesystem removal never does for a file this suite just wrote. Gate
// it behind a per-test flag rather than mocking the whole module unavailable:
// every other row in this file (including its own `afterEach` cleanup)
// removes real files and must keep doing so.
const RM_FAILURE = vi.hoisted(() => ({ message: null as string | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rm: (async (
      path: Parameters<typeof actual.rm>[0],
      options: Parameters<typeof actual.rm>[1],
    ) => {
      if (RM_FAILURE.message !== null && String(path).endsWith(".service")) {
        throw new Error(RM_FAILURE.message);
      }
      return actual.rm(path, options);
    }) as typeof actual.rm,
  };
});

// Route the shared force-stop engine's reporting variant through the same
// mock so tests can assert the environment and operation after unit teardown.
const MOCKS = vi.hoisted(() => ({
  forceStopHostProcess: vi.fn(),
}));
vi.mock("../desktop-agent-shutdown", () => ({
  forceStopHostProcess: MOCKS.forceStopHostProcess,
  requestCooperativeShutdownReporting: async () => ({ kind: "no-metadata" }),
  forceStopHostProcessReporting: (
    environment: string,
    operation: string,
    _onHostAddressed: (() => void) | null,
  ) => MOCKS.forceStopHostProcess(environment, operation),
}));

// Mock the pid reader itself because `stopForRestart` checks it before the
// finisher. A dead or recycled pid bypasses the finisher, while a live host
// can outlast the test timeout. The mock must supply the evidence reader too.
const PID = vi.hoisted(() => ({
  evidence: { kind: "absent" } as
    | { readonly kind: "absent" }
    | { readonly kind: "unreadable"; readonly cause: string }
    | { readonly kind: "read"; readonly metadata: { readonly pid: number } },
  // Whether the identity captured before the signal is PROVABLY gone.
  gone: false,
  // How often the identity predicate was consulted. Only a record that READS
  // has an identity to ask about, so this separates "fell through with nothing
  // to check" from "checked and could not prove" - two states whose
  // `forcedRecycle` answer is identical.
  goneCalls: 0,
  // When set, answers the identity predicate per pid and per call (1-based),
  // for the rows that need the published instance to change mid-route.
  goneFn: null as ((pid: number, call: number) => boolean) | null,
  // Evidence reads served first, in order, before `evidence` answers again.
  evidenceReads: [] as Array<
    | { readonly kind: "absent" }
    | { readonly kind: "unreadable"; readonly cause: string }
    | { readonly kind: "read"; readonly metadata: { readonly pid: number } }
  >,
}));
vi.mock("../../../host/pid-metadata", () => ({
  readHostPidMetadata: async () =>
    PID.evidence.kind === "read" ? PID.evidence.metadata : null,
  readHostPidMetadataEvidence: async () =>
    PID.evidenceReads.shift() ?? PID.evidence,
  publishedHostProcessGone: (metadata: { readonly pid: number }) => {
    PID.goneCalls += 1;
    return PID.goneFn === null
      ? PID.gone
      : PID.goneFn(metadata.pid, PID.goneCalls);
  },
}));

/**
 * `linux.test.ts` exercises the emitted unit. Here the user manager must be
 * reachable before writing, failed reload or enable needs rollback, and
 * uninstall must clear failed state that can outlive the unit file.
 */

// Same isolation as macos.test.ts: `serviceManifestPath` resolves under the
// real home dir, and this suite exercises real writes/removals of the
// manifest, so redirect it to a private temp dir.
const TEST_UNIT_DIR = mkdtempSync(
  join(tmpdir(), "traycer-linux-service-test-"),
);
vi.mock("../../label", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../label")>();
  return {
    ...actual,
    serviceManifestPath: (label: { readonly id: string }) =>
      join(TEST_UNIT_DIR, `${label.id}.service`),
  };
});

const label: ServiceLabel = {
  id: "ai.traycer.host.dev",
  displayName: "Traycer Host (test)",
  environment: "dev",
  devSlot: null,
};

const unitFile = (): string => serviceManifestPath(label);

interface RecordedCall {
  readonly command: string;
  readonly args: readonly string[];
}

function ok(): RunResult {
  return { stdout: "", stderr: "", exitCode: 0 };
}

function busError(command: string, args: readonly string[]): ProcessRunError {
  return new ProcessRunError(
    `${command} ${args.join(" ")} exited with code 1: Failed to connect to bus: No medium found`,
    command,
    args,
    1,
    "",
    "Failed to connect to bus: No medium found",
  );
}

/** A runner that records every call and fails those `failWhen` selects. */
function recordingRunner(failWhen: (call: RecordedCall) => boolean): {
  readonly calls: RecordedCall[];
  readonly runner: ProcessRunner;
} {
  const calls: RecordedCall[] = [];
  const runner: ProcessRunner = (command, args) => {
    const call: RecordedCall = { command, args };
    calls.push(call);
    if (failWhen(call)) {
      return Promise.reject(busError(command, args));
    }
    return Promise.resolve(ok());
  };
  return { calls, runner };
}

function installWith(runner: ProcessRunner): Promise<void> {
  return createLinuxController(runner).install({
    windowsBootRunLevel: null,
    label,
    cli: { command: "/usr/local/bin/traycer", args: [] },
    enableLinger: true,
  });
}

/** The systemctl verb (or loginctl verb) of a recorded call, for sequences. */
function verbOf(call: RecordedCall): string {
  return call.command === "systemctl"
    ? isUserManagerVersionProbe(call)
      ? "show --property=Version --value"
      : (call.args[1] ?? "")
    : `${call.command}:${call.args[0] ?? ""}`;
}

function isUserManagerVersionProbe(call: RecordedCall): boolean {
  return (
    call.command === "systemctl" &&
    call.args.join(" ") === "--user show --property=Version --value"
  );
}

afterEach(async () => {
  await rm(unitFile(), { force: true });
});

afterAll(async () => {
  await rm(TEST_UNIT_DIR, { recursive: true, force: true });
});

/** The home as a systemd unit's quoted `Environment=` value spells it. */
function unitEscaped(home: string): string {
  return home.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");
}

describe("linux service install flow", () => {
  it("writes exactly one HOME pin for the registering home", async () => {
    const home = await mkdtemp(
      join(tmpdir(), "traycer-linux-registering-home-"),
    );
    stubHome(home, vi);
    const { runner } = recordingRunner(() => false);

    try {
      await installWith(runner);

      const unit = await readFile(unitFile(), "utf8");
      expect(
        unit
          .split("\n")
          .filter((line) => line.startsWith('Environment="HOME=')),
      ).toEqual([`Environment=\"HOME=${unitEscaped(home)}\"`]);
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  });

  it("escapes systemd metacharacters in the registering home", async () => {
    const home = `${tmpdir()}/traycer home%\"quoted\\home`;
    stubHome(home, vi);
    const { runner } = recordingRunner(() => false);

    try {
      await installWith(runner);

      const unit = await readFile(unitFile(), "utf8");
      expect(
        unit
          .split("\n")
          .filter((line) => line.startsWith('Environment="HOME=')),
      ).toEqual([`Environment=\"HOME=${unitEscaped(home)}\"`]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses a registering home with a line break before writing the unit", async () => {
    stubHome(`${tmpdir()}/traycer-line-one\nline-two`, vi);
    const { runner } = recordingRunner(() => false);

    try {
      await expect(installWith(runner)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      });
      expect(await fileExists(unitFile())).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses to install - writing NOTHING - when the user manager is unreachable, and says so", async () => {
    const { calls, runner } = recordingRunner(isUserManagerVersionProbe);

    await expect(installWith(runner)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: expect.stringContaining("WSL"),
    });
    // The preflight is the FIRST thing that runs, and on failure nothing
    // else does: no unit file, no daemon-reload attempt.
    expect(await fileExists(unitFile())).toBe(false);
    expect(calls.map(verbOf)).toEqual(["show --property=Version --value"]);
  });

  it("rolls the unit file back when daemon-reload fails", async () => {
    // Linger runs before the edge too (see linux.ts `installService`), so it
    // still fires here even though the write that follows the edge fails.
    vi.stubEnv("USER", "golden-user");
    const { calls, runner } = recordingRunner(
      (call) => call.args[1] === "daemon-reload",
    );

    await expect(installWith(runner)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: expect.stringContaining("unit file was removed"),
    });
    expect(await fileExists(unitFile())).toBe(false);
    // The rollback's own daemon-reload runs too (best-effort, tolerated),
    // so systemd is told about the removal even though the initial reload
    // is what failed.
    expect(calls.map(verbOf)).toEqual([
      "show --property=Version --value",
      "loginctl:enable-linger",
      "daemon-reload",
      "disable",
      "daemon-reload",
    ]);

    vi.unstubAllEnvs();
  });

  it("rolls the unit file back - and re-reloads - when enable --now fails", async () => {
    vi.stubEnv("USER", "golden-user");
    const { calls, runner } = recordingRunner(
      (call) => call.args[1] === "enable",
    );

    await expect(installWith(runner)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    });
    expect(await fileExists(unitFile())).toBe(false);
    // `disable --now` runs BEFORE the manifest is removed: `enable --now`
    // failing on the start half still leaves the enablement symlinks in
    // place, and removing the unit file first would leave them dangling.
    // The rollback daemon-reload runs last, so systemd forgets the removed
    // unit rather than holding a loaded orphan.
    expect(calls.map(verbOf)).toEqual([
      "show --property=Version --value",
      "loginctl:enable-linger",
      "daemon-reload",
      "enable",
      "disable",
      "daemon-reload",
    ]);

    vi.unstubAllEnvs();
  });

  it("on success runs preflight → linger → reload → enable --now and leaves the unit installed", async () => {
    // Linger requires USER and must precede the install edge.
    vi.stubEnv("USER", "golden-user");
    const { calls, runner } = recordingRunner(() => false);

    await installWith(runner);

    expect(calls.map(verbOf)).toEqual([
      "show --property=Version --value",
      "loginctl:enable-linger",
      "daemon-reload",
      "enable",
    ]);
    const unit = await readFile(unitFile(), "utf8");
    expect(unit).toContain(`SyslogIdentifier=${label.id}`);

    vi.unstubAllEnvs();
  });

  it("replaces an existing unit with the OOM containment policy before reloading systemd", async () => {
    vi.stubEnv("USER", "golden-user");
    await writeFile(
      unitFile(),
      "[Unit]\nDescription=stale-unit-fixture\n",
      "utf8",
    );
    const calls: RecordedCall[] = [];
    const unitsSeenAtReload: string[] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "daemon-reload") {
        unitsSeenAtReload.push(await readFile(unitFile(), "utf8"));
      }
      return ok();
    };

    await installWith(runner);

    expect(calls.map(verbOf)).toEqual([
      "show --property=Version --value",
      "loginctl:enable-linger",
      "daemon-reload",
      "enable",
    ]);
    expect(unitsSeenAtReload).toHaveLength(1);
    expect(unitsSeenAtReload[0]).not.toContain("stale-unit-fixture");
    expect(unitsSeenAtReload[0]).toContain("\nOOMPolicy=continue\n");
    const unit = await readFile(unitFile(), "utf8");
    expect(unit).not.toContain("stale-unit-fixture");
    expect(unit).toContain("\nOOMPolicy=continue\n");

    vi.unstubAllEnvs();
  });

  it("uninstall clears a failed unit entry after removing the file", async () => {
    const { calls, runner } = recordingRunner(() => false);

    await createLinuxController(runner).uninstall({
      label,
      leaveForegroundRun: null,
    });

    expect(calls.map(verbOf)).toEqual([
      "disable",
      "daemon-reload",
      "reset-failed",
    ]);
  });
});

// `enable --now` queues a start job, so allow the same recycle timeout.
describe("linux service install — enable --now recycle timeout", () => {
  interface RecordedCallWithOptions extends RecordedCall {
    readonly options: RunOptions;
  }

  function stageEnableNowRunner(
    behavior: (
      args: readonly string[],
      options: RunOptions,
    ) => Promise<RunResult>,
  ): { calls: RecordedCallWithOptions[]; runner: ProcessRunner } {
    const calls: RecordedCallWithOptions[] = [];
    const runner: ProcessRunner = async (command, args, options) => {
      calls.push({ command, args, options });
      if (command === "systemctl" && args[1] === "enable") {
        return behavior(args, options);
      }
      return ok();
    };
    return { calls, runner };
  }

  const independentFloorMs =
    SHUTDOWN_FORCE_EXIT_MS +
    STDERR_END_WAIT_TIMEOUT_MS +
    STDERR_FLUSH_TIMEOUT_MS +
    CRASH_REPORT_SCAN_TIMEOUT_MS +
    STOP_EXIT_GRACE_MARGIN_MS +
    15_000;
  const pinnedTimeoutMs = SYSTEMD_TIMEOUT_STOP_SECONDS * 1_000 + 15_000;

  it("gives enable --now a timeout past the stop-job bound", async () => {
    const { calls, runner } = stageEnableNowRunner(async () => ok());

    await installWith(runner);

    const enableCall = calls.find(
      (c) => c.command === "systemctl" && c.args[1] === "enable",
    );
    expect(enableCall?.args).toEqual([
      "--user",
      "enable",
      "--now",
      `${label.id}.service`,
    ]);
    const timeoutMs = enableCall?.options.timeoutMs;
    // Use lifecycle and crash-diagnostic waits plus 15s for startup.
    expect(timeoutMs).toBeGreaterThanOrEqual(independentFloorMs);
    expect(timeoutMs).toBe(pinnedTimeoutMs);
  });

  it("an enable --now slower than the old 15s bound but inside the new one still resolves", async () => {
    const { runner } = stageEnableNowRunner(async (args, options) => {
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
      return ok();
    });

    await expect(installWith(runner)).resolves.toBeUndefined();
  });

  it("a runner timeout past the new bound still fails the install (rollback, not 'unconfirmed')", async () => {
    // `enable --now`'s catch is install's own rollback path
    // (SERVICE_INSTALL_FAILED), not `systemctlJobFailure` - a partially
    // registered unit must not be left behind just because the failure was
    // a timeout rather than systemd's own answer.
    const { runner } = stageEnableNowRunner(async (args) => {
      throw new ProcessTimeoutError(
        `systemctl ${args.join(" ")} timed out after 62000ms (killed via SIGTERM): `,
        "systemctl",
        args,
        -1,
        "",
        "",
        62_000,
      );
    });

    await expect(installWith(runner)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
    });
    expect(await fileExists(unitFile())).toBe(false);
  });
});

// The 15s runner timeout can expire before the unit's 47s stop job (or the
// 90s default). Confirm via `is-active` and escalate via the unit, since a
// pid cannot prove unit state. Fake timers cover the roughly 32s SIGTERM
// and 10s SIGKILL graces.
describe("linux service stop --force", () => {
  beforeEach(() => {
    PID.evidence = { kind: "absent" };
    PID.gone = false;
    PID.goneCalls = 0;
    setRestartStopGracesForTests(null);
    MOCKS.forceStopHostProcess.mockReset();
    // After confirmed teardown, a graceful host may have removed its record.
    // Missing metadata is success here, unlike on macOS entry paths.
    MOCKS.forceStopHostProcess.mockResolvedValue({ kind: "no-metadata" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles 'inactive' right after the plain stop, so SIGKILL is never sent - cancels any scheduled auto-restart, RE-CONFIRMS, then purges pid.json", async () => {
    const calls: RecordedCall[] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "is-active") {
        return { stdout: "inactive", stderr: "", exitCode: 3 };
      }
      return ok();
    };

    await createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });

    // The first is-active probe settles immediately - no poll wait, no
    // kill, ever. A settled state alone is not proof nothing is scheduled
    // (the unit can settle at `failed` from a CRASH mid-grace, with
    // Restart=on-failure still queuing a relaunch) - the trailing `stop`
    // cancels it, and a FRESH is-active re-confirms before the purge (the
    // cancel's own failures/timeouts are swallowed, so only a positive
    // re-read vouches).
    expect(calls.map(verbOf)).toEqual([
      "stop",
      "is-active",
      "stop",
      "is-active",
    ]);
    expect(calls[2]?.args).toEqual([
      "--user",
      "stop",
      "ai.traycer.host.dev.service",
    ]);
    // A CONFIRMED inactive unit hands off to the child-kill engine, which
    // finishes the stop (and its own instance-matched purge) on the
    // published host's behalf.
    expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "stop");
  });

  it("stays 'active' through the full SIGTERM grace, escalates to SIGKILL, cancels any scheduled auto-restart BEFORE the second poll, then settles and succeeds", async () => {
    vi.useFakeTimers();
    const calls: RecordedCall[] = [];
    let killIssued = false;
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "kill") {
        killIssued = true;
        return ok();
      }
      if (command === "systemctl" && args[1] === "is-active") {
        return killIssued
          ? { stdout: "inactive", stderr: "", exitCode: 3 }
          : { stdout: "active", stderr: "", exitCode: 0 };
      }
      return ok();
    };

    const pending = createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });
    // SHUTDOWN_FORCE_EXIT_MS (30s) + STOP_EXIT_GRACE_MARGIN_MS (2s), plus
    // slack for the final poll - the same margin the macOS/desktop-agent
    // force-stop SIGTERM grace uses for the identical wait shape.
    await vi.advanceTimersByTimeAsync(40_000);

    await expect(pending).resolves.toBeUndefined();
    const killCall = calls.find(
      (call) => call.command === "systemctl" && call.args[1] === "kill",
    );
    expect(killCall?.args).toEqual([
      "--user",
      "kill",
      "--signal=SIGKILL",
      "ai.traycer.host.dev.service",
    ]);
    // Shape: [stop, is-active...(active, never settling), kill, stop,
    // is-active...(settles)] - the initial stop, the SIGTERM-grace poll
    // that never settles, the SIGKILL, a renewed `stop` issued BEFORE the
    // second poll (cancels a relaunch a crash-during-grace may have
    // scheduled), and the SIGKILL-grace poll that settles.
    const verbs = calls.map(verbOf);
    expect(verbs[0]).toBe("stop");
    const killIndex = verbs.indexOf("kill");
    expect(killIndex).toBeGreaterThan(0);
    expect(verbs.slice(1, killIndex).every((v) => v === "is-active")).toBe(
      true,
    );
    expect(verbs[killIndex + 1]).toBe("stop");
    expect(calls[killIndex + 1]?.args).toEqual([
      "--user",
      "stop",
      "ai.traycer.host.dev.service",
    ]);
    expect(verbs[killIndex + 2]).toBe("is-active");
    expect(verbs.filter((v) => v === "stop")).toHaveLength(2);
    expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "stop");
  });

  it("is still 'active' after the SIGKILL grace too - SERVICE_CONTROL_FAILED, never a false success", async () => {
    vi.useFakeTimers();
    const calls: RecordedCall[] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "is-active") {
        return { stdout: "active", stderr: "", exitCode: 0 };
      }
      return ok();
    };

    // Attach the rejection matcher BEFORE advancing timers - the promise
    // settles mid-advance, and asserting after would risk an unhandled
    // rejection between settling and the `await` below (same discipline
    // `macos.test.ts`'s CLI-owned stop-timeout test uses).
    const stopping = createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });
    const assertion = expect(stopping).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: expect.stringContaining("still active after SIGKILL"),
    });
    // Both graces back to back: ~32s SIGTERM + 10s SIGKILL, plus slack.
    await vi.advanceTimersByTimeAsync(50_000);

    await assertion;
    // The post-kill cancel `stop` still fires on the still-active failure
    // path too - it runs unconditionally right after the kill, before the
    // (here, never-settling) second poll.
    const verbs = calls.map(verbOf);
    const killIndex = verbs.indexOf("kill");
    expect(killIndex).toBeGreaterThan(0);
    expect(verbs[killIndex + 1]).toBe("stop");
    // Never confirmed, so the throw happens BEFORE the finisher - the
    // child-kill engine is never even asked about the published host.
    expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
  });

  it("'activating' does NOT count as settled - it drives the SIGKILL escalation exactly like 'active' does", async () => {
    vi.useFakeTimers();
    const calls: RecordedCall[] = [];
    let killIssued = false;
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "kill") {
        killIssued = true;
        return ok();
      }
      if (command === "systemctl" && args[1] === "is-active") {
        // A concurrent restart bringing the unit back UP must never read as
        // a successful stop.
        return killIssued
          ? { stdout: "inactive", stderr: "", exitCode: 3 }
          : { stdout: "activating", stderr: "", exitCode: 3 };
      }
      return ok();
    };

    const pending = createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });
    await vi.advanceTimersByTimeAsync(40_000);

    await expect(pending).resolves.toBeUndefined();
    const verbs = calls.map(verbOf);
    expect(verbs).toContain("kill");
    // The renewed stop still fires right after the kill even though the
    // pre-kill state was 'activating' rather than 'active'.
    const killIndex = verbs.indexOf("kill");
    expect(verbs[killIndex + 1]).toBe("stop");
    expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "stop");
  });

  it("a probe that throws (systemd unreachable) reads as NOT settled, not as a false success", async () => {
    vi.useFakeTimers();
    const calls: RecordedCall[] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "is-active") {
        return Promise.reject(busError(command, args));
      }
      return ok();
    };

    const stopping = createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });
    const assertion = expect(stopping).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });
    await vi.advanceTimersByTimeAsync(50_000);

    await assertion;
    // The post-kill cancel `stop` is unaffected by the probe always
    // throwing - it is a different command, and cancelScheduledAutoRestart
    // has its own try/catch regardless.
    const verbs = calls.map(verbOf);
    const killIndex = verbs.indexOf("kill");
    expect(killIndex).toBeGreaterThan(0);
    expect(verbs[killIndex + 1]).toBe("stop");
    expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
  });

  // A tolerated nonzero exit can resolve with empty stdout on bus failure.
  // Only a recognized settled state confirms a stop.
  it("empty stdout with a nonzero, tolerated exit (bus unreachable) reads as NOT settled - escalates, still empty - SERVICE_CONTROL_FAILED", async () => {
    vi.useFakeTimers();
    const calls: RecordedCall[] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "is-active") {
        return {
          stdout: "",
          stderr: "Failed to connect to bus: No medium found",
          exitCode: 1,
        };
      }
      return ok();
    };

    const stopping = createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });
    const assertion = expect(stopping).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: expect.stringContaining("still active after SIGKILL"),
    });
    await vi.advanceTimersByTimeAsync(50_000);

    await assertion;
    const verbs = calls.map(verbOf);
    const killIndex = verbs.indexOf("kill");
    expect(killIndex).toBeGreaterThan(0);
    expect(verbs[killIndex + 1]).toBe("stop");
    expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
  });

  it("'failed' counts as a settled state - stop resolves without ever escalating to SIGKILL, and still cancels+RE-CONFIRMS any scheduled auto-restart before purging", async () => {
    // 'failed' is exactly the state a CRASH mid-grace settles at (as
    // opposed to a clean exit from our stop request) - Restart=on-failure
    // may have a relaunch scheduled, which is precisely why the cancel runs
    // even on this "already settled" path, and why a fresh re-confirm runs
    // after it rather than trusting the cancel itself.
    const calls: RecordedCall[] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "is-active") {
        return { stdout: "failed", stderr: "", exitCode: 3 };
      }
      return ok();
    };

    await createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });

    expect(calls.map(verbOf)).toEqual([
      "stop",
      "is-active",
      "stop",
      "is-active",
    ]);
    expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "stop");
  });

  it("'unknown' counts as a settled state - stop resolves without ever escalating to SIGKILL, and still cancels+RE-CONFIRMS any scheduled auto-restart before purging", async () => {
    // Older systemctl's answer for a unit that is not loaded at all.
    const calls: RecordedCall[] = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === "systemctl" && args[1] === "is-active") {
        return { stdout: "unknown", stderr: "", exitCode: 3 };
      }
      return ok();
    };

    await createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: true,
    });

    expect(calls.map(verbOf)).toEqual([
      "stop",
      "is-active",
      "stop",
      "is-active",
    ]);
    expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "stop");
  });

  it("without --force, a stop never probes is-active or escalates to kill - today's semantics, pinned", async () => {
    const { calls, runner } = recordingRunner(() => false);

    await createLinuxController(runner).stop(label, {
      stagedUpdate: false,
      force: false,
    });

    expect(calls.map(verbOf)).toEqual(["stop"]);
    // Non-force never confirms the stop, so the finisher is never reached
    // either.
    expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
  });

  // A host can outlive the 15s stop command. Only --force can escalate.
  it("without --force, a stop that leaves the published host alive fails and names --force", async () => {
    PID.evidence = { kind: "read", metadata: { pid: 4242 } };
    PID.gone = false;
    // The plain stop waits the SIGTERM grace before it gives up on the host;
    // at production timing that is the host's own ~32 s force-exit watchdog.
    setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
    const { runner } = recordingRunner(() => false);

    try {
      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).rejects.toMatchObject({
        message: expect.stringContaining("--force"),
      });
    } finally {
      setRestartStopGracesForTests(null);
    }
    expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
  });

  // The old process being gone is not the host being gone: a stop job that
  // timed out leaves the unit failed, and `Restart=on-failure` starts a
  // replacement that publishes its own record. The plain stop re-reads the
  // record after the old pid exits and fails naming the NEW pid.
  it("without --force, a stop whose old process exited but left a different live host published fails naming that pid and --force", async () => {
    PID.evidenceReads = [
      { kind: "read", metadata: { pid: 4242 } },
      { kind: "read", metadata: { pid: 5151 } },
    ];
    // 4242 is alive while the stop is judged and exits during the grace
    // wait; 5151, the successor, is alive throughout.
    PID.goneFn = (pid, call) => pid === 4242 && call > 2;
    setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
    const { runner } = recordingRunner(() => false);

    try {
      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringMatching(/pid=5151.*--force/),
      });
    } finally {
      setRestartStopGracesForTests(null);
      PID.goneFn = null;
      PID.evidenceReads = [];
    }
    expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
  });

  // An unreadable pid record is no evidence either way: it may belong to a
  // live host mid-write. The plain stop gives it the same grace a live record
  // gets, looks again, and reports success only for "nothing published" or a
  // process proven gone.
  describe("without --force, a pid record that cannot be read", () => {
    afterEach(() => {
      setRestartStopGracesForTests(null);
      PID.goneFn = null;
      PID.evidenceReads = [];
    });

    it("unreadable before the stop and still unreadable after it: fails saying it could not confirm the stop", async () => {
      PID.evidenceReads = [
        { kind: "unreadable", cause: "EACCES" },
        { kind: "unreadable", cause: "EACCES" },
      ];
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("could not confirm the host stopped"),
      });
      expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
    });

    it("unreadable before the stop and absent after it: the stop is confirmed", async () => {
      PID.evidenceReads = [
        { kind: "unreadable", cause: "EACCES" },
        { kind: "absent" },
      ];
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).resolves.toBeUndefined();
    });

    it("live before the stop, the process exits, then unreadable after it: fails saying it could not confirm the stop", async () => {
      PID.evidenceReads = [
        { kind: "read", metadata: { pid: 4242 } },
        { kind: "unreadable", cause: "EACCES" },
      ];
      PID.goneFn = (pid, call) => pid === 4242 && call > 2;
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("could not confirm the host stopped"),
      });
      expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
    });
  });

  // What was published BEFORE the stop - nothing, or a process already gone -
  // is not the host being gone: a host can publish while `systemctl stop` is
  // awaited, and a failed stop job leaves a unit that restarts itself. The
  // record is always read again after the stop, and judged then.
  describe("without --force, the record is always read again after the stop", () => {
    afterEach(() => {
      setRestartStopGracesForTests(null);
      PID.goneFn = null;
      PID.evidenceReads = [];
    });

    it("nothing published before the stop, a live host published by the time it returns: fails naming that pid", async () => {
      PID.evidenceReads = [
        { kind: "absent" },
        { kind: "read", metadata: { pid: 5151 } },
      ];
      // 5151 is alive.
      PID.goneFn = () => false;
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringMatching(/pid=5151.*still running.*--force/),
      });
      expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
    });

    it("a dead process published before the stop, a live host published after it: fails naming the live pid", async () => {
      PID.evidenceReads = [
        { kind: "read", metadata: { pid: 4242 } },
        { kind: "read", metadata: { pid: 5151 } },
      ];
      PID.goneFn = (pid) => pid === 4242;
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringMatching(/pid=5151.*still running.*--force/),
      });
      expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
    });

    it("nothing published before the stop and nothing after it: resolves", async () => {
      PID.evidenceReads = [{ kind: "absent" }, { kind: "absent" }];
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).resolves.toBeUndefined();
    });

    it("a dead process published before the stop and the same one after it: resolves", async () => {
      PID.evidenceReads = [
        { kind: "read", metadata: { pid: 4242 } },
        { kind: "read", metadata: { pid: 4242 } },
      ];
      PID.goneFn = () => true;
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).resolves.toBeUndefined();
    });

    it("a dead process published before the stop and an unreadable record after it: fails saying it could not confirm the stop", async () => {
      PID.evidenceReads = [
        { kind: "read", metadata: { pid: 4242 } },
        { kind: "unreadable", cause: "EACCES" },
      ];
      PID.goneFn = () => true;
      setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
      const { runner } = recordingRunner(() => false);

      await expect(
        createLinuxController(runner).stop(label, {
          stagedUpdate: false,
          force: false,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("could not confirm the host stopped"),
      });
    });
  });

  // Branch-1 re-confirmation: the FIRST settle (right after the plain stop)
  // can itself be a crash - `failed` - whose Restart=on-failure replacement
  // is already coming back up by the time the cancel runs. The cancel's own
  // failures/timeouts are swallowed, so it proves nothing; only a FRESH
  // positive re-read after it does. An unconfirmed re-read falls through to
  // the ordinary SIGKILL escalation rather than reporting a stop that was
  // never actually proven.
  describe("post-cancel re-confirmation (branch-1 settle can be a crash whose replacement is already restarting)", () => {
    it("first settle is 'failed' (a crash), the post-cancel re-confirm sees 'activating' (the replacement) through the whole confirm grace, falls through to SIGKILL, which then settles for a successful stop", async () => {
      vi.useFakeTimers();
      const calls: RecordedCall[] = [];
      let stopCount = 0;
      let killIssued = false;
      const runner: ProcessRunner = async (command, args) => {
        calls.push({ command, args });
        if (command === "systemctl" && args[1] === "stop") {
          stopCount += 1;
          return ok();
        }
        if (command === "systemctl" && args[1] === "kill") {
          killIssued = true;
          return ok();
        }
        if (command === "systemctl" && args[1] === "is-active") {
          if (killIssued)
            return { stdout: "inactive", stderr: "", exitCode: 3 };
          // Before the cancel (stopCount is still 1, from the initial plain
          // stop only): settle immediately at 'failed' - the crash. After
          // the cancel (stopCount is 2): the replacement is coming back up.
          return stopCount >= 2
            ? { stdout: "activating", stderr: "", exitCode: 3 }
            : { stdout: "failed", stderr: "", exitCode: 3 };
        }
        return ok();
      };

      const pending = createLinuxController(runner).stop(label, {
        stagedUpdate: false,
        force: true,
      });
      // The SIGTERM-grace settle and the post-kill SIGKILL-grace settle are
      // both immediate (first poll) - only the 10s confirm grace needs
      // advancing, plus slack.
      await vi.advanceTimersByTimeAsync(15_000);

      await expect(pending).resolves.toBeUndefined();
      const verbs = calls.map(verbOf);
      expect(verbs[0]).toBe("stop");
      expect(verbs[1]).toBe("is-active");
      expect(verbs[2]).toBe("stop");
      const killIndex = verbs.indexOf("kill");
      expect(killIndex).toBeGreaterThan(2);
      expect(verbs.slice(3, killIndex).every((v) => v === "is-active")).toBe(
        true,
      );
      expect(verbs.slice(3, killIndex).length).toBeGreaterThan(0);
      expect(verbs[killIndex + 1]).toBe("stop");
      expect(verbs[killIndex + 2]).toBe("is-active");
      expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "stop");
    });

    it("if nothing ever settles after the kill either, SERVICE_CONTROL_FAILED - never a false success, and the finisher is never reached", async () => {
      vi.useFakeTimers();
      let stopCount = 0;
      const runner: ProcessRunner = async (command, args) => {
        if (command === "systemctl" && args[1] === "stop") {
          stopCount += 1;
          return ok();
        }
        if (command === "systemctl" && args[1] === "is-active") {
          // Settles once, right at the very first probe (the crash) - then
          // never again, through both the post-cancel re-confirm AND the
          // post-kill SIGKILL grace.
          return stopCount === 1
            ? { stdout: "failed", stderr: "", exitCode: 3 }
            : { stdout: "activating", stderr: "", exitCode: 3 };
        }
        return ok();
      };

      const stopping = createLinuxController(runner).stop(label, {
        stagedUpdate: false,
        force: true,
      });
      const assertion = expect(stopping).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("still active after SIGKILL"),
      });
      // Confirm grace (10s) + SIGKILL grace (10s), plus slack.
      await vi.advanceTimersByTimeAsync(30_000);

      await assertion;
      expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
    });
  });

  // After confirming the unit is down, the shared engine must also stop any
  // published host outside the unit and purge only the matching instance.
  describe("forced-stop finisher: outcome mapping through forceStopHostProcess", () => {
    function settledRunner(): ProcessRunner {
      return async (command, args) => {
        if (command === "systemctl" && args[1] === "is-active") {
          return { stdout: "inactive", stderr: "", exitCode: 3 };
        }
        return ok();
      };
    }

    it("resolves when forceStopHostProcess reports 'stopped' - an orphan host running outside the unit got SIGTERM/SIGKILLed", async () => {
      MOCKS.forceStopHostProcess.mockResolvedValue({ kind: "stopped" });

      await expect(
        createLinuxController(settledRunner()).stop(label, {
          stagedUpdate: false,
          force: true,
        }),
      ).resolves.toBeUndefined();

      expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "stop");
    });

    it("resolves when forceStopHostProcess reports 'no-host' (the published pid was already gone)", async () => {
      MOCKS.forceStopHostProcess.mockResolvedValue({ kind: "no-host" });

      await expect(
        createLinuxController(settledRunner()).stop(label, {
          stagedUpdate: false,
          force: true,
        }),
      ).resolves.toBeUndefined();
    });

    it("throws SERVICE_CONTROL_FAILED naming the identity refusal when forceStopHostProcess reports identity-unverified", async () => {
      MOCKS.forceStopHostProcess.mockResolvedValue({
        kind: "identity-unverified",
        pid: 4242,
      });

      await expect(
        createLinuxController(settledRunner()).stop(label, {
          stagedUpdate: false,
          force: true,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("cannot be verified"),
      });
      await expect(
        createLinuxController(settledRunner()).stop(label, {
          stagedUpdate: false,
          force: true,
        }),
      ).rejects.toMatchObject({
        message: expect.stringContaining("host stop --force"),
      });
    });

    it("throws SERVICE_CONTROL_FAILED naming the survived-SIGKILL pid when forceStopHostProcess reports hung", async () => {
      MOCKS.forceStopHostProcess.mockResolvedValue({
        kind: "hung",
        pid: 4242,
      });

      await expect(
        createLinuxController(settledRunner()).stop(label, {
          stagedUpdate: false,
          force: true,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("survived SIGKILL"),
      });
    });

    it("carries operation 'restart' through stopForRestart's force path, and a terminal outcome's message names 'host restart --force'", async () => {
      MOCKS.forceStopHostProcess.mockResolvedValue({
        kind: "hung",
        pid: 4242,
      });

      await expect(
        createLinuxController(settledRunner()).stopForRestart(label, {
          stagedUpdate: false,
          force: true,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("host restart --force"),
      });
      expect(MOCKS.forceStopHostProcess).toHaveBeenCalledWith("dev", "restart");
    });

    it("the failure message describes the RESTART world, not the stop world", async () => {
      // `systemctl kill` leaves Restart= armed. Recommending uninstall during
      // a possible relaunch could interrupt the replacement.
      MOCKS.forceStopHostProcess.mockResolvedValue({
        kind: "identity-unverified",
        pid: 4242,
      });

      const message = await createLinuxController(settledRunner())
        .stopForRestart(label, { stagedUpdate: false, force: true })
        .then(
          () => "",
          (error: { readonly message: string }) => error.message,
        );

      expect(message).toContain("remains armed");
      expect(message).toContain("systemd will relaunch it");
      // The two claims that were wrong for this path, asserted absent by the
      // exact strings the `stop` path still uses.
      expect(message).not.toContain("the systemd unit is stopped");
      expect(message).not.toContain("host service uninstall");
    });

    it("...while the plain stop --force keeps the stopped-unit premise and its remediation", async () => {
      // The twin. The `stop` path really does run `systemctl stop`, so its
      // premise and its "remove the stale record" advice are both correct and
      // must not be changed along with the restart path's.
      MOCKS.forceStopHostProcess.mockResolvedValue({
        kind: "identity-unverified",
        pid: 4242,
      });

      await expect(
        createLinuxController(settledRunner()).stop(label, {
          stagedUpdate: false,
          force: true,
        }),
      ).rejects.toMatchObject({
        message: expect.stringContaining("the systemd unit is stopped"),
      });
    });

    it("a NON-force stopForRestart never escalates to the published host", async () => {
      // On ordinary restart, pid.json may already name the replacement.
      // Leave escalation to --force and let relaunch handle forced recycling.
      MOCKS.forceStopHostProcess.mockResolvedValue({
        kind: "hung",
        pid: 4242,
      });

      const stopped = await createLinuxController(
        settledRunner(),
      ).stopForRestart(label, { stagedUpdate: false, force: false });

      expect(stopped).toEqual({ forcedRecycle: true });
      expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
    });

    it.each([
      ["absent", { kind: "absent" } as const, false, true, false],
      [
        "unreadable",
        { kind: "unreadable", cause: "not valid JSON" } as const,
        false,
        true,
        false,
      ],
      [
        "live",
        { kind: "read", metadata: { pid: 4242 } } as const,
        false,
        true,
        true,
      ],
      [
        "proven gone",
        { kind: "read", metadata: { pid: 4242 } } as const,
        true,
        false,
        true,
      ],
    ])(
      "the published record these rows read is the MOCK's, not this machine's: %s",
      async (_name, evidence, gone, reachesFinisher, consultsIdentity) => {
        // A dead or recycled pid skips the finisher. Check which engine ran
        // because elapsed time cannot prove that choice.
        PID.evidence = evidence;
        PID.gone = gone;
        // The live case would wait 32s + 10s against a 5s test timeout.
        setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
        MOCKS.forceStopHostProcess.mockResolvedValue({ kind: "no-host" });

        const stopped = await createLinuxController(
          settledRunner(),
        ).stopForRestart(label, { stagedUpdate: false, force: true });

        expect(stopped).toEqual({ forcedRecycle: reachesFinisher });
        expect(MOCKS.forceStopHostProcess.mock.calls.length > 0).toBe(
          reachesFinisher,
        );
        // Only a successful metadata read gives us an identity to check.
        expect(PID.goneCalls > 0).toBe(consultsIdentity);
      },
    );
  });
});

describe("install — spawn-edge placement", () => {
  it("the manager-version probe then linger precede publish, and daemon-reload is the entry right after it - the install edge sits in front of the unit write", async () => {
    // Record publication and runner calls together to check ordering.
    // Keep linger outside the grant's lifetime and publish before writing.
    vi.stubEnv("USER", "golden-user");
    const { calls, runner } = recordingRunner(() => false);
    const publish = vi.fn(async (): Promise<null> => {
      calls.push({ command: "publish", args: [] });
      return null;
    });

    await runWithLeaseAtServiceSpawnEdge(publish, () => installWith(runner));

    const verbs = calls.map((call) =>
      call.command === "publish" ? "publish" : verbOf(call),
    );
    expect(verbs.filter((verb) => verb === "publish")).toHaveLength(1);
    const publishIndex = verbs.indexOf("publish");
    expect(verbs.slice(0, publishIndex)).toEqual([
      "show --property=Version --value",
      "loginctl:enable-linger",
    ]);
    // `atServiceSpawnEdge()` runs again right before `enable --now` and
    // returns the SAME already-published lease (no second "publish" entry
    // above), so only one call separates the edge from `enable`.
    expect(verbs[publishIndex + 1]).toBe("daemon-reload");
    expect(verbs[publishIndex + 2]).toBe("enable");

    vi.unstubAllEnvs();
  });

  it("a refused publication at the install edge propagates raw, by identity - nothing was written, so nothing is rolled back", async () => {
    // Linger runs independently. Refusal precedes the first write, leaving
    // nothing to roll back or wrap.
    vi.stubEnv("USER", "golden-user");
    const { calls, runner } = recordingRunner(() => false);
    const publishError = new Error("proof write failed");
    const publish = vi.fn(async (): Promise<null> => {
      throw publishError;
    });

    const rejection: unknown = await runWithLeaseAtServiceSpawnEdge(
      publish,
      () => installWith(runner),
    ).catch((cause: unknown) => cause);

    expect(rejection).toBe(publishError);
    expect(calls.map(verbOf)).toEqual([
      "show --property=Version --value",
      "loginctl:enable-linger",
    ]);
    expect(await fileExists(unitFile())).toBe(false);

    vi.unstubAllEnvs();
  });

  it("an authority refusal at the pre-publish check leaves the rollback UNRUN, and the unit was never written - and rejects with the authority error", async () => {
    // Derive the exact pre-edge verify-call count by dry run, the same
    // technique `macos.test.ts` uses: `installService`'s own
    // `verifyServiceMutationAuthority()` calls around the manifest write
    // consult the SAME verifier the edge's pre-publish check does.
    const dryRunOrder: string[] = [];
    const dryRunPublish = vi.fn(async (): Promise<null> => {
      dryRunOrder.push("publish");
      return null;
    });
    const { runner: dryRunRunner } = recordingRunner(() => false);
    await withServiceMutationAuthority(
      async () => {
        dryRunOrder.push("verify");
      },
      () =>
        runWithLeaseAtServiceSpawnEdge(dryRunPublish, () =>
          installWith(dryRunRunner),
        ),
    );
    await rm(unitFile(), { force: true });
    const preEdgeVerifyCalls = dryRunOrder
      .slice(0, dryRunOrder.indexOf("publish"))
      .filter((entry) => entry === "verify").length;

    const { calls, runner } = recordingRunner(() => false);
    const authorityError = new Error("mutation authority was lost");
    let verifyCalls = 0;
    const verify = async (): Promise<void> => {
      verifyCalls += 1;
      if (verifyCalls === preEdgeVerifyCalls) throw authorityError;
    };
    const publish = vi.fn(async (): Promise<null> => null);

    const rejection: unknown = await withServiceMutationAuthority(verify, () =>
      runWithLeaseAtServiceSpawnEdge(publish, () => installWith(runner)),
    ).catch((cause: unknown) => cause);

    expect(isServiceMutationAuthorityError(rejection)).toBe(true);
    expect(publish).not.toHaveBeenCalled();
    expect(calls.map(verbOf)).not.toContain("disable");
    expect(calls.map(verbOf)).not.toContain("daemon-reload");
    expect(calls.map(verbOf)).not.toContain("enable");
    // The authority check that gates the edge fires BEFORE the unit's first
    // write, same as an ordinary refusal there - so the file was never
    // written, not "still present" from an earlier write.
    expect(await fileExists(unitFile())).toBe(false);
  });

  it("P2-1: re-registering over a LIVE unit - a refusal at the install edge propagates raw and leaves the old unit file byte-identical", async () => {
    // Refusal must spare an existing unit and avoid reloading it.
    vi.stubEnv("USER", "golden-user");
    const oldUnitContent = "[Unit]\nDescription=live-registration-fixture\n";
    await writeFile(unitFile(), oldUnitContent, "utf8");
    const { calls, runner } = recordingRunner(() => false);
    const refusal = new Error("proof write failed");
    const publish = vi.fn(async (): Promise<null> => {
      throw refusal;
    });

    const rejection: unknown = await runWithLeaseAtServiceSpawnEdge(
      publish,
      () => installWith(runner),
    ).catch((cause: unknown) => cause);

    expect(rejection).toBe(refusal);
    expect(calls.map(verbOf)).toEqual([
      "show --property=Version --value",
      "loginctl:enable-linger",
    ]);
    expect(await readFile(unitFile(), "utf8")).toBe(oldUnitContent);

    vi.unstubAllEnvs();
  });

  it("enable --now failure plus a failing unit-file removal: the 'failed too' wording, not a claimed removal", async () => {
    const { runner } = recordingRunner((call) => call.args[1] === "enable");
    RM_FAILURE.message = "permission denied";

    try {
      await expect(installWith(runner)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
        message: expect.stringContaining(
          "removing the partially-written unit file failed too: permission denied",
        ),
      });
    } finally {
      RM_FAILURE.message = null;
    }
  });
});

// A headless host may lack a session bus. Check the manager before
// signalling the host or waiting through the restart graces.
describe("linux restart without a reachable user manager", () => {
  /**
   * The real runner's contract: a tolerated non-zero exit RESOLVES with the
   * exit code, an untolerated one rejects. The manager-version probe is the
   * reachability probe, so it carries `tolerateNonZeroExit: false`.
   */
  function headlessRunner(): {
    readonly calls: RecordedCall[];
    readonly runner: ProcessRunner;
  } {
    const calls: RecordedCall[] = [];
    const runner: ProcessRunner = (command, args, options: RunOptions) => {
      calls.push({ command, args });
      if (options.tolerateNonZeroExit) {
        return Promise.resolve({
          stdout: "",
          stderr: "Failed to connect to bus: No medium found",
          exitCode: 1,
        });
      }
      return Promise.reject(busError(command, args));
    };
    return { calls, runner };
  }

  /** What `restartWithActuators` does with the controller, in order. */
  async function restartSequence(
    runner: ProcessRunner,
    force: boolean,
  ): Promise<void> {
    const controller = createLinuxController(runner);
    const stopped = await controller.stopForRestart(label, {
      stagedUpdate: false,
      force,
    });
    await controller.relaunchAfterRestart(label, stopped);
  }

  beforeEach(() => {
    MOCKS.forceStopHostProcess.mockReset();
    // The terminal-started host a `--force` restart reaches directly, outside
    // the unit: with no user manager, that kill is all it would have done.
    MOCKS.forceStopHostProcess.mockResolvedValue({ kind: "stopped" });
    PID.evidence = { kind: "absent" };
    PID.evidenceReads = [];
    PID.gone = false;
    PID.goneFn = null;
    PID.goneCalls = 0;
    setRestartStopGracesForTests({ sigtermMs: 5, sigkillMs: 5 });
  });

  afterEach(() => {
    setRestartStopGracesForTests(null);
  });

  it.each([false, true])(
    "refuses before signalling anything, with the same guidance install gives (force: %s)",
    async (force) => {
      const { calls, runner } = headlessRunner();

      await expect(restartSequence(runner, force)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringMatching(
          /systemd user manager is not reachable.*cannot be restarted.*WSL.*systemd session or enable lingering/s,
        ),
        details: expect.objectContaining({ userManagerReachable: false }),
      });
      // Only the probe ran: no `kill` of the unit, no `restart`, and no
      // escalation to the published host (`--force`'s last resort).
      expect(calls.map(verbOf)).toEqual(["show --property=Version --value"]);
      expect(MOCKS.forceStopHostProcess).not.toHaveBeenCalled();
    },
  );

  it("never surfaces systemctl's own failure text for the restart job", async () => {
    const { runner } = headlessRunner();

    const message = await createLinuxController(runner)
      .restart(label)
      .then(
        () => "",
        (error: { readonly message: string }) => error.message,
      );

    expect(message).toContain("systemd user manager is not reachable");
    expect(message).not.toContain("systemctl restart failed");
    // A caller can reach this after it already ended another process
    // (`host free-port-and-restart`), so the refusal claims nothing about
    // what was or was not stopped.
    expect(message).not.toContain("Nothing was stopped");
  });

  it("leaves a reachable manager's restart exactly as it was", async () => {
    const { calls, runner } = recordingRunner(() => false);

    await restartSequence(runner, false);

    // The probe fronts each of the two legs, and the stop leg reads whether
    // the unit is loaded and which run it is in before it signals.
    expect(calls.map(verbOf)).toEqual([
      "show --property=Version --value",
      "show",
      "show",
      "kill",
      "kill",
      "show",
      "show --property=Version --value",
      "show",
      "restart",
    ]);
  });
});
