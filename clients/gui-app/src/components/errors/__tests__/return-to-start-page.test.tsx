import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const crashControl = vi.hoisted(() => ({
  epicRoute: false,
  rootRoute: false,
}));

// Keep RootComponent, TabNavigationRouteBridge, RouteErrorComponent,
// RootErrorBoundary, returnToStartPage, and AuthLandingPage real; stub only
// unrelated shell/host-bound sibling bridges and heavy route bodies.
vi.mock("@/components/layout/app-shell", () => ({
  AppShell: (props: { readonly children: ReactNode }) => (
    <div data-testid="app-shell">{props.children}</div>
  ),
}));
vi.mock("@/hooks/organization/organization-provider", () => ({
  OrganizationProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/layout/header/desktop-menu-bar", () => ({
  DesktopMenuBar: () => null,
}));
vi.mock("@/components/layout/dialogs/desktop-dialog-host", () => ({
  DesktopDialogHost: () => null,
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
vi.mock("@/components/layout/bridges/menu-command-listener", () => ({
  MenuCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/notification-focus-bridge", () => ({
  NotificationFocusBridge: () => null,
}));
vi.mock("@/components/layout/bridges/notification-emission-controller", () => ({
  NotificationEmissionController: () => null,
}));
vi.mock("@/components/layout/bridges/visible-screen-publisher", () => ({
  VisibleScreenPublisher: () => {
    if (crashControl.rootRoute) throw new Error("root route crashed");
    return null;
  },
}));
vi.mock("@/components/layout/bridges/connector-link-bridge", () => ({
  ConnectorLinkBridge: () => null,
}));
// The shell checks for a manually opened tour even when the tour is closed.
// Its account service lives outside this router and error boundary fixture.
vi.mock("@/hooks/whats-new/use-whats-new-by-hand", () => ({
  useWhatsNewTold: () => false,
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
vi.mock("@/components/settings/move/environment-sheets-host", () => ({
  EnvironmentSheetsHost: () => null,
}));
vi.mock("@/components/layout/bridges/tray-open-epic-bridge", () => ({
  TrayOpenEpicBridge: () => null,
}));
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
vi.mock("@/components/layout/dialogs/window-host-modal-host", () => ({
  WindowHostModalHost: () => null,
}));
vi.mock("@/components/layout/header/sign-in-button", () => ({
  SignInButton: () => <button type="button">Sign in</button>,
}));
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: [] }),
}));
vi.mock("@/hooks/epic/use-epic-record-viewed-mutation", () => ({
  useEpicRecordViewed: () => ({ mutate: () => undefined }),
}));
vi.mock("@/components/onboarding/onboarding-page", () => ({
  OnboardingPage: () => <div data-testid="onboarding-page-stub" />,
}));
vi.mock("@/components/epic-canvas/epic-shell", () => ({
  EpicShell: () => <div data-testid="epic-shell" />,
}));
vi.mock("@/routes/epic-tab-route-components", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/routes/epic-tab-route-components")>();
  return {
    ...actual,
    EpicRoute: () => {
      if (crashControl.epicRoute) throw new Error("epic route crashed");
      return <actual.EpicRoute />;
    },
  };
});

import { RootErrorBoundary } from "@/components/errors/root-error-boundary";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { isStartupNavigationIntent } from "@/lib/host/startup-navigation-intent";
import { draftPathname, epicPathname } from "@/lib/routes";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  getTabNavigationDiagnostics,
  tabNavigationController,
} from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createAppRouter, type AppRouter } from "@/router";
import {
  admitsLocalPlane,
  admitsLocalPlaneOnShell,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  clearDesktopLandingAdmission,
  setDesktopLandingAdmission,
} from "@/stores/tabs/desktop-landing-admission";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import {
  flattenLayoutRefs,
  tabItemId,
  type PersistedTabStripLayout,
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

const useRootCrashGateStore = create<{ readonly armed: boolean }>(() => ({
  armed: false,
}));

function RootCrashGate(): null {
  const armed = useRootCrashGateStore((state) => state.armed);
  if (armed) throw new Error("root boundary crash");
  return null;
}

const TYPED_DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Existing Start Page draft" }],
    },
  ],
};

function seedSignedInUser(): void {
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

function seedUnverifiedUser(): void {
  useAuthStore.getState().setUnverifiedSession(
    {
      userId: "user-1",
      userName: "User One",
      email: "user@example.com",
    },
    { userId: "user-1", username: "User One" },
  );
}

function seedTabsLayout(refs: ReadonlyArray<TabRef>, activeRef: TabRef): void {
  const layout: PersistedTabStripLayout = {
    version: 2,
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: tabItemId(activeRef),
    systemTabs: { history: null, settings: null },
  };
  useTabsStore.setState({ ...layout, stripOrder: flattenLayoutRefs(layout) });
}

function seedActiveEpicTab(
  epicId: string,
  name: string,
): {
  readonly tabId: string;
  readonly ref: TabRef;
  readonly pathname: string;
} {
  const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, name);
  const ref: TabRef = { kind: "epic", id: tabId };
  seedTabsLayout([ref], ref);
  return {
    tabId,
    ref,
    pathname: epicPathname({ epicId, tabId }),
  };
}

function renderBoundaryTree(input: {
  readonly router: AppRouter;
  readonly hasLocalHost: boolean;
  readonly hasHydrated: boolean;
  readonly queryClient: QueryClient;
}): RenderResult {
  const runnerHost = createFakeRunnerHost({
    hasLocalHost: input.hasLocalHost,
  });
  return render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={input.queryClient}>
        <WindowsBridgeContext.Provider
          value={{ bridge: null, hasHydrated: input.hasHydrated }}
        >
          <RootErrorBoundary
            router={input.router}
            hasLocalHost={input.hasLocalHost}
          >
            <RootCrashGate />
            <RouterProvider router={input.router} />
          </RootErrorBoundary>
        </WindowsBridgeContext.Provider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

async function waitForBridgeSynchronized(
  router: AppRouter,
  pathname: string,
): Promise<void> {
  await waitFor(() => {
    expect(router.state.status).toBe("idle");
    expect(router.state.location.pathname).toBe(pathname);
    expect(tabNavigationController.hasHydrated()).toBe(true);
    expect(
      getTabNavigationDiagnostics().authoritySerial,
    ).toBeGreaterThanOrEqual(1);
  });
}

beforeEach(async () => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
  crashControl.epicRoute = false;
  crashControl.rootRoute = false;
  useRootCrashGateStore.setState({ armed: false });
  useOnboardingStore.setState({ completedAt: 1_700_000_000_000 });
  // These windows have already reached the app, past the launch tour.
  useWhatsNewStore.setState({ phase: "closed" });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  __resetTabSyncCoordinatorForTesting();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearDesktopLandingAdmission();
  crashControl.epicRoute = false;
  crashControl.rootRoute = false;
  useRootCrashGateStore.setState({ armed: false });
  resetLandingDraftRetirementsForTests();
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useOnboardingStore.setState({ completedAt: null });
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
  useAuthStore.getState().setSignedOut();
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
  window.history.replaceState({}, "", "/");
});

describe("Return to Start Page error recovery with open tabs", () => {
  it("RootErrorBoundary clears the error, mints 1 intro Start Page draft, activates it in useTabsStore, and navigates to /draft/<id> when signed in with an active non-draft tab", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedSignedInUser();
    const epic = seedActiveEpicTab("epic-1", "Alpha");
    const router = createAppRouter(epic.pathname, null);
    const queryClient = makeQueryClient();

    renderBoundaryTree({
      router,
      hasLocalHost: true,
      hasHydrated: true,
      queryClient,
    });

    await waitForBridgeSynchronized(router, epic.pathname);

    act(() => {
      useRootCrashGateStore.setState({ armed: true });
    });
    expect(
      (await screen.findByTestId("app-error-screen")).textContent,
    ).toContain("root boundary crash");

    useRootCrashGateStore.setState({ armed: false });
    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("app-error-screen")).toBeNull();
      const openDrafts = useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft);
      expect(openDrafts).toHaveLength(1);
      const draftId = openDrafts[0].id;
      expect(openDrafts[0].intro?.kind).toBe("task");
      expect(useTabsStore.getState().activeItemId).toBe(
        tabItemId({ kind: "draft", id: draftId }),
      );
      expect(router.state.location.pathname).toBe(draftPathname(draftId));
    });
  });

  it("RouteErrorComponent clears the route error card, mints 1 Start Page draft, makes it active in useTabsStore, and navigates to /draft/<id>", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedSignedInUser();
    const epic = seedActiveEpicTab("epic-2", "Beta");
    crashControl.epicRoute = true;
    const router = createAppRouter(epic.pathname, null);
    const queryClient = makeQueryClient();
    const runnerHost = createFakeRunnerHost({ hasLocalHost: true });

    render(
      <RunnerHostProvider runnerHost={runnerHost}>
        <QueryClientProvider client={queryClient}>
          <WindowsBridgeContext.Provider
            value={{ bridge: null, hasHydrated: true }}
          >
            <RouterProvider router={router} />
          </WindowsBridgeContext.Provider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );

    expect(
      (await screen.findByTestId("app-error-screen")).textContent,
    ).toContain("epic route crashed");
    await waitFor(() => {
      expect(tabNavigationController.hasHydrated()).toBe(true);
      expect(
        getTabNavigationDiagnostics().authoritySerial,
      ).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("app-error-screen")).toBeNull();
      const openDrafts = useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft);
      expect(openDrafts).toHaveLength(1);
      const draftId = openDrafts[0].id;
      expect(openDrafts[0].intro?.kind).toBe("task");
      expect(useTabsStore.getState().activeItemId).toBe(
        tabItemId({ kind: "draft", id: draftId }),
      );
      expect(router.state.location.pathname).toBe(draftPathname(draftId));
    });
  });

  it("focuses the existing open Start Page draft behind an active non-draft tab without minting a second draft", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedSignedInUser();
    const existingId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(existingId, TYPED_DRAFT_CONTENT, null);
    useLandingDraftStore.setState({ activeDraftId: null });

    const epicTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-3", "Gamma");
    const draftRef: TabRef = { kind: "draft", id: existingId };
    const epicRef: TabRef = { kind: "epic", id: epicTabId };
    seedTabsLayout([draftRef, epicRef], epicRef);

    const epicPath = epicPathname({ epicId: "epic-3", tabId: epicTabId });
    const router = createAppRouter(epicPath, null);
    const queryClient = makeQueryClient();

    renderBoundaryTree({
      router,
      hasLocalHost: true,
      hasHydrated: true,
      queryClient,
    });

    await waitForBridgeSynchronized(router, epicPath);

    act(() => {
      useRootCrashGateStore.setState({ armed: true });
    });
    expect(
      (await screen.findByTestId("app-error-screen")).textContent,
    ).toContain("root boundary crash");

    useRootCrashGateStore.setState({ armed: false });
    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("app-error-screen")).toBeNull();
      expect(useTabsStore.getState().activeItemId).toBe(tabItemId(draftRef));
      expect(router.state.location.pathname).toBe(draftPathname(existingId));
    });
    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0].id).toBe(existingId);
    expect(drafts[0].content).toEqual(TYPED_DRAFT_CONTENT);
  });

  it("pre-hydration stamps startup intent to veto restored-route replay and opens a Start Page draft once hydration leaves a non-draft tab active", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedSignedInUser();
    __resetTabNavigationHydrationForTesting();
    let resolveReady: () => void = () => undefined;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise });

    const consumeRestoredRoute = vi
      .spyOn(DesktopTabsPersistence, "consumeDesktopRestoredRoute")
      .mockReturnValue("/epics/restored-epic/restored-tab");

    const router = createAppRouter("/", null);
    const queryClient = makeQueryClient();
    useRootCrashGateStore.setState({ armed: true });

    const view = renderBoundaryTree({
      router,
      hasLocalHost: true,
      hasHydrated: false,
      queryClient,
    });

    expect(
      (await screen.findByTestId("app-error-screen")).textContent,
    ).toContain("root boundary crash");
    expect(tabNavigationController.hasHydrated()).toBe(false);

    useRootCrashGateStore.setState({ armed: false });
    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("app-error-screen")).toBeNull();
      expect(router.state.location.pathname).toBe("/draft/new");
      expect(isStartupNavigationIntent(router.state.location.state)).toBe(true);
    });
    expect(consumeRestoredRoute).not.toHaveBeenCalled();

    const restoredEpic = seedActiveEpicTab("epic-4", "Delta");
    resolveReady();
    await act(async () => {
      await Promise.resolve();
    });

    const runnerHost = createFakeRunnerHost({ hasLocalHost: true });
    view.rerender(
      <RunnerHostProvider runnerHost={runnerHost}>
        <QueryClientProvider client={queryClient}>
          <WindowsBridgeContext.Provider
            value={{ bridge: null, hasHydrated: true }}
          >
            <RootErrorBoundary router={router} hasLocalHost>
              <RootCrashGate />
              <RouterProvider router={router} />
            </RootErrorBoundary>
          </WindowsBridgeContext.Provider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );

    await waitFor(() => {
      expect(tabNavigationController.hasHydrated()).toBe(true);
      const openDrafts = useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft);
      expect(openDrafts).toHaveLength(1);
      const draftId = openDrafts[0].id;
      expect(useTabsStore.getState().activeItemId).toBe(
        tabItemId({ kind: "draft", id: draftId }),
      );
      expect(useTabsStore.getState().activeItemId).not.toBe(
        tabItemId(restoredEpic.ref),
      );
      expect(router.state.location.pathname).toBe(draftPathname(draftId));
    });
    expect(consumeRestoredRoute).toHaveBeenCalledTimes(1);
  });

  it("pre-hydration does not mint a duplicate draft when hydration already puts an open Start Page draft tab in front", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedSignedInUser();
    __resetTabNavigationHydrationForTesting();
    let resolveReady: () => void = () => undefined;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise });

    const router = createAppRouter("/", null);
    const queryClient = makeQueryClient();
    useRootCrashGateStore.setState({ armed: true });

    const view = renderBoundaryTree({
      router,
      hasLocalHost: true,
      hasHydrated: false,
      queryClient,
    });

    expect(
      (await screen.findByTestId("app-error-screen")).textContent,
    ).toContain("root boundary crash");

    useRootCrashGateStore.setState({ armed: false });
    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/draft/new");
      expect(isStartupNavigationIntent(router.state.location.state)).toBe(true);
    });

    const existingId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(existingId, TYPED_DRAFT_CONTENT, null);
    const draftRef: TabRef = { kind: "draft", id: existingId };
    seedTabsLayout([draftRef], draftRef);
    resolveReady();
    await act(async () => {
      await Promise.resolve();
    });

    const runnerHost = createFakeRunnerHost({ hasLocalHost: true });
    view.rerender(
      <RunnerHostProvider runnerHost={runnerHost}>
        <QueryClientProvider client={queryClient}>
          <WindowsBridgeContext.Provider
            value={{ bridge: null, hasHydrated: true }}
          >
            <RootErrorBoundary router={router} hasLocalHost>
              <RootCrashGate />
              <RouterProvider router={router} />
            </RootErrorBoundary>
          </WindowsBridgeContext.Provider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );

    await waitFor(() => {
      expect(tabNavigationController.hasHydrated()).toBe(true);
      expect(useTabsStore.getState().activeItemId).toBe(tabItemId(draftRef));
      expect(router.state.location.pathname).toBe(draftPathname(existingId));
    });
    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0].id).toBe(existingId);
    expect(drafts[0].content).toEqual(TYPED_DRAFT_CONTENT);
  });

  it("unadmitted unverified shell with hasLocalHost: false navigates to / and mints 0 drafts on RootErrorBoundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUnverifiedUser();
    const epic = seedActiveEpicTab("epic-5a", "Epsilon");
    const router = createAppRouter(epic.pathname, null);
    const queryClient = makeQueryClient();

    expect(admitsLocalPlane("unverified")).toBe(true);
    expect(
      admitsLocalPlaneOnShell({
        status: "unverified",
        hasLocalHost: false,
        hostRefusedHeldBearer: false,
      }),
    ).toBe(false);

    useRootCrashGateStore.setState({ armed: true });
    renderBoundaryTree({
      router,
      hasLocalHost: false,
      hasHydrated: true,
      queryClient,
    });

    expect(
      (await screen.findByTestId("app-error-screen")).textContent,
    ).toContain("root boundary crash");

    useRootCrashGateStore.setState({ armed: false });
    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("app-error-screen")).toBeNull();
      expect(screen.getByTestId("auth-landing-page")).not.toBeNull();
      expect(router.state.location.pathname).toBe("/");
    });
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    expect(useTabsStore.getState().activeItemId).toBe(tabItemId(epic.ref));
  });

  it("unadmitted unverified shell with hasLocalHost: false navigates to / and mints 0 drafts on RouteErrorComponent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUnverifiedUser();
    const epic = seedActiveEpicTab("epic-5b", "Zeta");
    crashControl.rootRoute = true;
    const router = createAppRouter(epic.pathname, null);
    const queryClient = makeQueryClient();
    const routeRunnerHost = createFakeRunnerHost({ hasLocalHost: false });

    render(
      <RunnerHostProvider runnerHost={routeRunnerHost}>
        <QueryClientProvider client={queryClient}>
          <WindowsBridgeContext.Provider
            value={{ bridge: null, hasHydrated: true }}
          >
            <RouterProvider router={router} />
          </WindowsBridgeContext.Provider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );

    expect(
      (await screen.findByTestId("app-error-screen")).textContent,
    ).toContain("root route crashed");

    crashControl.rootRoute = false;
    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("app-error-screen")).toBeNull();
      expect(screen.getByTestId("auth-landing-page")).not.toBeNull();
      expect(router.state.location.pathname).toBe("/");
    });
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    expect(useTabsStore.getState().activeItemId).toBe(tabItemId(epic.ref));
  });

  it("waits for the saved tabs and focuses their open Start Page draft instead of adding one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedSignedInUser();
    const epic = seedActiveEpicTab("epic-6", "Zeta");
    crashControl.epicRoute = true;
    const router = createAppRouter(epic.pathname, null);
    const queryClient = makeQueryClient();
    renderBoundaryTree({
      router,
      hasLocalHost: true,
      hasHydrated: true,
      queryClient,
    });
    await screen.findByTestId("app-error-screen");
    await waitFor(() => {
      expect(tabNavigationController.hasHydrated()).toBe(true);
    });
    // The desktop has not bound this account's saved tabs yet.
    setDesktopLandingAdmission({ accountScoped: true, applied: null });

    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );

    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);

    // Binding installs the saved draft and tabs, then admits them.
    let savedId = "";
    act(() => {
      savedId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(savedId, TYPED_DRAFT_CONTENT, null);
      seedTabsLayout([{ kind: "draft", id: savedId }, epic.ref], epic.ref);
      setDesktopLandingAdmission({ accountScoped: true, applied: 1 });
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(draftPathname(savedId));
    });
    expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual([
      savedId,
    ]);
    expect(useTabsStore.getState().activeItemId).toBe(
      tabItemId({ kind: "draft", id: savedId }),
    );
  });
});
