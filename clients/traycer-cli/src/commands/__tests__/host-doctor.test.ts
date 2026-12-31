import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import {
  acquireLock,
  type LockHandle,
} from "@traycer-clients/shared/host-lock/cross-process-lock";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { CommandContext } from "../../runner/runner";
import type { RuntimeContext } from "../../runner/runtime";
import { noopLogger } from "../../logger";
import type { DoctorIssueCode, DoctorResult } from "../../doctor";
import type { HostDoctorIssue } from "@traycer/protocol/host/maintenance";
import type { HostLifecycleSnapshot } from "../../host/lifecycle-snapshot";
import { config } from "../../config";
import { hostDoctorLeasePath, hostHomeDir } from "../../store/paths";

// `hostDoctorCommand` (`../host-doctor.ts`) is a thin wrapper: it calls
// `runDoctor` and renders `DoctorResult` (issues + the lifecycle facts) as
// human text. `runDoctor` itself is exercised end-to-end by
// `src/doctor/__tests__/engine-*.test.ts`; this file pins the command's own
// contract - the human report always carries the "Lifecycle" section the
// engine's facts are rendered into, and it names a corrupt policy file as
// corrupt - the same way `host-status-observational.test.ts` mocks
// `readHostLifecycleSnapshot` rather than re-deriving a `DoctorResult` from
// scratch.

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// HOME is redirected to a private temp dir BEFORE anything reads it:
// `store/paths` binds `homedir()` at module load, so without this the suite
// would resolve this machine's REAL `~/.traycer`.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-host-doctor-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

const mocks = vi.hoisted(() => ({
  runDoctorMock: vi.fn(),
  readHostPidMetadataMock: vi.fn(),
  callHostRpcMock: vi.fn(),
  readPreviousAccountMock: vi.fn(),
  holdProbeMock: vi.fn(),
}));

vi.mock("../../host/previous-account-probe", () => ({
  previousAccountHoldMayBePresent: mocks.holdProbeMock,
}));

vi.mock("../../host/previous-account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/previous-account")>()),
  readPreviousAccount: mocks.readPreviousAccountMock,
}));

vi.mock("../../store/process-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/process-identity")>();
  return { ...actual, matchLiveProcessStartIdentity: () => "same" };
});

vi.mock("../../host/pid-metadata", async () => {
  const actual = await vi.importActual<
    typeof import("../../host/pid-metadata")
  >("../../host/pid-metadata");
  return {
    ...actual,
    readHostPidMetadata: mocks.readHostPidMetadataMock,
    publishedHostProcessGone: () => false,
  };
});

vi.mock("../../internal/host-rpc", async () => {
  const actual = await vi.importActual<
    typeof import("../../internal/host-rpc")
  >("../../internal/host-rpc");
  return { ...actual, callHostRpcWithDispatch: mocks.callHostRpcMock };
});

vi.mock("../../doctor", async () => {
  const actual =
    await vi.importActual<typeof import("../../doctor")>("../../doctor");
  return {
    ...actual,
    runDoctor: mocks.runDoctorMock,
  };
});

import { hostDoctorCommand } from "../host-doctor";

function makeRuntime(): RuntimeContext {
  return {
    json: false,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: "production",
    logger: noopLogger,
  };
}

function makeCtx(): CommandContext {
  return {
    runtime: makeRuntime(),
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

const quietLifecycleSnapshot: HostLifecycleSnapshot = {
  policy: {
    state: "absent",
    mode: "background",
    rev: null,
    updatedAt: null,
    updatedBy: null,
    path: "/tmp/lifecycle-policy.json",
  },
  presence: {
    state: "absent",
    pid: null,
    onExit: null,
    policyRev: null,
    liveness: null,
  },
  supervisor: {
    state: "absent",
    pid: null,
    cliVersion: null,
    capabilities: [],
    liveness: null,
    enforcesLifecyclePolicy: false,
  },
  run: null,
  owner: { kind: "unknown" },
};

function doctorResult(overrides: Partial<DoctorResult>): DoctorResult {
  return {
    issues: [],
    lifecycle: quietLifecycleSnapshot,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.holdProbeMock.mockReset().mockResolvedValue(false);
  mocks.readPreviousAccountMock.mockReset();
  mocks.readPreviousAccountMock.mockResolvedValue({ held: false });
  vi.clearAllMocks();
  mocks.runDoctorMock.mockResolvedValue(doctorResult({}));
  mocks.readHostPidMetadataMock.mockResolvedValue(null);
  mocks.callHostRpcMock.mockRejectedValue(new Error("no host"));
  mkdirSync(hostHomeDir(config.environment), { recursive: true });
  rmSync(hostDoctorLeasePath(config.environment), { force: true });
});

describe("hostDoctorCommand human output", () => {
  it("includes the 'Lifecycle' section even with no issues", async () => {
    const result = await hostDoctorCommand(makeCtx());

    expect(result.human).toContain("Lifecycle:");
    expect(result.human).toContain("Lifecycle mode");
    expect(result.exitCode).toBe(0);
  });

  it("names a corrupt lifecycle policy file as corrupt in the report", async () => {
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({
        issues: [
          {
            code: "HOST_LIFECYCLE_POLICY_UNREADABLE",
            severity: "warning",
            title: "Host lifecycle policy file is corrupt",
            message:
              "/tmp/lifecycle-policy.json is not a valid lifecycle policy, so the host runs in Background mode.",
            fixAction: null,
            terminalCommand: "traycer host lifecycle set background",
            details: { path: "/tmp/lifecycle-policy.json", state: "invalid" },
          },
        ],
        lifecycle: {
          ...quietLifecycleSnapshot,
          policy: {
            ...quietLifecycleSnapshot.policy,
            state: "invalid",
            path: "/tmp/lifecycle-policy.json",
          },
        },
      }),
    );

    const result = await hostDoctorCommand(makeCtx());

    expect(result.human).toContain("Lifecycle:");
    // Pins the Lifecycle row's OWN rendered text (lifecycle-snapshot.ts
    // describePolicy's "invalid" branch), not just the substring "corrupt" -
    // which the injected issue's title also contains and would satisfy even
    // if this row stopped naming the policy file corrupt.
    expect(result.human).toContain("Lifecycle mode");
    expect(result.human).toContain(
      "(the policy file is corrupt and reads as background)",
    );
    // Also surfaced as a top-level issue, not just folded into the facts.
    expect(result.human).toContain("HOST_LIFECYCLE_POLICY_UNREADABLE");
    expect(result.exitCode).toBe(0);
  });

  it("exits non-zero when an issue is error or fatal severity", async () => {
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({
        issues: [
          {
            code: "HOST_NOT_INSTALLED",
            severity: "error",
            title: "Host not installed",
            message: "No host is installed.",
            fixAction: "host-install-latest",
            terminalCommand: "traycer host install",
            details: null,
          },
        ],
      }),
    );

    const result = await hostDoctorCommand(makeCtx());

    expect(result.exitCode).toBe(1);
  });
});

const LOCAL_ONLY_NOTICE =
  "Checked on this machine only; problems only the running host can see may be missing.";

// The host's own limit on the doctor run it answers `host.doctor` with
// (`MAX_HOST_CLI_RUNTIME_MS` in the host's maintenance resolvers).
const HOST_DOCTOR_RUN_CAP_MS = 60_000;

function issue(
  code: DoctorIssueCode,
  severity: HostDoctorIssue["severity"],
): DoctorResult["issues"][number] {
  return { ...hostIssue(code, severity), code };
}

function hostIssue(
  code: string,
  severity: HostDoctorIssue["severity"],
): HostDoctorIssue {
  return {
    code,
    severity,
    title: `title of ${code}`,
    message: `message of ${code}`,
    fixAction: null,
    terminalCommand: null,
    details: null,
  };
}

function firstLine(human: string | null): string | undefined {
  return human?.split("\n")[0];
}

function hostMetadata(pid: number) {
  return {
    pid,
    hostId: "host-1",
    version: "1.0.0",
    websocketUrl: "ws://127.0.0.1:1",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: null,
  };
}

function hostOk(issues: readonly HostDoctorIssue[]) {
  return { status: "ok", issues, triviallyGreenIssueCodes: [] };
}

function hostNotYet(): RetryableTransportError {
  return new RetryableTransportError({
    code: "RPC_ERROR",
    message: "not yet, try again",
    requestId: "host-doctor-not-yet",
    method: "host.doctor",
    fatalDetails: {
      code: "RPC_ERROR",
      reason: "not yet, try again",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
    },
    replaySafetyFromKey: false,
  });
}

const otherHostPid = process.ppid + 1;

describe("hostDoctorCommand asks the running host", () => {
  beforeEach(() => {
    mocks.readHostPidMetadataMock.mockResolvedValue(hostMetadata(otherHostPid));
  });

  it("shows the previous account hold for the newly signed-in owner", async () => {
    mocks.holdProbeMock.mockResolvedValue(true);
    const actual = await vi.importActual<
      typeof import("../../host/previous-account")
    >("../../host/previous-account");
    mocks.readPreviousAccountMock.mockImplementation(
      actual.readPreviousAccount,
    );
    const offer = new HostRpcError({
      code: "UNAUTHORIZED",
      message: "Owner sign-in required",
      requestId: "doctor-owner-offer",
      method: "host.doctor",
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: "Owner sign-in required",
        doorReason: "owner_sign_in",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    mocks.callHostRpcMock.mockImplementation((method: string) =>
      method === "host.previousAccount.read"
        ? Promise.resolve({
            held: true,
            planRef: "doctor-plan",
            settings: [{ providerId: "claude-code", count: 2 }],
            signIns: 1,
          })
        : Promise.reject(offer),
    );
    const result = await hostDoctorCommand(makeCtx());
    expect(result.human).toContain("PREVIOUS_ACCOUNT_SETTINGS");
    expect(result.human).toContain("traycer host remove-previous");
    expect(mocks.readPreviousAccountMock).toHaveBeenCalledOnce();
    expect(mocks.callHostRpcMock.mock.calls.map(([method]) => method)).toEqual([
      "host.doctor",
      "host.previousAccount.read",
    ]);
  });

  it("does not read previous account settings when a failed doctor probe finds no hold", async () => {
    mocks.callHostRpcMock.mockRejectedValue(new Error("host unavailable"));
    mocks.holdProbeMock.mockResolvedValue(false);
    const result = await hostDoctorCommand(makeCtx());
    expect(result.data).toMatchObject({ localOnly: true });
    expect(mocks.holdProbeMock).toHaveBeenCalledOnce();
    expect(mocks.readPreviousAccountMock).not.toHaveBeenCalled();
  });

  it("does not read previous account settings when the host doctor succeeds", async () => {
    mocks.callHostRpcMock.mockResolvedValue({
      status: "ok",
      issues: [],
      triviallyGreenIssueCodes: [],
    });
    await hostDoctorCommand(makeCtx());
    expect(mocks.readPreviousAccountMock).not.toHaveBeenCalled();
  });

  it("shows the team's confirmed refusal without personal login advice", async () => {
    mocks.callHostRpcMock.mockResolvedValue(
      hostOk([
        {
          code: "HOST_CREDENTIAL_REJECTIONS_OBSERVED",
          severity: "warning",
          title: "Cloud is refusing this host's credential",
          message:
            "This team computer's authorization was refused. Check this computer in the app.",
          fixAction: null,
          terminalCommand: null,
          details: null,
        },
      ]),
    );
    const result = await hostDoctorCommand(makeCtx());
    expect(result.human).toContain(
      "This team computer's authorization was refused. Check this computer in the app.",
    );
    expect(result.human).not.toContain("traycer login");
  });

  it("keeps a local managed protocol-skew finding when the host doctor RPC is incompatible", async () => {
    const protocolIssue = {
      ...issue("HOST_RPC_INCOMPATIBLE", "error"),
      title: "Host/CLI protocol mismatch",
      message:
        "The managed host is reachable but its RPC protocol is incompatible with this client.",
    };
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({ issues: [protocolIssue] }),
    );
    mocks.callHostRpcMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.HOST_INCOMPATIBLE,
        message: "host doctor protocol mismatch",
        details: null,
        exitCode: 1,
      }),
    );

    const result = await hostDoctorCommand(makeCtx());

    expect(result.data).toEqual({
      issues: [protocolIssue],
      lifecycle: quietLifecycleSnapshot,
      localOnly: true,
    });
    expect(result.human).toContain("HOST_RPC_INCOMPATIBLE");
    expect(result.human).toContain("RPC protocol is incompatible");
    expect(result.human).not.toContain("traycer login");
    expect(result.exitCode).toBe(1);
  });

  it("reports an error only the host knows, with the local lifecycle and no notice", async () => {
    const lifecycle: HostLifecycleSnapshot = {
      ...quietLifecycleSnapshot,
      policy: { ...quietLifecycleSnapshot.policy, mode: "linked" },
    };
    mocks.runDoctorMock.mockResolvedValue(doctorResult({ lifecycle }));
    const credentialIssue = hostIssue("HOST_CREDENTIAL_SAVE_FAILED", "error");
    mocks.callHostRpcMock.mockResolvedValue(hostOk([credentialIssue]));

    const result = await hostDoctorCommand(makeCtx());

    expect(mocks.callHostRpcMock).toHaveBeenCalledWith(
      "host.doctor",
      {},
      expect.objectContaining({ failFast: true }),
    );
    // The host caps its own doctor run at 60s before answering; a shorter
    // wait here would drop a healthy host's answer for the local verdict.
    expect(mocks.callHostRpcMock.mock.calls[0]?.[2]).toMatchObject({
      responseTimeoutMs: expect.toSatisfy(
        (ms: unknown) => typeof ms === "number" && ms > HOST_DOCTOR_RUN_CAP_MS,
      ),
    });
    expect(result.data).toEqual({
      issues: [credentialIssue],
      lifecycle,
      localOnly: false,
    });
    expect(result.human).toContain("HOST_CREDENTIAL_SAVE_FAILED");
    expect(result.human).not.toContain(LOCAL_ONLY_NOTICE);
    expect(result.exitCode).toBe(1);
  });

  it("reports this process's PATH check, not the host's", async () => {
    const shell = {
      ...issue("CLI_SHADOWED_ON_PATH", "warning"),
      message: "this shell's PATH",
    };
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({ issues: [issue("HOST_NOT_INSTALLED", "error"), shell] }),
    );
    const hostOnly = hostIssue("HOST_CREDENTIAL_SAVE_FAILED", "warning");
    const hostsPath = hostIssue("CLI_SHADOWED_ON_PATH", "warning");
    mocks.callHostRpcMock.mockResolvedValue(hostOk([hostOnly, hostsPath]));

    const result = await hostDoctorCommand(makeCtx());

    expect(result.data).toMatchObject({ issues: [hostOnly, shell] });
    expect(result.human).toContain("this shell's PATH");
    expect(result.human).not.toContain(hostsPath.message);
  });

  it("drops the host's PATH check when this process's PATH is clean", async () => {
    const hostOnly = hostIssue("HOST_CREDENTIAL_SAVE_FAILED", "warning");
    const hostsPath = hostIssue("CLI_SHADOWED_ON_PATH", "warning");
    mocks.callHostRpcMock.mockResolvedValue(hostOk([hostOnly, hostsPath]));

    const result = await hostDoctorCommand(makeCtx());

    expect(result.data).toMatchObject({ issues: [hostOnly] });
    expect(result.human).not.toContain("CLI_SHADOWED_ON_PATH");
  });

  it("lets the host's warning-only list replace a local error", async () => {
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({ issues: [issue("HOST_NOT_INSTALLED", "error")] }),
    );
    const credentialIssue = hostIssue("HOST_CREDENTIAL_MISSING", "warning");
    mocks.callHostRpcMock.mockResolvedValue(hostOk([credentialIssue]));

    const result = await hostDoctorCommand(makeCtx());

    expect(result.data).toMatchObject({ issues: [credentialIssue] });
    expect(result.human).not.toContain("HOST_NOT_INSTALLED");
    expect(result.human).not.toContain(LOCAL_ONLY_NOTICE);
    expect(result.exitCode).toBe(0);
  });

  const requestFailure = new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "socket closed",
    requestId: "r1",
    method: "host.doctor",
    fatalDetails: null,
  });
  const fallbacks: ReadonlyArray<{
    name: string;
    arrange: () => void;
  }> = [
    {
      name: "no host is running",
      arrange: () => mocks.readHostPidMetadataMock.mockResolvedValue(null),
    },
    {
      name: "the dial finds no host",
      arrange: () =>
        mocks.callHostRpcMock.mockRejectedValue(
          cliError({
            code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
            message: "not running",
            details: null,
            exitCode: 1,
          }),
        ),
    },
    {
      name: "the user is not signed in",
      arrange: () =>
        mocks.callHostRpcMock.mockRejectedValue(
          cliError({
            code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
            message: "sign in",
            details: null,
            exitCode: 1,
          }),
        ),
    },
    {
      name: "the transport fails",
      arrange: () => mocks.callHostRpcMock.mockRejectedValue(requestFailure),
    },
    {
      name: "the host does not support the method",
      arrange: () =>
        mocks.callHostRpcMock.mockRejectedValue(
          cliError({
            code: CLI_ERROR_CODES.HOST_UNSUPPORTED,
            message: "unsupported",
            details: null,
            exitCode: 1,
          }),
        ),
    },
    {
      name: "the host is incompatible",
      arrange: () =>
        mocks.callHostRpcMock.mockRejectedValue(
          cliError({
            code: CLI_ERROR_CODES.HOST_INCOMPATIBLE,
            message: "incompatible",
            details: null,
            exitCode: 1,
          }),
        ),
    },
    ...(["cli-unavailable", "cli-failed", "invalid-output"] as const).map(
      (status) => ({
        name: `the host reports ${status}`,
        arrange: () => mocks.callHostRpcMock.mockResolvedValue({ status }),
      }),
    ),
    {
      name: "the response fails the schema",
      arrange: () =>
        mocks.callHostRpcMock.mockResolvedValue({ status: "ok", issues: 7 }),
    },
    {
      name: "something unexpected is thrown",
      arrange: () => mocks.callHostRpcMock.mockRejectedValue(new Error("boom")),
    },
  ];

  it.each(fallbacks)(
    "reports the local verdict with the notice first when $name",
    async ({ arrange }) => {
      const localIssue = issue("HOST_NOT_INSTALLED", "error");
      mocks.runDoctorMock.mockResolvedValue(
        doctorResult({ issues: [localIssue] }),
      );
      arrange();

      const result = await hostDoctorCommand(makeCtx());

      expect(firstLine(result.human)).toBe(LOCAL_ONLY_NOTICE);
      expect(result.human).toContain("HOST_NOT_INSTALLED");
      expect(result.data).toEqual({
        issues: [localIssue],
        lifecycle: quietLifecycleSnapshot,
        localOnly: true,
      });
      expect(JSON.stringify(result.data)).not.toContain(LOCAL_ONLY_NOTICE);
      expect(result.exitCode).toBe(1);
    },
  );

  it("takes the exit code from local warnings on a fallback", async () => {
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({
        issues: [issue("HOST_LIFECYCLE_POLICY_UNREADABLE", "warning")],
      }),
    );

    const result = await hostDoctorCommand(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(firstLine(result.human)).toBe(LOCAL_ONLY_NOTICE);
  });

  it("never dials when this run is the host's own spawn", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(hostMetadata(process.ppid));
    mocks.callHostRpcMock.mockResolvedValue(
      hostOk([hostIssue("HOST_CREDENTIAL_SAVE_FAILED", "error")]),
    );
    const localIssue = issue("HOST_LIFECYCLE_POLICY_UNREADABLE", "warning");
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({ issues: [localIssue] }),
    );

    const result = await hostDoctorCommand(makeCtx());

    expect(mocks.callHostRpcMock).not.toHaveBeenCalled();
    expect(result.data).toEqual({
      issues: [localIssue],
      lifecycle: quietLifecycleSnapshot,
      localOnly: true,
    });
    expect(firstLine(result.human)).toBe(LOCAL_ONLY_NOTICE);
    expect(result.exitCode).toBe(0);
  });
});

describe("hostDoctorCommand lease", () => {
  const leasePath = (): string => hostDoctorLeasePath(config.environment);

  beforeEach(() => {
    mocks.readHostPidMetadataMock.mockResolvedValue(hostMetadata(otherHostPid));
    mocks.callHostRpcMock.mockResolvedValue(hostOk([]));
  });

  async function leaseIsFree(): Promise<boolean> {
    const outcome = await acquireLock({
      lockPath: leasePath(),
      reason: "probe",
      waitMs: 0,
      pollIntervalMs: 0,
    });
    if (outcome.kind === "busy") return false;
    await outcome.handle.release();
    return true;
  }

  it("does not dial while a live run holds the lease", async () => {
    const outcome = await acquireLock({
      lockPath: leasePath(),
      reason: "another-host-doctor",
      waitMs: 0,
      pollIntervalMs: 0,
    });
    if (outcome.kind === "busy") throw new Error("lease was not free");
    const held: LockHandle = outcome.handle;
    const localIssue = issue("HOST_NOT_INSTALLED", "error");
    mocks.runDoctorMock.mockResolvedValue(
      doctorResult({ issues: [localIssue] }),
    );
    try {
      const result = await hostDoctorCommand(makeCtx());

      expect(mocks.callHostRpcMock).not.toHaveBeenCalled();
      expect(firstLine(result.human)).toBe(LOCAL_ONLY_NOTICE);
      expect(result.data).toEqual({
        issues: [localIssue],
        lifecycle: quietLifecycleSnapshot,
        localOnly: true,
      });
    } finally {
      await held.release();
    }
  });

  it("takes over a lease left by a dead run and asks the host", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    const deadPid = child.pid;
    if (deadPid === undefined) throw new Error("child did not start");
    await new Promise((resolve) => child.once("exit", resolve));
    writeFileSync(
      leasePath(),
      JSON.stringify({
        pid: deadPid,
        reason: "host-doctor",
        startedAt: new Date().toISOString(),
        token: "dead-owner-token",
      }),
    );
    const hostReported = hostIssue("HOST_CREDENTIAL_MISSING", "warning");
    mocks.callHostRpcMock.mockResolvedValue(hostOk([hostReported]));

    const result = await hostDoctorCommand(makeCtx());

    expect(mocks.callHostRpcMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({ issues: [hostReported] });
    expect(result.human).not.toContain(LOCAL_ONLY_NOTICE);
  });

  it("releases the lease after a successful call", async () => {
    await hostDoctorCommand(makeCtx());

    expect(mocks.callHostRpcMock).toHaveBeenCalledTimes(1);
    expect(existsSync(leasePath())).toBe(false);
    await expect(leaseIsFree()).resolves.toBe(true);
  });

  it("retries a host-authored not-yet answer and uses the host report when it becomes ready", async () => {
    vi.useFakeTimers();
    try {
      let signalFirstCall = (): void => undefined;
      const firstCall = new Promise<void>((resolve) => {
        signalFirstCall = resolve;
      });
      const hostReported = hostIssue("HOST_CREDENTIAL_MISSING", "warning");
      mocks.callHostRpcMock
        .mockImplementationOnce(() => {
          signalFirstCall();
          return Promise.reject(hostNotYet());
        })
        .mockResolvedValue(hostOk([hostReported]));
      const pending = hostDoctorCommand(makeCtx());

      await firstCall;
      await vi.advanceTimersByTimeAsync(500);
      const result = await pending;

      expect(mocks.callHostRpcMock).toHaveBeenCalledTimes(2);
      expect(result.data).toMatchObject({ issues: [hostReported] });
      expect(result.human).not.toContain(LOCAL_ONLY_NOTICE);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the local-only report after the bounded not-yet retries", async () => {
    vi.useFakeTimers();
    try {
      let signalFirstCall = (): void => undefined;
      const firstCall = new Promise<void>((resolve) => {
        signalFirstCall = resolve;
      });
      const localIssue = issue("HOST_NOT_INSTALLED", "warning");
      mocks.runDoctorMock.mockResolvedValue(
        doctorResult({ issues: [localIssue] }),
      );
      mocks.callHostRpcMock.mockImplementation(() => {
        signalFirstCall();
        return Promise.reject(hostNotYet());
      });
      const pending = hostDoctorCommand(makeCtx());

      await firstCall;
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(mocks.callHostRpcMock).toHaveBeenCalledTimes(10);
      expect(firstLine(result.human)).toBe(LOCAL_ONLY_NOTICE);
      expect(result.data).toEqual({
        issues: [localIssue],
        lifecycle: quietLifecycleSnapshot,
        localOnly: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the lease after a failed call", async () => {
    mocks.callHostRpcMock.mockRejectedValue(new Error("timed out"));

    const result = await hostDoctorCommand(makeCtx());

    expect(firstLine(result.human)).toBe(LOCAL_ONLY_NOTICE);
    expect(existsSync(leasePath())).toBe(false);
    await expect(leaseIsFree()).resolves.toBe(true);
  });
});

describe("serving state", () => {
  it("reports an owner-confirmation hold when the host refuses RPC", async () => {
    const metadata = {
      pid: process.pid,
      hostId: "host-1",
      version: "1",
      websocketUrl: "ws://127.0.0.1:9876",
      startedAt: "2026-08-01T00:00:00.000Z",
      processStartIdentity: "linux:test 123",
      processStartIdentityRead: "present",
      layer0: null,
      layer0Slot: null,
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
    mkdirSync(hostHomeDir("production"), { recursive: true });
    writeFileSync(
      join(
        hostHomeDir("production"),
        `serving-state.${metadata.pid}.${createHash("sha256")
          .update(metadata.processStartIdentity ?? "")
          .digest("hex")}.json`,
      ),
      JSON.stringify({
        version: 1,
        pid: metadata.pid,
        processStartIdentity: metadata.processStartIdentity,
        state: "not_serving",
        reason: "owner_unconfirmed",
        since: "2026-08-01T00:00:00.000Z",
      }),
    );
    const result = await hostDoctorCommand(makeCtx());
    expect(result.human).toContain("because its owner could not be confirmed.");
  });
});

describe("host serving record states", () => {
  function writeNotServingRecord(reason: string): void {
    const metadata = {
      pid: process.pid,
      hostId: "host-1",
      version: "1",
      websocketUrl: "ws://127.0.0.1:9876",
      startedAt: "2026-08-01T00:00:00.000Z",
      processStartIdentity: "linux:test 123",
      processStartIdentityRead: "present",
      layer0: null,
      layer0Slot: null,
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
    mkdirSync(hostHomeDir("production"), { recursive: true });
    writeFileSync(
      join(
        hostHomeDir("production"),
        `serving-state.${metadata.pid}.${createHash("sha256")
          .update(metadata.processStartIdentity ?? "")
          .digest("hex")}.json`,
      ),
      JSON.stringify({
        version: 1,
        pid: metadata.pid,
        processStartIdentity: metadata.processStartIdentity,
        state: "not_serving",
        reason,
        since: "2026-08-01T00:00:00.000Z",
      }),
    );
  }

  it.each([
    ["owner_change", "while it changes owners. Check again shortly."],
    ["owner_unconfirmed", "because its owner could not be confirmed."],
    ["restarting", "because it is restarting. Check again shortly."],
    [
      "previous_account_settings",
      "because the previous account's settings are still here. Remove them in the app, or run `traycer host remove-previous`.",
    ],
  ])("reports %s", async (reason, message) => {
    writeNotServingRecord(reason);
    const result = await hostDoctorCommand(makeCtx());
    expect(result.human).toContain(message);
  });

  it("says the previous account hold's own words on a held computer, not the record's", async () => {
    writeNotServingRecord("previous_account_settings");
    mocks.holdProbeMock.mockResolvedValue(true);
    mocks.readPreviousAccountMock.mockResolvedValue({
      held: true,
      planRef: "doctor-plan",
      settings: [{ providerId: "claude-code", count: 2 }],
      signIns: 1,
    });
    const result = await hostDoctorCommand(makeCtx());
    expect(result.human).toContain("✗ PREVIOUS_ACCOUNT_SETTINGS");
    expect(result.human).toContain("Fix: traycer host remove-previous");
    expect(result.human).not.toContain("has not been serving");
    expect(result.exitCode).toBe(1);
  });

  it("does not print the previous account's sentence after a hold read that answers not held", async () => {
    writeNotServingRecord("previous_account_settings");
    mocks.holdProbeMock.mockResolvedValue(true);
    mocks.readPreviousAccountMock.mockResolvedValue({ held: false });
    const result = await hostDoctorCommand(makeCtx());
    expect(mocks.readPreviousAccountMock).toHaveBeenCalledOnce();
    expect(result.human).not.toContain("has not been serving");
    expect(result.human).not.toContain("PREVIOUS_ACCOUNT_SETTINGS");
  });

  it("still prints another reason after a hold read that answers not held", async () => {
    writeNotServingRecord("restarting");
    mocks.holdProbeMock.mockResolvedValue(true);
    mocks.readPreviousAccountMock.mockResolvedValue({ held: false });
    const result = await hostDoctorCommand(makeCtx());
    expect(mocks.readPreviousAccountMock).toHaveBeenCalledOnce();
    expect(result.human).toContain(
      "because it is restarting. Check again shortly.",
    );
  });
});

it("reports the team refusal from the local record when RPC is refused", async () => {
  const metadata = {
    pid: process.pid,
    hostId: "host-1",
    version: "1",
    websocketUrl: "ws://127.0.0.1:9876",
    startedAt: "2026-08-01T00:00:00.000Z",
    processStartIdentity: "linux:test 123",
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
  };
  mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
  mkdirSync(hostHomeDir("production"), { recursive: true });
  writeFileSync(
    join(
      hostHomeDir("production"),
      `serving-state.${metadata.pid}.${createHash("sha256")
        .update(metadata.processStartIdentity ?? "")
        .digest("hex")}.json`,
    ),
    JSON.stringify({
      version: 1,
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      state: "serving",
      reason: "team_authorization_refused",
      validUntil: "2100-01-01T00:00:00.000Z",
      since: "2026-08-01T00:00:00.000Z",
    }),
  );
  const result = await hostDoctorCommand(makeCtx());
  expect(result.human).toContain(
    "This team computer's authorization was refused. Check this computer in the app.",
  );
  expect(result.human).not.toContain("traycer login");
});

it("reports the existing personal warning from the local record when RPC is refused", async () => {
  const metadata = {
    pid: process.pid,
    hostId: "host-1",
    version: "1",
    websocketUrl: "ws://127.0.0.1:9876",
    startedAt: "2026-08-01T00:00:00.000Z",
    processStartIdentity: "linux:test 123",
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
  };
  mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
  mkdirSync(hostHomeDir("production"), { recursive: true });
  writeFileSync(
    join(
      hostHomeDir("production"),
      `serving-state.${metadata.pid}.${createHash("sha256")
        .update(metadata.processStartIdentity ?? "")
        .digest("hex")}.json`,
    ),
    JSON.stringify({
      version: 1,
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      state: "serving",
      reason: "personal_authorization_refused",
      validUntil: "2100-01-01T00:00:00.000Z",
      since: "2026-08-01T00:00:00.000Z",
    }),
  );
  const result = await hostDoctorCommand(makeCtx());
  expect(result.human).toContain(
    "The cloud has recently rejected this host's own delegated credential and a refresh has not yet been confirmed accepted.",
  );
  expect(result.human).toContain("fix:  traycer login");
});

it("uses the host's answer over an older local not-serving record", async () => {
  const metadata = {
    pid: process.pid,
    hostId: "host-1",
    version: "1",
    websocketUrl: "ws://127.0.0.1:9876",
    startedAt: "2026-08-01T00:00:00.000Z",
    processStartIdentity: "linux:test 123",
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
  };
  mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
  mocks.callHostRpcMock.mockResolvedValue(hostOk([]));
  mkdirSync(hostHomeDir("production"), { recursive: true });
  writeFileSync(
    join(
      hostHomeDir("production"),
      `serving-state.${metadata.pid}.${createHash("sha256")
        .update(metadata.processStartIdentity ?? "")
        .digest("hex")}.json`,
    ),
    JSON.stringify({
      version: 1,
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      state: "not_serving",
      reason: "owner_change",
      since: "2026-08-01T00:00:00.000Z",
    }),
  );
  const result = await hostDoctorCommand(makeCtx());
  expect(result.human).not.toContain("while it changes owners");
});

it("does not report an expired refusal from the local record", async () => {
  const metadata = {
    pid: process.pid,
    hostId: "host-1",
    version: "1",
    websocketUrl: "ws://127.0.0.1:9876",
    startedAt: "2026-08-01T00:00:00.000Z",
    processStartIdentity: "linux:test 123",
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
  };
  mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
  mkdirSync(hostHomeDir("production"), { recursive: true });
  writeFileSync(
    join(
      hostHomeDir("production"),
      `serving-state.${metadata.pid}.${createHash("sha256")
        .update(metadata.processStartIdentity ?? "")
        .digest("hex")}.json`,
    ),
    JSON.stringify({
      version: 1,
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      state: "serving",
      reason: "team_authorization_refused",
      since: "2026-08-01T00:00:00.000Z",
      validUntil: "2001-01-01T00:00:00.000Z",
    }),
  );
  const result = await hostDoctorCommand(makeCtx());
  expect(result.human).not.toContain(
    "This team computer's authorization was refused",
  );
  expect(result.human).toContain("Checked on this machine only");
});
