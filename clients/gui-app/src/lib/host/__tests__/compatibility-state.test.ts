import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
  type QueryCacheNotifyEvent,
} from "@tanstack/react-query";
import React from "react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import {
  HostCompatibilityProvider,
  hostRpcRegistry,
  HostRuntimeProvider,
  useHostCompatibility,
  type HostCompatibility,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { hostStatusProbeQueryKey } from "@/lib/host/compatibility-state";
import type { SelectionIncompatibility } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * The argument `TransportEvidenceRelay.reportCompatVerdict` takes, named here
 * so the spy below carries a concrete type. Spelling it out rather than
 * reaching for `ReturnType<typeof vi.spyOn>` is what keeps `.mock.calls`
 * typed - the unparameterized form degrades to `any` and every read off it
 * becomes an unsafe access.
 */
interface CompatVerdictReport {
  readonly hostId: string;
  readonly probedOnSessionId: string | null;
  readonly hostVersion: string | null;
  readonly incompatibility: SelectionIncompatibility | null;
}

type CompatReportSpy = MockInstance<(input: CompatVerdictReport) => void>;

/**
 * P5.2: the compat probe now binds the session id it resolved on into
 * the verdict it reports to the selection authority (`compatAnchorAtSuccess` /
 * `compatAnchorAtFailure` in `compatibility-state.ts`).
 *
 * A minimal render harness rather than `mountStartupConsumers` from
 * `host-compatibility-provider.test.tsx` (read-only for this suite): these
 * tests need no epic tabs, no `epic.getTaskContexts` / `agent.gui.listHarnesses`
 * consumers, and no reconciler - only `host.status` and the compatibility
 * provider itself. Written without JSX (this file is `.test.ts`, and the
 * vitest config's esbuild loader for `.ts` does not parse JSX).
 */

type HostStatusResponse = ResponseOfMethod<HostRpcRegistry, "host.status">;

/**
 * `AuthService.start()` fetches `/api/v3/user` to rehydrate the signed-in
 * user before the runtime finishes startup - without this stub `fetch` is
 * unmocked in jsdom and startup never resolves, so every test hangs on the
 * `fallback` node forever. Mirrors `installAuthFetch` in
 * `host-compatibility-provider.test.tsx` (read-only for this suite).
 */
function installAuthFetch(): () => void {
  const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: unknown): Promise<Response> => {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/api/v3/user/negotiated")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: {
                id: "test-user",
                name: "Test User",
                providerId: "gh-1",
                providerHandle: "test-user",
                providerType: "GITHUB",
                email: "test@example.com",
                avatarUrl: null,
                activatedAt: null,
                createdAt: "2024-01-01T00:00:00.000Z",
                updatedAt: "2024-01-01T00:00:00.000Z",
                lastSeenAt: null,
                privacyMode: false,
                isLearningEnabled: true,
              },
              userSubscription: {
                id: "sub-1",
                userID: "test-user",
                orgID: null,
                teamID: null,
                customerId: "cus-1",
                createdAt: "2024-01-01T00:00:00.000Z",
                updatedAt: "2024-01-01T00:00:00.000Z",
                subscriptionExpiry: null,
                trialEndsAt: null,
                subscriptionStatus: "FREE",
                hasPaymentMethod: false,
                isInTrial: false,
                rechargeRateSeconds: 0,
              },
              teamSubscriptions: [],
              payAsYouGoUsage: { allowPayAsYouGo: false },
            }),
            {
              status: 200,
              headers: { "x-traycer-user-record-version": "2.0" },
            },
          ),
        );
      }
      return Promise.reject(
        new Error(`unexpected fetch in compatibility-state test: ${url}`),
      );
    },
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  };
}

let restoreFetch: () => void = () => undefined;

/**
 * Each test gets its OWN host id. `compatAnchorAtSuccess` /
 * `compatAnchorAtFailure` in `compatibility-state.ts` and
 * `transportEvidenceRelay`'s session maps are module singletons that
 * `queryClient.clear()` / `cleanup()` never reset - a shared host id would
 * let one test read a slot another test wrote.
 */
function buildLocalSnapshot(hostId: string): LocalHostSnapshot {
  return {
    hostId,
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "1.2.3",
    pid: 4242,
    systemHostName: "hardiks-macbook",
    displayName: "hardiks-macbook",
    availability: "available",
  };
}

const compatibleHostStatus: HostStatusResponse = {
  ready: true,
  hostVersion: "1.2.3",
  protocolVersion: { major: 1, minor: 0 },
  busy: false,
  busySessionCount: 0,
  updateProgress: null,
  busyBreakdown: null,
  // `null` = this fixture's host did not report the durable attempt,
  // which is exactly what host.status@1.2-and-older peers send.
  updateOperation: null,
  updateTransaction: null,
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
  recordsHub: false,
};

const idleBreakdown = {
  workingAgents: 0,
  activeTerminalAgents: 0,
  busyTerminals: 0,
  shells: null,
  scheduledWakes: null,
};

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveDeferred: (value: T) => void = () => {
    throw new Error("deferred resolver was not initialized");
  };
  let rejectDeferred: (error: unknown) => void = () => {
    throw new Error("deferred rejecter was not initialized");
  };
  const promise = new Promise<T>((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });
  return { promise, resolve: resolveDeferred, reject: rejectDeferred };
}

function buildQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function buildMessengerFactory(
  hostStatus: () => Promise<HostStatusResponse> | HostStatusResponse,
): MessengerFactory<HostRpcRegistry> {
  return (args) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => `req-${Math.random().toString(36).slice(2, 8)}`,
      handlers: {
        "host.status": () => hostStatus(),
      },
    });
}

interface Mount {
  readonly queryClient: QueryClient;
  readonly reportSpy: CompatReportSpy;
}

function mount(
  hostId: string,
  hostStatus: () => Promise<HostStatusResponse> | HostStatusResponse,
): Mount {
  const localSnapshot = buildLocalSnapshot(hostId);
  const host = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: localSnapshot,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  void host.tokenStore.signIn(
    { token: "test-token", refreshToken: "test-refresh-token" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  useAuthStore.getState().setSignedIn(
    {
      userId: "test-user",
      userName: "Test User",
      email: "test@example.com",
    },
    { userId: "test-user", username: "Test User" },
    [],
  );

  const queryClient = buildQueryClient();
  const reportSpy = vi.spyOn(transportEvidenceRelay, "reportCompatVerdict");

  // `children` is passed INSIDE props rather than as `createElement`'s third
  // argument: `RunnerHostProviderProps` declares it required, and the variadic
  // children overload does not satisfy a required `children` prop.
  render(
    React.createElement(RunnerHostProvider, {
      runnerHost: host,
      children: React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(HostRuntimeProvider, {
          registry: hostRpcRegistry,
          messengerFactory: buildMessengerFactory(hostStatus),
          invalidator: null,
          requestId: null,
          remoteFetcher: () =>
            Promise.resolve({ kind: "hosts" as const, entries: [] }),
          fallback: React.createElement(
            "div",
            { "data-testid": "runtime-fallback" },
            "runtime loading",
          ),
          // Same required-`children` reason as `RunnerHostProvider` above.
          // The `Profiler` counts the commits of the provider and everything
          // under it.
          children: React.createElement(React.Profiler, {
            id: "compatibility",
            onRender: () => {
              providerCommits += 1;
            },
            children: React.createElement(
              HostCompatibilityProvider,
              null,
              React.createElement(CompatibilityStatusProbe, null),
            ),
          }),
        }),
      ),
    }),
  );

  return { queryClient, reportSpy };
}

/**
 * The verdict of every render of the consumer below. The provider passes it the
 * same element each time, so it renders again only when the context value
 * changes identity.
 */
const renderedVerdicts: HostCompatibility[] = [];
let providerCommits = 0;

function CompatibilityStatusProbe(): React.ReactNode {
  const compatibility = useHostCompatibility();
  renderedVerdicts.push(compatibility);
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(
      "div",
      { role: "status", "aria-label": "Host compatibility status" },
      compatibility.status,
    ),
    React.createElement(
      "div",
      { role: "status", "aria-label": "Host compatibility detail" },
      compatibilityDetail(compatibility),
    ),
  );
}

function compatibilityDetail(compatibility: HostCompatibility): string {
  if (compatibility.status === "compatible") {
    return compatibility.degraded ? "degraded" : "live";
  }
  if (compatibility.status === "failed") {
    return compatibility.unreachable ? "unreachable" : "rejected";
  }
  if (compatibility.status === "incompatible") {
    return "incompatible";
  }
  return "n/a";
}

function getCompatibilityStatusText(): string | null {
  return screen.getByRole("status", { name: "Host compatibility status" })
    .textContent;
}

function getCompatibilityDetailText(): string | null {
  return screen.getByRole("status", { name: "Host compatibility detail" })
    .textContent;
}

/** The most recent `reportCompatVerdict` call for `hostId`, or undefined. */
function lastReportFor(
  spy: CompatReportSpy,
  hostId: string,
): CompatVerdictReport | undefined {
  const calls = spy.mock.calls;
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const [input] = calls[index];
    if (input.hostId === hostId) return input;
  }
  return undefined;
}

/** Re-asks `host.status`, the way the banner's poll does. */
async function askAgain(queryClient: QueryClient): Promise<void> {
  await act(async () => {
    await queryClient.refetchQueries();
  });
}

function terminalIncompatibleError(): HostRpcError {
  return new HostRpcError({
    code: "INCOMPATIBLE",
    message: "host RPC protocol is incompatible",
    requestId: "req-incompat",
    method: "host.status",
    fatalDetails: null,
  });
}

describe("compatibility-state - compat verdict session anchoring (P5.2)", () => {
  beforeEach(() => {
    restoreFetch = installAuthFetch();
    useAuthStore.getState().setSignedOut();
    renderedVerdicts.length = 0;
    providerCommits = 0;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    restoreFetch();
    useAuthStore.getState().setSignedOut();
    useSelectionAuthorityStore.getState().reset();
  });

  it("T9/P5: a fresh successful probe reports a verdict anchored to the session live at resolution", async () => {
    const hostId = "desktop-t9";
    transportEvidenceRelay.sessionEstablished(
      hostId,
      "s-t9",
      "local-ws",
      undefined,
    );

    const { reportSpy, queryClient } = mount(
      hostId,
      () => compatibleHostStatus,
    );

    await waitFor(() => {
      expect(getCompatibilityStatusText()).toBe("compatible");
    });

    const report = lastReportFor(reportSpy, hostId);
    expect(report?.probedOnSessionId).toBe("s-t9");
    expect(report?.probedOnSessionId).not.toBeNull();

    queryClient.clear();
  });

  it("T10/P4: the held discriminator - a compat report must stay bound to the session it was produced on, never the CURRENT one", async () => {
    const hostId = "desktop-t10";
    transportEvidenceRelay.sessionEstablished(
      hostId,
      "s-A",
      "local-ws",
      undefined,
    );

    let probes = 0;
    const reprobe = createDeferred<HostStatusResponse>();
    const hostStatus = (): Promise<HostStatusResponse> | HostStatusResponse => {
      probes += 1;
      return probes === 1 ? compatibleHostStatus : reprobe.promise;
    };

    const { reportSpy, queryClient } = mount(hostId, hostStatus);

    await waitFor(() => {
      expect(getCompatibilityStatusText()).toBe("compatible");
    });
    expect(lastReportFor(reportSpy, hostId)?.probedOnSessionId).toBe("s-A");

    // The connection cycles underneath: A tears down, B comes up.
    act(() => {
      transportEvidenceRelay.sessionLost(hostId, "s-A", "local-ws");
      transportEvidenceRelay.sessionEstablished(
        hostId,
        "s-B",
        "local-ws",
        undefined,
      );
    });

    // A refetch starts and FAILS - the verdict is served HELD: `probe.data`
    // survives from the original success, `degraded` becomes true.
    //
    // NOT awaited: `invalidateQueries()` awaits the refetch it triggers, and
    // that refetch resolves on `reprobe.promise` - which this test does not
    // reject until below. Awaiting it here would deadlock the test on its own
    // unsettled promise. Fire it, wait for the refetch to actually start
    // (`probes > 1`), then reject.
    act(() => {
      void queryClient.invalidateQueries();
    });
    await waitFor(() => {
      expect(probes).toBeGreaterThan(1);
    });
    await act(async () => {
      reprobe.reject(new Error("host did not answer the dial"));
      // Awaited so the rejection is flushed inside this `act`, which is what
      // lets the held-verdict render settle before the assertions below.
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(getCompatibilityDetailText()).toBe("degraded");
    });
    expect(getCompatibilityStatusText()).toBe("compatible");

    // THE DISCRIMINATOR: every report for this host still names A. A
    // report-time lookup implementation would emit a "B" report on the failed
    // refetch above, which is exactly the bug this anchor exists to prevent.
    // The retry predicate runs on every failure and `hostStatus` keeps
    // returning the same already-rejected promise on retries, so this checks
    // ALL reports for the host, not just the last one.
    const reportsForHost = reportSpy.mock.calls
      .map(([input]) => input)
      .filter((input) => input.hostId === hostId);
    expect(reportsForHost.length).toBeGreaterThan(0);
    for (const report of reportsForHost) {
      expect(report.probedOnSessionId).not.toBe("s-B");
      expect(report.probedOnSessionId).toBe("s-A");
    }

    queryClient.clear();
  });

  it("T11/P7: a terminal incompatible failure reports incompatible anchored to the session live at rejection", async () => {
    const hostId = "desktop-t11";
    transportEvidenceRelay.sessionEstablished(
      hostId,
      "s-t11",
      "local-ws",
      undefined,
    );

    const { reportSpy, queryClient } = mount(hostId, () => {
      throw terminalIncompatibleError();
    });

    // NOT asserted via the rendered status text: the real selection bridge is
    // mounted here, so the incompatible verdict moves `effectiveHostId` off
    // this host (D13/C4) and the probe's own status falls back to `checking`
    // with nothing bound - see `authorityIncompatibleCode` in
    // `host-compatibility-provider.test.tsx` for the same reasoning. The
    // report to the authority is the thing under test, so wait on it directly.
    await waitFor(() => {
      expect(lastReportFor(reportSpy, hostId)).toBeDefined();
    });

    const report = lastReportFor(reportSpy, hostId);
    expect(report?.probedOnSessionId).toBe("s-t11");
    expect(report?.probedOnSessionId).not.toBeNull();

    queryClient.clear();
  });

  it("leaves its consumers alone when a poll repeats the verdict, and still reports it again once a newer session produced it", async () => {
    const hostId = "desktop-repeat";
    transportEvidenceRelay.sessionEstablished(
      hostId,
      "s-A",
      "local-ws",
      undefined,
    );
    // Every answer is a new object whose four verdict fields repeat while
    // another field of the response moves.
    let answers = 0;
    const { reportSpy, queryClient } = mount(hostId, () => {
      answers += 1;
      return {
        ...compatibleHostStatus,
        busyBreakdown: { ...idleBreakdown },
        recordsHub: answers % 2 === 0,
      };
    });
    const queryKey = hostStatusProbeQueryKey(hostId);
    await waitFor(() => {
      expect(getCompatibilityStatusText()).toBe("compatible");
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(
      queryClient.getQueryData<HostStatusResponse>(queryKey)?.recordsHub,
    ).toBe(false);
    expect(lastReportFor(reportSpy, hostId)?.probedOnSessionId).toBe("s-A");
    const renders = renderedVerdicts.length;
    const answersBefore = answers;
    reportSpy.mockClear();

    providerCommits = 0;
    await askAgain(queryClient);
    // Wait behind the batched observer notifications for this answer.
    await act(async () => {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(answers).toBe(answersBefore + 1);
    expect(providerCommits).toBe(0);
    expect(renderedVerdicts).toHaveLength(renders);
    // The compatibility observer narrows its view, but the host.status cache
    // remains the raw response so other readers still receive this field.
    expect(
      queryClient.getQueryData<HostStatusResponse>(queryKey)?.recordsHub,
    ).toBe(true);

    act(() => {
      transportEvidenceRelay.sessionLost(hostId, "s-A", "local-ws");
      transportEvidenceRelay.sessionEstablished(
        hostId,
        "s-B",
        "local-ws",
        undefined,
      );
    });
    await askAgain(queryClient);

    await waitFor(() => {
      expect(lastReportFor(reportSpy, hostId)?.probedOnSessionId).toBe("s-B");
    });
    expect(answers).toBe(answersBefore + 2);
    // The provider must commit to report the new session to the authority.
    expect(providerCommits).toBeGreaterThan(0);
    expect(renderedVerdicts).toHaveLength(renders);
    expect(
      queryClient.getQueryData<HostStatusResponse>(queryKey)?.recordsHub,
    ).toBe(false);
    // The answer on the same session was not reported again.
    expect(
      reportSpy.mock.calls.map(([input]) => input.probedOnSessionId),
    ).toEqual(["s-B"]);

    queryClient.clear();
  });

  it("reports a new session even when the entire host.status payload repeats", async () => {
    const hostId = "desktop-identical";
    transportEvidenceRelay.sessionEstablished(
      hostId,
      "s-A",
      "local-ws",
      undefined,
    );
    const { queryClient, reportSpy } = mount(hostId, () => ({
      ...compatibleHostStatus,
    }));
    await waitFor(() => {
      expect(lastReportFor(reportSpy, hostId)?.probedOnSessionId).toBe("s-A");
    });
    const renders = renderedVerdicts.length;
    act(() => {
      transportEvidenceRelay.sessionLost(hostId, "s-A", "local-ws");
      transportEvidenceRelay.sessionEstablished(
        hostId,
        "s-B",
        "local-ws",
        undefined,
      );
    });
    await askAgain(queryClient);
    await waitFor(() => {
      expect(lastReportFor(reportSpy, hostId)?.probedOnSessionId).toBe("s-B");
    });
    expect(renderedVerdicts).toHaveLength(renders);
    queryClient.clear();
  });

  it("stops committing on healthy poll activity after an initial failure recovers", async () => {
    const hostId = "desktop-recovered";
    let recovered = false;
    let recordsHub = false;
    const { queryClient } = mount(hostId, () => {
      if (!recovered) throw new Error("host did not answer");
      return { ...compatibleHostStatus, recordsHub };
    });
    await waitFor(() => {
      expect(getCompatibilityStatusText()).toBe("failed");
    });
    recovered = true;
    await askAgain(queryClient);
    await waitFor(() => {
      expect(getCompatibilityDetailText()).toBe("live");
    });
    providerCommits = 0;
    recordsHub = true;
    await askAgain(queryClient);
    await act(async () => {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(
      queryClient.getQueryData<HostStatusResponse>(
        hostStatusProbeQueryKey(hostId),
      )?.recordsHub,
    ).toBe(true);
    expect(providerCommits).toBe(0);
    queryClient.clear();
  });

  it("hands its consumers one new verdict for each change to a field the verdict carries", async () => {
    let answer: HostStatusResponse = {
      ...compatibleHostStatus,
      busyBreakdown: idleBreakdown,
    };
    const { queryClient } = mount("desktop-change", () => answer);
    await waitFor(() => {
      expect(getCompatibilityStatusText()).toBe("compatible");
      expect(queryClient.isFetching()).toBe(0);
    });

    const changes: ReadonlyArray<Partial<HostStatusResponse>> = [
      { busy: true },
      { busySessionCount: 1 },
      { busyBreakdown: { ...idleBreakdown, workingAgents: 1 } },
      { hostVersion: "1.2.4" },
    ];
    for (const change of changes) {
      const renders = renderedVerdicts.length;
      answer = { ...answer, ...change };
      await askAgain(queryClient);

      await waitFor(() => {
        expect(renderedVerdicts.at(-1)).toMatchObject({
          status: "compatible",
          hostStatus: change,
        });
      });
      expect(renderedVerdicts).toHaveLength(renders + 1);
    }

    queryClient.clear();
  });

  it("reports a repeated verdict from a newer session after a failed probe and a backward clock step", async () => {
    // Only `Date` is faked, to step the wall clock back.
    vi.useFakeTimers({ toFake: ["Date"] });
    const hostId = "desktop-clock-step";
    transportEvidenceRelay.sessionEstablished(
      hostId,
      "s-A",
      "local-ws",
      undefined,
    );
    let failing = false;
    let answers = 0;
    const { reportSpy, queryClient } = mount(hostId, () => {
      if (failing) throw new Error("host did not answer");
      answers += 1;
      return { ...compatibleHostStatus, recordsHub: answers % 2 === 0 };
    });
    await waitFor(() => {
      expect(getCompatibilityStatusText()).toBe("compatible");
      expect(queryClient.isFetching()).toBe(0);
    });

    failing = true;
    await askAgain(queryClient);
    await waitFor(() => {
      expect(getCompatibilityDetailText()).toBe("degraded");
    });

    // The clock is corrected by an hour: every later answer is stamped before
    // that failure.
    vi.setSystemTime(Date.now() - 3_600_000);
    failing = false;
    await askAgain(queryClient);
    await waitFor(() => {
      expect(getCompatibilityDetailText()).toBe("live");
    });
    reportSpy.mockClear();

    act(() => {
      transportEvidenceRelay.sessionLost(hostId, "s-A", "local-ws");
      transportEvidenceRelay.sessionEstablished(
        hostId,
        "s-B",
        "local-ws",
        undefined,
      );
    });
    vi.setSystemTime(Date.now() + 1_000);
    await askAgain(queryClient);

    await waitFor(() => {
      expect(lastReportFor(reportSpy, hostId)?.probedOnSessionId).toBe("s-B");
    });

    queryClient.clear();
  });

  it("does not re-render when a healthy poll starts, then renders a changed verdict", async () => {
    let held: Promise<HostStatusResponse> | null = null;
    const { queryClient } = mount(
      "desktop-poll-start",
      () => held ?? compatibleHostStatus,
    );
    await waitFor(() => {
      expect(getCompatibilityStatusText()).toBe("compatible");
      expect(queryClient.isFetching()).toBe(0);
    });
    const answer = createDeferred<HostStatusResponse>();
    held = answer.promise;
    // Resolves once the cache has told its subscribers a fetch started, which
    // it does after telling the query's observers, the provider's among them.
    const fetchStarted = new Promise<void>((resolve) => {
      const unsubscribe = queryClient.getQueryCache().subscribe(
        notifyManager.batchCalls((event: QueryCacheNotifyEvent) => {
          if (event.type !== "updated" || event.action.type !== "fetch") return;
          unsubscribe();
          resolve();
        }),
      );
    });
    providerCommits = 0;

    await act(async () => {
      renderedVerdicts.at(-1)?.retry();
      await fetchStarted;
    });
    expect(providerCommits).toBe(0);

    // Changing a verdict field must still commit.
    await act(async () => {
      answer.resolve({ ...compatibleHostStatus, busy: true });
      await answer.promise;
    });
    await waitFor(() => {
      expect(providerCommits).toBe(1);
    });

    queryClient.clear();
  });
});
