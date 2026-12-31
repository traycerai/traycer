// Use the ambient stream. The real scoped hook requires useAuthService.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Stub scope and binding to avoid starting a host runtime.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
    // The Overview's upgrade card counts the window's computers through the
    // scope for the window's own selection.
    useHostScopeFor: () => hostScopeFixture(scopeOverrides.current),
  };
});

interface HostBindingMock {
  readonly hostClient: unknown;
  readonly directory: {
    readonly list: () => Promise<readonly []>;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
    readonly getLocalEntry: () => null;
    readonly getLocalHostId: () => string | null;
    readonly findById: (hostId: string) => HostDirectoryEntry | null;
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { Profiler, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  HostControllerStatus,
  IHostManagement,
  IRunnerHost,
  LocalAttemptFacts,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostStatusUpdateOperationV2 } from "@traycer/protocol/host/status/index";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { resetHostServiceWriteLatchesForTest } from "@/components/settings/panels/host-service-write-latch-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  buildOverviewHostFixture,
  buildOverviewManagement,
  openHostHeaderMenu,
  openHostOverviewMenu,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { LOCAL_LIVENESS_PROOF_MS } from "@/lib/host/fleet-update/fleet-update-view";

// Derive freshness from read health. A retained download must not block
// the restart needed to recover an unreachable host.

const ALL_OVERVIEW_METHODS = [
  "host.status",
  "host.identity.get",
  "host.identity.set",
  "host.getInstallationInfo",
  "host.restart",
  "host.doctor",
  "host.update.check",
  "host.update.install",
  "diagnostics.logs.tail",
] as const;

// Keep this mutable fixture local to isolate suite assumptions.
const LOCAL_CONTROLLER_STATUS_BASE: HostControllerStatus = {
  download: null,
  mutation: null,
  installedVersion: "1.4.1",
  latestVersion: "2.1.0",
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

function scopeFrom(
  hostId: string,
  fixture: OverviewHostFixture,
): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId,
      isLocalMachine: true,
      connectable: true,
    }),
    hostId,
    status: "ready",
    client: fixture.client,
  };
}

// HostRestartSessions needs a directory even though these tests ignore it.
function bindingWith(hostClient: unknown): HostBindingMock {
  return {
    hostClient,
    directory: {
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
      getLocalEntry: () => null,
      getLocalHostId: () => null,
      findById: () => null,
    },
  };
}

function makeRunnerHost(
  hostManagement: IHostManagement | undefined,
): IRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
    // Omit management to keep the local record out of wire-only tests.
    hostManagement,
  });
}

function renderPanel(hostManagement: IHostManagement | undefined): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        })
      }
    >
      <RunnerHostProvider runnerHost={makeRunnerHost(hostManagement)}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

// Reuse the query cache so data survives a scope change.
function renderPanelPersistent(): { rerender: () => void } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = makeRunnerHost(undefined);
  // Build fresh JSX so React re-reads the scope on every rerender.
  const buildTree = (): ReactNode => (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(buildTree());
  return { rerender: () => rerender(buildTree()) };
}

function attemptOperation(
  overrides: Partial<Extract<HostStatusUpdateOperationV2, { kind: "attempt" }>>,
): HostStatusUpdateOperationV2 {
  return {
    kind: "attempt",
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.1.0",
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

function localAttempt(
  overrides: Partial<LocalAttemptFacts>,
): LocalAttemptFacts {
  return {
    attemptId: "attempt-restarting-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.1.0",
    phase: "restarting",
    continuation: null,
    updatedAt: "2026-08-27T00:00:00.000Z",
    error: null,
    liveness: "unknown",
    livenessObservedAtMs: null,
    ...overrides,
  };
}

function statusWith(
  operation: HostStatusUpdateOperationV2 | null,
  extra: Partial<ResponseOfMethod<HostRpcRegistry, "host.status">> | undefined,
): ResponseOfMethod<HostRpcRegistry, "host.status"> {
  return {
    ready: true,
    hostVersion: "1.5.0",
    protocolVersion: { major: 1, minor: operation === null ? 2 : 3 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: operation,
    updateTransaction:
      operation === null
        ? null
        : { recordSchemaVersion: 2, authority: "attempt" },
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
    ...extra,
  };
}

async function editNameDisabled(): Promise<boolean> {
  return (await screen.findByTestId("host-overview-edit-name")).hasAttribute(
    "disabled",
  );
}

async function restartMenuAriaDisabled(): Promise<string | null> {
  await openHostOverviewMenu();
  return screen
    .getByTestId("host-overview-restart")
    .getAttribute("aria-disabled");
}

afterEach(() => {
  resetHostServiceWriteLatchesForTest();
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  vi.useRealTimers();
});

describe("HostOverviewPanel — lifecycle gate matrix (G1)", () => {
  it("shows Update required without the offline notice on a 1.x computer", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-x",
      isLocalMachine: false,
      overrideHandlers: {},
    });
    const base = remoteEntry("host-x", null);
    const entry = {
      ...base,
      remoteStatus: {
        ...base.remoteStatus,
        appVersion: "1.5.5-staging.345.gecc5e7f",
      },
    };
    const binding = bindingWith(fixture.client);
    hostBindingMock.current = {
      ...binding,
      directory: {
        ...binding.directory,
        findById: (id) => (id === entry.hostId ? entry : null),
      },
    };
    const retryEntryStatus = vi.fn<() => void>();
    scopeOverrides.current = {
      ...scopeFrom("host-x", fixture),
      status: "unreachable",
      client: null,
      retryEntryStatus,
      host: hostScopeOptionFixture({
        hostId: "host-x",
        name: "Host X",
        isLocalMachine: false,
        entry,
        version: entry.remoteStatus.appVersion,
        connectable: false,
        health: {
          state: "update-required",
          label: "Update required",
          detail: null,
          tone: "warn",
        },
      }),
    };
    renderPanel(undefined);

    expect(
      (await screen.findByTestId("host-identity-health")).textContent,
    ).toContain("Update required");
    expect(screen.getByTestId("host-scope-update-host").textContent).toBe(
      "Update now",
    );
    expect(screen.queryByTestId("host-overview-offline-retry")).toBeNull();
    expect(screen.queryByTestId("host-overview-offline-notice")).toBeNull();
  });

  it("keeps the status retry while a restarting host withholds the offline line", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-x",
      isLocalMachine: false,
      overrideHandlers: {},
    });
    recordNegotiatedHostMethods("host-x", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    const retryEntryStatus = vi.fn<() => void>();
    scopeOverrides.current = {
      ...scopeFrom("host-x", fixture),
      status: "unreachable",
      client: null,
      retryEntryStatus,
      host: hostScopeOptionFixture({
        hostId: "host-x",
        name: "Host X",
        isLocalMachine: false,
        connectable: false,
        health: {
          state: "restarting",
          label: "Restarting…",
          detail: "Expected restart — reconnecting.",
          tone: "idle",
        },
      }),
    };
    renderPanel(undefined);

    expect(
      await screen.findByTestId("host-overview-offline-retry"),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-overview-offline-notice")).toBeNull();
    fireEvent.click(screen.getByTestId("host-overview-offline-retry"));
    expect(retryEntryStatus).toHaveBeenCalledOnce();
  });

  it("keeps the status retry pressable, with its spinner, while the read it started is in flight", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-x",
      isLocalMachine: false,
      overrideHandlers: {},
    });
    recordNegotiatedHostMethods("host-x", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const read = Promise.withResolvers<never>();
    const retryEntryStatus = vi.fn(() => {
      void queryClient
        .fetchQuery(
          queryOptions({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "environment.status"
            >("host-x", "environment.status", {}),
            queryFn: () => read.promise,
          }),
        )
        .catch(() => undefined);
    });
    scopeOverrides.current = {
      ...scopeFrom("host-x", fixture),
      status: "unreachable",
      client: null,
      retryEntryStatus,
      host: hostScopeOptionFixture({
        hostId: "host-x",
        name: "Host X",
        isLocalMachine: false,
        connectable: false,
      }),
    };
    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={makeRunnerHost(undefined)}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    const retry = await screen.findByTestId("host-overview-offline-retry");
    expect(
      screen.queryByTestId("host-overview-offline-retry-pending"),
    ).toBeNull();
    fireEvent.click(retry);
    await screen.findByTestId("host-overview-offline-retry-pending");

    const pending = screen.getByTestId("host-overview-offline-retry");
    expect(pending.hasAttribute("disabled")).toBe(false);
    expect(pending.textContent).toContain("Try again");
    fireEvent.click(pending);
    expect(retryEntryStatus).toHaveBeenCalledTimes(2);

    act(() => read.reject(new Error("status read refused")));
    await waitFor(() =>
      expect(
        screen.queryByTestId("host-overview-offline-retry-pending"),
      ).toBeNull(),
    );
  });

  it("(a) an ACTIVE attempt (downloading, execution: active) HOLDS the gate — the rename control and Restart menu item are both disabled", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => statusWith(attemptOperation({}), undefined),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(true);
    });
    expect(await restartMenuAriaDisabled()).toBe("true");
  });

  it.each([
    {
      name: "parked (waiting-to-activate)",
      operation: attemptOperation({
        phase: "waiting-to-activate",
        execution: "parked",
      }),
    },
    {
      name: "terminal (failed)",
      operation: attemptOperation({
        phase: "failed",
        execution: "terminal",
        liveness: "terminal",
      }),
    },
    {
      name: "terminal (complete)",
      operation: attemptOperation({
        phase: "complete",
        execution: "terminal",
        liveness: "terminal",
      }),
    },
    {
      name: "unknown (peer said nothing — updateOperation: null)",
      operation: null,
    },
  ])(
    "(b) $name does NOT hold the gate — the rename control stays enabled",
    async ({ operation }) => {
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.status": () => statusWith(operation, undefined),
        },
      });
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel(undefined);

      // An enabled button alone could mean the initial status is pending.
      // Wait for the control to mount before checking it.
      await screen.findByTestId("host-overview-edit-name");
      await waitFor(async () => {
        expect(await editNameDisabled()).toBe(false);
      });
    },
  );

  it("(d) a pre-@1.3 peer (updateOperation: null) with the COARSE updateProgress.state === 'updating' still HOLDS the gate — byte-identical to the released behaviour", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusWith(null, {
            updateProgress: { state: "updating", error: null },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(true);
    });
  });

  it("(d2) a pre-@1.3 peer's COARSE 'updating' marker releases the gate once the read goes unhealthy — the retained wire field must not outlive the projection's demotion", async () => {
    // Failed refetches retain the pre-@1.3 updating marker. Use the projected
    // state so a stale marker cannot lock Restart after an updater crash.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let statusCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          statusCalls += 1;
          if (statusCalls === 1) {
            return statusWith(null, {
              updateProgress: { state: "updating", error: null },
            });
          }
          throw new Error("host unreachable");
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(true);
    });

    // Past the 10s baseline poll: the refetch fails and the `updating`
    // response is retained. The projection demotes it; the gate must follow.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(false);
    });
  });

  it("(c) THE DEFECT ITSELF — a retained active status whose READ THEN GOES UNHEALTHY must release the gate, and an already-open restart confirmation must STAY open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let statusCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          statusCalls += 1;
          if (statusCalls === 1) {
            return statusWith(
              attemptOperation({ phase: "downloading" }),
              undefined,
            );
          }
          throw new Error("host unreachable");
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel(undefined);

    // Establish the initial refusal before the read fails.
    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(true);
    });
    expect(await restartMenuAriaDisabled()).toBe("true");
    // Scope stays usable here, so the card remains visible.
    expect(
      (await screen.findByTestId("host-overview-operation-phase")).textContent,
    ).toBe("Downloading update to v2.1.0");
    // Close the Radix menu before the unrelated state change.
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-restart")).toBeNull();
    });

    // Cross the 10 s poll boundary. A failed refetch retains active data.
    await vi.advanceTimersByTimeAsync(11_000);

    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(false);
    });
    expect(await restartMenuAriaDisabled()).not.toBe("true");
    // Only the demoted card adds the Last seen prefix.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Last seen: Downloading update to v2.1.0");

    // The previous check left the menu open. Restart should stay open
    // once the gate releases, despite the pending-operation close rule.
    fireEvent.click(screen.getByTestId("host-overview-restart"));
    await screen.findByTestId("confirm-destructive-dialog");

    // Later failures must not close the dialog again.
    await vi.advanceTimersByTimeAsync(11_000);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();
  });

  it("(c2) THE DEFECT ITSELF, unusable-scope leg — a retained active status whose SCOPE turns unusable must demote the SAME way an unhealthy read does", async () => {
    // An unusable scope independently removes the controls and, in this
    // case, replaces the operation card with the offline notice. Neither
    // disappearance proves the retained view was demoted.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () =>
          statusWith(attemptOperation({ phase: "downloading" }), undefined),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanelPersistent();

    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(true);
    });
    expect(await restartMenuAriaDisabled()).toBe("true");
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-restart")).toBeNull();
    });
    expect(
      (await screen.findByTestId("host-overview-operation-phase")).textContent,
    ).toBe("Downloading update to v2.1.0");

    // Change only scope usability. Keep the client, query key and cached
    // response, without introducing a read error.
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    panel.rerender();

    // The offline notice carries the retained phase.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-offline-notice").textContent,
      ).toContain(
        "Can't reach host-a — last seen while downloading update to v2.1.0.",
      );
    });
    expect(screen.queryByTestId("host-overview-operation-phase")).toBeNull();

    // An unusable scope withdraws controls entirely.
    expect(screen.queryByTestId("host-overview-edit-name")).toBeNull();
    await openHostHeaderMenu();
    expect(screen.queryByTestId("host-overview-restart")).toBeNull();
    expect(screen.queryByTestId("host-overview-run-doctor")).toBeNull();

    // Offline text uses the same phrases for live and lastKnownKind.
    // Check demotion separately in host-overview-notices.test.tsx and
    // in the usable-scope case above, where the card distinguishes them.
  });

  it("(c3) an open restart confirmation CLOSES when the scope turns unusable — the withdrawal of the Restart control, one commit late", async () => {
    // Removing Restart cannot close an existing confirmation. Close it
    // explicitly to avoid dispatch on a client the scope no longer trusts.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        // No update or coarse marker blocks Restart initially.
        "host.status": () => statusWith(null, undefined),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanelPersistent();

    await screen.findByTestId("host-overview-edit-name");
    expect(await restartMenuAriaDisabled()).not.toBe("true");
    fireEvent.click(screen.getByTestId("host-overview-restart"));
    await screen.findByTestId("confirm-destructive-dialog");

    // Rule out rerendering alone as the cause of dismissal.
    panel.rerender();
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();

    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    panel.rerender();

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });
});

/**
 * The RECORD leg (D13), through the mounted Overview: the same
 * `useLocalAttemptRecordObservation` + `projectLocalUpdate` pair the pure
 * `fleet-update-view.test.ts` suite exercises directly, wired through a real
 * `hostManagement.getHostControllerStatus()` this time. `makeRunnerHost` above
 * grew an optional `hostManagement` parameter for exactly this section; every
 * test above it still passes none and keeps the leg inert.
 *
 * `host.status` fails from the very first call in every case here — the wire
 * leg never produces a fresh observation, so `preferLiveOverRecord` always
 * falls through to the record, which is the host-down window this arm exists
 * for.
 */
describe("HostOverviewPanel — probed local liveness on the record leg (Ticket 06 D13)", () => {
  it("a live, fresh restarting record renders the operation card as restarting, with a progress bar, and holds the gate", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          throw new Error("host unreachable — no live route in this fixture");
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const management = buildOverviewManagement({
      getHostControllerStatus: vi.fn(() =>
        Promise.resolve({
          ...LOCAL_CONTROLLER_STATUS_BASE,
          localAttempt: localAttempt({
            liveness: "live",
            livenessObservedAtMs: Date.now(),
          }),
        }),
      ),
    });
    renderPanel(management);

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Restarting host");
    });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(true);
    });
  });

  it("the same record with liveness:'interrupted' shows last-seen copy and releases the gate — controls stay available", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          throw new Error("host unreachable — no live route in this fixture");
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const management = buildOverviewManagement({
      getHostControllerStatus: vi.fn(() =>
        Promise.resolve({
          ...LOCAL_CONTROLLER_STATUS_BASE,
          localAttempt: localAttempt({
            liveness: "interrupted",
            livenessObservedAtMs: Date.now(),
          }),
        }),
      ),
    });
    renderPanel(management);

    // A fresh timestamp cannot make an interrupted attempt live.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Last seen:");
    });
    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(false);
    });
    expect(await restartMenuAriaDisabled()).not.toBe("true");
  });

  it("INTEGRATION: the lifecycle gate releases on the renderer TICK, host.status failing throughout and the scope itself unreachable", async () => {
    // Mount the panel to verify expiry via its one-second record clock.
    // dataUpdatedAt stops on failed reads. With an unreachable scope the
    // controls disappear, so observe the phase on the card.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.status": () => {
            throw new Error("host unreachable — no live route in this fixture");
          },
        },
      });
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = {
        ...scopeFrom("host-a", fixture),
        status: "unreachable",
        // Restarting health keeps the card visible while unreachable. Default
        // online health would show the offline notice instead.
        host: hostScopeOptionFixture({
          hostId: "host-a",
          isLocalMachine: true,
          connectable: true,
          health: {
            state: "restarting",
            label: "Restarting…",
            detail: "Expected restart — reconnecting.",
            tone: "idle",
          },
        }),
      };
      const livenessObservedAtMs = Date.now();
      const management = buildOverviewManagement({
        getHostControllerStatus: vi.fn(() =>
          Promise.resolve({
            ...LOCAL_CONTROLLER_STATUS_BASE,
            localAttempt: localAttempt({
              liveness: "live",
              livenessObservedAtMs,
            }),
          }),
        ),
      });
      renderPanel(management);

      await waitFor(() => {
        expect(
          screen.getByTestId("host-overview-operation-phase").textContent,
        ).toContain("Restarting host");
      });

      // staleTime: Infinity keeps the record unchanged until publication.
      // Advance the clock past the five-second liveness proof window.
      await vi.advanceTimersByTimeAsync(LOCAL_LIVENESS_PROOF_MS + 1_100);

      await waitFor(() => {
        expect(
          screen.getByTestId("host-overview-operation-phase").textContent,
        ).toContain("Last seen:");
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HostOverviewPanel — the 1s tick runs only while time can change the record", () => {
  it.each([
    { record: "no attempt record", phase: null },
    { record: "a retained failed record", phase: "failed" },
    {
      record: "a parked waiting-to-activate record",
      phase: "waiting-to-activate",
    },
  ] as const)(
    "does not re-render over time with $record",
    async ({ phase }) => {
      vi.useFakeTimers();
      const localRecord =
        phase === null
          ? null
          : localAttempt({
              phase,
              updatedAt: new Date(Date.now() - 60_000).toISOString(),
            });
      const getHostControllerStatus = vi.fn(() =>
        Promise.resolve({
          ...LOCAL_CONTROLLER_STATUS_BASE,
          localAttempt: localRecord,
        }),
      );
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          // The page re-asks every 2 s until the host answers this.
          "host.previousAccount.read": () => ({ held: false }),
        },
      });
      hostBindingMock.current = bindingWith(fixture.client);
      // No client for the scope, so nothing polls the host and the record clock
      // is the only thing left that could re-render the page.
      scopeOverrides.current = {
        ...scopeFrom("host-a", fixture),
        status: "unreachable",
        client: null,
        // With any other health word the tab draws its offline notice in place
        // of the update card.
        host: hostScopeOptionFixture({
          hostId: "host-a",
          isLocalMachine: true,
          connectable: true,
          health: {
            state: "restarting",
            label: "Restarting…",
            detail: "Expected restart — reconnecting.",
            tone: "idle",
          },
        }),
      };
      let commits = 0;
      render(
        <QueryClientProvider
          client={
            new QueryClient({
              defaultOptions: { queries: { retry: false, gcTime: 0 } },
            })
          }
        >
          <RunnerHostProvider
            runnerHost={makeRunnerHost(
              buildOverviewManagement({ getHostControllerStatus }),
            )}
          >
            <Profiler
              id="overview"
              onRender={() => {
                commits += 1;
              }}
            >
              <HostSettingsPanel />
            </Profiler>
          </RunnerHostProvider>
        </QueryClientProvider>,
      );
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(commits).toBeGreaterThan(0);
      // The control: a record the page was given is on it.
      expect(
        screen.queryByTestId("host-overview-operation-phase") === null,
      ).toBe(localRecord === null);

      commits = 0;
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(commits).toBe(0);
    },
  );
});

// The wire clock uses statusQuery.dataUpdatedAt. The record clock ticks
// only while time can change the observation.
describe("HostOverviewPanel — the WIRE leg's freshness is its own read's instant (C-H3)", () => {
  it("a slow host.status round trip inside the poll window neither demotes the live attempt nor drops the lifecycle gate", async () => {
    // At a 2 s poll interval the freshness window is 5 s (2.5 intervals).
    // A ticking wire clock would demote a healthy response during a slow
    // poll and release the gate while the host is still downloading.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let statusCalls = 0;
      // Defer the same response to control only the round-trip time.
      let releaseSlowPoll: () => void = () => undefined;
      const slowPoll = new Promise<void>((resolve) => {
        releaseSlowPoll = resolve;
      });
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.status": async () => {
            statusCalls += 1;
            if (statusCalls === 2) await slowPoll;
            return statusWith(attemptOperation({ phase: "downloading" }), {
              busy: false,
            });
          },
        },
      });
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel(undefined);

      await waitFor(() => {
        expect(
          screen.getByTestId("host-overview-operation-phase").textContent,
        ).toContain("Downloading");
      });
      await waitFor(async () => {
        expect(await editNameDisabled()).toBe(true);
      });

      // Hold the accelerated poll past the freshness window.
      await vi.advanceTimersByTimeAsync(2_500);
      await waitFor(() => expect(statusCalls).toBeGreaterThan(1));
      await vi.advanceTimersByTimeAsync(8_000);

      // With no failure or newer frame, the last observation remains live.
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Downloading");
      expect(await editNameDisabled()).toBe(true);

      // Release the poll to check recovery after the slow response.
      releaseSlowPoll();
      await vi.advanceTimersByTimeAsync(100);
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Downloading");
    } finally {
      vi.useRealTimers();
    }
  });
});
