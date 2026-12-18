import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DoctorResult } from "../issues";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  HostRequestAuthority,
  HostRequestOptions,
  IHostMessenger,
} from "../../../../shared/host-transport/host-messenger";
// Loads the doctor's module graph while this file is collected, outside every
// test's time budget: on a cold machine that first load alone outlasts it.
// Each test still evaluates its own copy after `vi.resetModules()`.
import "../engine";

// The kernel accepts TCP while a host's main thread may be unable to answer
// RPC. A client timeout alone cannot establish that restarting it is safe.

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
let workHome: string;
let server: Server;
const sockets: Socket[] = [];
let port = 0;

beforeEach(async () => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-doctor-hung-test-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
  // Accepts and stays silent, as the wedged host's listener does.
  server = createServer((socket) => {
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : 0;
});

afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets.splice(0)) socket.destroy();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  if (ORIGINAL_HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = ORIGINAL_HOME;
  }
  if (ORIGINAL_USERPROFILE === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  }
  rmSync(workHome, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.doUnmock("../../manifest/host-install");
  vi.doUnmock("../../host/bootstrap-log");
  vi.doUnmock("../../host/pid-metadata");
  vi.doUnmock("../../service");
  vi.doUnmock("../../commands/cli-upgrade");
  vi.doUnmock("../../upgrade/finalize-helper");
  vi.doUnmock("../../internal/host-auth");
  vi.doUnmock("../../internal/host-rpc");
});

type ProbeFailure = "envelope" | HostStatusScript;
type HostStatusScript = (
  attempt: number,
  notYet: (method: string) => unknown,
) => Promise<unknown>;

function createReleaseGate(): {
  readonly wait: Promise<void>;
  readonly release: () => void;
} {
  const { promise: wait, resolve } = Promise.withResolvers<void>();
  return { wait, release: () => resolve() };
}

/** A function scripts successive host.status outcomes for the probe tests. */
function stageWedgedHost(
  websocketUrl: string,
  failure: ProbeFailure | HostStatusScript,
  version: string,
): Promise<void> {
  let signalFirstAttempt = (): void => undefined;
  const firstAttempt = new Promise<void>((resolve) => {
    signalFirstAttempt = resolve;
  });
  let signaled = false;
  vi.doMock("../../manifest/host-install", () => ({
    readHostInstallRecord: () => ({
      version,
      installedAt: "2026-05-01T00:00:00Z",
      executablePath: process.execPath,
      source: { kind: "registry", value: "1.0.0" },
      archiveSha256: "deadbeef",
      signatureKeyId: "stub",
      sizeBytes: 1024,
    }),
  }));
  vi.doMock("../../host/bootstrap-log", () => ({
    readBootstrapMarkers: async () => [],
  }));
  vi.doMock("../../host/pid-metadata", async () => {
    const actual = await vi.importActual<
      typeof import("../../host/pid-metadata")
    >("../../host/pid-metadata");
    return {
      ...actual,
      readHostPidMetadata: async () => ({
        pid: process.pid,
        version,
        websocketUrl,
      }),
    };
  });
  vi.doMock("../../service", () => ({
    createServiceController: () => ({
      status: async () => ({
        state: "running",
        version,
        listenUrl: websocketUrl,
        pid: process.pid,
      }),
      install: async () => undefined,
      uninstall: async () => undefined,
      start: async () => undefined,
      stop: async () => undefined,
      restart: async () => undefined,
    }),
    serviceLabelFor: (environment: "production" | "dev") => ({
      id: `ai.traycer.host.${environment}`,
    }),
  }));
  vi.doMock("../../commands/cli-upgrade", () => ({
    readPendingCliUpgrade: () => null,
    pendingUpgradeFinalisable: () => false,
  }));
  vi.doMock("../../upgrade/finalize-helper", () => ({
    readPostFinalizeMarker: async () => ({ status: "absent" }),
  }));
  vi.doMock("../../internal/host-auth", () => ({
    resolveHostAuth: async () => ({
      token: "bearer",
      authnBaseUrl: "http://127.0.0.1:1",
      userId: "u",
    }),
  }));
  // The test stages each probe outcome directly, without waiting for socket
  // dial or frame deadlines.
  vi.doMock("../../internal/host-rpc", async () => {
    const actual = await vi.importActual<
      typeof import("../../internal/host-rpc")
    >("../../internal/host-rpc");
    const { HostRpcError, RetryableTransportError } =
      await import("../../../../shared/host-transport/host-messenger");
    let attempt = 0;
    return {
      ...actual,
      callHostRpcAtEndpoint: async () => {
        if (!signaled) {
          signaled = true;
          signalFirstAttempt();
        }
        if (typeof failure === "function") {
          return failure(
            attempt++,
            (method) =>
              new RetryableTransportError({
                code: "RPC_ERROR",
                message: "not yet, try again",
                requestId: `not-yet-${method}`,
                method,
                fatalDetails: {
                  code: "RPC_ERROR",
                  reason: "not yet, try again",
                  incompatibleMethods: null,
                  upgradeGuidance: null,
                  retryable: true,
                },
                replaySafetyFromKey: false,
              }),
          );
        }
        throw new HostRpcError({
          code: "RPC_ERROR",
          message: "frame timeout",
          requestId: "r1",
          method: "host.status",
          fatalDetails: null,
        });
      },
    };
  });
  return firstAttempt;
}

const MEMBERSHIP_ISSUE = {
  code: "TEAM_MEMBERSHIP_REQUIRED",
  severity: "warning",
  title: "This account is not a member of this computer's team",
  message:
    "This computer belongs to a team. This account is not a member. Switch accounts to use Traycer here.",
  fixAction: null,
  terminalCommand: "traycer login",
  rpcCode: "TEAM_MEMBERSHIP_REQUIRED",
} as const;

const RESTART_ISSUE = {
  code: "PORT_UNREACHABLE",
  severity: "error",
  title: "Host endpoint not answering RPC",
  message:
    "The host's port is open but it did not complete an RPC handshake (RPC_ERROR). Restart the service.",
  fixAction: "host-restart",
  terminalCommand: "traycer host restart",
  rpcCode: "RPC_ERROR",
} as const;

describe("runDoctor when an RPC status probe times out", () => {
  it.each([
    {
      host: "current",
      version: "1.2.0",
      timeoutCode: "RPC_REQUEST_TIMEOUT",
    },
    {
      host: "legacy",
      version: "1.1.9",
      timeoutCode: "UNAUTHORIZED",
    },
  ])(
    "does not call a $host host unresponsive from a post-open timeout",
    async ({ version, timeoutCode }) => {
      const timeoutReason =
        "Timed out waiting for 'request' frame after openAck (30000ms)";
      const failureGate = createReleaseGate();
      const secondAttempt = Promise.withResolvers<void>();
      const startTime = 37_000;
      const elapsed = { now: startTime };
      const elapsedMs = 17_999;
      vi.spyOn(performance, "now").mockImplementation(() => elapsed.now);
      const firstAttempt = stageWedgedHost(
        `ws://127.0.0.1:${port}/rpc`,
        async (attempt, notYet) => {
          if (attempt === 0) throw notYet("host.status");
          secondAttempt.resolve();
          await failureGate.wait;
          const { hostFatalError } =
            await import("../../../../shared/host-transport/ws-rpc-client");
          throw hostFatalError(
            {
              kind: "fatalError",
              details: {
                code: timeoutCode,
                reason: timeoutReason,
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            },
            "r1",
            "host.status",
            "afterRequest",
          );
        },
        version,
      );
      const { runDoctor } = await import("../engine");
      // The host's "not yet" schedules the next probe on the clock.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const pending = runDoctor({
        environment: "production",
        portConflictDeps: {
          platform: "darwin",
          runCommand: async () => null,
        },
      });
      await firstAttempt;
      await vi.advanceTimersByTimeAsync(500);
      await secondAttempt.promise;
      elapsed.now += elapsedMs;
      failureGate.release();
      const result = await pending;

      const issue = result.issues.find(
        (candidate) => candidate.title === "Host did not answer in time",
      );
      expect(issue).toMatchObject({
        code: "PORT_UNREACHABLE",
        severity: "error",
        title: "Host did not answer in time",
        message: `The host (pid=${String(process.pid)}) is running but did not answer this check within ${String(Math.floor(elapsedMs / 1_000))} seconds. Run 'traycer host doctor' again. If it still does not answer, restart it with 'traycer host restart --force' (running terminal sessions and in-flight agent work will be killed).`,
        fixAction: null,
        terminalCommand: null,
        details: { reason: timeoutReason },
      });
      expect(
        result.issues.some(
          (candidate) => candidate.code === "HOST_RPC_UNRESPONSIVE",
        ),
      ).toBe(false);
    },
  );

  it("uses the elapsed-time report for a real client frame timeout", async () => {
    const timeoutReason = "WebSocket frame timed out after 15000ms";
    const failureGate = createReleaseGate();
    const startTime = 51_000;
    const elapsed = { now: startTime };
    const elapsedMs = 12_999;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed.now);
    const firstAttempt = stageWedgedHost(
      `ws://127.0.0.1:${port}/rpc`,
      async () => {
        await failureGate.wait;
        const { HostTransportFailureError } =
          await import("../../../../shared/host-transport/host-messenger");
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: timeoutReason,
          requestId: "r1",
          method: "host.status",
          fatalDetails: null,
        });
      },
      "1.2.0",
    );
    const { runDoctor } = await import("../engine");
    const pending = runDoctor({
      environment: "production",
      portConflictDeps: {
        platform: "darwin",
        runCommand: async () => null,
      },
    });
    await firstAttempt;
    elapsed.now += elapsedMs;
    failureGate.release();
    const result = await pending;
    const issue = result.issues.find(
      (candidate) => candidate.title === "Host did not answer in time",
    );
    expect(issue).toMatchObject({
      code: "PORT_UNREACHABLE",
      severity: "error",
      title: "Host did not answer in time",
      message: `The host (pid=${String(process.pid)}) is running but did not answer this check within ${String(Math.floor(elapsedMs / 1_000))} seconds. Run 'traycer host doctor' again. If it still does not answer, restart it with 'traycer host restart --force' (running terminal sessions and in-flight agent work will be killed).`,
      fixAction: null,
      terminalCommand: null,
      details: { reason: timeoutReason },
    });
  });

  it("keeps a non-timeout transport error separate from the elapsed-time report", async () => {
    const transportMessage = "socket reset during request";
    const { HostTransportFailureError } =
      await import("../../../../shared/host-transport/host-messenger");
    stageWedgedHost(
      `ws://127.0.0.1:${port}/rpc`,
      async () => {
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: transportMessage,
          requestId: "r1",
          method: "host.status",
          fatalDetails: null,
        });
      },
      "1.2.0",
    );
    const { runDoctor } = await import("../engine");
    const result = await runDoctor({
      environment: "production",
      portConflictDeps: {
        platform: "darwin",
        runCommand: async () => null,
      },
    });
    const issue = result.issues.find(
      (candidate) => candidate.title === "Host RPC probe failed",
    );
    expect(issue?.message).toBe(transportMessage);
    expect(issue?.fixAction).toBeNull();
    expect(issue?.terminalCommand).toBeNull();
  });

  // A current host names the door's reason with the membership code; an older
  // host sends the code alone, as its refusal of the token. The door's refusal
  // closes the socket, or answers the call on a socket that stays up.
  it.each([
    {
      frame: "closes the socket and names its reason, as a current host's does",
      carriedAs: "close",
      doorReason: { doorReason: "membership_removed" },
      expected: MEMBERSHIP_ISSUE,
    },
    {
      frame: "closes the socket and names no reason, as an older host's does",
      carriedAs: "close",
      doorReason: {},
      expected: RESTART_ISSUE,
    },
    {
      frame: "answers the call and names its reason",
      carriedAs: "answer",
      doorReason: { doorReason: "membership_removed" },
      expected: MEMBERSHIP_ISSUE,
    },
    {
      frame: "answers the call and names no reason",
      carriedAs: "answer",
      doorReason: {},
      expected: RESTART_ISSUE,
    },
  ] as const)(
    "reads the host door's membership refusal that $frame",
    async ({ carriedAs, doorReason, expected }) => {
      const websocketUrl = `ws://127.0.0.1:${port}/rpc`;
      const [{ hostFatalError }, { HostRpcError }] = await Promise.all([
        import("../../../../shared/host-transport/ws-rpc-client"),
        import("../../../../shared/host-transport/host-messenger"),
      ]);
      const message =
        "Session grant was not issued for a member of this host's team";
      stageWedgedHost(
        websocketUrl,
        async () => {
          throw carriedAs === "close"
            ? hostFatalError(
                {
                  kind: "fatalError",
                  details: {
                    code: "TEAM_MEMBERSHIP_REQUIRED",
                    reason: message,
                    incompatibleMethods: null,
                    upgradeGuidance: null,
                    retryable: false,
                    ...doorReason,
                  },
                },
                "r1",
                "host.status",
                "beforeRequest",
              )
            : HostRpcError.fromWireEnvelope(
                {
                  code: "TEAM_MEMBERSHIP_REQUIRED",
                  message,
                  retryable: false,
                  ...doorReason,
                },
                "r1",
                "host.status",
              );
        },
        "1.2.0",
      );
      const { runDoctor } = await import("../engine");
      const result = await runDoctor({
        environment: "production",
        portConflictDeps: {
          platform: "darwin",
          runCommand: async () => null,
        },
      });

      const { rpcCode, ...issue } = expected;
      expect(
        result.issues.filter(
          (reported) => reported.details?.websocketUrl !== undefined,
        ),
      ).toEqual([{ ...issue, details: { websocketUrl, rpcCode } }]);
    },
  );

  it("keeps the generic restart advice when the host answered the RPC with an error", async () => {
    stageWedgedHost(`ws://127.0.0.1:${port}/rpc`, "envelope", "1.0.0");
    const { runDoctor } = await import("../engine");
    const result = await runDoctor({
      environment: "production",
      portConflictDeps: {
        platform: "darwin",
        runCommand: async () => null,
      },
    });

    expect(
      result.issues.find((issue) => issue.code === "HOST_RPC_UNRESPONSIVE"),
    ).toBeUndefined();
    const generic = result.issues.find(
      (issue) => issue.title === "Host endpoint not answering RPC",
    );
    expect(generic?.code).toBe("PORT_UNREACHABLE");
    expect(generic?.terminalCommand).toBe("traycer host restart");
    expect(generic?.message).not.toContain("--force");
  });
});

async function runDoctorOnFakeClock(
  firstAttempt: Promise<void>,
): Promise<DoctorResult> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { runDoctor } = await import("../engine");
  let settled = false;
  const pending = runDoctor({
    environment: "production",
    portConflictDeps: { platform: "darwin", runCommand: async () => null },
  }).finally(() => {
    settled = true;
  });
  await firstAttempt;
  for (let step = 0; step < 400 && !settled; step += 1) {
    await vi.advanceTimersByTimeAsync(50);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  return pending;
}

describe("runDoctor when the host answers not yet", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries the status probe every half second until the host answers", async () => {
    const attempts: number[] = [];
    const firstAttempt = stageWedgedHost(
      `ws://127.0.0.1:${port}/rpc`,
      async (attempt, notYet) => {
        attempts.push(Date.now());
        if (attempt < 2) throw notYet("host.status");
        return { crossHostMessaging: null };
      },
      "1.2.0",
    );

    const result = await runDoctorOnFakeClock(firstAttempt);

    expect(attempts).toHaveLength(3);
    expect(attempts[1] - attempts[0]).toBe(500);
    expect(attempts[2] - attempts[1]).toBe(500);
    expect(
      result.issues.some((issue) => issue.code === "HOST_RPC_UNRESPONSIVE"),
    ).toBe(false);
  });

  it("stops retrying at the bound and leaves the local verdict available", async () => {
    const attempts: number[] = [];
    const firstAttempt = stageWedgedHost(
      `ws://127.0.0.1:${port}/rpc`,
      async (_attempt, notYet) => {
        attempts.push(Date.now());
        throw notYet("host.status");
      },
      "1.2.0",
    );

    const result = await runDoctorOnFakeClock(firstAttempt);

    expect(attempts).toHaveLength(10);
    expect(attempts[9] - attempts[0]).toBe(4_500);
    expect(
      result.issues.some((issue) => issue.code === "HOST_RPC_UNRESPONSIVE"),
    ).toBe(false);
  });
});

describe("runDoctor refusal precedence", () => {
  it.each([
    {
      host: "current",
      version: "1.2.0",
      timeoutCode: "RPC_REQUEST_TIMEOUT",
    },
    {
      host: "legacy",
      version: "1.1.9",
      timeoutCode: "UNAUTHORIZED",
    },
  ] as const)(
    "reports the first credential refusal after a $host post-open timeout and outer retry",
    async ({ version, timeoutCode }) => {
      const refusalMessage = "The stored host credential was rejected.";
      const timeoutMessage =
        "Timed out waiting for 'request' frame after openAck (30000ms)";
      let requestAttempts = 0;
      stageWedgedHost(
        `ws://127.0.0.1:${port}/rpc`,
        async () => {
          const [hostMessenger, authAware, retrying, bearer, wsRpc] =
            await Promise.all([
              import("../../../../shared/host-transport/host-messenger"),
              import("../../../../shared/host-transport/auth-aware-messenger"),
              import("../../../../shared/host-transport/retrying-messenger"),
              import("@traycer-clients/shared/auth/bearer-source"),
              import("../../../../shared/host-transport/ws-rpc-client"),
            ]);
          const lease = new bearer.MutableBearerLease("stale", "user-1");
          const authority: HostRequestAuthority = {
            endpoint: {
              hostId: "host-1",
              websocketUrl: `ws://127.0.0.1:${port}/rpc`,
            },
            bearer: lease,
            abortSignal: new AbortController().signal,
          };
          const options: HostRequestOptions = {
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
            idempotencyKey: null,
            authority,
          };
          const refusal = new hostMessenger.HostRpcError({
            code: "UNAUTHORIZED",
            message: refusalMessage,
            requestId: "status-refusal",
            method: "host.status",
            fatalDetails: {
              code: "UNAUTHORIZED",
              reason: refusalMessage,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          });
          const timeout = () =>
            wsRpc.hostFatalError(
              {
                kind: "fatalError",
                details: {
                  code: timeoutCode,
                  reason: timeoutMessage,
                  incompatibleMethods: null,
                  upgradeGuidance: null,
                },
              },
              `status-timeout-${String(requestAttempts)}`,
              "host.status",
              "afterRequest",
            );
          const request = vi
            .fn()
            .mockImplementationOnce(() => {
              requestAttempts += 1;
              return Promise.reject(refusal);
            })
            .mockImplementationOnce(() => {
              requestAttempts += 1;
              return Promise.reject(timeout());
            })
            .mockImplementationOnce(() => {
              requestAttempts += 1;
              return Promise.reject(timeout());
            });
          const inner: IHostMessenger<HostRpcRegistry> = {
            request,
            requestWithResponseTimeout: () => Promise.reject(timeout()),
          };
          const messenger = retrying.createRetryingMessenger(
            authAware.createAuthAwareMessenger(
              inner,
              {
                revalidateExpectedBearer: () => {
                  lease.rotate("fresh");
                  return Promise.resolve("rotated");
                },
              },
              "always",
            ),
            {
              maxRetries: 1,
              initialDelayMs: 0,
              maxDelayMs: 0,
              sleep: () => Promise.resolve(),
              random: () => 0,
            },
          );
          return messenger.request("host.status", {}, options);
        },
        version,
      );

      const { runDoctor } = await import("../engine");
      const result = await runDoctor({
        environment: "production",
        portConflictDeps: {
          platform: "darwin",
          runCommand: async () => null,
        },
      });
      const issue = result.issues.find(
        (candidate) =>
          candidate.title === "Host rejected the stored credentials",
      );

      expect(issue?.code).toBe("HOST_RPC_UNAUTHORIZED");
      expect(issue?.message).toBe(refusalMessage);
      expect(issue?.message).not.toContain(timeoutMessage);
      expect(requestAttempts).toBe(3);
    },
  );
});
