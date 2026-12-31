import { act, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { expect, onTestFinished, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  FactoryDashboardTab,
  FactoryWidgetV2,
  HostWorkItemsListRequestV20,
} from "@traycer/protocol/host/factory-dashboard";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  openFixtureSession,
} from "@/__tests__/browser/chat-tree-fixture-session";
import { FixtureProviders } from "@/__tests__/browser/chat-tree-fixture-providers";
import { createPageQueryClient } from "@/__tests__/browser/page-query-client";
import {
  DASHBOARD_AGENTS,
  DASHBOARD_EPIC_ID,
  DASHBOARD_TASK_TITLE,
  workItemsAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  createDashboardHost,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
  negotiateOlderDashboardHost,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { TaskDashboardDialog } from "@/components/factory-dashboard/task-dashboard-dialog";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { HostRpcRegistry } from "@/lib/host";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const OWNER_ID = "work-dashboard-owner";

const META: EarlyMetaEpic = {
  epicLight: {
    id: DASHBOARD_EPIC_ID,
    title: DASHBOARD_TASK_TITLE,
    initialUserPrompt: "",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    createdBy: OWNER_ID,
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};

/** Says which of the task's agents are working, as its computer would. */
export function setWorkingAgents(
  agentIds: readonly string[],
  epicId: string,
): void {
  useAgentActivityStore.setState({
    byHost: new Map([
      [
        DASHBOARD_HOST_ID,
        {
          servedBy: null,
          connectionStatus: "open",
          cloudSyncStatus: null,
          byEpic: new Map([
            [
              epicId,
              {
                working: new Set(agentIds),
                turn: new Set(agentIds),
                since: new Map<string, number>(),
              },
            ],
          ]),
          stateFrameSeenThisEpoch: true,
          settled: true,
        },
      ],
    ]),
  });
}

/**
 * The real dashboard dialog on its Work tab, over the shared task, whose chats
 * are its agents. Everything it sets is put back when the test ends.
 */
export function renderWorkDashboard(input: {
  readonly age: "current" | "older";
  readonly tabs: readonly FactoryDashboardTab[];
  readonly overrides: MockHandlerMap<HostRpcRegistry>;
}) {
  // jsdom has no layout, so the windowed list would draw no rows: the tab
  // panel is given a height that holds them all, and each row one of its own.
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "tabpanel" ? 10_000 : 53;
    });
  const width = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockReturnValue(736);
  const auth = useAuthStore.getState();
  const activity = useAgentActivityStore.getState();
  const canvas = useEpicCanvasStore.getState();
  // Nor does jsdom scroll, which opening the list of work does.
  const scrolls = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollTo",
  );
  HTMLElement.prototype.scrollTo = function (
    this: HTMLElement,
    to: ScrollToOptions | number | undefined,
  ) {
    if (typeof to === "object") this.scrollTop = to.top ?? this.scrollTop;
  };
  // Agents' titles are read only for a signed-in viewer.
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER_ID, username: "Person" },
    profile: {
      userId: OWNER_ID,
      userName: "Person",
      email: "person@example.com",
    },
  });
  if (input.age === "older") {
    negotiateOlderDashboardHost();
  } else {
    negotiateDashboardHost(DASHBOARD_METHODS);
  }
  /** Every `host.work.items.list` request, in the order it arrived. */
  const lists: HostWorkItemsListRequestV20[] = [];
  const list = input.overrides["host.work.items.list"] ?? workItemsAnswer;
  const computer = createDashboardHost({
    tabs: input.tabs,
    overrides: {
      ...input.overrides,
      "host.work.items.list": (request) => {
        lists.push(request);
        return list(request);
      },
    },
  });
  const session = openFixtureSession({
    epicId: DASHBOARD_EPIC_ID,
    userId: OWNER_ID,
    context: META,
  });
  handleHostIds.set(session, DASHBOARD_HOST_ID);
  session.store.setState({
    chats: {
      allIds: DASHBOARD_AGENTS.map((agent) => agent.agentId),
      byId: Object.fromEntries(
        DASHBOARD_AGENTS.map(({ agentId, title, kind }) => [
          agentId,
          {
            id: agentId,
            title,
            parentId: null,
            chatKind: kind,
            createdAt: 0,
            updatedAt: 0,
            userId: OWNER_ID,
            ownedByViewer: true,
            hostId: DASHBOARD_HOST_ID,
            pendingMove: false,
            isTitleEditedByUser: false,
            docResident: false,
            settings: null,
            archivedAt: null,
          },
        ]),
      ),
    },
  });
  setWorkingAgents([], DASHBOARD_EPIC_ID);
  const viewTabId = useEpicCanvasStore
    .getState()
    .openEpicTab(DASHBOARD_EPIC_ID, "Task");
  const onOpenChange = vi.fn();
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  // The other tasks' routes are the app's, so where it goes is only recorded.
  const navigate = vi.spyOn(router, "navigate").mockResolvedValue();
  __resetTabNavigationControllerForTesting();
  const queryClient = createPageQueryClient();
  const page = (open: boolean) => (
    <RouterContextProvider router={router}>
      <FixtureProviders
        queryClient={queryClient}
        runnerHost={createFixtureRunnerHost()}
        messengerFactory={createFixtureMessengerFactory({
          requestIdPrefix: "work-dashboard",
          extra: {},
        })}
      >
        <EpicSessionContext value={session}>
          <TaskDashboardDialog
            epicId={DASHBOARD_EPIC_ID}
            viewTabId={viewTabId}
            hostId={DASHBOARD_HOST_ID}
            client={computer.client}
            open={open}
            onOpenChange={onOpenChange}
            initialTabId="work"
            sandboxId={null}
            onSandboxBack={() => undefined}
          />
        </EpicSessionContext>
      </FixtureProviders>
    </RouterContextProvider>
  );
  const view = render(page(true));
  onTestFinished(() => {
    view.unmount();
    __getOpenEpicRegistryForTests().disposeAll();
    useAuthStore.setState(auth, true);
    useAgentActivityStore.setState(activity, true);
    useEpicCanvasStore.setState(canvas, true);
    __resetTabNavigationControllerForTesting();
    resetNegotiatedManifests();
    height.mockRestore();
    width.mockRestore();
    if (scrolls === undefined) {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    } else {
      Object.defineProperty(HTMLElement.prototype, "scrollTo", scrolls);
    }
  });
  /** Every answer asked for so far is in and drawn. */
  const answered = (): Promise<void> =>
    waitFor(() => expect(queryClient.isFetching()).toBe(0));
  /** An agent changes the tabs, and the dashboard is read again. */
  const changeTabs = async (
    next: readonly FactoryDashboardTab[],
  ): Promise<void> => {
    computer.change((dashboard) => ({ ...dashboard, tabs: [...next] }));
    await act(() => queryClient.invalidateQueries());
  };
  return {
    lists,
    session,
    /** The person closes the dashboard and opens it again. */
    reopen: () => {
      view.rerender(page(false));
      view.rerender(page(true));
    },
    viewTabId,
    onOpenChange,
    navigate,
    answered,
    changeTabs,
    queryClient,
  };
}

/** The built-in tabs with one of Work's widgets changed. */
export function tabsWithWorkWidget(
  widgetId: string,
  change: (widget: FactoryWidgetV2) => FactoryWidgetV2,
): readonly FactoryDashboardTab[] {
  return BUILT_IN_TABS.map((tab) =>
    tab.tabId === "work"
      ? {
          ...tab,
          effective: tab.effective.map((widget) =>
            widget.widgetId === widgetId ? change(widget) : widget,
          ),
        }
      : tab,
  );
}

/** The card of one of the Work tab's widgets. */
export function widgetCard(widgetId: string): Promise<HTMLElement> {
  return screen.findByTestId(`factory-widget-${widgetId}`);
}
