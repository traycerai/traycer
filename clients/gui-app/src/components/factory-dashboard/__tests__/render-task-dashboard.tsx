/* oxlint-disable react/only-export-components -- Test harness keeps its page components with the renderer that mounts them. */
/**
 * The task dashboard, in its dialog or its tile, over `dashboard-host-fixture`
 * and a real task session. A file that uses it calls `resetTaskDashboard` after
 * each test.
 */
import { useEffect, useState, type ReactNode } from "react";
import { notifyManager } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, vi, type Mock } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  FactoryDashboardTab,
  FactoryDashboardV2,
} from "@traycer/protocol/host/factory-dashboard";
import { FixtureProviders } from "@/__tests__/browser/chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  openFixtureSession,
} from "@/__tests__/browser/chat-tree-fixture-session";
import { createPageQueryClient } from "@/__tests__/browser/page-query-client";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  DASHBOARD_AGENTS,
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
  DASHBOARD_TASK_CREATED_AT,
  DASHBOARD_TASK_TITLE,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  createDashboardHost,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
  negotiateReleasedHost,
  type DashboardHostFixture,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  TaskDashboardDialog,
  TaskDashboardTile,
} from "@/components/factory-dashboard/task-dashboard-dialog";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  SharedTaskHostsContext,
  type SharedTaskHosts,
} from "@/hooks/epic/task-shared-reads-context";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDashboardPreferencesStore } from "@/stores/epics/dashboard-preferences-store";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";
import type { DashboardTileRef } from "@/stores/epics/canvas/types";
import { emptyWorkspaceContext } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { clearSandboxUsage } from "@/stores/sandboxes/sandbox-usage-navigation";

const TASK_HOSTS: SharedTaskHosts = {
  epicId: DASHBOARD_EPIC_ID,
  view: {
    kind: "hosts",
    hosts: [
      {
        hostId: DASHBOARD_HOST_ID,
        label: "Studio",
        principal: { kind: "user", id: "dashboard-person" },
        reach: "same_principal",
        sandboxEnd: null,
      },
    ],
  },
};

export interface RenderTaskDashboardInput {
  readonly tabs: readonly FactoryDashboardTab[];
  readonly overrides: MockHandlerMap<HostRpcRegistry>;
  /** What the computer has; `released` is one from before tabs. */
  readonly methods: readonly (keyof HostRpcRegistry & string)[] | "released";
  readonly role: "editor" | "viewer";
  readonly surface:
    | { readonly kind: "dialog"; readonly initialTabId: string | null }
    | { readonly kind: "tile"; readonly dashboardTabId: string | null }
    /** Something else of the task's, such as a way in to the dashboard. */
    | { readonly kind: "elements"; readonly elements: ReactNode };
  readonly taskCreatedAt: number;
  /** How old an answer may be and still be drawn unasked; a minute in the app. */
  readonly staleTime: number;
}

/** A current computer, the three built-in tabs and someone who may edit. */
export const DASHBOARD_DEFAULTS = {
  overrides: {},
  methods: DASHBOARD_METHODS,
  role: "editor",
  surface: { kind: "dialog", initialTabId: null },
  taskCreatedAt: DASHBOARD_TASK_CREATED_AT,
  staleTime: 0,
} as const satisfies Omit<RenderTaskDashboardInput, "tabs">;

/** Holds the page back until the tile's own client may ask its computer. */
function SignedInHost(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

/** The dashboard tile as the canvas keeps it, on the tab it was left on. */
export function savedDashboardTile(
  state: Pick<EpicCanvasStore, "canvasByTabId">,
  viewTabId: string,
): DashboardTileRef | null {
  const refs = state.canvasByTabId[viewTabId]?.tilesByInstanceId ?? {};
  return Object.values(refs).find((ref) => ref?.type === "dashboard") ?? null;
}

export interface RenderedTaskDashboard {
  readonly host: DashboardHostFixture;
  /** The task's tab, which holds its tiles and chats. */
  readonly viewTabId: string;
  readonly onOpenChange: Mock<(open: boolean) => void>;
  readonly user: UserEvent;
  /** An agent changes the tabs, and the dashboard is read again. */
  readonly agentChanges: (
    change: (dashboard: FactoryDashboardV2) => FactoryDashboardV2,
  ) => Promise<void>;
  /** Every read under way has ended, and what came of it is drawn. */
  readonly settled: () => Promise<void>;
}

export async function renderTaskDashboard(
  input: RenderTaskDashboardInput,
): Promise<RenderedTaskDashboard> {
  // Only the date is faked: waits and the queries' timers stay real events.
  vi.useFakeTimers({ toFake: ["Date"], now: DASHBOARD_NOW });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "dashboard-viewer", username: "Person" },
  });
  const host = createDashboardHost({
    tabs: input.tabs,
    overrides: input.overrides,
  });
  if (input.methods === "released") negotiateReleasedHost();
  else negotiateDashboardHost(input.methods);

  const context = emptyWorkspaceContext({
    epicId: DASHBOARD_EPIC_ID,
    title: DASHBOARD_TASK_TITLE,
    permissionRole: input.role,
  });
  if (context.epicLight === null) throw new Error("the task has no record");
  const session = openFixtureSession({
    epicId: DASHBOARD_EPIC_ID,
    userId: null,
    context: {
      ...context,
      epicLight: {
        ...context.epicLight,
        createdAt: input.taskCreatedAt,
      },
    },
  });
  handleHostIds.set(session, DASHBOARD_HOST_ID);
  session.store.setState({
    chats: {
      allIds: DASHBOARD_AGENTS.map((agent) => agent.agentId),
      byId: Object.fromEntries(
        DASHBOARD_AGENTS.map((agent) => [
          agent.agentId,
          chatProjection(agent.agentId, {
            title: agent.title,
            hostId: DASHBOARD_HOST_ID,
            chatKind: "bot",
          }),
        ]),
      ),
    },
    snapshotLoaded: true,
  });

  const queryClient = createPageQueryClient();
  queryClient.setQueryDefaults(["host"], { staleTime: input.staleTime });
  const runnerHost = new MockRunnerHost({
    signInUrl: "http://127.0.0.1:9/sign-in",
    authnBaseUrl: "http://127.0.0.1:9",
    localHost: {
      hostId: DASHBOARD_HOST_ID,
      websocketUrl: "ws://127.0.0.1:9/task-dashboard",
      version: "2.0.0",
      pid: 1,
      systemHostName: "Studio",
      displayName: "Studio",
      availability: "available",
    },
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const messengerFactory = createFixtureMessengerFactory({
    requestIdPrefix: "task-dashboard-runtime",
    extra: host.handlers,
  });
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const surface = input.surface;
  const canvas = useEpicCanvasStore.getState();
  const viewTabId = canvas.openEpicTab(DASHBOARD_EPIC_ID, DASHBOARD_TASK_TITLE);
  if (surface.kind === "tile")
    canvas.openTileInTab(
      viewTabId,
      makeDashboardTileRef({
        epicId: DASHBOARD_EPIC_ID,
        hostId: DASHBOARD_HOST_ID,
        dashboardTabId: surface.dashboardTabId,
      }),
    );

  function Page(): ReactNode {
    const tile = useEpicCanvasStore((state) =>
      savedDashboardTile(state, viewTabId),
    );
    return (
      <FixtureProviders
        queryClient={queryClient}
        runnerHost={runnerHost}
        messengerFactory={messengerFactory}
      >
        <EpicSessionContext value={session}>
          <EpicViewTabContext value={viewTabId}>
            <TabHostContext value={DASHBOARD_HOST_ID}>
              <SharedTaskHostsContext value={TASK_HOSTS}>
                <SignedInHost>
                  {surface.kind === "dialog" ? (
                    <TaskDashboardDialog
                      epicId={DASHBOARD_EPIC_ID}
                      viewTabId={viewTabId}
                      hostId={DASHBOARD_HOST_ID}
                      client={host.client}
                      open
                      onOpenChange={onOpenChange}
                      initialTabId={surface.initialTabId}
                      sandboxId={null}
                      onSandboxBack={() => undefined}
                    />
                  ) : null}
                  {tile === null ? null : (
                    <TaskDashboardTile
                      node={tile}
                      epicId={DASHBOARD_EPIC_ID}
                      viewTabId={viewTabId}
                    />
                  )}
                  {surface.kind === "elements" ? surface.elements : null}
                </SignedInHost>
              </SharedTaskHostsContext>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionContext>
      </FixtureProviders>
    );
  }

  const rootRoute = createRootRoute({ component: Page });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  if (surface.kind !== "elements") await screen.findByTestId("dashboard-tab");

  return {
    host,
    viewTabId,
    onOpenChange,
    user: userEvent.setup(),
    agentChanges: async (change) => {
      host.change(change);
      await act(() => queryClient.invalidateQueries());
    },
    settled: async () => {
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      // Notices are delivered in order, so this one comes after the reads'.
      await act(
        () => new Promise<void>((resolve) => notifyManager.schedule(resolve)),
      );
    },
  };
}

export function resetTaskDashboard(): void {
  cleanup();
  vi.useRealTimers();
  __getOpenEpicRegistryForTests().disposeAll();
  clearSandboxUsage();
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useDashboardPreferencesStore.setState(
    useDashboardPreferencesStore.getInitialState(),
    true,
  );
  useAgentActivityStore.setState(useAgentActivityStore.getInitialState(), true);
  useHostNotificationsStore.setState(
    useHostNotificationsStore.getInitialState(),
    true,
  );
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
}
