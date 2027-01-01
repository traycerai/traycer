import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import {
  cliSentryRepeatKey,
  defaultRepeatGateIo,
  type RepeatDecision,
  type RepeatGateIo,
} from "../sentry-repeat-gate";
import { config } from "../../config";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// Classify before reporting. Expected errors leave a breadcrumb.
// Mock the per-machine repeat gate for unexpected errors within each
// reporting window to check runner decisions and arguments
// without touching the ledger. Reporting must never change the local log,
// NDJSON error result or exit code.

interface Breadcrumb {
  readonly category: string;
  readonly message: string;
  readonly data: Record<string, unknown>;
}

const sentryMocks = vi.hoisted(() => ({
  captureException: vi.fn<(err: unknown, context: unknown) => void>(),
  addBreadcrumb: vi.fn<(crumb: unknown) => void>(),
  close: vi.fn<(timeout: number) => Promise<boolean>>(() =>
    Promise.resolve(true),
  ),
  getClient: vi.fn<() => object | undefined>(),
}));

vi.mock("@sentry/node", () => ({
  captureException: (err: unknown, context: unknown) =>
    sentryMocks.captureException(err, context),
  addBreadcrumb: (crumb: unknown) => sentryMocks.addBreadcrumb(crumb),
  close: (timeout: number) => sentryMocks.close(timeout),
  getClient: () => sentryMocks.getClient(),
}));

const repeatGateMocks = vi.hoisted(() => ({
  recordCliFailureForSentry:
    vi.fn<
      (
        environment: string,
        key: string,
        io: RepeatGateIo,
      ) => Promise<RepeatDecision>
    >(),
}));

vi.mock("../sentry-repeat-gate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sentry-repeat-gate")>();
  return {
    ...actual,
    recordCliFailureForSentry: repeatGateMocks.recordCliFailureForSentry,
  };
});

const stdoutChunks: string[] = [];
const stderrChunks: string[] = [];

describe("runner Sentry capture", () => {
  let priorExitCode: number | string | null | undefined;
  let priorStderrIsTTY: PropertyDescriptor | undefined;
  let stdoutWriteSpy: MockInstance;

  beforeEach(() => {
    priorExitCode = process.exitCode;
    process.exitCode = undefined;
    stdoutChunks.length = 0;
    stderrChunks.length = 0;
    priorStderrIsTTY = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
    sentryMocks.captureException.mockReset();
    sentryMocks.addBreadcrumb.mockReset();
    sentryMocks.close.mockReset().mockResolvedValue(true);
    // A build with a live DSN has a client; individual tests override this
    // to exercise the "no client" early return.
    sentryMocks.getClient.mockReset().mockReturnValue({});
    repeatGateMocks.recordCliFailureForSentry
      .mockReset()
      .mockResolvedValue({ kind: "report", repeatsSinceLastReport: 0 });
    stdoutWriteSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
      callback: (() => void) | undefined,
    ) => {
      stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      if (callback !== undefined) callback();
      return true;
    }) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(((
      chunk: string | Uint8Array,
      callback: (() => void) | undefined,
    ) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      if (callback !== undefined) callback();
      return true;
    }) as never);
    // Exit arbitration is module state; a fresh import per test resets it.
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = priorExitCode;
    Object.defineProperty(
      process.stderr,
      "isTTY",
      priorStderrIsTTY ?? { value: undefined, configurable: true },
    );
  });

  function terminalEnvelope(): Record<string, unknown> | null {
    let terminal: Record<string, unknown> | null = null;
    for (const line of stdoutChunks.join("").split("\n")) {
      if (line.length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (parsed !== null && typeof parsed === "object") {
        const env = parsed as Record<string, unknown>;
        if (env.type === "result") terminal = env;
      }
    }
    return terminal;
  }

  async function runThrowing(err: unknown): Promise<void> {
    const { runCommand } = await import("../runner");
    await runCommand(
      async () => {
        throw err;
      },
      { json: true, quiet: null, noProgress: null, noBootstrap: null },
    );
  }

  async function runMappedHostRpcError(
    code:
      | "RPC_ERROR"
      | "VERB_NOT_ALLOWED"
      | "removed-by-person"
      | "PROFILE_NOT_FOUND"
      | "PROFILE_DISABLED"
      | "PROFILE_NOT_READY"
      | "PROFILE_NOT_INHERITED",
    message: string,
    json: boolean,
    method: string,
  ): Promise<void> {
    const { HostRpcError } =
      await import("../../../../shared/host-transport/host-messenger");
    const { toAgentCliError } = await import("../../internal/host-rpc");
    const { runCommand } = await import("../runner");
    const err = new HostRpcError({
      code,
      message,
      requestId: "r1",
      method,
      fatalDetails: null,
    });

    await runCommand(() => toAgentCliError(Promise.reject(err)), {
      json,
      quiet: null,
      noProgress: null,
      noBootstrap: null,
    });
  }

  it("maps the EntityMemoryManager shutdown refusal to expected host-busy output", async () => {
    const message = "EntityMemoryManager is shutting down";

    await runMappedHostRpcError("RPC_ERROR", message, true, "agent.list");

    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    expect(sentryMocks.addBreadcrumb).toHaveBeenCalledTimes(1);
    const crumb = sentryMocks.addBreadcrumb.mock.calls[0][0] as Breadcrumb;
    expect(crumb.category).toBe("cli");
    expect(crumb.data.code).toBe("E_HOST_BUSY");
    const terminal = terminalEnvelope();
    expect(terminal?.status).toBe("error");
    const reported = terminal?.error as Record<string, unknown>;
    expect(reported.code).toBe("E_HOST_BUSY");
    expect(reported.message).toBe(message);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    "unrelated resolver failure",
    "EntityMemoryManager is shutting down unexpectedly",
  ])(
    "captures RPC_ERROR message %j and leaves no expected-code breadcrumb",
    async (message) => {
      await runMappedHostRpcError("RPC_ERROR", message, true, "agent.list");

      expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);
      expect(sentryMocks.addBreadcrumb).not.toHaveBeenCalled();
      const reported = terminalEnvelope()?.error as Record<string, unknown>;
      expect(reported.code).toBe("E_UNEXPECTED");
      expect(reported.message).toBe(message);
      expect(process.exitCode).toBe(1);
    },
  );

  it("captures the shutdown message when the wire code is unrelated", async () => {
    const message = "EntityMemoryManager is shutting down";

    await runMappedHostRpcError(
      "VERB_NOT_ALLOWED",
      message,
      true,
      "agent.list",
    );

    expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMocks.captureException.mock.calls[0][0]).toMatchObject({
      code: "E_UNEXPECTED",
    });
    expect(sentryMocks.addBreadcrumb).not.toHaveBeenCalled();
    const reported = terminalEnvelope()?.error as Record<string, unknown>;
    expect(reported.code).toBe("E_UNEXPECTED");
    expect(reported.message).toBe(message);
    expect(process.exitCode).toBe(1);
  });

  const cursorKeyRefusal =
    "Cursor needs an API key. Add one in Settings → Providers, or export CURSOR_API_KEY in your shell.";

  // Listing Cursor's models without a key is the person's own setup, and the
  // message names the remedy, so it is answered and not reported.
  it("answers the Cursor API-key refusal as E_PROVIDER_CREDENTIAL_REQUIRED without capturing it", async () => {
    await runMappedHostRpcError(
      "RPC_ERROR",
      cursorKeyRefusal,
      true,
      "agent.listHarnessModels",
    );

    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    expect(sentryMocks.addBreadcrumb).toHaveBeenCalledTimes(1);
    const crumb = sentryMocks.addBreadcrumb.mock.calls[0][0] as Breadcrumb;
    expect(crumb.data.code).toBe("E_PROVIDER_CREDENTIAL_REQUIRED");
    const terminal = terminalEnvelope();
    expect(terminal?.status).toBe("error");
    const reported = terminal?.error as Record<string, unknown>;
    expect(reported.code).toBe("E_PROVIDER_CREDENTIAL_REQUIRED");
    expect(reported.message).toBe(cursorKeyRefusal);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    { method: "agent.list", message: cursorKeyRefusal },
    {
      method: "agent.listHarnessModels",
      message: "Cursor model listing failed",
    },
  ])(
    "captures RPC_ERROR $message from $method as E_UNEXPECTED",
    async ({ method, message }) => {
      await runMappedHostRpcError("RPC_ERROR", message, true, method);

      expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);
      expect(sentryMocks.addBreadcrumb).not.toHaveBeenCalled();
      const reported = terminalEnvelope()?.error as Record<string, unknown>;
      expect(reported.code).toBe("E_UNEXPECTED");
      expect(reported.message).toBe(message);
      expect(process.exitCode).toBe(1);
    },
  );

  it("does not capture an expected code, and still answers the caller", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");

    await runThrowing(
      new CliError({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "session expired",
        details: null,
        exitCode: 4,
      }),
    );

    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    const terminal = terminalEnvelope();
    expect(terminal?.status).toBe("error");
    expect((terminal?.error as Record<string, unknown>).code).toBe(
      "E_AUTH_REJECTED",
    );
    expect(process.exitCode).toBe(4);
  });

  // Like host updates, CLI downgrades need --allow-downgrade. Unlisted
  // codes default to capture, so both refusals need explicit classification.
  it("does not capture the cli-upgrade downgrade refusal, which is a user-controlled outcome", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");

    await runThrowing(
      new CliError({
        code: CLI_ERROR_CODES.CLI_UPGRADE_NOT_NEWER,
        message:
          "cli upgrade: the installed cli is 1.5.2-rc.2, newer than the requested 1.5.1",
        details: null,
        exitCode: 1,
      }),
    );

    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    expect(sentryMocks.addBreadcrumb).toHaveBeenCalledTimes(1);
    const crumb = sentryMocks.addBreadcrumb.mock.calls[0][0] as Breadcrumb;
    expect(crumb.data.code).toBe("E_CLI_UPGRADE_NOT_NEWER");
    const terminal = terminalEnvelope();
    expect((terminal?.error as Record<string, unknown>).code).toBe(
      "E_CLI_UPGRADE_NOT_NEWER",
    );
    expect(process.exitCode).toBe(1);
  });

  // The refusal can name the person's team, which must not leave the machine.
  it("does not capture a config save refused on a team's computer", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");

    await runThrowing(
      new CliError({
        code: CLI_ERROR_CODES.CONFIG_TEAM_HOST,
        message:
          "This computer belongs to Acme. Change this in Settings \u25B8 Acme.",
        details: null,
        exitCode: 1,
      }),
    );

    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    expect((terminalEnvelope()?.error as Record<string, unknown>).code).toBe(
      "E_CONFIG_TEAM_HOST",
    );
  });

  // Leave a breadcrumb for refusals about the install or request.
  // Feed and installer failures still need capture.
  it.each([
    {
      key: "CLI_UPGRADE_TARGET_UNAVAILABLE" as const,
      expected: "E_CLI_UPGRADE_TARGET_UNAVAILABLE",
      message:
        "cli upgrade: --target 1.4.9 is not available. The CLI release feed publishes assets for exactly one build (1.5.1).",
    },
    {
      key: "CLI_UPGRADE_NO_MANIFEST" as const,
      expected: "E_CLI_UPGRADE_NO_MANIFEST",
      message:
        "cli upgrade: no CLI install manifest found for this environment.",
    },
    {
      key: "CLI_UPGRADE_PACKAGE_MANAGER_OWNED" as const,
      expected: "E_CLI_UPGRADE_PACKAGE_MANAGER_OWNED",
      message:
        "cli upgrade: CLI is installed via homebrew; self-upgrade is disabled to keep package-manager ownership intact.",
    },
    {
      key: "HOST_UPDATE_CONCURRENT_LEGACY_UPDATER" as const,
      expected: "E_HOST_UPDATE_CONCURRENT_LEGACY_UPDATER",
      message: "host update: a legacy updater is holding the update marker",
    },
    {
      key: "HOST_UPDATE_RESTART_REQUIRED" as const,
      expected: "E_HOST_UPDATE_RESTART_REQUIRED",
      message:
        "host update: 1.5.4 is installed, but the running host was not restarted because no Traycer host service is registered.",
    },
    {
      key: "SERVICE_RUNS_ANOTHER_HOME" as const,
      expected: "E_SERVICE_RUNS_ANOTHER_HOME",
      message:
        "service install: the Traycer host service on this computer runs another home.",
    },
  ])(
    "does not capture the user-controlled refusal $expected",
    async ({ key, expected, message }) => {
      const { CLI_ERROR_CODES, CliError } = await import("../errors");

      await runThrowing(
        new CliError({
          code: CLI_ERROR_CODES[key],
          message,
          details: null,
          exitCode: 1,
        }),
      );

      expect(sentryMocks.captureException).not.toHaveBeenCalled();
      expect(sentryMocks.addBreadcrumb).toHaveBeenCalledTimes(1);
      const crumb = sentryMocks.addBreadcrumb.mock.calls[0][0] as Breadcrumb;
      expect(crumb.data.code).toBe(expected);

      const terminal = terminalEnvelope();
      expect(terminal?.status).toBe("error");
      const reported = terminal?.error as Record<string, unknown>;
      expect(reported.code).toBe(expected);
      expect(reported.message).toBe(message);
      expect(process.exitCode).toBe(1);
    },
  );

  it("reports only the verification codes and measurements alongside the repeat count", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    const verification = {
      rpcStep: "closed-after-connect",
      diagnosis: "host-rpc-unreachable",
      observations: 2,
      longestGapMs: 500,
    } as const;
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_HEALTH_CHECK_FAILED,
      message: "Could not confirm the running host.",
      details: { refusal: "private" },
      verification,
      exitCode: 1,
    });
    await runThrowing(err);
    expect(sentryMocks.captureException).toHaveBeenCalledWith(err, {
      extra: { repeatsSinceLastReport: 0, ...verification },
    });
    expect(terminalEnvelope()?.error).toEqual({
      code: err.code,
      message: err.message,
      details: err.details,
    });
  });

  // The update succeeded, but the shared completion error can mean a broken
  // record medium (symlink or roundtrip mismatch). Keep capturing both
  // outcomes while they share a code.
  it("captures the not-concluded update record, which can mean the record's medium is broken", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_RECORD_NOT_CONCLUDED,
      message:
        "host update: 1.5.1 is installed and the host is running it. The update itself is done - only the completion write for the attempt record was refused.",
      details: { outcome: "durability-unverified" },
      exitCode: 1,
    });

    await runThrowing(err);

    expect(sentryMocks.captureException).toHaveBeenCalledWith(err, {
      extra: { repeatsSinceLastReport: 0 },
    });
    expect(sentryMocks.addBreadcrumb).not.toHaveBeenCalled();
    const reported = terminalEnvelope()?.error as Record<string, unknown>;
    expect(reported.code).toBe("E_HOST_UPDATE_RECORD_NOT_CONCLUDED");
    expect(process.exitCode).toBe(1);
  });

  it("leaves a breadcrumb naming the skipped code", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");

    await runThrowing(
      new CliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "host is busy",
        details: null,
        exitCode: 1,
      }),
    );

    expect(sentryMocks.addBreadcrumb).toHaveBeenCalledTimes(1);
    const crumb = sentryMocks.addBreadcrumb.mock.calls[0][0] as Breadcrumb;
    expect(crumb.category).toBe("cli");
    expect(crumb.data.code).toBe("E_HOST_BUSY");
  });

  // Both are expected connection outcomes. Their messages distinguish a safe
  // retry from a request that may already have taken effect.
  it.each([
    {
      key: "HOST_UNREACHABLE" as const,
      expected: "E_HOST_UNREACHABLE",
      message: "WebSocket dial timed out after 10000ms",
    },
    {
      key: "HOST_REQUEST_OUTCOME_UNKNOWN" as const,
      expected: "E_HOST_REQUEST_OUTCOME_UNKNOWN",
      message:
        "traycer: WebSocket frame timed out after 15000ms - the request was sent and the host may have carried it out; check before sending it again.",
    },
  ])(
    "answers the caller with $expected without capturing it as a defect",
    async ({ key, expected, message }) => {
      const { CLI_ERROR_CODES, CliError } = await import("../errors");

      await runThrowing(
        new CliError({
          code: CLI_ERROR_CODES[key],
          message,
          details: null,
          exitCode: 1,
        }),
      );

      expect(sentryMocks.captureException).not.toHaveBeenCalled();
      expect(sentryMocks.addBreadcrumb).toHaveBeenCalledTimes(1);
      const crumb = sentryMocks.addBreadcrumb.mock.calls[0][0] as Breadcrumb;
      expect(crumb.category).toBe("cli");
      expect(crumb.data.code).toBe(expected);

      const terminal = terminalEnvelope();
      expect(terminal?.status).toBe("error");
      const reported = terminal?.error as Record<string, unknown>;
      expect(reported.code).toBe(expected);
      // The guidance the caller acts on travels on the envelope, not only in
      // the human line.
      expect(reported.message).toBe(message);
      expect(process.exitCode).toBe(1);
    },
  );

  it("captures a code that means the machine is broken", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: "extract failed",
      details: null,
      exitCode: 1,
    });

    await runThrowing(err);

    expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMocks.captureException).toHaveBeenCalledWith(err, {
      extra: { repeatsSinceLastReport: 0 },
    });
    expect(sentryMocks.addBreadcrumb).not.toHaveBeenCalled();
  });

  it("captures a plain Error, which classifies as UNEXPECTED", async () => {
    const err = new Error("boom");

    await runThrowing(err);

    expect(sentryMocks.captureException).toHaveBeenCalledWith(err, {
      extra: { repeatsSinceLastReport: 0 },
    });
    expect((terminalEnvelope()?.error as Record<string, unknown>).code).toBe(
      "E_UNEXPECTED",
    );
  });

  it.each([
    ["267009", "running"],
    ["0", "zero"],
    ["-2147020576", "refused"],
    ["0x800710E0", "refused"],
    [null, "unavailable"],
    ["private command --argument", "other"],
  ] as const)(
    "reports only fixed Windows start fields for %s",
    async (lastResult, kind) => {
      const { WindowsStartEvidenceTimeout } =
        await import("../../service/windows-start-evidence");
      const err = new WindowsStartEvidenceTimeout(
        "private task",
        lastResult,
        15_000,
      );
      await runThrowing(err);
      expect(sentryMocks.captureException).toHaveBeenCalledWith(err, {
        extra: { repeatsSinceLastReport: 0 },
        tags: {
          windows_start_result: kind,
          windows_start_evidence: "none",
          windows_start_grant: "absent",
          windows_start_retry: "none",
          windows_start_readiness: "unchecked",
        },
      });
    },
  );

  it.each([
    { override: {}, valid: true },
    { override: { command: "host ensure --user Alice" }, valid: false },
    { override: { ancestryCause: "C:\\Users\\Alice" }, valid: false },
    { override: { job: "shell.exe" }, valid: false },
  ])(
    "reports only closed Windows handoff tags ($override)",
    async ({ override, valid }) => {
      const { CLI_ERROR_CODES, CliError } = await import("../errors");
      const err = new CliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "Run the command from a terminal outside Traycer.",
        details: {
          reason: "windows-host-ancestry",
          command: "host ensure",
          ancestryCause: "missing-parent",
          job: "in-job",
          ...override,
        },
        exitCode: 1,
      });
      repeatGateMocks.recordCliFailureForSentry.mockResolvedValue({
        kind: "report",
        repeatsSinceLastReport: 114,
      });
      await runThrowing(err);
      expect(repeatGateMocks.recordCliFailureForSentry).toHaveBeenCalledWith(
        config.environment,
        cliSentryRepeatKey(err.code, err, err.message),
        defaultRepeatGateIo,
      );
      const extra = { repeatsSinceLastReport: 114 };
      expect(sentryMocks.captureException).toHaveBeenCalledWith(
        err,
        valid
          ? {
              extra,
              tags: {
                windows_handoff_command: "host ensure",
                windows_handoff_cause: "missing-parent",
                windows_handoff_job: "in-job",
              },
            }
          : { extra },
      );
    },
  );

  it("tags a host-start acknowledgement timeout with its closed-set evidence", async () => {
    const { SpawnAcknowledgementTimeoutError } =
      await import("@traycer-clients/shared/host-start-adoption/spawn-acknowledgement-error");
    const err = new SpawnAcknowledgementTimeoutError();
    err.attachProof("pending-ours");
    err.attachSupervisorEvidence("none", "crashed");

    await runThrowing(err);

    expect(sentryMocks.captureException).toHaveBeenCalledWith(err, {
      extra: { repeatsSinceLastReport: 0 },
      tags: {
        spawn_ack_proof: "pending-ours",
        spawn_ack_supervisor: "none",
        spawn_ack_marker: "crashed",
      },
    });
  });

  it("captures a non-Error throw", async () => {
    await runThrowing("just a string");

    expect(sentryMocks.captureException).toHaveBeenCalledWith("just a string", {
      extra: { repeatsSinceLastReport: 0 },
    });
    expect((terminalEnvelope()?.error as Record<string, unknown>).code).toBe(
      "E_UNEXPECTED",
    );
  });

  it("does not capture, and does not consult the repeat gate, when there is no live Sentry client", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    sentryMocks.getClient.mockReturnValue(undefined);
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: "extract failed",
      details: null,
      exitCode: 1,
    });

    await runThrowing(err);

    expect(repeatGateMocks.recordCliFailureForSentry).not.toHaveBeenCalled();
    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    expect(sentryMocks.addBreadcrumb).not.toHaveBeenCalled();
  });

  it("leaves a repeat breadcrumb instead of capturing when the gate says suppress", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    repeatGateMocks.recordCliFailureForSentry.mockResolvedValue({
      kind: "suppress",
      repeatsInWindow: 4,
    });
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: "extract failed",
      details: null,
      exitCode: 1,
    });

    await runThrowing(err);

    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    expect(sentryMocks.addBreadcrumb).toHaveBeenCalledTimes(1);
    const crumb = sentryMocks.addBreadcrumb.mock.calls[0][0] as Breadcrumb;
    expect(crumb.category).toBe("cli");
    expect(crumb.message).toBe(
      "CLI command failure repeated inside the report window",
    );
    expect(crumb.data.code).toBe("E_HOST_INSTALL_FAILED");
    expect(crumb.data.repeatsInWindow).toBe(4);
  });

  it("captures with the gate's repeatsSinceLastReport count when the gate says report", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    repeatGateMocks.recordCliFailureForSentry.mockResolvedValue({
      kind: "report",
      repeatsSinceLastReport: 3,
    });
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: "extract failed",
      details: null,
      exitCode: 1,
    });

    await runThrowing(err);

    expect(sentryMocks.captureException).toHaveBeenCalledWith(err, {
      extra: { repeatsSinceLastReport: 3 },
    });
    expect(sentryMocks.addBreadcrumb).not.toHaveBeenCalled();
  });

  it("never consults the repeat gate for an expected code", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");

    await runThrowing(
      new CliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "host is busy",
        details: null,
        exitCode: 1,
      }),
    );

    expect(repeatGateMocks.recordCliFailureForSentry).not.toHaveBeenCalled();
  });

  it("calls the gate with exactly (runtime.environment, the real cliSentryRepeatKey, defaultRepeatGateIo)", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: "extract failed",
      details: null,
      exitCode: 1,
    });

    await runThrowing(err);

    expect(repeatGateMocks.recordCliFailureForSentry).toHaveBeenCalledTimes(1);
    expect(repeatGateMocks.recordCliFailureForSentry).toHaveBeenCalledWith(
      config.environment,
      cliSentryRepeatKey(err.code, err, err.message),
      defaultRepeatGateIo,
    );
  });

  // Only NDJSON ordering is observable here. The file logger uses
  // appendFileSync, and neither it nor the filesystem is mocked.
  it("emits the error envelope before consulting the repeat gate", async () => {
    const { CLI_ERROR_CODES, CliError } = await import("../errors");
    const err = new CliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: "extract failed",
      details: null,
      exitCode: 1,
    });

    await runThrowing(err);

    // `stdoutChunks` is populated, in call order, by the SAME spy whose
    // `invocationCallOrder` this compares against - so this index locates
    // the exact stdout.write call that carried the error envelope.
    const errorEnvelopeCallIndex = stdoutChunks.findIndex((chunk) =>
      chunk.includes('"status":"error"'),
    );
    expect(errorEnvelopeCallIndex).toBeGreaterThanOrEqual(0);
    const errorEnvelopeCallOrder =
      stdoutWriteSpy.mock.invocationCallOrder[errorEnvelopeCallIndex];
    const gateCallOrder =
      repeatGateMocks.recordCliFailureForSentry.mock.invocationCallOrder[0];

    expect(errorEnvelopeCallOrder).toBeLessThan(gateCallOrder);
  });

  const MISSING_PROFILE_SENTENCE =
    "That profile no longer exists. Choose a profile.";
  type ProfileSelectionOutputCase =
    | {
        readonly kind: "human";
        readonly wireCode: "RPC_ERROR" | "removed-by-person";
        readonly output: "tty" | "piped";
        readonly tty: boolean;
        readonly expected: string;
      }
    | {
        readonly kind: "json";
        readonly wireCode: "RPC_ERROR" | "removed-by-person";
        readonly output: "json";
        readonly tty: boolean;
      };
  const profileSelectionOutputCases: ReadonlyArray<ProfileSelectionOutputCase> =
    [
      {
        kind: "human",
        wireCode: "RPC_ERROR",
        tty: true,
        output: "tty",
        expected:
          'error: traycer: No profile "work" is registered for provider "claude-code".\n',
      },
      {
        kind: "human",
        wireCode: "RPC_ERROR",
        tty: false,
        output: "piped",
        expected:
          'error: traycer: No profile "work" is registered for provider "claude-code". [code=E_INVALID_ARGUMENT]\n',
      },
      {
        kind: "json",
        wireCode: "RPC_ERROR",
        tty: false,
        output: "json",
      },
      {
        kind: "human",
        wireCode: "removed-by-person",
        tty: true,
        output: "tty",
        expected: `error: traycer: ${MISSING_PROFILE_SENTENCE}\n`,
      },
      {
        kind: "human",
        wireCode: "removed-by-person",
        tty: false,
        output: "piped",
        expected: `error: traycer: ${MISSING_PROFILE_SENTENCE} [code=E_INVALID_ARGUMENT]\n`,
      },
      {
        kind: "json",
        wireCode: "removed-by-person",
        tty: false,
        output: "json",
      },
    ];
  it.each(profileSelectionOutputCases)(
    "prints the profile-selection refusal for $wireCode on $output",
    async (testCase) => {
      const message =
        'No profile "work" is registered for provider "claude-code".';
      Object.defineProperty(process.stderr, "isTTY", {
        value: testCase.tty,
        configurable: true,
      });

      await runMappedHostRpcError(
        testCase.wireCode,
        message,
        testCase.kind === "json",
        "agent.list",
      );

      expect(process.exitCode).toBe(1);
      if (testCase.kind === "json") {
        const terminal = terminalEnvelope();
        expect(terminal).not.toBeNull();
        if (terminal === null)
          throw new Error("expected the terminal envelope");
        expect(stdoutChunks.join("")).toBe(
          `${JSON.stringify({
            type: "result",
            status: "error",
            error: {
              code: "E_INVALID_ARGUMENT",
              message: `traycer: ${
                testCase.wireCode === "removed-by-person"
                  ? MISSING_PROFILE_SENTENCE
                  : message
              }`,
              details: null,
            },
            timestamp: terminal.timestamp,
          })}\n`,
        );
        expect(stderrChunks.join("")).toBe("");
      } else {
        expect(stderrChunks.join("")).toBe(testCase.expected);
      }
    },
  );

  it("prints removed-by-person as the missing-profile sentence whatever the message, without capturing it", async () => {
    Object.defineProperty(process.stderr, "isTTY", {
      value: false,
      configurable: true,
    });

    await runMappedHostRpcError(
      "removed-by-person",
      'No profile "p-1" is registered for provider "claude".',
      false,
      "agent.list",
    );

    expect(stderrChunks.join("")).toBe(
      `error: traycer: ${MISSING_PROFILE_SENTENCE} [code=E_INVALID_ARGUMENT]\n`,
    );
    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it("maps PROFILE_NOT_READY to E_PROFILE_NOT_READY with the host's sentence, without capturing it", async () => {
    const message =
      "The selected provider profile is not ready yet. Try again shortly.";

    await runMappedHostRpcError(
      "PROFILE_NOT_READY",
      message,
      true,
      "agent.list",
    );

    expect(sentryMocks.captureException).not.toHaveBeenCalled();
    const reported = terminalEnvelope()?.error as Record<string, unknown>;
    expect(reported.code).toBe("E_PROFILE_NOT_READY");
    expect(reported.message).toBe(`traycer: ${message}`);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    {
      code: "PROFILE_NOT_FOUND" as const,
      message: "That profile no longer exists. Choose a profile.",
    },
    {
      code: "PROFILE_DISABLED" as const,
      message: "Profile disabled — enable it or choose another profile",
    },
    {
      code: "PROFILE_NOT_INHERITED" as const,
      message:
        "The source account could not be inherited on this computer. Select a profile explicitly.",
    },
  ])(
    "maps $code to E_INVALID_ARGUMENT with the host's sentence, without capturing it",
    async ({ code, message }) => {
      await runMappedHostRpcError(code, message, true, "agent.list");

      expect(sentryMocks.captureException).not.toHaveBeenCalled();
      const reported = terminalEnvelope()?.error as Record<string, unknown>;
      expect(reported.code).toBe("E_INVALID_ARGUMENT");
      expect(reported.message).toBe(`traycer: ${message}`);
      expect(process.exitCode).toBe(1);
    },
  );
});
