import { fixturePid } from "./fixture-pid";
import { mkdirSync, rmSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  type CooperativeShutdownOutcome,
  forceStopHostProcess,
  forceStopExactTeardownProcess,
  forceStopHostProcessReporting,
  requestCooperativeShutdown,
  requestCooperativeShutdownReporting,
  requestRemovalShutdown,
  requestShutdownClaimReporting,
  requestShutdownClaimReportingWithCause,
  requestStrictCooperativeShutdown,
} from "../desktop-agent-shutdown";
import { requireCooperativeShutdown } from "../required-cooperative-stop";
import { asWindowsHostStopWorker } from "../../../host/windows-host-stop-handoff";
import { ownProcessStartIdentity } from "../../../store/process-identity";
import { hostHomeDir, hostStopIntentPath } from "../../../store/paths";
import {
  isServiceMutationAuthorityError,
  ServiceMutationAuthorityError,
  verifyServiceStopTarget,
  withServiceMutationAuthority,
} from "../../mutation-authority";
import { runAtStopTargetEdge, withStopTarget } from "../../stop-target";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import { withGuardedHostStop } from "../../guarded-host-stop";
import type { HostPidMetadata } from "../../../host/pid-metadata";
import { tryCooperativeServiceStop } from "../posix-cooperative-stop";
import { createLinuxController } from "../linux";
import { serviceLabelFor } from "../../label";
import { withStopIntent } from "../../index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { prepareRequestPayload } from "@traycer-clients/shared/host-transport/ws-rpc-client";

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
      joinPath(actual.tmpdir(), "traycer-desktop-agent-shutdown-test-home-"),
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

// The cooperative flow's own contract: claim -> commit -> wait for REAL
// exit, with every failure mode mapped to a distinct outcome the caller
// can route on. The dangerous directions are pinned explicitly: a denied
// claim must never commit, unknown/unreachable must never read as
// "stopped", and "stopped" is only earned by an observed pid exit.

const MOCKS = vi.hoisted(() => ({
  readHostPidMetadata: vi.fn(),
  readHostPidMetadataEvidence: vi.fn(),
  removeHostPidMetadata: vi.fn(),
  isProcessAlive: vi.fn(),
  callHostRpcAtEndpoint: vi.fn(),
  callHostRpcAtEndpointRequiringCapability: vi.fn(),
  requireHostRpcCapabilityAtEndpoint: vi.fn(),
  loggerWarn: vi.fn(),
  getPublishedProcessIdentityVerdict: vi.fn(),
  verifyProcessIdentityAsync: vi.fn(),
  matchLiveProcessStartIdentity: vi.fn(),
}));

vi.mock("../../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../host/pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: MOCKS.readHostPidMetadata,
    // Read only by a stop-target scope (`service/stop-target.ts`), which asks
    // it against the live record; staged by the one suite that opens a scope.
    readHostPidMetadataEvidence: MOCKS.readHostPidMetadataEvidence,
    // `forceStopHostProcess` removes pid.json on the host's behalf after a
    // confirmed SIGKILL - override it too so that path never touches a real
    // one, the same discipline `readHostPidMetadata` already gets here.
    removeHostPidMetadata: MOCKS.removeHostPidMetadata,
  };
});

// `getPublishedProcessIdentityVerdict` is the seam `incumbent-check.test.ts`
// stubs the identical way for the identical reason: it shells out to a real
// OS process probe, which has no place in a hermetic unit suite.
//
// `verifyProcessIdentityAsync` and `matchLiveProcessStartIdentity` are
// added here too - the async seam the cooperative leg's fix must route
// through instead of the sync `isProcessAlive`/`matchLiveProcessStartIdentity`
// probes, and the sync probes this file's mock of `store/cli-lock` stubs.
vi.mock("../../../store/process-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../store/process-identity")>();
  return {
    ...actual,
    getPublishedProcessIdentityVerdict:
      MOCKS.getPublishedProcessIdentityVerdict,
    verifyProcessIdentityAsync: MOCKS.verifyProcessIdentityAsync,
    matchLiveProcessStartIdentity: MOCKS.matchLiveProcessStartIdentity,
  };
});

vi.mock("../../../store/cli-lock", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../store/cli-lock")>();
  return { ...actual, isProcessAlive: MOCKS.isProcessAlive };
});

vi.mock("../../../host/cgroup-relocation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../host/cgroup-relocation")>();
  return { ...actual, assertNotInsideHostUnit: async () => undefined };
});

vi.mock("../../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: MOCKS.callHostRpcAtEndpoint,
  callHostUpdateRpcAtEndpoint: (
    method: string,
    params: unknown,
    endpoint: unknown,
  ) => MOCKS.callHostRpcAtEndpoint(method, params, endpoint),
  callHostRpcAtExplicitEndpoint: (
    method: string,
    params: unknown,
    endpoint: unknown,
    dispatch: unknown,
  ) => MOCKS.callHostRpcAtEndpoint(method, params, endpoint, dispatch),
  callHostRpcAtEndpointRequiringCapability:
    MOCKS.callHostRpcAtEndpointRequiringCapability,
  requireHostRpcCapabilityAtEndpoint: MOCKS.requireHostRpcCapabilityAtEndpoint,
}));

// The real logger appends to the invoking user's actual ~/.traycer log.
vi.mock("../../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: MOCKS.loggerWarn,
      error: vi.fn(),
    }),
  };
});

const HOST_PID = fixturePid(4242);
const LIVE_METADATA = {
  pid: HOST_PID,
  hostId: "host-under-test",
  version: "1.2.3",
  websocketUrl: "ws://127.0.0.1:51234/rpc",
  startedAt: "2026-07-12T00:00:00.000Z",
  layer0: null,
  // A pre-identity pid.json: every existing test in this file exercises the
  // liveness-gate fallback (`processStartIdentity === null`), NOT the
  // identity-verdict path - that path gets its own dedicated tests below
  // with a real identity string staged.
  processStartIdentity: null,
};

beforeEach(() => {
  MOCKS.readHostPidMetadata.mockReset();
  MOCKS.readHostPidMetadataEvidence.mockReset();
  MOCKS.removeHostPidMetadata.mockReset();
  MOCKS.isProcessAlive.mockReset();
  MOCKS.callHostRpcAtEndpoint.mockReset();
  MOCKS.callHostRpcAtEndpointRequiringCapability.mockReset();
  MOCKS.requireHostRpcCapabilityAtEndpoint.mockReset();
  MOCKS.loggerWarn.mockReset();
  MOCKS.getPublishedProcessIdentityVerdict.mockReset();
  MOCKS.verifyProcessIdentityAsync.mockReset();
  // A safe default so a test that forgets to stage this mock reads as "not
  // proven dead" rather than as `undefined` forever - unmocked, a poll that
  // never resolves "dead" runs out its REAL exit-grace timeout (~32s) before
  // reporting hung, which is what timed out these tests during the seam's
  // rollout rather than failing them cleanly.
  MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
  MOCKS.matchLiveProcessStartIdentity.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("parked stop speaks only to a guarded host generation", () => {
  const host: HostPidMetadata = {
    ...LIVE_METADATA,
    processStartIdentity: "linux:fixture-boot 44",
    processStartIdentityRead: "present",
    layer0Slot: null,
  };
  const endpoint = { hostId: host.hostId, websocketUrl: host.websocketUrl };

  beforeEach(() => {
    MOCKS.readHostPidMetadata.mockResolvedValue(host);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: host,
    });
    MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
  });

  it("a locally rejected guarded RPC uses the guard refusal", async () => {
    const refusal = new Error("guard refusal");
    const local = new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: "unsupported locally",
      method: "lifecycle.claimShutdown",
      requestId: "local",
      fatalDetails: null,
    });
    MOCKS.callHostRpcAtEndpointRequiringCapability.mockRejectedValue(local);
    const fallback = vi.fn();
    await expect(
      withGuardedHostStop(
        "production",
        host,
        () => refusal,
        async () => undefined,
        false,
        async () => {
          if (!(await tryCooperativeServiceStop("production", "stop", null)))
            fallback();
        },
      ),
    ).rejects.toBe(refusal);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("never falls through to the service manager on an unreachable or unsupported claim", async () => {
    const refusal = new Error("the maintained park refuses Stop");
    const beforeStop = vi.fn(async () => undefined);
    const signal = vi.fn(async () => undefined);
    MOCKS.callHostRpcAtEndpointRequiringCapability.mockRejectedValue(
      new Error("no guarded ACK"),
    );

    await expect(
      withGuardedHostStop(
        "production",
        host,
        () => refusal,
        beforeStop,
        false,
        async () => {
          if (!(await tryCooperativeServiceStop("production", "stop", null))) {
            await signal();
          }
        },
      ),
    ).rejects.toBe(refusal);

    expect(MOCKS.callHostRpcAtEndpointRequiringCapability).toHaveBeenCalledWith(
      "lifecycle.claimShutdown",
      expect.objectContaining({ intent: "shutdown" }),
      endpoint,
      "hostUpdateDispatchesGuarded",
    );
    expect(MOCKS.callHostRpcAtEndpoint).not.toHaveBeenCalled();
    expect(beforeStop).not.toHaveBeenCalled();
    expect(signal).not.toHaveBeenCalled();
  });

  it("remembers the addressed process after the guarded claim and before commit", async () => {
    const order: string[] = [];
    MOCKS.callHostRpcAtEndpointRequiringCapability.mockImplementation(
      async () => {
        order.push("guarded claim");
        return { granted: { token: "claim-token" } };
      },
    );
    MOCKS.callHostRpcAtEndpoint.mockImplementation(async (method: string) => {
      order.push(method);
      return { committed: true };
    });
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    const outcome = await withGuardedHostStop(
      "production",
      host,
      () => new Error("guarded stop refused"),
      async () => {
        order.push("remember");
      },
      false,
      () =>
        requestCooperativeShutdownReporting(
          "production",
          "stop",
          "shutdown",
          null,
        ),
    );
    expect(outcome).toEqual({ kind: "stopped" });
    expect(order).toEqual([
      "guarded claim",
      "remember",
      "lifecycle.commitShutdown",
    ]);
  });

  it("Force detects a successor during the handshake without claiming or signalling", async () => {
    const refusal = new Error("guarded stop refused");
    const handshake = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    MOCKS.requireHostRpcCapabilityAtEndpoint.mockImplementation(() => {
      entered.resolve();
      return handshake.promise;
    });
    const act = vi.fn(async () => undefined);
    const beforeStop = vi.fn(async () => undefined);
    const pending = withGuardedHostStop(
      "production",
      host,
      () => refusal,
      beforeStop,
      true,
      act,
    );
    await entered.promise;
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: { ...host, processStartIdentity: "linux:fixture-boot 98" },
    });
    handshake.resolve();
    await expect(pending).rejects.toBe(refusal);
    expect(MOCKS.requireHostRpcCapabilityAtEndpoint).toHaveBeenCalledWith(
      endpoint,
      "hostUpdateDispatchesGuarded",
    );
    expect(
      MOCKS.callHostRpcAtEndpointRequiringCapability,
    ).not.toHaveBeenCalled();
    expect(beforeStop).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
  });

  it("requires the verified force target even after a read-only service query", async () => {
    const refusal = new Error("guarded stop refused");
    MOCKS.requireHostRpcCapabilityAtEndpoint.mockResolvedValue(undefined);
    const signal = vi.fn();
    await expect(
      withGuardedHostStop(
        "production",
        host,
        () => refusal,
        async () => undefined,
        true,
        async () => {
          await runAtStopTargetEdge(async () => {
            MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
              kind: "absent",
            });
          });
          await verifyServiceStopTarget();
          signal();
        },
      ),
    ).rejects.toBe(refusal);
    expect(signal).not.toHaveBeenCalled();
  });

  it("refuses Linux Force if a successor publishes during the final kernel identity probe", async () => {
    const refusal = new Error("guarded stop refused");
    MOCKS.requireHostRpcCapabilityAtEndpoint.mockResolvedValue(undefined);
    const identityRead = Promise.withResolvers<void>();
    const identity = Promise.withResolvers<"current">();
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const controller = createLinuxController(run);
    const stopping = withGuardedHostStop(
      "production",
      host,
      () => refusal,
      async () => undefined,
      true,
      () => {
        MOCKS.getPublishedProcessIdentityVerdict.mockImplementationOnce(() => {
          identityRead.resolve();
          return identity.promise;
        });
        return controller.stop(serviceLabelFor("production"), {
          stagedUpdate: false,
          force: true,
        });
      },
    );
    await identityRead.promise;
    // Both generations are live. The old process's current verdict must
    // not authorize a unit-wide signal after the new publication appears.
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: { ...host, pid: host.pid + 1 },
    });
    identity.resolve("current");
    await expect(stopping).rejects.toBe(refusal);
    expect(run).not.toHaveBeenCalled();
  });
});

it("Force targets a retained exact host whose pid.json is gone, and skips a reused PID", async () => {
  const retained = {
    pid: HOST_PID,
    startIdentity: "linux:fixture-boot 44",
  };
  const verify = vi.fn(async () => undefined);
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  try {
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({ kind: "absent" });
    MOCKS.getPublishedProcessIdentityVerdict
      .mockResolvedValueOnce("current")
      .mockResolvedValueOnce("dead")
      .mockResolvedValueOnce("mismatch");
    await expect(forceStopExactTeardownProcess(retained, verify)).resolves.toBe(
      true,
    );
    await expect(forceStopExactTeardownProcess(retained, verify)).resolves.toBe(
      true,
    );
    expect(kill.mock.calls).toEqual([[retained.pid, "SIGTERM"]]);
  } finally {
    kill.mockRestore();
  }
});

describe("requestCooperativeShutdown", () => {
  it("claims, commits, and reports stopped only after the pid is observed gone", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    // Alive for the pre-flight gone-check, gone on the first post-commit poll.
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "tok-1" } })
      .mockResolvedValueOnce({ committed: true });

    const outcome = await requestCooperativeShutdown(
      "production",
      "restart",
      "shutdown",
    );

    expect(outcome).toEqual({ kind: "stopped" });
    expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(2);
    const [claimMethod, claimParams, claimEndpoint] =
      MOCKS.callHostRpcAtEndpoint.mock.calls[0];
    expect(claimMethod).toBe("lifecycle.claimShutdown");
    expect(claimParams).toMatchObject({
      ttl: expect.any(Number),
      intent: "shutdown",
    });
    // The transition id carries the operation for the host's audit trail.
    expect(claimParams.transitionId).toMatch(/^cli-restart-/);
    expect(claimEndpoint).toEqual({
      hostId: "host-under-test",
      websocketUrl: "ws://127.0.0.1:51234/rpc",
    });
    expect(MOCKS.callHostRpcAtEndpoint.mock.calls[1][0]).toBe(
      "lifecycle.commitShutdown",
    );
    expect(MOCKS.callHostRpcAtEndpoint.mock.calls[1][1]).toEqual({
      token: "tok-1",
    });
  });

  it("puts the caller's intent verbatim on the lifecycle.claimShutdown params - a 'restart' request must not become a 'shutdown' claim", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "tok-intent-restart" } })
      .mockResolvedValueOnce({ committed: true });

    await requestCooperativeShutdown("production", "restart", "restart");

    const [, restartClaimParams] = MOCKS.callHostRpcAtEndpoint.mock.calls[0];
    expect(restartClaimParams.intent).toBe("restart");
    expect(restartClaimParams).not.toHaveProperty("restartCause");

    MOCKS.callHostRpcAtEndpoint.mockReset();
    MOCKS.verifyProcessIdentityAsync.mockReset();
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "tok-intent-shutdown" } })
      .mockResolvedValueOnce({ committed: true });

    // Positive control in the same test: a plain stop must still carry
    // "shutdown" - an implementation that hardcoded "restart" on the params
    // would pass the assertion above but fail this one.
    await requestCooperativeShutdown("production", "stop", "shutdown");

    const [, stopClaimParams] = MOCKS.callHostRpcAtEndpoint.mock.calls[0];
    expect(stopClaimParams.intent).toBe("shutdown");
    expect(stopClaimParams.intent).not.toBe(restartClaimParams.intent);
    expect(stopClaimParams).not.toHaveProperty("restartCause");
  });

  // Unreadable metadata and a proven-dead pid are DIFFERENT machines and must
  // not share an answer. Absence proves only that nothing published an
  // endpoint - a host that is still booting under a loaded agent looks
  // exactly like this. Reporting it as `no-host` let callers treat it as a
  // completed stop: `host stop` returned success over a host that kept
  // serving, and an install swapped bytes underneath it.
  it("reports no-metadata - never the proven-absent answer - when pid metadata cannot be read", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(null);
    const outcome = await requestCooperativeShutdown(
      "production",
      "stop",
      "shutdown",
    );
    expect(outcome).toEqual({ kind: "no-metadata" });
    expect(outcome).not.toEqual({ kind: "no-host" });
    expect(MOCKS.callHostRpcAtEndpoint).not.toHaveBeenCalled();
  });

  it("reports no-host without any RPC when the recorded pid is PROVEN dead", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
    const outcome = await requestCooperativeShutdown(
      "production",
      "stop",
      "shutdown",
    );
    expect(outcome).toEqual({ kind: "no-host" });
    expect(MOCKS.callHostRpcAtEndpoint).not.toHaveBeenCalled();
  });

  it("reports unreachable without dialing when the advertised endpoint is not a local WebSocket", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue({
      ...LIVE_METADATA,
      websocketUrl: "https://example.com/rpc",
    });
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    const outcome = await requestCooperativeShutdown(
      "production",
      "stop",
      "shutdown",
    );
    expect(outcome).toMatchObject({ kind: "unreachable" });
    expect(MOCKS.callHostRpcAtEndpoint).not.toHaveBeenCalled();
  });

  it("an in-place local RPC rejection retains the service fallback outcome", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.callHostRpcAtEndpoint.mockRejectedValue(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "unsupported locally",
        method: "lifecycle.claimShutdown",
        requestId: "local",
        fatalDetails: null,
      }),
    );
    await expect(
      tryCooperativeServiceStop("production", "stop", null),
    ).resolves.toBe(false);
  });

  it("maps a denied claim to busy and never commits", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    MOCKS.callHostRpcAtEndpoint.mockResolvedValueOnce({ denied: "busy" });

    const outcome = await requestCooperativeShutdown(
      "production",
      "stop",
      "shutdown",
    );

    expect(outcome).toEqual({ kind: "busy" });
    expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(1);
  });

  describe("in a handed-off command's worker, where the caller's own terminal may still be settling", () => {
    beforeEach(() => {
      MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    });

    const inWorker = (): Promise<CooperativeShutdownOutcome> =>
      asWindowsHostStopWorker(() =>
        requestCooperativeShutdown("production", "stop", "shutdown"),
      );

    it("asks again after a denied claim, and commits only the claim the host granted", async () => {
      MOCKS.verifyProcessIdentityAsync
        .mockResolvedValueOnce("alive-same")
        .mockResolvedValue("dead");
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ denied: "busy" })
        .mockResolvedValueOnce({ granted: { token: "claim-token" } })
        .mockResolvedValue({ committed: true });

      await expect(inWorker()).resolves.toEqual({ kind: "stopped" });

      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual([
        "lifecycle.claimShutdown",
        "lifecycle.claimShutdown",
        "lifecycle.commitShutdown",
      ]);
      expect(MOCKS.callHostRpcAtEndpoint.mock.calls[2]?.[1]).toMatchObject({
        token: "claim-token",
      });
    });

    it("leaves a claim denied past the settle window as busy, committing and stopping nothing", async () => {
      const start = performance.now();
      let asked = false;
      // The host answers, and by the time the answer is read the window is over.
      vi.spyOn(performance, "now").mockImplementation(() =>
        asked ? start + 20_000 : start,
      );
      MOCKS.callHostRpcAtEndpoint.mockImplementation(async () => {
        asked = true;
        return { denied: "busy" };
      });

      await expect(inWorker()).resolves.toEqual({ kind: "busy" });

      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual(["lifecycle.claimShutdown"]);
      vi.restoreAllMocks();
    });

    it("does not re-ask a claim that failed, only one that was denied", async () => {
      MOCKS.callHostRpcAtEndpoint.mockRejectedValue(new Error("dial timeout"));

      await expect(inWorker()).resolves.toEqual({
        kind: "unreachable",
        cause: "dial timeout",
      });
      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(1);
    });

    it("a late granted re-ask is released and leaves the outcome busy", async () => {
      let now = 1_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      MOCKS.callHostRpcAtEndpoint.mockImplementation(async (method: string) => {
        if (method === "lifecycle.releaseShutdown") return { released: true };
        if (MOCKS.callHostRpcAtEndpoint.mock.calls.length === 1)
          return { denied: "busy" };
        now = 17_000;
        return { granted: { token: "late-token" } };
      });
      await expect(inWorker()).resolves.toEqual({ kind: "busy" });
      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual([
        "lifecycle.claimShutdown",
        "lifecycle.claimShutdown",
        "lifecycle.releaseShutdown",
      ]);
      expect(MOCKS.callHostRpcAtEndpoint.mock.calls[2]?.[1]).toEqual({
        token: "late-token",
      });
      expect(MOCKS.callHostRpcAtEndpoint.mock.calls[1]?.[3]).toMatchObject({
        signal: expect.any(AbortSignal),
        responseTimeoutMs: expect.any(Number),
      });
      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls[1]?.[3].responseTimeoutMs,
      ).toBeLessThanOrEqual(15_000);
      vi.restoreAllMocks();
    });

    it("a transport failure after busy retains busy and never commits", async () => {
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ denied: "busy" })
        .mockRejectedValueOnce(new Error("connection lost"));
      await expect(inWorker()).resolves.toEqual({ kind: "busy" });
      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual(["lifecycle.claimShutdown", "lifecycle.claimShutdown"]);
    });

    it("a real host refusal after busy is surfaced rather than retried or treated as transport", async () => {
      const refusal = new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "host refused",
        method: "lifecycle.claimShutdown",
        requestId: "remote",
        fatalDetails: null,
      });
      markTargetAnswer(refusal);
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ denied: "busy" })
        .mockRejectedValueOnce(refusal);
      await expect(inWorker()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNSUPPORTED,
      });
      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(2);
    });

    it("lost mutation authority after busy is propagated", async () => {
      const failure = new ServiceMutationAuthorityError(new Error("lost"));
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ denied: "busy" })
        .mockRejectedValueOnce(failure);
      await expect(inWorker()).rejects.toBe(failure);
      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(2);
    });

    it("outside the worker the same denial is final after one ask", async () => {
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ denied: "busy" })
        .mockResolvedValue({ granted: { token: "claim-token" } });

      await expect(
        requestCooperativeShutdown("production", "stop", "shutdown"),
      ).resolves.toEqual({ kind: "busy" });
      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(1);
    });
  });

  it("maps an RPC failure to unreachable with the cause, never to stopped", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    MOCKS.callHostRpcAtEndpoint.mockRejectedValue(
      new Error("dial timeout after 5000ms"),
    );

    const outcome = await requestCooperativeShutdown(
      "production",
      "restart",
      "shutdown",
    );

    expect(outcome).toEqual({
      kind: "unreachable",
      cause: "dial timeout after 5000ms",
    });
    expect(MOCKS.loggerWarn).toHaveBeenCalled();
  });

  it("maps a commit denial (claim expired) to unreachable", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "tok-2" } })
      .mockResolvedValueOnce({ denied: "expired-or-unknown" });

    const outcome = await requestCooperativeShutdown(
      "production",
      "stop",
      "shutdown",
    );

    expect(outcome).toEqual({
      kind: "unreachable",
      cause: "commit denied (expired-or-unknown)",
    });
  });

  it("refuses an ordinary service stop after a commit denial and releases the grant", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "expired-token" } })
      .mockResolvedValueOnce({ denied: "expired-or-unknown" })
      .mockResolvedValueOnce({ denied: "expired-or-unknown" });

    await expect(
      requestCooperativeShutdownReporting(
        "production",
        "restart",
        "restart",
        null,
      ),
    ).rejects.toMatchObject({
      message: "The host's shutdown claim expired. Retry the command.",
    });
    expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenLastCalledWith(
      "lifecycle.releaseShutdown",
      { token: "expired-token" },
      {
        hostId: LIVE_METADATA.hostId,
        websocketUrl: LIVE_METADATA.websocketUrl,
      },
    );
  });

  it.each(["restart", "shutdown"] as const)(
    "an unforced update's strict %s claim parks on its first busy reply",
    async (intent) => {
      const host = {
        ...LIVE_METADATA,
        processStartIdentity: "linux:fixture-boot 44",
        processStartIdentityRead: "present" as const,
      };
      MOCKS.readHostPidMetadata.mockResolvedValue(host);
      MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
        kind: "read",
        metadata: host,
      });
      MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ denied: "busy" })
        .mockResolvedValueOnce({ granted: { token: "should-not-be-used" } });
      await expect(
        asWindowsHostStopWorker(() =>
          requestStrictCooperativeShutdown(
            "production",
            intent,
            null,
            undefined,
            undefined,
          ),
        ),
      ).resolves.toEqual({ kind: "busy" });
      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(1);
    },
  );

  it("sends the typed update cause and strips it when downgraded to a 1.1 host", async () => {
    const exactHost = {
      ...LIVE_METADATA,
      processStartIdentity: "linux:fixture-boot 44",
      processStartIdentityRead: "present" as const,
    };
    MOCKS.readHostPidMetadata.mockResolvedValue(exactHost);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: exactHost,
    });
    MOCKS.getPublishedProcessIdentityVerdict
      .mockResolvedValueOnce("current")
      .mockResolvedValue("dead");
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "update-token" } })
      .mockResolvedValueOnce({ committed: true });

    await expect(
      requestStrictCooperativeShutdown(
        "production",
        "restart",
        null,
        undefined,
        undefined,
      ),
    ).resolves.toEqual({ kind: "stopped" });

    const claim = MOCKS.callHostRpcAtEndpoint.mock.calls[0];
    expect(claim).toEqual([
      "lifecycle.claimShutdown",
      expect.objectContaining({ intent: "restart", restartCause: "update" }),
      expect.objectContaining({ hostId: exactHost.hostId }),
    ]);
    const legacyRequest = prepareRequestPayload(
      hostRpcRegistry["lifecycle.claimShutdown"],
      { major: 1, minor: 2 },
      { major: 1, minor: 1 },
      claim[1],
      "update-claim-request",
      "lifecycle.claimShutdown",
    );
    expect(legacyRequest.onWireVersion).toEqual({ major: 1, minor: 1 });
    expect(legacyRequest.onWirePayload).toMatchObject({ intent: "restart" });
    expect(legacyRequest.onWirePayload).not.toHaveProperty("restartCause");
  });

  it("gives recovery guidance before an exact update can address an unstamped released host", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue({
      ...LIVE_METADATA,
      version: "1.5.4",
    });
    await expect(
      requestStrictCooperativeShutdown(
        "production",
        "restart",
        null,
        undefined,
        undefined,
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: expect.stringContaining(
        "stop it from its terminal or service manager",
      ),
    });
    expect(MOCKS.callHostRpcAtEndpoint).not.toHaveBeenCalled();
  });

  it("refuses to send a takeover claim to a live unstamped released host", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue({
      ...LIVE_METADATA,
      version: "1.5.4",
    });
    await expect(
      requestCooperativeShutdown("production", "takeover", "shutdown"),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: expect.stringContaining(
        "process identity could not be verified",
      ),
    });
    expect(MOCKS.callHostRpcAtEndpoint).not.toHaveBeenCalled();
  });

  it("reports a commit denial as busy when an exact update stop requires cooperative shutdown", async () => {
    const exactHost = {
      ...LIVE_METADATA,
      processStartIdentity: "linux:fixture-boot 44",
      processStartIdentityRead: "present" as const,
    };
    MOCKS.readHostPidMetadata.mockResolvedValue(exactHost);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: exactHost,
    });
    MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "update-token" } })
      .mockResolvedValueOnce({ denied: "expired-or-unknown" })
      .mockResolvedValueOnce({ released: true });

    await expect(
      requestStrictCooperativeShutdown(
        "production",
        "restart",
        null,
        undefined,
        undefined,
      ),
    ).resolves.toEqual({ kind: "busy" });

    expect(
      MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
    ).toEqual([
      "lifecycle.claimShutdown",
      "lifecycle.commitShutdown",
      "lifecycle.releaseShutdown",
    ]);
  });

  it("releases the strict restart claim without committing when the restart intent cannot be written", async () => {
    const exactHost = {
      ...LIVE_METADATA,
      processStartIdentity: "linux:fixture-boot 44",
      processStartIdentityRead: "present" as const,
    };
    MOCKS.readHostPidMetadata.mockResolvedValue(exactHost);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: exactHost,
    });
    MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "update-token" } })
      .mockResolvedValueOnce({ released: true });

    const intentPath = hostStopIntentPath("production");
    mkdirSync(intentPath, { recursive: true });
    const manager = vi.fn(async (command: string, args: readonly string[]) => {
      expect([command, ...args]).toEqual([
        "systemctl",
        "--user",
        "show",
        "--property=Version",
        "--value",
      ]);
      return { stdout: "255", stderr: "", exitCode: 0 };
    });
    try {
      await expect(
        withStopIntent(createLinuxController(manager)).stopForRestart(
          serviceLabelFor("production"),
          {
            stagedUpdate: false,
            force: false,
            shutdownMode: "require-cooperative",
          },
        ),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_STOP_INTENT_UNWRITABLE,
        exitCode: 1,
      });
      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual(["lifecycle.claimShutdown", "lifecycle.releaseShutdown"]);
      expect(manager).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(intentPath, { recursive: true, force: true });
    }
  });

  it("accepts a lost commit response only after the exact claimed host is proven gone", async () => {
    const exactHost = {
      ...LIVE_METADATA,
      processStartIdentity: "linux:fixture-boot 44",
      processStartIdentityRead: "present" as const,
    };
    MOCKS.readHostPidMetadata.mockResolvedValue(exactHost);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: exactHost,
    });
    MOCKS.getPublishedProcessIdentityVerdict
      .mockResolvedValueOnce("current")
      .mockResolvedValueOnce("dead");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "update-token" } })
      .mockRejectedValueOnce(new Error("commit response lost"))
      .mockRejectedValueOnce(new Error("release response lost"));

    await expect(
      requestStrictCooperativeShutdown(
        "production",
        "restart",
        null,
        undefined,
        undefined,
      ),
    ).resolves.toEqual({ kind: "stopped" });

    expect(MOCKS.getPublishedProcessIdentityVerdict).toHaveBeenNthCalledWith(
      2,
      exactHost.pid,
      exactHost.processStartIdentity,
    );
  });

  it.each([true, false])(
    "rechecks the addressed publication after announcement (undo available: %s)",
    async (canUndo) => {
      const exactHost = {
        ...LIVE_METADATA,
        processStartIdentity: "linux:fixture-boot 44",
        processStartIdentityRead: "present" as const,
      };
      const replacement = {
        ...exactHost,
        pid: exactHost.pid + 1,
        processStartIdentity: "linux:fixture-boot 45",
      };
      let currentHost = exactHost;
      MOCKS.readHostPidMetadata.mockImplementation(async () => currentHost);
      MOCKS.readHostPidMetadataEvidence.mockImplementation(async () => ({
        kind: "read",
        metadata: currentHost,
      }));
      MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ granted: { token: "update-token" } })
        .mockResolvedValueOnce({ released: true });
      const { promise: authorityGate, resolve: releaseAuthority } =
        Promise.withResolvers<void>();
      const { promise: authorityStarted, resolve: signalAuthorityStarted } =
        Promise.withResolvers<void>();
      let authorityChecks = 0;
      const undoIntent = vi.fn(async () => undefined);
      const beforeCommit = vi.fn(async () =>
        canUndo ? undoIntent : undefined,
      );

      const stopping = withServiceMutationAuthority(
        async () => {
          authorityChecks += 1;
          if (authorityChecks === 4) {
            signalAuthorityStarted();
            await authorityGate;
          }
        },
        () =>
          requestStrictCooperativeShutdown(
            "production",
            "restart",
            null,
            beforeCommit,
            {
              pid: exactHost.pid,
              startIdentity: exactHost.processStartIdentity,
            },
          ),
      );

      await Promise.race([
        authorityStarted,
        stopping.then(() => {
          throw new Error(
            "shutdown returned without its final authority check",
          );
        }),
      ]);
      currentHost = replacement;
      releaseAuthority();
      await expect(stopping).resolves.toMatchObject({ kind: "unreachable" });

      expect(undoIntent).toHaveBeenCalledTimes(canUndo ? 1 : 0);
      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual(["lifecycle.claimShutdown", "lifecycle.releaseShutdown"]);
    },
  );

  it("reports hung when the committed host outlives the exit grace", async () => {
    vi.useFakeTimers();
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    // Never dead: the gone-check passes and the exit-wait poll never
    // resolves, so the wait runs out its own timeout.
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "tok-3" } })
      .mockResolvedValueOnce({ committed: true });

    const pending = requestCooperativeShutdown(
      "production",
      "stop",
      "shutdown",
    );
    // SHUTDOWN_FORCE_EXIT_MS (30s) + STOP_EXIT_GRACE_MARGIN_MS (2s), plus
    // slack for the final poll.
    await vi.advanceTimersByTimeAsync(40_000);

    await expect(pending).resolves.toEqual({
      kind: "hung",
      pid: HOST_PID,
    });
  });
});

// The cooperative leg's liveness/identity checks must route through the
// ASYNC probe (`verifyProcessIdentityAsync`) end to end, never through the
// synchronous ones (`isProcessAlive` from `store/cli-lock`,
// `matchLiveProcessStartIdentity`) - those block the event loop on a
// platform probe (`ps`/`tasklist`) for as long as it takes, which is exactly
// what the async seam exists to avoid on this path.
describe("the supervisor teardown's cooperative leg never probes synchronously", () => {
  it("routes through verifyProcessIdentityAsync end to end with a pre-identity (processStartIdentity: null) record", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    // The gone-check (not gone) first, then the exit-wait poll (exited) -
    // ONE seam, two different call sites in sequence.
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "tok-u8-null-identity" } })
      .mockResolvedValueOnce({ committed: true });

    const outcome = await requestCooperativeShutdown(
      "production",
      "restart",
      "shutdown",
    );

    expect(MOCKS.isProcessAlive).not.toHaveBeenCalled();
    expect(MOCKS.matchLiveProcessStartIdentity).not.toHaveBeenCalled();
    expect(MOCKS.verifyProcessIdentityAsync).toHaveBeenCalled();
    expect(outcome).toEqual({ kind: "stopped" });
  });

  it("routes through verifyProcessIdentityAsync end to end with a valid recorded identity string", async () => {
    const identity = ownProcessStartIdentity();
    if (identity === null) {
      throw new Error(
        "test fixture: ownProcessStartIdentity() was null on this platform",
      );
    }
    MOCKS.readHostPidMetadata.mockResolvedValue({
      ...LIVE_METADATA,
      processStartIdentity: identity,
    });
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    MOCKS.callHostRpcAtEndpoint
      .mockResolvedValueOnce({ granted: { token: "tok-u8-with-identity" } })
      .mockResolvedValueOnce({ committed: true });

    const outcome = await requestCooperativeShutdown(
      "production",
      "restart",
      "shutdown",
    );

    expect(MOCKS.isProcessAlive).not.toHaveBeenCalled();
    expect(MOCKS.matchLiveProcessStartIdentity).not.toHaveBeenCalled();
    expect(MOCKS.verifyProcessIdentityAsync).toHaveBeenCalled();
    expect(outcome).toEqual({ kind: "stopped" });
  });
});

// A stop that runs under a service-mutation scope must stop mattering the
// moment the capability is lost: an "unreachable" outcome would let the caller
// escalate to a forced kill it no longer has the authority for. Legacy callers
// run without a scope, which every test above relies on.
describe("requestCooperativeShutdown under service mutation authority", () => {
  const authority = { lost: false, verifyCalls: 0, loseOnCall: Infinity };

  beforeEach(() => {
    authority.lost = false;
    authority.verifyCalls = 0;
    authority.loseOnCall = Infinity;
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.isProcessAlive.mockReturnValue(true);
  });

  const verify = async (): Promise<void> => {
    authority.verifyCalls += 1;
    if (authority.lost || authority.verifyCalls >= authority.loseOnCall) {
      throw new Error("capability revoked");
    }
  };

  async function rejectionOf(work: Promise<unknown>): Promise<unknown> {
    try {
      await work;
    } catch (error) {
      return error;
    }
    throw new Error("expected the shutdown request to reject");
  }

  it("aborts before dialing when authority is already gone at the claim", async () => {
    // Call 1 is the scope's own entry check; call 2 is the one right before
    // `claimShutdown`.
    authority.loseOnCall = 2;

    const error = await rejectionOf(
      withServiceMutationAuthority(verify, () =>
        requestCooperativeShutdown("production", "stop", "shutdown"),
      ),
    );

    expect(isServiceMutationAuthorityError(error)).toBe(true);
    expect(MOCKS.callHostRpcAtEndpoint).not.toHaveBeenCalled();
  });

  it("releases a granted claim and never commits when authority is lost while the claim response is pending", async () => {
    const claim: { grant: (() => void) | null } = { grant: null };
    MOCKS.callHostRpcAtEndpoint.mockImplementation(async (method: string) => {
      if (method !== "lifecycle.claimShutdown") return undefined;
      await new Promise<void>((resolve) => {
        claim.grant = resolve;
      });
      return { granted: { token: "tok-revoked" } };
    });

    const pending = rejectionOf(
      withServiceMutationAuthority(verify, () =>
        requestCooperativeShutdown("production", "stop", "shutdown"),
      ),
    );
    await vi.waitFor(() => expect(claim.grant).not.toBeNull());
    authority.lost = true;
    claim.grant?.();

    const error = await pending;

    expect(isServiceMutationAuthorityError(error)).toBe(true);
    expect(
      MOCKS.callHostRpcAtEndpoint.mock.calls.map(([method]) => method),
    ).toEqual(["lifecycle.claimShutdown", "lifecycle.releaseShutdown"]);
    expect(MOCKS.callHostRpcAtEndpoint.mock.calls[1]?.[1]).toEqual({
      token: "tok-revoked",
    });
  });
});

// `forceStopHostProcess`'s own contract: kill the pid directly (SIGTERM,
// then SIGKILL after the exit grace) with no RPC involved at any point, and
// map every outcome the way `requestCooperativeShutdown` does for the
// outcomes they share (`no-metadata`/`no-host`/`stopped`/`hung`), plus the
// two kill-failure shapes unique to signalling: ESRCH (already gone) versus
// anything else (must propagate, never read as a false "stopped").
describe("forceStopHostProcess", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports no-metadata without signalling anything when pid.json cannot be read", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(null);
    const killSpy = vi.spyOn(process, "kill");

    const outcome = await forceStopHostProcess("production", "stop");

    expect(outcome).toEqual({ kind: "no-metadata" });
    expect(MOCKS.isProcessAlive).not.toHaveBeenCalled();
    expect(killSpy).not.toHaveBeenCalled();
    // There is no pid.json to purge, and no-metadata is not one of the two
    // outcomes the wrapper purges on anyway.
    expect(MOCKS.removeHostPidMetadata).not.toHaveBeenCalled();
  });

  it("reports no-host without signalling when the recorded pid is PROVEN dead, and purges the stale pid.json", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.isProcessAlive.mockReturnValue(false);
    const killSpy = vi.spyOn(process, "kill");

    const outcome = await forceStopHostProcess("production", "stop");

    expect(outcome).toEqual({ kind: "no-host" });
    expect(killSpy).not.toHaveBeenCalled();
    // A stale pid.json naming a dead pid is exactly the state the desktop
    // health monitor reads as "crashed" once its own endpoint probe fails -
    // metadata present + endpoint dead = resurrect. Purge it.
    expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
  });

  it("reports stopped when SIGTERM alone is honored, without ever escalating to SIGKILL", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    // The pre-identity pre-flight gate is still the sync `isProcessAlive` -
    // alive, so the signal proceeds. The post-SIGTERM exit wait
    // (`waitForCooperativeExit`, shared with the cooperative leg) is the
    // ASYNC seam: gone on its first poll.
    MOCKS.isProcessAlive.mockReturnValueOnce(true);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

    const outcome = await forceStopHostProcess("production", "stop");

    expect(outcome).toEqual({ kind: "stopped" });
    expect(killSpy).toHaveBeenCalledTimes(1);
    expect(killSpy).toHaveBeenCalledWith(HOST_PID, "SIGTERM");
    // The purge is class-complete on the OUTCOME, not on how "stopped" was
    // reached: a graceful SIGTERM exit still leaves a race where the host's
    // own unlink and this check interleave, so the wrapper purges (best
    // effort, idempotent) on every "stopped"/"no-host" outcome regardless of
    // which signal actually landed.
    expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
  });

  it("escalates to SIGKILL once SIGTERM is survived through the full exit grace, and reports stopped when SIGKILL lands", async () => {
    vi.useFakeTimers();
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    let sigkillSent = false;
    const killSpy = vi
      .spyOn(process, "kill")
      .mockImplementation((_pid, signal) => {
        if (signal === "SIGKILL") sigkillSent = true;
        return true;
      });
    // Alive right up until SIGKILL actually lands - proves SIGTERM's own
    // wait ran to its full timeout rather than exiting early. The pre-flight
    // gate stays the sync `isProcessAlive`; both exit waits (post-SIGTERM,
    // post-SIGKILL) share the ASYNC `waitForCooperativeExit` seam.
    MOCKS.isProcessAlive.mockImplementation(() => !sigkillSent);
    MOCKS.verifyProcessIdentityAsync.mockImplementation(async () =>
      sigkillSent ? "dead" : "alive-same",
    );

    const pending = forceStopHostProcess("production", "stop");
    // SHUTDOWN_FORCE_EXIT_MS (30s) + STOP_EXIT_GRACE_MARGIN_MS (2s), plus
    // slack for the final poll - same margin the cooperative "hung" case
    // above uses for the identical wait helper.
    await vi.advanceTimersByTimeAsync(40_000);

    await expect(pending).resolves.toEqual({ kind: "stopped" });
    expect(killSpy).toHaveBeenCalledTimes(2);
    expect(killSpy).toHaveBeenNthCalledWith(1, HOST_PID, "SIGTERM");
    expect(killSpy).toHaveBeenNthCalledWith(2, HOST_PID, "SIGKILL");
    // SIGKILL never lets the host's own shutdown handler unlink pid.json -
    // the CLI must finish that contract itself, or a dead pid with pid.json
    // still present reads as a crash to the desktop's health watchdog and
    // gets auto-respawned, undoing the stop the user just forced.
    expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
    // The null-identity fallback skips revalidation entirely, before SIGTERM
    // AND before SIGKILL - a pre-identity pid.json never calls the verdict.
    expect(MOCKS.getPublishedProcessIdentityVerdict).not.toHaveBeenCalled();
  });

  it("still reports stopped even when removing pid.json after a confirmed SIGKILL fails", async () => {
    // Best-effort: the stop itself already succeeded (the process is
    // observed gone), so a failure tidying up pid.json must not turn a
    // successful forced stop into an error.
    vi.useFakeTimers();
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    let sigkillSent = false;
    vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      if (signal === "SIGKILL") sigkillSent = true;
      return true;
    });
    MOCKS.isProcessAlive.mockImplementation(() => !sigkillSent);
    MOCKS.verifyProcessIdentityAsync.mockImplementation(async () =>
      sigkillSent ? "dead" : "alive-same",
    );
    MOCKS.removeHostPidMetadata.mockRejectedValue(
      new Error("EACCES: permission denied"),
    );

    const pending = forceStopHostProcess("production", "stop");
    await vi.advanceTimersByTimeAsync(40_000);

    await expect(pending).resolves.toEqual({ kind: "stopped" });
  });

  it("reports hung when the process survives BOTH SIGTERM and SIGKILL through their exit graces", async () => {
    vi.useFakeTimers();
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.isProcessAlive.mockReturnValue(true);
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

    const pending = forceStopHostProcess("production", "stop");
    // Two full exit-grace waits back to back (SIGTERM's, then SIGKILL's).
    await vi.advanceTimersByTimeAsync(80_000);

    await expect(pending).resolves.toEqual({
      kind: "hung",
      pid: HOST_PID,
    });
    expect(killSpy).toHaveBeenCalledTimes(2);
    // The pid was never confirmed gone, so the CLI must not touch pid.json -
    // that would tell the world the host stopped when it did not.
    expect(MOCKS.removeHostPidMetadata).not.toHaveBeenCalled();
  });

  it("reads an ESRCH from process.kill as already-exited, without waiting", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.isProcessAlive.mockReturnValueOnce(true); // pre-flight only
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    });

    const outcome = await forceStopHostProcess("production", "stop");

    expect(outcome).toEqual({ kind: "stopped" });
    expect(MOCKS.isProcessAlive).toHaveBeenCalledTimes(1);
    expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
  });

  it("propagates any kill failure OTHER than ESRCH instead of reporting a false stop", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.isProcessAlive.mockReturnValue(true);
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    });

    await expect(forceStopHostProcess("production", "stop")).rejects.toThrow(
      "not permitted",
    );
  });

  // Identity-before-signal: a pid.json that survived a crash can name a
  // RECYCLED pid, so once a start identity is recorded, liveness alone is no
  // longer enough to justify a signal - see the identical rule in
  // `getPublishedProcessIdentityVerdict`'s own doc comment. These pin the
  // three verdicts that reach `forceStopHostProcess`, plus the fallback for
  // pid.json files written before the field existed.
  describe("process identity verification", () => {
    const IDENTITY_METADATA = {
      ...LIVE_METADATA,
      processStartIdentity: "darwin:1699999999.123456",
    };

    it("a pre-identity pid.json (processStartIdentity: null) falls back to the plain liveness gate, and never calls the identity verdict", async () => {
      MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
      MOCKS.isProcessAlive.mockReturnValue(false);

      const outcome = await forceStopHostProcess("production", "stop");

      expect(outcome).toEqual({ kind: "no-host" });
      expect(MOCKS.getPublishedProcessIdentityVerdict).not.toHaveBeenCalled();
      expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
    });

    it("identity 'current' lets the pid be signalled, exactly like a proven-alive legacy pid.json", async () => {
      MOCKS.readHostPidMetadata.mockResolvedValue(IDENTITY_METADATA);
      MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
      // Gone on the first post-SIGTERM poll - the ASYNC exit-wait seam, not
      // the (unused here) sync `isProcessAlive`.
      MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
      const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

      const outcome = await forceStopHostProcess("production", "stop");

      expect(MOCKS.getPublishedProcessIdentityVerdict).toHaveBeenCalledWith(
        HOST_PID,
        "darwin:1699999999.123456",
      );
      expect(outcome).toEqual({ kind: "stopped" });
      expect(killSpy).toHaveBeenCalledTimes(1);
      expect(killSpy).toHaveBeenCalledWith(HOST_PID, "SIGTERM");
      expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
    });

    it("identity 'mismatch' proves the pid was recycled: no-host, and NO signal is ever sent - but the stale pid.json IS purged", async () => {
      MOCKS.readHostPidMetadata.mockResolvedValue(IDENTITY_METADATA);
      MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("mismatch");
      const killSpy = vi.spyOn(process, "kill");

      const outcome = await forceStopHostProcess("production", "stop");

      expect(outcome).toEqual({ kind: "no-host" });
      expect(killSpy).not.toHaveBeenCalled();
      // The legacy liveness gate is bypassed entirely once an identity is
      // recorded - it must not run a second, contradictory check.
      expect(MOCKS.isProcessAlive).not.toHaveBeenCalled();
      // A recycled-pid impostor is exactly the resurrection risk: the
      // record still names a pid, the endpoint behind it is dead, and the
      // desktop health monitor would read that combination as a crash.
      expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
    });

    it("identity 'dead' also reports no-host without signalling - the other half of the dead-or-mismatch branch", async () => {
      MOCKS.readHostPidMetadata.mockResolvedValue(IDENTITY_METADATA);
      MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("dead");
      const killSpy = vi.spyOn(process, "kill");

      const outcome = await forceStopHostProcess("production", "stop");

      expect(outcome).toEqual({ kind: "no-host" });
      expect(killSpy).not.toHaveBeenCalled();
      expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
    });

    it("identity 'indeterminate' forbids signalling: reports identity-unverified rather than guessing, and does NOT purge", async () => {
      MOCKS.readHostPidMetadata.mockResolvedValue(IDENTITY_METADATA);
      MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue(
        "indeterminate",
      );
      const killSpy = vi.spyOn(process, "kill");

      const outcome = await forceStopHostProcess("production", "stop");

      // The error directions are not symmetric: a refused force stop is
      // retryable, but a SIGKILL delivered to a recycled pid's unrelated
      // occupant is not - so "cannot tell" must never fall through to a
      // signal.
      expect(outcome).toEqual({
        kind: "identity-unverified",
        pid: HOST_PID,
      });
      expect(killSpy).not.toHaveBeenCalled();
      // "Cannot tell" must not purge either - a live, unverifiable occupant
      // may still be the real host, and removing pid.json out from under it
      // is its own resurrection risk if the real host later exits cleanly.
      expect(MOCKS.removeHostPidMetadata).not.toHaveBeenCalled();
    });

    // The FIRST identity check only proves the occupant was ours at the
    // moment before SIGTERM. The host can exit in the last instants of the
    // ~32s exit grace and the OS can hand the pid to a stranger before the
    // final liveness poll observes it - so the same invariant has to be
    // re-proven immediately before the irreversible SIGKILL, not assumed to
    // still hold from ~32s earlier.
    describe("pre-SIGKILL revalidation", () => {
      it("second call 'mismatch': the host already exited after SIGTERM - stopped, SIGKILL is NEVER sent, and the stale pid.json IS purged", async () => {
        vi.useFakeTimers();
        MOCKS.readHostPidMetadata.mockResolvedValue(IDENTITY_METADATA);
        MOCKS.getPublishedProcessIdentityVerdict
          .mockResolvedValueOnce("current") // pre-SIGTERM check
          .mockResolvedValueOnce("mismatch"); // pre-SIGKILL revalidation
        // Alive throughout the SIGTERM wait, so it survives to the
        // revalidation point instead of exiting cleanly first - the exit
        // wait is the ASYNC seam here, since an identity-bearing record never
        // consults the sync `isProcessAlive` fallback.
        MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
        const killSpy = vi
          .spyOn(process, "kill")
          .mockImplementation(() => true);

        const pending = forceStopHostProcess("production", "stop");
        await vi.advanceTimersByTimeAsync(40_000);

        await expect(pending).resolves.toEqual({ kind: "stopped" });
        expect(MOCKS.getPublishedProcessIdentityVerdict).toHaveBeenCalledTimes(
          2,
        );
        expect(killSpy).toHaveBeenCalledTimes(1);
        expect(killSpy).toHaveBeenCalledWith(HOST_PID, "SIGTERM");
        // The purge is keyed on the FINAL outcome, not on which signal (if
        // any) actually landed: "stopped" here means the host exited on its
        // own after SIGTERM, and the wrapper purges on every "stopped"/
        // "no-host" outcome regardless of how it was reached.
        expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
      });

      it("second call 'indeterminate': the escalation is refused too - identity-unverified, no SIGKILL sent", async () => {
        vi.useFakeTimers();
        MOCKS.readHostPidMetadata.mockResolvedValue(IDENTITY_METADATA);
        MOCKS.getPublishedProcessIdentityVerdict
          .mockResolvedValueOnce("current")
          .mockResolvedValueOnce("indeterminate");
        MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
        const killSpy = vi
          .spyOn(process, "kill")
          .mockImplementation(() => true);

        const pending = forceStopHostProcess("production", "stop");
        await vi.advanceTimersByTimeAsync(40_000);

        await expect(pending).resolves.toEqual({
          kind: "identity-unverified",
          pid: HOST_PID,
        });
        expect(killSpy).toHaveBeenCalledTimes(1);
        expect(killSpy).toHaveBeenCalledWith(HOST_PID, "SIGTERM");
        expect(MOCKS.removeHostPidMetadata).not.toHaveBeenCalled();
      });

      it("second call 'current': the escalation proceeds and SIGKILL is sent", async () => {
        vi.useFakeTimers();
        MOCKS.readHostPidMetadata.mockResolvedValue(IDENTITY_METADATA);
        // Both the pre-SIGTERM check and the pre-SIGKILL revalidation answer
        // "current" - the occupant is proven to still be the host at each
        // gate.
        MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
        let sigkillSent = false;
        const killSpy = vi
          .spyOn(process, "kill")
          .mockImplementation((_pid, signal) => {
            if (signal === "SIGKILL") sigkillSent = true;
            return true;
          });
        MOCKS.verifyProcessIdentityAsync.mockImplementation(async () =>
          sigkillSent ? "dead" : "alive-same",
        );

        const pending = forceStopHostProcess("production", "stop");
        await vi.advanceTimersByTimeAsync(40_000);

        await expect(pending).resolves.toEqual({ kind: "stopped" });
        // Both gates were actually consulted with the SAME recorded
        // identity - the first before SIGTERM, the second before SIGKILL.
        expect(MOCKS.getPublishedProcessIdentityVerdict).toHaveBeenCalledTimes(
          2,
        );
        expect(
          MOCKS.getPublishedProcessIdentityVerdict,
        ).toHaveBeenNthCalledWith(1, HOST_PID, "darwin:1699999999.123456");
        expect(
          MOCKS.getPublishedProcessIdentityVerdict,
        ).toHaveBeenNthCalledWith(2, HOST_PID, "darwin:1699999999.123456");
        expect(killSpy).toHaveBeenCalledTimes(2);
        expect(killSpy).toHaveBeenNthCalledWith(1, HOST_PID, "SIGTERM");
        expect(killSpy).toHaveBeenNthCalledWith(2, HOST_PID, "SIGKILL");
        expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
      });
    });
  });

  // Instance-matched purge: the wrapper's purge fires only when a FRESH
  // re-read of pid.json (taken AFTER the outcome settles) still names the
  // exact instance the signals were aimed at (same pid, same
  // processStartIdentity). A supervisor relaunched mid-stop can snapshot the
  // pre-existing stop intent as already served and publish a REPLACEMENT
  // pid.json in the window between the signal and this re-read -
  // unconditionally unlinking would delete the replacement's record,
  // leaving that host running but undiscoverable. `readHostPidMetadata` is
  // mocked with `mockResolvedValueOnce` per call here: the FIRST call is
  // `signalHostForForcedStop`'s own read (which becomes `actedOn`), the
  // SECOND is the wrapper's post-outcome re-read - exactly two calls total
  // regardless of how many identity checks ran in between, since metadata is
  // read once at the top and reused for the rest of the signal flow.
  describe("instance-matched purge", () => {
    it("does NOT purge when the re-read pid.json names a DIFFERENT pid (a replacement instance published mid-stop) - outcome is still stopped", async () => {
      MOCKS.readHostPidMetadata
        .mockResolvedValueOnce(LIVE_METADATA) // signalHostForForcedStop's read -> actedOn
        .mockResolvedValueOnce({ ...LIVE_METADATA, pid: fixturePid(9999) }); // wrapper's re-read: a replacement
      MOCKS.isProcessAlive.mockReturnValueOnce(true);
      MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
      vi.spyOn(process, "kill").mockImplementation(() => true);

      const outcome = await forceStopHostProcess("production", "stop");

      expect(outcome).toEqual({ kind: "stopped" });
      expect(MOCKS.removeHostPidMetadata).not.toHaveBeenCalled();
    });

    it("does NOT purge when the re-read pid.json keeps the same pid but a DIFFERENT processStartIdentity (the pid was recycled into a new instance) - outcome is still stopped", async () => {
      MOCKS.readHostPidMetadata
        .mockResolvedValueOnce(LIVE_METADATA)
        .mockResolvedValueOnce({
          ...LIVE_METADATA,
          processStartIdentity: "darwin:1700000000.000000",
        });
      MOCKS.isProcessAlive.mockReturnValueOnce(true);
      MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
      vi.spyOn(process, "kill").mockImplementation(() => true);

      const outcome = await forceStopHostProcess("production", "stop");

      expect(outcome).toEqual({ kind: "stopped" });
      expect(MOCKS.removeHostPidMetadata).not.toHaveBeenCalled();
    });

    it("does NOT purge when the record vanished before the re-read (the host's own shutdown handler already unlinked it) - outcome is still stopped", async () => {
      MOCKS.readHostPidMetadata
        .mockResolvedValueOnce(LIVE_METADATA)
        .mockResolvedValueOnce(null);
      MOCKS.isProcessAlive.mockReturnValueOnce(true);
      MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
      vi.spyOn(process, "kill").mockImplementation(() => true);

      const outcome = await forceStopHostProcess("production", "stop");

      expect(outcome).toEqual({ kind: "stopped" });
      expect(MOCKS.removeHostPidMetadata).not.toHaveBeenCalled();
    });

    it("DOES purge when the re-read pid.json still names the exact same instance (same pid, same processStartIdentity) - the ordinary confirmed-stop case", async () => {
      MOCKS.readHostPidMetadata
        .mockResolvedValueOnce(LIVE_METADATA)
        .mockResolvedValueOnce({ ...LIVE_METADATA });
      MOCKS.isProcessAlive.mockReturnValueOnce(true);
      MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
      vi.spyOn(process, "kill").mockImplementation(() => true);

      const outcome = await forceStopHostProcess("production", "stop");

      expect(outcome).toEqual({ kind: "stopped" });
      expect(MOCKS.removeHostPidMetadata).toHaveBeenCalledWith("production");
    });
  });
});

// `StopServiceOptions.onHostAddressed`, reported from the engine's OWN reads:
// the install lifecycle's restore after a refused swap owes the machine a
// host only if this stop took one down, and neither `externally-managed` nor
// a `void` resolution can say so. It fires once a live, current host is about
// to be claimed or signalled - never for a missing record, a dead pid, or an
// identity the engine refuses to signal.
// A forced stop confirmed for one host process (`withStopTarget`) asks again
// immediately before each direct signal: these signals take no service
// authority, so the scope is the only thing that can hold them to the host
// the person confirmed. `pid.json` is staged through the evidence reader the
// scope uses; `readHostPidMetadata` is what the signals are aimed by.
describe("forceStopHostProcess inside a scope for one confirmed host", () => {
  const CONFIRMED_HOST = {
    pid: HOST_PID,
    startIdentity: "linux:boot-a 4242",
  };
  const PUBLISHED_CONFIRMED = {
    kind: "read",
    metadata: {
      ...LIVE_METADATA,
      processStartIdentity: CONFIRMED_HOST.startIdentity,
    },
  };

  // A live process other than the confirmed one: this test process, under its
  // own identity.
  function publishedReplacement() {
    return {
      kind: "read",
      metadata: {
        ...LIVE_METADATA,
        pid: process.pid,
        processStartIdentity: ownProcessStartIdentity(),
      },
    };
  }

  // The signals that reached a process. The scope's own identity probe also
  // goes through `process.kill`, with signal 0, which delivers nothing.
  function deliveredSignals(spy: {
    readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
  }): string[] {
    return spy.mock.calls
      .filter(([, signal]) => signal !== 0)
      .map(([pid, signal]) => `${String(pid)} ${String(signal)}`);
  }

  function forceStopInScope() {
    return withStopTarget("host stop", "production", CONFIRMED_HOST, () =>
      forceStopHostProcess("production", "stop"),
    );
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends no signal, and refuses E_HOST_RESTART_TARGET_CHANGED, when pid.json already names a different live host", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue(publishedReplacement());
    MOCKS.isProcessAlive.mockReturnValue(true);
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

    await expect(forceStopInScope()).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
    });

    expect(deliveredSignals(killSpy)).toEqual([]);
  });

  it("sends the SIGTERM but never the SIGKILL when a different live host is published during the SIGTERM grace", async () => {
    vi.useFakeTimers();
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue(PUBLISHED_CONFIRMED);
    MOCKS.isProcessAlive.mockReturnValue(true);
    const killSpy = vi
      .spyOn(process, "kill")
      .mockImplementation((_pid, signal) => {
        // The replacement appears as the SIGTERM lands; the confirmed host
        // survives it.
        if (signal === "SIGTERM") {
          MOCKS.readHostPidMetadataEvidence.mockResolvedValue(
            publishedReplacement(),
          );
        }
        return true;
      });

    const settled = forceStopInScope().then(
      () => null,
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(40_000);

    await expect(settled).resolves.toMatchObject({
      code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
      message: expect.stringContaining(
        "SIGTERM had already been sent to the confirmed host",
      ),
    });
    expect(deliveredSignals(killSpy)).toEqual([`${HOST_PID} SIGTERM`]);
  });

  // A refusal addresses nothing: the host is reported addressed, and the
  // force-stop logged, only for a signal that is then sent.
  it("does not report the host addressed, and says nothing was stopped, when the refusal is at the SIGTERM", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue(publishedReplacement());
    MOCKS.isProcessAlive.mockReturnValue(true);
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    const onHostAddressed = vi.fn();

    await expect(
      withStopTarget("host restart", "production", CONFIRMED_HOST, () =>
        forceStopHostProcessReporting("production", "stop", onHostAddressed),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
      message: expect.stringContaining("so nothing was stopped"),
    });

    expect(onHostAddressed).not.toHaveBeenCalled();
    expect(MOCKS.loggerWarn).not.toHaveBeenCalled();
    expect(deliveredSignals(killSpy)).toEqual([]);
  });

  it("signals as before while pid.json still names the confirmed host", async () => {
    vi.useFakeTimers();
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue(PUBLISHED_CONFIRMED);
    let sigkillSent = false;
    const killSpy = vi
      .spyOn(process, "kill")
      .mockImplementation((_pid, signal) => {
        if (signal === "SIGKILL") sigkillSent = true;
        return true;
      });
    MOCKS.isProcessAlive.mockImplementation(() => !sigkillSent);
    MOCKS.verifyProcessIdentityAsync.mockImplementation(async () =>
      sigkillSent ? "dead" : "alive-same",
    );

    const pending = forceStopInScope();
    await vi.advanceTimersByTimeAsync(40_000);

    await expect(pending).resolves.toEqual({ kind: "stopped" });
    expect(deliveredSignals(killSpy)).toEqual([
      `${HOST_PID} SIGTERM`,
      `${HOST_PID} SIGKILL`,
    ]);
  });
});

// The cooperative request is also a stop confirmed for one host: it claims,
// then commits, and the host a replacement can be published between the two.
// The refusal has to leave as the mutation-authority failure it is - a
// stand-down that answered `unreachable` instead would let a macOS restart
// carry on to a forced recycle of the job.
describe("requestCooperativeShutdown inside a scope for one confirmed host", () => {
  const CONFIRMED_HOST = {
    pid: HOST_PID,
    startIdentity: "linux:boot-a 4242",
  };

  it("rejects, releasing the claim and never committing, when a different live host is published during the claim", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: {
        ...LIVE_METADATA,
        processStartIdentity: CONFIRMED_HOST.startIdentity,
      },
    });
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    MOCKS.callHostRpcAtEndpoint.mockImplementation(async (method: string) => {
      if (method === "lifecycle.claimShutdown") {
        // The replacement appears while the claim is in flight.
        MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
          kind: "read",
          metadata: {
            ...LIVE_METADATA,
            pid: process.pid,
            processStartIdentity: ownProcessStartIdentity(),
          },
        });
        return { granted: { token: "tok-claim" } };
      }
      return { committed: true };
    });

    const error: unknown = await withStopTarget(
      "host restart",
      "production",
      CONFIRMED_HOST,
      () => requestCooperativeShutdown("production", "restart", "restart"),
    ).then(
      (outcome: unknown) => outcome,
      (cause: unknown) => cause,
    );

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
    });
    expect(isServiceMutationAuthorityError(error)).toBe(true);
    expect(
      MOCKS.callHostRpcAtEndpoint.mock.calls.map(([method]) => method),
    ).toEqual(["lifecycle.claimShutdown", "lifecycle.releaseShutdown"]);
  });
});

describe("onHostAddressed", () => {
  afterEach(() => {
    // `process.kill` spies accumulate across tests otherwise.
    vi.restoreAllMocks();
  });

  it("cooperative: fires once, after the liveness read and before the claim, for a live host", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync
      .mockResolvedValueOnce("alive-same")
      .mockResolvedValue("dead");
    const onHostAddressed = vi.fn();
    MOCKS.callHostRpcAtEndpoint.mockImplementation(async (method: string) => {
      // The report precedes the first RPC.
      expect(onHostAddressed).toHaveBeenCalledTimes(1);
      return method === "lifecycle.claimShutdown"
        ? { granted: { token: "tok-1" } }
        : { committed: true };
    });

    const outcome = await requestCooperativeShutdownReporting(
      "production",
      "stop",
      "shutdown",
      onHostAddressed,
    );

    expect(outcome).toEqual({ kind: "stopped" });
    expect(onHostAddressed).toHaveBeenCalledTimes(1);
  });

  it("cooperative: still fires when the claim then fails - the host was addressed whatever the RPC did", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("alive-same");
    MOCKS.callHostRpcAtEndpoint.mockRejectedValue(new Error("dial failed"));
    const onHostAddressed = vi.fn();

    const outcome = await requestCooperativeShutdownReporting(
      "production",
      "stop",
      "shutdown",
      onHostAddressed,
    );

    expect(outcome).toMatchObject({ kind: "unreachable" });
    expect(onHostAddressed).toHaveBeenCalledTimes(1);
  });

  it("cooperative: does not fire for a missing record or a dead pid", async () => {
    const onHostAddressed = vi.fn();
    MOCKS.readHostPidMetadata.mockResolvedValue(null);
    await expect(
      requestCooperativeShutdownReporting(
        "production",
        "stop",
        "shutdown",
        onHostAddressed,
      ),
    ).resolves.toEqual({ kind: "no-metadata" });

    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
    await expect(
      requestCooperativeShutdownReporting(
        "production",
        "stop",
        "shutdown",
        onHostAddressed,
      ),
    ).resolves.toEqual({ kind: "no-host" });

    expect(onHostAddressed).not.toHaveBeenCalled();
  });

  it("forced: fires once the pid is verified live, before SIGTERM", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.isProcessAlive.mockReturnValueOnce(true);
    MOCKS.verifyProcessIdentityAsync.mockResolvedValue("dead");
    const onHostAddressed = vi.fn();
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
      expect(onHostAddressed).toHaveBeenCalledTimes(1);
      return true;
    });

    const outcome = await forceStopHostProcessReporting(
      "production",
      "stop",
      onHostAddressed,
    );

    expect(outcome).toEqual({ kind: "stopped" });
    expect(killSpy).toHaveBeenCalledTimes(1);
    expect(onHostAddressed).toHaveBeenCalledTimes(1);
  });

  it("forced: does not fire for a dead pid, which is never signalled", async () => {
    MOCKS.readHostPidMetadata.mockResolvedValue(LIVE_METADATA);
    MOCKS.isProcessAlive.mockReturnValue(false);
    const killSpy = vi.spyOn(process, "kill");
    const onHostAddressed = vi.fn();

    const outcome = await forceStopHostProcessReporting(
      "production",
      "stop",
      onHostAddressed,
    );

    expect(outcome).toEqual({ kind: "no-host" });
    expect(killSpy).not.toHaveBeenCalled();
    expect(onHostAddressed).not.toHaveBeenCalled();
  });
});

describe("the host refuses the update's claim as unverified or unchecked", () => {
  const exactHost = {
    ...LIVE_METADATA,
    processStartIdentity: "linux:fixture-boot 44",
    processStartIdentityRead: "present" as const,
  };
  const refusals = [
    {
      denied: "update-unverified",
      code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED,
      message:
        "The update wasn't installed: its signature could not be verified.",
    },
    {
      denied: "update-unchecked",
      code: CLI_ERROR_CODES.HOST_UPDATE_UNCHECKED,
      message:
        "The update wasn't installed: its signature could not be checked now. Try again later.",
    },
  ] as const;

  beforeEach(() => {
    MOCKS.readHostPidMetadata.mockResolvedValue(exactHost);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: exactHost,
    });
    MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
  });

  const updateClaimInExitWorker = () =>
    asWindowsHostStopWorker(() =>
      requestShutdownClaimReportingWithCause(
        "production",
        "restart",
        "update",
        null,
        30_000,
      ),
    );

  it.each(refusals)(
    "the strict update lane reads $denied as a refusal after one claim carrying the update cause",
    async ({ denied }) => {
      MOCKS.callHostRpcAtEndpoint.mockResolvedValueOnce({ denied });

      await expect(
        requestStrictCooperativeShutdown(
          "production",
          "restart",
          null,
          undefined,
          undefined,
        ),
      ).resolves.toEqual({ kind: "update-refused", denied });

      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(1);
      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledWith(
        "lifecycle.claimShutdown",
        expect.objectContaining({ restartCause: "update" }),
        expect.objectContaining({ hostId: exactHost.hostId }),
      );
    },
  );

  it.each(refusals)(
    "the exit worker reports $denied from its first update-cause claim without re-asking",
    async ({ denied, code, message }) => {
      MOCKS.callHostRpcAtEndpoint.mockResolvedValueOnce({ denied });

      await expect(updateClaimInExitWorker()).rejects.toMatchObject({
        code,
        message,
      });

      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual(["lifecycle.claimShutdown"]);
      expect(MOCKS.callHostRpcAtEndpoint.mock.calls[0]?.[1]).toMatchObject({
        restartCause: "update",
      });
    },
  );

  it.each(refusals)(
    "the exit worker reports $denied from its busy re-ask without another claim",
    async ({ denied, code, message }) => {
      MOCKS.callHostRpcAtEndpoint
        .mockResolvedValueOnce({ denied: "busy" })
        .mockResolvedValueOnce({ denied });

      await expect(updateClaimInExitWorker()).rejects.toMatchObject({
        code,
        message,
      });

      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
      ).toEqual(["lifecycle.claimShutdown", "lifecycle.claimShutdown"]);
      expect(
        MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[1]),
      ).toEqual([
        expect.objectContaining({ restartCause: "update" }),
        expect.objectContaining({ restartCause: "update" }),
      ]);
    },
  );

  it.each(refusals)(
    "requireCooperativeShutdown ends the update with $code for $denied",
    async ({ denied, code, message }) => {
      MOCKS.callHostRpcAtEndpoint.mockResolvedValueOnce({ denied });

      const rejection = requireCooperativeShutdown("production", "restart", {
        stagedUpdate: false,
        force: false,
      });

      await expect(rejection).rejects.toMatchObject({ code, message });
      await expect(rejection).rejects.toSatisfy(
        (error: Error) => !error.message.includes("--force"),
      );
    },
  );

  it("requireCooperativeShutdown still reads busy as a deferral", async () => {
    MOCKS.callHostRpcAtEndpoint.mockResolvedValueOnce({ denied: "busy" });

    await expect(
      requireCooperativeShutdown("production", "restart", {
        stagedUpdate: false,
        force: false,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: "The host isn't ready to restart. The update is still waiting.",
    });
  });

  const lanes = [
    {
      lane: "requestCooperativeShutdown",
      run: () => requestCooperativeShutdown("production", "stop", "shutdown"),
    },
    {
      lane: "requestCooperativeShutdownReporting",
      run: () =>
        requestCooperativeShutdownReporting(
          "production",
          "stop",
          "shutdown",
          null,
        ),
    },
    {
      lane: "requestShutdownClaimReporting",
      run: () =>
        requestShutdownClaimReporting(
          "production",
          "stop",
          "shutdown",
          null,
          30_000,
        ),
    },
  ] as const;
  const cases = lanes.flatMap(({ lane, run }) =>
    refusals.map(({ denied }) => ({ lane, run, denied })),
  );

  it.each(cases)(
    "$lane folds $denied to busy and logs it once",
    async ({ run, denied }) => {
      MOCKS.callHostRpcAtEndpoint.mockResolvedValueOnce({ denied });

      await expect(run()).resolves.toEqual({ kind: "busy" });

      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(1);
      expect(MOCKS.loggerWarn).toHaveBeenCalledTimes(1);
      expect(MOCKS.loggerWarn).toHaveBeenCalledWith(expect.any(String), {
        lane: "stop",
        denied,
      });
    },
  );

  it.each(refusals)(
    "the strict stop lane folds $denied to busy and logs it once",
    async ({ denied }) => {
      MOCKS.callHostRpcAtEndpoint.mockResolvedValueOnce({ denied });

      await expect(
        requestStrictCooperativeShutdown(
          "production",
          "shutdown",
          null,
          undefined,
          undefined,
        ),
      ).resolves.toEqual({ kind: "busy" });

      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledTimes(1);
      expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledWith(
        "lifecycle.claimShutdown",
        expect.objectContaining({ intent: "shutdown" }),
        expect.objectContaining({ hostId: exactHost.hostId }),
      );
      expect(MOCKS.callHostRpcAtEndpoint.mock.calls[0]?.[1]).not.toHaveProperty(
        "restartCause",
      );
      expect(MOCKS.loggerWarn).toHaveBeenCalledTimes(1);
      expect(MOCKS.loggerWarn).toHaveBeenCalledWith(expect.any(String), {
        lane: "stop",
        denied,
      });
    },
  );
});

describe("requestRemovalShutdown", () => {
  const host = {
    ...LIVE_METADATA,
    processStartIdentity: "linux:fixture-boot 44",
    processStartIdentityRead: "present" as const,
  };
  const target = { pid: host.pid, startIdentity: host.processStartIdentity };

  beforeEach(() => {
    MOCKS.readHostPidMetadata.mockResolvedValue(host);
    MOCKS.readHostPidMetadataEvidence.mockResolvedValue({
      kind: "read",
      metadata: host,
    });
    MOCKS.getPublishedProcessIdentityVerdict.mockResolvedValue("current");
  });

  it("claims a shutdown for removal, and only from a host that checks for one", async () => {
    MOCKS.callHostRpcAtEndpoint.mockResolvedValue({ denied: "busy" });

    await expect(
      requestRemovalShutdown("production", target, async () => undefined),
    ).resolves.toEqual({ kind: "busy" });

    expect(MOCKS.callHostRpcAtEndpoint).toHaveBeenCalledExactlyOnceWith(
      "lifecycle.claimShutdown",
      {
        transitionId: expect.stringMatching(/^cli-uninstall-/),
        ttl: expect.any(Number),
        intent: "shutdown",
        purpose: "removal",
      },
      { hostId: host.hostId, websocketUrl: host.websocketUrl },
      expect.objectContaining({
        requiredHostMethodVersion: {
          method: "lifecycle.claimShutdown",
          version: { major: 1, minor: 4 },
        },
      }),
    );
  });

  it("asks for a separate stop of a host too old to check, never for --force", async () => {
    MOCKS.callHostRpcAtEndpoint.mockRejectedValue(
      new HostMethodVersionUnsatisfiedError({
        requirement: {
          method: "lifecycle.claimShutdown",
          version: { major: 1, minor: 4 },
        },
        negotiated: { major: 1, minor: 3 },
        requestId: "removal-claim",
        method: "lifecycle.claimShutdown",
        hostId: host.hostId,
      }),
    );
    const announce = vi.fn(async () => undefined);

    const refusal: unknown = await requestRemovalShutdown(
      "production",
      target,
      announce,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(refusal).toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      message: expect.stringContaining("Stop the host before removing Traycer"),
      details: { serviceDeregistrationRequested: false },
    });
    expect(String(refusal)).not.toContain("--force");
    expect(announce).not.toHaveBeenCalled();
    expect(
      MOCKS.callHostRpcAtEndpoint.mock.calls.map((call) => call[0]),
    ).toEqual(["lifecycle.claimShutdown"]);
  });
});
