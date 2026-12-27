// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every assertion below already assumed.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Same boundary as the sibling Overview suites: mock `useHostScope` and
// `@/lib/host`'s `useHostBinding` rather than standing up a host runtime.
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

/**
 * The selected-Overview lifecycle-gate matrix.
 * The Overview used to build its update
 * projection with `freshUntilMs: Infinity` / `nowMs: dataUpdatedAt` /
 * `connected: true` — three ways of asserting a retained read is current — so
 * a host that reported `downloading` and then went unreachable stayed
 * `downloading` FOREVER: `holdsLifecycleGate` never released, an open restart
 * confirmation closed itself, and the Doctor bridge's restart route stayed
 * refused, on a host whose only way back was the restart being blocked.
 *
 * The fix (`observationFromCanonicalRead`, exercised directly in
 * `canonical-status-observation.test.ts`) makes the deadline DERIVED from the
 * read's own health. This file is the integration proof at the seam the
 * proof asked for: the real `HostOverviewPanel`, mounted, reading a real
 * `HostClient`.
 */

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

/**
 * A local base `HostControllerStatus`, built here rather than imported: the
 * support module's own `NOT_INSTALLED_CONTROLLER_STATUS` is private to it (not
 * exported), by design — each suite owns the shape it needs rather than
 * sharing a mutable fixture that would let one suite's assumptions leak into
 * another's.
 */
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

/**
 * A host binding whose `directory` answers with an empty listing and inert
 * change subscription — this suite never asserts on the directory itself,
 * only on the fact that `HostRestartSessions` can mount beneath it without
 * throwing.
 */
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
    // Every existing test in this suite passes no management, which leaves
    // the record leg inert (`useRunnerHostOrNull()?.hostManagement ?? null`
    // resolves to `null`) — that behaviour must not change for them. Only the
    // record-leg pins below pass one.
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

// Same as `renderPanel`, but keeps the `QueryClient` reachable across a
// `rerender` so a later mutation of `scopeOverrides.current` (an unusable
// scope, say) is observed against the SAME cache — the retained-response
// path this file's (c)/(c2) tests exist to prove can only fire if the query's
// cached data survives the scope change instead of being torn down with it.
function renderPanelPersistent(): { rerender: () => void } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = makeRunnerHost(undefined);
  // A fresh element on every call, not a captured/reused one: React bails out
  // of re-rendering a subtree entirely when the SAME element reference is
  // passed to `rerender` twice (`current.memoizedProps === pendingProps`), so
  // reusing one `tree` value here would silently stop `useHostScope()` (and
  // therefore `scopeOverrides.current`) from ever being re-read.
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

      // Let the initial read settle before asserting the negative — otherwise
      // a false "not disabled" could just mean the query has not resolved yet.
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
    // (c) for the coarse leg. The pre-@1.3 fallback used to read the RAW
    // `view.updateProgress.state` off the retained response, which TanStack
    // keeps verbatim across a failed background refetch - so an old host whose
    // updater crashed mid-swap (marker left at `updating`, nothing alive to
    // clear it) locked Restart for as long as the response was retained. The
    // fallback now reads the PROJECTED kind, which `projectFleetUpdateView`
    // demotes to `unknown` on an unhealthy read.
    //
    // Falsification: put `view.updateProgress?.state === "updating"` back in
    // `host-overview-panel.tsx`'s `updateInFlight` fallback and the second
    // assertion goes red while (d) above stays green.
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

    // Healthy read: the released behaviour, gate HOLDS (same as (d)).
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

    // The first, healthy read: active, gate HOLDS. Restart is refused, so it
    // cannot yet be opened — proving the eventual open below is caused by the
    // read going unhealthy, not by some other path.
    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(true);
    });
    expect(await restartMenuAriaDisabled()).toBe("true");
    // The scope stays USABLE throughout this test (only the read itself goes
    // unhealthy below), so the notices strip's operation card stays on
    // screen the whole time — unlike (c2), where the scope itself goes
    // unusable and the offline notice replaces it instead.
    expect(
      (await screen.findByTestId("host-overview-operation-phase")).textContent,
    ).toBe("Downloading update to v2.1.0");
    // Close the menu before advancing time — leaving a Radix dropdown open
    // across an unrelated state change is not part of what this test proves.
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-restart")).toBeNull();
    });

    // `host.status` polls every 10s (`host-method-policy-table.ts`). Advance
    // past it so the SAME query refetches and fails, retaining the last
    // (active) response as TanStack does on a background refetch error.
    await vi.advanceTimersByTimeAsync(11_000);

    // THE FIX: the read is now unhealthy (isError), so
    // `observationFromCanonicalRead` stamps an already-expired deadline and
    // `projectFleetUpdateView` demotes to `unknown` — `holdsLifecycleGate`
    // releases even though the retained payload still says "downloading".
    await waitFor(async () => {
      expect(await editNameDisabled()).toBe(false);
    });
    expect(await restartMenuAriaDisabled()).not.toBe("true");
    // THE DISCRIMINATING CHECK, now visible on the card itself rather than on
    // a since-deleted header pill: the retained view genuinely demoted to
    // `kind: "unknown"` — `describeUpdateOperation`'s phrase table marks a
    // demoted view "Last seen: …", which is a DIFFERENT sentence than the
    // live one above, not merely the same words re-rendered. A view that
    // stayed (wrongly) "live" here would still read "Downloading update to
    // v2.1.0" with no "Last seen:" prefix.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toBe("Last seen: Downloading update to v2.1.0");

    // Open the restart confirmation NOW THAT the gate has released, and prove
    // it STAYS open — the render-time close at `anyPending && !ownDispatch`
    // must not re-fire once the gate is genuinely released. The menu from
    // the check above is still open; click its Restart item directly.
    fireEvent.click(screen.getByTestId("host-overview-restart"));
    await screen.findByTestId("confirm-destructive-dialog");

    // Advance more polling ticks (all of which keep failing) to prove this is
    // a STABLE release, not a one-tick flicker that the next failed poll
    // would re-lock and re-close.
    await vi.advanceTimersByTimeAsync(11_000);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();
  });

  it("(c2) THE DEFECT ITSELF, unusable-scope leg — a retained active status whose SCOPE turns unusable must demote the SAME way an unhealthy read does", async () => {
    // A DELIBERATE DEVIATION from (c)'s shape, recorded here rather than left
    // implicit: `usable` gates the whole header-actions cluster on its own
    // (`host-overview-panel.tsx`, `nameAction = !usable ? null : …` and
    // `headerActions` a few lines below it) — a rule that predates this
    // ticket and is correct on its own terms, a host this page cannot reach
    // should not offer to rename or restart it. So once the scope goes
    // unusable, `host-overview-edit-name` and `host-overview-restart` do not
    // become ENABLED, they disappear entirely, and there is no control left to
    // click to reopen a restart confirmation with. (c)'s "already open dialog
    // stays open" shape does not carry over to this leg for that reason: there
    // is no surface here that is gated by `holdsLifecycleGate` alone without
    // also being gated by `usable`.
    //
    // The location changed, not whether it is guarded: the notices
    // strip only draws `HostOverviewOperationCard` while `!offline`
    // (`host-overview-panel.tsx`'s `operationShown`), and `offline` follows
    // `!usable` directly — so once the scope goes unusable the card is
    // withdrawn OUTRIGHT and the offline notice becomes the strip's only
    // wording, carrying the same retained phase itself
    // (`describeHostOfflineNotice`). That withdrawal is unconditional on
    // `usable` alone, which is what isolates the wiring gap the coordinator
    // flagged: if `hasLiveSource` were hard-coded `true` at the
    // `observationFromCanonicalRead` call site instead of carrying `usable`,
    // the demotion below would silently fail — but the operation card would
    // still be gone either way, because THIS gate never looked at the
    // observation's liveness in the first place. The assertion that isolates
    // the wiring gap is therefore the offline notice's own text below, not a
    // side-by-side card comparison.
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

    // Healthy AND usable: gate holds, exactly like (a)/(c), and the card
    // reads the LIVE sentence — no "Last seen:" prefix.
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

    // Nothing about the READ changes — same handler, same cached response, no
    // new error. Only the SCOPE stops being usable, the way a negotiated
    // `@1.3` peer going unreachable would leave it: `client` unchanged so the
    // query key is unchanged and the retained data survives, but
    // `isHostScopeUsable(scope.status)` now reads false.
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    panel.rerender();

    // THE FIX: the retained attempt demotes to "last known" the moment the
    // scope stops being usable, exactly as it does when the READ itself turns
    // unhealthy in (c) — same predicate, different input. The Status tab
    // withholds the update card entirely once the host can't be reached (the
    // offline notice is the tab's ONLY unreachable wording then, and it
    // carries the retained phase itself), so the retained "Last seen: …"
    // sentence now lives there rather than on `host-overview-operation-card`.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-offline-notice").textContent,
      ).toContain(
        "Can't reach host-a — last seen while downloading update to v2.1.0.",
      );
    });
    expect(screen.queryByTestId("host-overview-operation-phase")).toBeNull();

    // And the orthogonal rule holds too: an unusable scope withdraws the
    // controls rather than merely disabling them.
    expect(screen.queryByTestId("host-overview-edit-name")).toBeNull();
    await openHostHeaderMenu();
    expect(screen.queryByTestId("host-overview-restart")).toBeNull();
    expect(screen.queryByTestId("host-overview-run-doctor")).toBeNull();

    // `describeLastSeenUpdateClause` (the offline notice's clause) reads the
    // live kind OR a retained `lastKnownKind` through the identical phrase
    // table, so its text alone does not distinguish a genuinely demoted view
    // from one that stayed live — and the surface that USED to make that
    // distinction (the header pill's own table, "Last seen: updating" vs.
    // "Downloading…") no longer exists: the pill was deleted outright, and the
    // operation card that still carries a demoted-vs-live table is itself
    // withdrawn here by the `offline` gate above. The demotion mechanism
    // itself stays covered independent of this scenario — see
    // `inFlightUpdateKind`'s retained-view cases in
    // `host-overview-notices.test.tsx`, and (c) above, where the
    // scope stays usable and the operation card's own "Last seen: …" phrasing
    // is directly visible.
  });

  it("(c3) an open restart confirmation CLOSES when the scope turns unusable — the withdrawal of the Restart control, one commit late", async () => {
    // `host-overview-panel.tsx`: `if (!usable && restartConfirm ===
    // "cooperative") closeRestartConfirm();`. The control that OPENS this dialog is
    // already withdrawn on `!usable` (c2's own assertion), but a confirmation
    // opened while the scope was still usable is not touched by that
    // withdrawal — answered, it would dispatch `host.restart` over a client
    // the scope no longer vouches for. Falsification: comment out that `if`
    // in the panel and the final `waitFor` below goes red while the dialog
    // stays on screen.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        // No active attempt (`updateOperation: null`) and no coarse marker,
        // so the lifecycle gate is released and Restart is enabled from the
        // first render.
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

    // Control: rerendering with the scope still usable keeps the dialog
    // open — otherwise the assertion below would prove nothing about
    // `usable` specifically.
    panel.rerender();
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();

    // THE FIX: the scope turns unusable — same predicate (c2) demotes the
    // operation card on — and the already-open confirmation closes, one
    // commit late with the controls that open it.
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

    // Falsifies: `recordObservationView` reaching its qualified-stale arm
    // instead of the live `restarting` one for a fresh, valid `live` proof —
    // or the panel still calling `projectFleetUpdateView` directly with no
    // `localAttempt` leg at all.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Restarting host");
    });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    // The gate holds exactly as it would for a live WIRE `restarting`
    // (matrix case (a)) — same predicate, this time fed by the record.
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

    // Falsifies: `localLivenessProofHolds` checking only the stamp's age and
    // dropping the `liveness !== "live"` guard — an `interrupted` verdict, no
    // matter how fresh its stamp, must never reach the live `restarting` arm.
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
    // The pin that needs the MOUNTED Overview
    // rather than the pure projector: `fleet-update-view.test.ts` supplies
    // `nowMs` directly and can never observe whether the panel is feeding it
    // from a real ticking clock. Falsifies: wiring the panel's `nowMs` from
    // `statusQuery.dataUpdatedAt` (or any other clock that stops advancing
    // once `host.status` starts failing) instead of the 1s `useNowMs` tick —
    // with either of those, this pin's second `waitFor` never resolves and
    // the test times out still reading "Restarting host".
    //
    // The scope is UNREACHABLE throughout, which the suite's own (c2) pin
    // proves withdraws `host-overview-edit-name` / the overflow menu entirely
    // rather than merely disabling them — so `editNameDisabled()` cannot be
    // this pin's observable. The card itself stays reachable independent of
    // `usable` (also (c2)), and its phase sentence is exactly
    // `holdsLifecycleGate`'s input run through `describeUpdateOperation`, so
    // the sentence flipping from the live copy to "Last seen: …" is a
    // gate-only observable and the one this pin asserts on.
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
        // The Status tab withholds the offline notice (and shows the update
        // card instead) only while the health word already reads
        // "Restarting…" - the same word this scope's own restart is
        // narrating. Without this the default fixture health ("online") made
        // the tab treat this restart as an ordinary disconnect and draw the
        // offline notice over the operation card this pin is about.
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

      // No new publication lands (`getHostControllerStatus` answers once;
      // `staleTime: Infinity` keeps the query event-sourced, not re-read) and
      // `host.status` keeps failing throughout. Advancing the clock past the
      // 5s proof window is the only thing that changes.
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

/**
 * C-H3: the MOUNTED mirror for the WIRE slot of
 * `LocalUpdateClock`.
 *
 * The record slot already has one — the tick-fed integration pin above — so a
 * mutation to `recordNowMs` reddens at the seam as well as in the projector.
 * The wire slot had no mounted pin at all: `host-overview-panel.tsx` feeds
 * `wireNowMs` from `statusQuery.dataUpdatedAt`, and feeding it the same
 * one-second tick instead left the whole suite green. That mutation IS
 * the clock-mixing defect re-introduced at the call site, so the regression it caused once
 * is the thing this pin exists to catch a second time.
 */
describe("HostOverviewPanel — the WIRE leg's freshness is its own read's instant (C-H3)", () => {
  it("a slow host.status round trip inside the poll window neither demotes the live attempt nor drops the lifecycle gate", async () => {
    // Falsifies: `clock: { wireNowMs: nowMs, … }` in `host-overview-panel.tsx`
    // — the tick instead of `statusQuery.dataUpdatedAt`. `freshUntilMs` is
    // `dataUpdatedAt + 2.5 × the poll delay`, so with the accelerator holding
    // the poll at 2 s the window is 5 s; a round trip longer than that makes a
    // TICKING `wireNowMs` cross it while the read is perfectly healthy, and
    // `preferLiveOverRecord`'s healthy-frame short-circuit stops firing. The
    // card falls to "Last seen …" and the gate releases, once per cycle, for a
    // host that is downloading normally. Fed from its own read's instant the
    // comparison is `dataUpdatedAt <= dataUpdatedAt + window`, which cannot go
    // stale while the query is healthy however long the trip took.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let statusCalls = 0;
      // The second poll HANGS past the fresh window and then answers normally.
      // Deferred rather than delayed so the pending window is exact and the
      // answer is the same live attempt — nothing about the DATA changes
      // across this test, only how long the wire took to say it.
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

      // Baseline: the attempt is live and holds the gate.
      await waitFor(() => {
        expect(
          screen.getByTestId("host-overview-operation-phase").textContent,
        ).toContain("Downloading");
      });
      await waitFor(async () => {
        expect(await editNameDisabled()).toBe(true);
      });

      // Let the accelerated poll fire and hang, then push the wall clock well
      // past the 5 s fresh window while that request is still outstanding.
      await vi.advanceTimersByTimeAsync(2_500);
      await waitFor(() => expect(statusCalls).toBeGreaterThan(1));
      await vi.advanceTimersByTimeAsync(8_000);

      // THE PIN. The read has not failed and nothing newer has landed — the
      // request is simply still in flight — so the last frame is still the
      // best evidence there is and must still be treated as live.
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Downloading");
      expect(await editNameDisabled()).toBe(true);

      // And it recovers normally once the slow answer lands, so the pin is
      // about the window rather than about wedging the fixture.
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
