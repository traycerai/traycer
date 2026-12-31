import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  RouterProvider,
  createMemoryHistory,
  createRouter,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { routeTree } from "@/routeTree.gen";
import type { AuthStatus } from "@/stores/auth/auth-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { getCloudEpicTasksClient } from "@/lib/cloud-epic-tasks-query/client-registry";
import { Route as EpicTabRoute } from "@/routes/task.$epicId.$tabId";
import { setMobileApp } from "@/lib/mobile-app";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksFirstPageQueryOptions,
} from "@/lib/cloud-epic-tasks-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  defaultTestEpicSessionEnvironment,
  serveTestLaneEpicTask,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { LaneSessionDriver } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { serveComputer } from "@/lib/host/test-support/serving-computer";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

const recordViewed = vi.hoisted(() => vi.fn());

vi.mock("@/components/layout/app-shell", () => ({
  AppShell: (props: { readonly children: ReactNode }) => (
    <div data-testid="app-shell">{props.children}</div>
  ),
}));

// This suite verifies route adaptation and onboarding. The root route's real
// organization projection is host-backed, while this harness deliberately
// supplies no HostRuntimeProvider; keep that unrelated shell layer transparent.
vi.mock("@/hooks/organization/organization-provider", () => ({
  OrganizationProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));

// The routing fixture leaves the platform title-bar controls out of its shell.
vi.mock("@/components/layout/header/desktop-menu-bar", () => ({
  DesktopMenuBar: () => null,
}));

vi.mock("@/components/layout/dialogs/desktop-dialog-host", () => ({
  DesktopDialogHost: () => null,
}));

vi.mock("@/components/layout/bridges/menu-command-listener", () => ({
  MenuCommandListener: () => null,
}));

vi.mock("@/components/layout/host-ready-gate", () => ({
  HostReadyGate: (props: { readonly children: ReactNode }) => props.children,
}));

vi.mock("@/components/layout/bridges/host-tray-command-listener", () => ({
  HostTrayCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/host-unresponsive-prompt", () => ({
  HostUnresponsivePrompt: () => null,
}));

vi.mock("@/components/layout/bridges/notification-focus-bridge", () => ({
  NotificationFocusBridge: () => null,
}));
vi.mock("@/components/layout/bridges/notification-emission-controller", () => ({
  NotificationEmissionController: () => null,
}));
// Always mounted by RootComponent, and it reports the screen in front to the
// runner host. This harness has no RunnerHostProvider, so stub it like the
// other shell bridges.
vi.mock("@/components/layout/bridges/visible-screen-publisher", () => ({
  VisibleScreenPublisher: () => null,
}));
// Always mounted by RootComponent too, and it takes connector links from the
// runner host this harness does not build.
vi.mock("@/components/layout/bridges/connector-link-bridge", () => ({
  ConnectorLinkBridge: () => null,
}));
// Always mounted by RootComponent too, and it asks the auth service about a
// What's new tour that was opened by hand.
vi.mock("@/hooks/whats-new/use-whats-new-by-hand", () => ({
  useWhatsNewTold: () => false,
  useWhatsNewByHand: () => true,
}));
vi.mock("@/components/connector-app-link-host", () => ({
  ConnectorAppLinkHost: () => null,
}));
vi.mock("@/hooks/notifications/use-app-icon-badge", () => ({
  useAppIconBadge: () => undefined,
}));
vi.mock(
  "@/hooks/notifications/use-delivered-notifications-feed-trigger",
  () => ({
    useDeliveredNotificationsFeedTrigger: () => undefined,
  }),
);

vi.mock("@/components/layout/dialogs/system-tab-modal-host", () => ({
  SystemTabModalHost: () => null,
}));
// The retrospective and move sheets RootComponent mounts app-wide read this
// computer's host through a <HostRuntimeProvider> this harness does not build.
vi.mock("@/components/settings/move/environment-sheets-host", () => ({
  EnvironmentSheetsHost: () => null,
}));

vi.mock("@/components/layout/bridges/tray-open-epic-bridge", () => ({
  TrayOpenEpicBridge: () => null,
}));

// The pieces below are mounted app-wide by RootComponent and stubbed to keep
// this suite on the route.
vi.mock("@/components/layout/bridges/host-lifecycle-analytics-bridge", () => ({
  HostLifecycleAnalyticsBridge: () => null,
}));
vi.mock("@/providers/team-removal-tile-closer", () => ({
  TeamRemovalTileCloser: () => null,
}));
vi.mock("@/components/layout/voice/call-outcome-notice", () => ({
  CallOutcomeNotice: () => null,
}));
vi.mock("@/providers/claimed-computer-notifier", () => ({
  ClaimedComputerNotifier: () => null,
}));
// This harness has no QueryClientProvider, so the cover is stubbed.
vi.mock("@/components/layout/dialogs/window-host-modal-host", () => ({
  WindowHostModalHost: () => null,
}));

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: [] }),
}));

vi.mock("@/hooks/epic/use-epic-record-viewed-mutation", () => ({
  useEpicRecordViewed: () => ({ mutate: recordViewed }),
}));

vi.mock("@/components/whats-new/first-run", () => ({
  FirstRun: () => <div data-testid="first-run-stub" />,
}));

vi.mock("@/components/epic-canvas/epic-shell", () => ({
  EpicShell: () => <div data-testid="epic-shell" />,
}));

const EPIC_ID = "epic-route-loop";
const TAB_ID = "tab-route-existing";
const STALE_TAB_ID = "tab-route-stale";
const COMPUTER_HOST_ID = "computer-route-existing";

function seedSignedInAuth(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "user-1",
      userName: "User One",
      email: "user@example.com",
    },
    { userId: "user-1", username: "User One" },
    [],
  );
}

function seedOpenEpicTab(): void {
  const canvas: EpicCanvasState = createEmptyCanvas();
  useEpicCanvasStore.setState({
    tabsById: {
      [TAB_ID]: {
        tabId: TAB_ID,
        epicId: EPIC_ID,
        name: "Loop Test Epic",
      },
    },
    canvasByTabId: { [TAB_ID]: canvas },
    openTabOrder: [TAB_ID],
    activeTabId: TAB_ID,
    mostRecentTabIdByEpicId: { [EPIC_ID]: TAB_ID },
    artifactTreeByEpicId: { [EPIC_ID]: [] },
  });
}

function createNamedComputerRequester(): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly requester: HostClient<HostRpcRegistry>;
} {
  const entry = {
    ...mockRemoteHostEntry,
    hostId: COMPUTER_HOST_ID,
    version: MINIMUM_HOST_VERSION,
  };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "epic-tab-route-fixture",
      handlers: {},
    }),
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === COMPUTER_HOST_ID ? entry : null),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      identity: {
        userId: "user-1",
        username: "User One",
        providerHandle: "fixture",
      },
    }),
  );
  return {
    client,
    requester: client.createRequesterForHostId(COMPUTER_HOST_ID),
  };
}

function renderAt(pathname: string) {
  const queryClient = new QueryClient();
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [pathname] }),
    context: {
      queryClient,
      getAuthSnapshot: () => useAuthStore.getState(),
      getHostClient: () => null,
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("/task/$epicId/$tabId route", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  let routeClient: HostClient<HostRpcRegistry> | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    recordViewed.mockReset();
    seedSignedInAuth();
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    routeClient = null;
    resetFakeDurableStreamTransports();
    // Past the one-time tour, so RootComponent's global onboarding gate is inert.
    useOnboardingStore.setState({ completedAt: 1_700_000_000_000 });
    useWhatsNewStore.setState({ phase: "closed" });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useOnboardingStore.setState({ completedAt: null });
    getEpicSessionController().__resetForTests();
    routeClient?.dispose();
    routeClient = null;
    resetHostConnectionRegistryForTest();
    resetFakeDurableStreamTransports();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
  });

  it("adapts an existing tab route without creating another tab body", async () => {
    seedOpenEpicTab();
    const sessions: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(sessions);
    const { client, requester } = createNamedComputerRequester();
    routeClient = client;
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) =>
          hostId === COMPUTER_HOST_ID
            ? (requester.getActiveHost() ?? null)
            : null,
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      openTransport: (hostId) => fakeDurableStreamTransports().opener(hostId),
      resolveHostClient: (hostId) =>
        hostId === COMPUTER_HOST_ID ? requester : null,
    });
    const controller = getEpicSessionController();
    serveComputer(COMPUTER_HOST_ID);
    act(() => {
      openTestEpicTab(TAB_ID, EPIC_ID, "Loop Test Epic");
      controller.attachSurface(EPIC_ID, TAB_ID);
    });
    await waitFor(() => expect(sessions).toHaveLength(1));
    const session = sessions[0];
    act(() => serveTestLaneEpicTask(session));
    await waitFor(() => {
      const snapshot = controller.readTabSnapshot(EPIC_ID, TAB_ID);
      expect(snapshot.presentation).toMatchObject({
        kind: "ready",
        targetHostId: COMPUTER_HOST_ID,
      });
      expect(snapshot.sessionHostId).toBe(COMPUTER_HOST_ID);
      expect(snapshot.sessionHostClient).toBe(requester);
      expect(snapshot.handle).not.toBeNull();
    });

    const router = renderAt(`/task/${EPIC_ID}/${TAB_ID}`);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/task/${EPIC_ID}/${TAB_ID}`);
    });
    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([TAB_ID]);
    expect(Object.keys(state.tabsById)).toEqual([TAB_ID]);
    await waitFor(() => expect(recordViewed).toHaveBeenCalledTimes(1));
    // The served task states it is durable in the cloud.
    expect(recordViewed).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      isLocalHome: false,
      refreshAccountHistory: true,
    });
    expect(screen.queryByTestId("epic-shell")).toBeNull();
  });

  it("repairs a stale tab route to a sibling tab without carrying nested focus params", async () => {
    seedOpenEpicTab();

    const router = renderAt(
      `/task/${EPIC_ID}/${STALE_TAB_ID}?focusPaneId=pane-stale&focusTileInstanceId=tile-stale&focusArtifactId=artifact-1&focusThreadId=thread-1&focusedAt=123&migrationSource=phase`,
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/task/${EPIC_ID}/${TAB_ID}`);
    });
    await waitFor(() => {
      expect(router.state.location.search).toEqual({
        focusedAt: 123,
        focusArtifactId: "artifact-1",
        focusThreadId: "thread-1",
      });
    });
  });

  it("sends a bare address to the open tab without another window's pane ids", async () => {
    seedOpenEpicTab();

    const router = renderAt(
      `/task/${EPIC_ID}?focusPaneId=pane-1&focusTileInstanceId=tile-1&focusArtifactId=artifact-1`,
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/task/${EPIC_ID}/${TAB_ID}`);
    });
    expect(router.state.location.search).toEqual({
      focusArtifactId: "artifact-1",
    });
  });

  it("goes on with the task id from a bare address when no tab is open", async () => {
    const router = renderAt(`/task/${EPIC_ID}`);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(
        `/task/${EPIC_ID}/${EPIC_ID}`,
      );
    });
  });

  it("redirects an old address to the same tab and keeps the focused artifact", async () => {
    seedOpenEpicTab();

    const router = renderAt(
      `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=artifact-1`,
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/task/${EPIC_ID}/${TAB_ID}`);
    });
    expect(router.state.location.search).toEqual({
      focusArtifactId: "artifact-1",
    });
  });

  it("sends a signed-out person on a bare address to the landing page", async () => {
    useAuthStore.getState().setSignedOut();

    const router = renderAt(`/task/${EPIC_ID}`);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
    });
  });

  it("shows the setup (not the epic) to somebody who has not done it, on a deep route", async () => {
    // The setup renders over whatever route resolved, with no navigation, so a
    // user who boots into a deep route (e.g. a restored epic) still sees it.
    seedOpenEpicTab();
    useOnboardingStore.setState({ completedAt: null });

    const router = renderAt(`/task/${EPIC_ID}/${TAB_ID}`);

    await screen.findByTestId("first-run-stub");
    expect(screen.queryByTestId("epic-shell")).toBeNull();
    expect(router.state.location.pathname).toBe(`/task/${EPIC_ID}/${TAB_ID}`);
  });
});

/**
 * The loader's History first-page prefetch warms the overlay from inside an
 * epic tab, and admits an unverified local-first session with a matching
 * request context. Invoked directly against `Route.options.loader`.
 */
describe("/task/$epicId/$tabId loader prefetch admission", () => {
  afterEach(() => {
    resetNegotiatedManifests();
    setMobileApp(false);
  });

  interface FakeHostClient {
    getActiveHostId(): string | null;
    getRequestContextUserId(): string | null;
  }

  interface FakeLoaderContext {
    getHostClient: () => FakeHostClient | null;
    getAuthSnapshot: () => {
      readonly status: AuthStatus;
      readonly contextMetadata: { readonly userId: string } | null;
    };
    queryClient: { prefetchQuery: (options: unknown) => Promise<void> };
  }

  function invokeEpicTabLoader(args: {
    readonly authStatus: AuthStatus;
    readonly contextMetadataUserId: string | null;
    readonly hostId: string;
    readonly requestContextUserId: string | null;
  }) {
    const prefetchQuery = vi.fn((_options: unknown) => Promise.resolve());
    const loader = EpicTabRoute.options.loader as (loaderArgs: {
      context: FakeLoaderContext;
    }) => unknown;
    loader({
      context: {
        getHostClient: () => ({
          getActiveHostId: () => args.hostId,
          getRequestContextUserId: () => args.requestContextUserId,
        }),
        getAuthSnapshot: () => ({
          status: args.authStatus,
          contextMetadata:
            args.contextMetadataUserId === null
              ? null
              : { userId: args.contextMetadataUserId },
        }),
        queryClient: { prefetchQuery },
      },
    });
    return { prefetchQuery };
  }

  it("prefetches the History first page for an unverified session with a matching request-context user", () => {
    const hostId = "host-epic-tab-unverified";
    recordNegotiatedHostManifest(hostId, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
    const result = invokeEpicTabLoader({
      authStatus: "unverified",
      contextMetadataUserId: "user-1",
      hostId,
      requestContextUserId: "user-1",
    });
    expect(result.prefetchQuery).toHaveBeenCalledTimes(1);
    expect(getCloudEpicTasksClient(hostId)).not.toBeNull();
  });

  it("does not prefetch for a signed-out session", () => {
    const result = invokeEpicTabLoader({
      authStatus: "signed-out",
      contextMetadataUserId: "user-1",
      hostId: "host-epic-tab-signed-out",
      requestContextUserId: "user-1",
    });
    expect(result.prefetchQuery).not.toHaveBeenCalled();
  });

  it("does not prefetch when the auth snapshot has no context user id", () => {
    const result = invokeEpicTabLoader({
      authStatus: "signed-in",
      contextMetadataUserId: null,
      hostId: "host-epic-tab-null-user",
      requestContextUserId: null,
    });
    expect(result.prefetchQuery).not.toHaveBeenCalled();
  });

  it("does not prefetch when the client's request-context user does not match", () => {
    const result = invokeEpicTabLoader({
      authStatus: "signed-in",
      contextMetadataUserId: "user-1",
      hostId: "host-epic-tab-mismatch",
      requestContextUserId: "user-2",
    });
    expect(result.prefetchQuery).not.toHaveBeenCalled();
  });

  it("skips the prefetch on the phone", () => {
    setMobileApp(true);
    const result = invokeEpicTabLoader({
      authStatus: "signed-in",
      contextMetadataUserId: "user-1",
      hostId: "host-epic-tab-mobile",
      requestContextUserId: "user-1",
    });
    expect(result.prefetchQuery).not.toHaveBeenCalled();
  });

  it("prefetches the cloud epic tasks first page on desktop", () => {
    const hostId = "host-epic-tab-desktop";
    const result = invokeEpicTabLoader({
      authStatus: "signed-in",
      contextMetadataUserId: "user-1",
      hostId,
      requestContextUserId: "user-1",
    });
    expect(result.prefetchQuery).toHaveBeenCalledTimes(1);
    expect(result.prefetchQuery.mock.calls[0]?.[0]).toMatchObject({
      queryKey: cloudEpicTasksFirstPageQueryOptions(
        hostId,
        "user-1",
        LIST_CLOUD_TASKS_REQUEST,
      ).queryKey,
    });
    expect(getCloudEpicTasksClient(hostId)).not.toBeNull();
  });
});
