// Exercise the landing banner's live host.status read through a real
// HostClient and its durable attempt through RunnerHostProvider. Stub host
// selection so an unreachable host tests fallback to the controller record.
interface HostBindingFixture {
  readonly directory: {
    readonly getLocalHostId: () => string | null;
    readonly onChange: (cb: () => void) => { dispose: () => void };
  };
}
const hostBindingMock = vi.hoisted(
  (): { current: HostBindingFixture | null } => ({ current: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

const clientForHostIdMock = vi.hoisted(
  (): { current: (hostId: string | null) => unknown } => ({
    current: () => null,
  }),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    clientForHostIdMock.current(hostId),
}));

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostControllerStatus,
  IHostManagement,
  LocalAttemptFacts,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostStatusUpdateOperationV2 } from "@traycer/protocol/host/status/index";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { buildOverviewHostFixture } from "@/components/settings/panels/__tests__/host-overview-test-support";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { useLocalHostUpdateOperation } from "../use-local-host-update-operation";
import { hostControllerStatusQueryOptions } from "@/hooks/runner/use-runner-host-controller-status-query";
import {
  LOCAL_LIVENESS_PROOF_MS,
  holdsLifecycleGate,
} from "@/lib/host/fleet-update/fleet-update-view";

const LOCAL_HOST_ID = "local-1";

function localAttempt(
  overrides: Partial<LocalAttemptFacts>,
): LocalAttemptFacts {
  return {
    attemptId: "attempt-preparing-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.5.0",
    phase: "preparing",
    continuation: null,
    updatedAt: "2026-08-27T00:00:00.000Z",
    error: null,
    liveness: "unknown",
    livenessObservedAtMs: null,
    ...overrides,
  };
}

const CONTROLLER_STATUS_BASE: HostControllerStatus = {
  download: null,
  mutation: null,
  installedVersion: "1.4.1",
  latestVersion: "2.5.0",
  stagedVersion: null,
  installedRuntimeVersion: null,
  runningRuntimeVersion: null,
  updateReady: false,
  activation: "activated",
  reachable: false,
  localAttempt: null,
  removedByUser: false,
  checkedAt: "2026-08-27T00:00:00.000Z",
  lastEnsureFailure: null,
  updateDeferral: null,
};

function notImplementedManagement(
  controllerStatus: HostControllerStatus,
): IHostManagement {
  const notImplemented = (method: string) => (): Promise<never> =>
    Promise.reject(new Error(`${method} not implemented`));
  return {
    getHostControllerStatus: vi.fn(() => Promise.resolve(controllerStatus)),
    convergeReady: vi.fn(notImplemented("convergeReady")),
    applyStaged: vi.fn(notImplemented("applyStaged")),
    activateInstalled: vi.fn(notImplemented("activateInstalled")),
    installVersion: vi.fn(notImplemented("installVersion")),
    uninstallHost: vi.fn(notImplemented("uninstallHost")),
    restartHost: vi.fn(notImplemented("restartHost")),
    uninstallTraycer: vi.fn(notImplemented("uninstallTraycer")),
    getRemovalState: vi.fn(() => Promise.resolve({ removedByUser: false })),
    clearRemoval: vi.fn(() => Promise.resolve()),
    getHostLogs: vi.fn(() => Promise.resolve({ path: null, tail: "" })),
    runDoctor: vi.fn(() => Promise.resolve({ issues: [], ranAt: "" })),
    availableVersions: vi.fn(notImplemented("availableVersions")),
    installedRecord: vi.fn(() => Promise.resolve(null)),
    registerService: vi.fn(notImplemented("registerService")),
    deregisterService: vi.fn(notImplemented("deregisterService")),
    registryCheck: vi.fn(notImplemented("registryCheck")),
    freePortAndRestart: vi.fn((input) =>
      Promise.resolve({ kind: "applied" as const, ...input }),
    ),
    runDoctorRepairQueued: vi.fn(() =>
      Promise.resolve({ kind: "applied" as const }),
    ),
    freePortAndRestartIfIdle: vi.fn(() =>
      Promise.resolve({
        kind: "dispatched" as const,
        outcome: { kind: "ok" as const, value: null },
      }),
    ),
    cliManifest: vi.fn(() => Promise.resolve(null)),
    restartHostIfIdle: vi.fn(notImplemented("restartHostIfIdle")),
    restartHostServiceIfHostIdle: vi.fn(
      notImplemented("restartHostServiceIfHostIdle"),
    ),
    runDoctorRepairIfIdle: vi.fn(notImplemented("runDoctorRepairIfIdle")),
    getHostName: vi.fn(() =>
      Promise.resolve({
        systemName: "test-host",
        customName: null,
        effectiveName: "test-host",
      }),
    ),
    setHostName: vi.fn((input: { readonly customName: string | null }) =>
      Promise.resolve({
        systemName: "test-host",
        customName: input.customName,
        effectiveName: input.customName ?? "test-host",
      }),
    ),
  };
}

/** Reject every status read so only the durable record can supply a phase. */
function bindUnreachableLocalHost(): HostClient<HostRpcRegistry> {
  const fixture = buildOverviewHostFixture({
    hostId: LOCAL_HOST_ID,
    isLocalMachine: true,
    overrideHandlers: {
      "host.status": () => {
        throw new Error("host unreachable — no live route in this fixture");
      },
    },
  });
  hostBindingMock.current = {
    directory: {
      getLocalHostId: () => LOCAL_HOST_ID,
      onChange: () => ({ dispose: () => undefined }),
    },
  };
  clientForHostIdMock.current = (hostId) =>
    hostId === LOCAL_HOST_ID ? fixture.client : null;
  return fixture.client;
}

/** Let the test control how long each successful poll takes. */
function bindReachableLocalHost(
  status: () => Promise<ResponseOfMethod<HostRpcRegistry, "host.status">>,
): HostClient<HostRpcRegistry> {
  const fixture = buildOverviewHostFixture({
    hostId: LOCAL_HOST_ID,
    isLocalMachine: true,
    overrideHandlers: { "host.status": status },
  });
  hostBindingMock.current = {
    directory: {
      getLocalHostId: () => LOCAL_HOST_ID,
      onChange: () => ({ dispose: () => undefined }),
    },
  };
  clientForHostIdMock.current = (hostId) =>
    hostId === LOCAL_HOST_ID ? fixture.client : null;
  return fixture.client;
}

function attemptOperation(
  overrides: Partial<Extract<HostStatusUpdateOperationV2, { kind: "attempt" }>>,
): HostStatusUpdateOperationV2 {
  return {
    kind: "attempt",
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.5.0",
    trigger: "manual",
    phase: "downloading",
    execution: "active",
    continuation: null,
    progress: null,
    liveness: "active",
    livenessCause: null,
    busySessionCount: null,
    busyBreakdown: null,
    error: null,
    ...overrides,
  };
}

function statusWith(
  operation: HostStatusUpdateOperationV2,
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return {
    ready: true,
    hostVersion: "1.5.0",
    protocolVersion: { major: 1, minor: 3 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: operation,
    updateTransaction: { recordSchemaVersion: 2, authority: "attempt" },
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

function renderOperation(management: IHostManagement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const renderedKinds: string[] = [];
  const rendered = renderHook(
    () => {
      const operation = useLocalHostUpdateOperation();
      renderedKinds.push(operation.view.kind);
      return operation;
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider
            runnerHost={createFakeRunnerHost({ hostManagement: management })}
          >
            {children}
          </RunnerHostProvider>
        </QueryClientProvider>
      ),
    },
  );
  return { ...rendered, queryClient, renderedKinds };
}

afterEach(() => {
  hostBindingMock.current = null;
  clientForHostIdMock.current = () => null;
});

/**
 * The instant the CONTROLLER query resolves, frozen so the record's observation
 * time can be asserted EXACTLY rather than as `> 0`.
 *
 * Only `Date` is faked. `setTimeout` stays real because `waitFor` schedules on
 * it, and faking it would hang the poll rather than test it.
 */
const CONTROLLER_READ_AT_MS = 1_774_000_000_000;

describe("useLocalHostUpdateOperation — F1 host-down window (Ticket 07 §5.2.7)", () => {
  it("a non-terminal local attempt, with the host unreachable, projects a QUALIFIED unknown carrying the retained phase and attempt identity", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(CONTROLLER_READ_AT_MS);
    try {
      bindUnreachableLocalHost();
      const management = notImplementedManagement({
        ...CONTROLLER_STATUS_BASE,
        localAttempt: localAttempt({ phase: "preparing" }),
      });

      const { result } = renderOperation(management);

      await waitFor(() => {
        expect(result.current.view.lastKnownKind).toBe("preparing");
      });
      // `kind` MUST be `unknown`: every gate and cadence decision reads `kind`,
      // and a host we cannot reach must hold no gate and earn no active poll.
      expect(result.current.view.kind).toBe("unknown");
      expect(result.current.view.attemptId).toBe("attempt-preparing-1");
      expect(result.current.view.targetVersion).toBe("2.5.0");
      expect(result.current.hostId).toBe(LOCAL_HOST_ID);

      // The failed status query has dataUpdatedAt zero. Compare with the
      // frozen controller read time so a different nonzero value fails too.
      expect(result.current.view.lastObservedAtMs).toBe(CONTROLLER_READ_AT_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  // Without either observation, no phase or attempt identity should survive.
  it("positive control — with NO local attempt on the record, the same unreachable host projects a BARE unknown (no retained phase)", async () => {
    bindUnreachableLocalHost();
    const management = notImplementedManagement(CONTROLLER_STATUS_BASE);
    const { result } = renderOperation(management);

    await waitFor(() => {
      expect(result.current.hostId).toBe(LOCAL_HOST_ID);
    });
    expect(result.current.view.kind).toBe("unknown");
    expect(result.current.view.lastKnownKind).toBeNull();
    expect(result.current.view.attemptId).toBeNull();
  });
});

// Exercise the mounted hook because the pure projector receives its clock
// from the caller. The renderer tick must age the record even when failed
// status reads leave dataUpdatedAt at zero. Auto-advancing fake timers let
// waitFor poll while the test controls the liveness deadline.
describe("useLocalHostUpdateOperation — the 1s renderer tick ages the live-restarting proof out (Ticket 06 D13)", () => {
  // Mirrors the hook's own private `LOCAL_RECORD_TICK_MS`, which is not
  // exported — the tick interval is an implementation detail the hook is free
  // to change; this test only needs a duration long enough for at least one
  // tick to land.
  const LOCAL_RECORD_TICK_MS = 1_000;

  it("flips restarting -> unknown on the first 1s tick after the 5s deadline, and a backward clock step does not revive it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // The WALL clock is driven separately from the timer clock, and that
    // separation is load-bearing for the backward-step half below.
    //
    // Sinon (and so vitest) runs both off one counter: `vi.setSystemTime` moves
    // `Date.now()` AND the scheduler's notion of the present, so a backward
    // step also pushes every pending interval's `callAt` out of reach and the
    // 1s tick never fires again. The assertion would then pass because nothing
    // re-rendered — vacuously, and identically whether or not
    // `localLivenessProofHolds` still has its lower bound.
    //
    // A real backward clock step behaves the opposite way: browser timers are
    // scheduled monotonically, so the interval keeps firing on time and hands
    // the projector a `Date.now()` that has moved BACKWARD past the stamp. That
    // is the state the lower bound exists for, so the test has to reproduce it
    // — spying on `Date.now` over the fake timers is what decouples the two.
    let wallClockMs = CONTROLLER_READ_AT_MS;
    vi.spyOn(Date, "now").mockImplementation(() => wallClockMs);
    try {
      bindUnreachableLocalHost();
      const livenessObservedAtMs = CONTROLLER_READ_AT_MS;
      const management = notImplementedManagement({
        ...CONTROLLER_STATUS_BASE,
        localAttempt: localAttempt({
          phase: "restarting",
          liveness: "live",
          livenessObservedAtMs,
        }),
      });

      const { result } = renderOperation(management);

      await waitFor(() => {
        expect(result.current.view.kind).toBe("restarting");
      });
      expect(holdsLifecycleGate(result.current.view)).toBe(true);

      // No new publication lands — `getHostControllerStatus` is called once
      // and the query's `staleTime: Infinity` means it is event-sourced, not
      // re-read — and `host.status` keeps failing throughout. Advancing the
      // clock past the 5s deadline is the ONLY thing that changes.
      wallClockMs =
        livenessObservedAtMs + LOCAL_LIVENESS_PROOF_MS + LOCAL_RECORD_TICK_MS;
      await vi.advanceTimersByTimeAsync(LOCAL_RECORD_TICK_MS * 2);

      await waitFor(() => {
        expect(result.current.view.kind).toBe("unknown");
      });
      expect(holdsLifecycleGate(result.current.view)).toBe(false);
      // Expired proof leaves the recorded phase intact.
      expect(result.current.view.lastKnownKind).toBe("reconnecting");

      // Step back beyond the allowed clock skew. Without an age lower bound
      // a negative age could revive the proof and hold the gate again.
      // Use act to commit the tick. Otherwise the previous unknown render
      // could satisfy the assertion, unlike the waitFor check above.
      await act(async () => {
        wallClockMs = livenessObservedAtMs - 20_000;
        await vi.advanceTimersByTimeAsync(LOCAL_RECORD_TICK_MS * 2);
      });

      expect(result.current.view.kind).not.toBe("restarting");
      expect(holdsLifecycleGate(result.current.view)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useLocalHostUpdateOperation — the 1s tick starts with a record that ages", () => {
  it("does not re-render with no attempt record, then reads a record that arrives later as live at once and ages it out on time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CONTROLLER_READ_AT_MS);
    try {
      // This machine's host id and no client for it: no `host.status` poll,
      // so the record clock is the only thing that could re-render the hook.
      bindUnreachableLocalHost();
      clientForHostIdMock.current = () => null;
      const management = notImplementedManagement(CONTROLLER_STATUS_BASE);
      const { result, queryClient, renderedKinds } =
        renderOperation(management);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(result.current.hostId).toBe(LOCAL_HOST_ID);

      renderedKinds.length = 0;
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(renderedKinds).toEqual([]);

      // Desktop publishes an attempt it has just probed as live. A clock still
      // reading the mount's time would put that stamp 10 s in the future and
      // refuse it.
      await act(async () => {
        queryClient.setQueryData(
          hostControllerStatusQueryOptions(management).queryKey,
          {
            ...CONTROLLER_STATUS_BASE,
            localAttempt: localAttempt({
              phase: "restarting",
              liveness: "live",
              livenessObservedAtMs: Date.now(),
            }),
          },
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(new Set(renderedKinds)).toEqual(new Set(["restarting"]));

      // The proof lasts 5 s, and the first tick past it is the sixth.
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(result.current.view.kind).toBe("restarting");
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(result.current.view.kind).toBe("unknown");
      expect(result.current.view.lastKnownKind).toBe("reconnecting");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useLocalHostUpdateOperation — a record that time cannot change takes no tick", () => {
  it.each(["failed", "waiting-for-work", "waiting-to-activate"] as const)(
    "does not re-render over time with a retained %s record",
    async (phase) => {
      vi.useFakeTimers();
      vi.setSystemTime(CONTROLLER_READ_AT_MS);
      try {
        // No client for the host: nothing polls, so the record clock is the
        // only thing that could re-render the hook.
        bindUnreachableLocalHost();
        clientForHostIdMock.current = () => null;
        const { result, renderedKinds } = renderOperation(
          notImplementedManagement({
            ...CONTROLLER_STATUS_BASE,
            localAttempt: localAttempt({
              phase,
              updatedAt: new Date(CONTROLLER_READ_AT_MS - 60_000).toISOString(),
            }),
          }),
        );
        await act(() => vi.advanceTimersByTimeAsync(100));
        expect(result.current.view.attemptId).toBe("attempt-preparing-1");
        const view = result.current.view;

        renderedKinds.length = 0;
        await act(() => vi.advanceTimersByTimeAsync(10_000));

        expect(renderedKinds).toEqual([]);
        expect(result.current.view).toBe(view);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps ticking for another attempt's record stamped ahead of the clock, and prefers it to the stale wire read once the clock reaches it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CONTROLLER_READ_AT_MS);
    try {
      // The host answers once and then fails, which leaves a stale wire read
      // of `attempt-1` for the record to be weighed against.
      let answers = 0;
      bindReachableLocalHost(() => {
        answers += 1;
        return answers === 1
          ? Promise.resolve(statusWith(attemptOperation({})))
          : Promise.reject(new Error("host went away"));
      });
      const { result } = renderOperation(
        notImplementedManagement({
          ...CONTROLLER_STATUS_BASE,
          localAttempt: localAttempt({
            phase: "waiting-to-activate",
            updatedAt: new Date(CONTROLLER_READ_AT_MS + 10_000).toISOString(),
          }),
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(100));
      const refreshStatus = result.current.refreshStatus;
      if (refreshStatus === undefined)
        throw new Error("the bound hook returns refreshStatus");
      await act(async () => {
        await refreshStatus();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(result.current.view.attemptId).toBe("attempt-1");
      // No more interval polls from here: each would re-render the hook and
      // re-read the clock by itself.
      focusManager.setFocused(false);

      // The record is believed from one second (the clock slack) before its
      // own timestamp.
      await act(() => vi.advanceTimersByTimeAsync(7_000));
      expect(result.current.view.attemptId).toBe("attempt-1");
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(result.current.view.attemptId).toBe("attempt-preparing-1");
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });
});

// Test the banner's clock wiring separately from Overview and the pure
// projector. A slow successful poll distinguishes the wire read time from
// the renderer tick, which must age only the controller record.
describe("useLocalHostUpdateOperation — the WIRE leg's freshness is its own read's instant (C-H3)", () => {
  it("a slow host.status round trip inside the poll window neither demotes the live attempt nor drops the lifecycle gate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let statusCalls = 0;
      // The second poll HANGS past the fresh window and then answers normally.
      // Deferred rather than delayed so the pending window is exact and the
      // answer is the same live attempt — nothing about the DATA changes across
      // this test, only how long the wire took to say it.
      let releaseSlowPoll: () => void = () => undefined;
      const slowPoll = new Promise<void>((resolve) => {
        releaseSlowPoll = resolve;
      });
      bindReachableLocalHost(async () => {
        statusCalls += 1;
        if (statusCalls === 2) await slowPoll;
        return statusWith(attemptOperation({ phase: "downloading" }));
      });
      // Omit the durable attempt so it cannot mask a stale wire reading.
      const management = notImplementedManagement(CONTROLLER_STATUS_BASE);

      const { result } = renderOperation(management);

      await waitFor(() => {
        expect(result.current.view.kind).toBe("downloading");
      });
      expect(holdsLifecycleGate(result.current.view)).toBe(true);

      // Let the accelerated poll fire and hang, then push the wall clock well
      // past the fresh window (`dataUpdatedAt` + 2.5 × the 2 s accelerated
      // poll delay = 5 s) while that request is still outstanding.
      await vi.advanceTimersByTimeAsync(2_500);
      await waitFor(() => expect(statusCalls).toBeGreaterThan(1));
      await vi.advanceTimersByTimeAsync(8_000);

      // A pending poll leaves the last successful frame authoritative.
      expect(result.current.view.kind).toBe("downloading");
      expect(holdsLifecycleGate(result.current.view)).toBe(true);

      // Verify the slow poll can still complete.
      releaseSlowPoll();
      await vi.advanceTimersByTimeAsync(100);
      expect(result.current.view.kind).toBe("downloading");
    } finally {
      vi.useRealTimers();
    }
  });
});
