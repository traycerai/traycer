/**
 * What the real side strip and the upright phone's menu register for the
 * Activity discovery of each task they list, in each form they are drawn in:
 * the desktop's rail, with no room for live agents, registers nothing, and
 * neither does a phone's hidden sidebar before its first task has painted.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import {
  FirstTaskPaintGate,
  GateContext,
} from "@/components/layout/shell/mobile-drawer-history-state";
import { SidebarTaskHistory } from "@/components/layout/shell/sidebar-task-history";
import {
  MobileStripFormContext,
  type MobileStripForm,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { resetTabDetachHandler } from "@/components/layout/tabs/tab-detach-channel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useTaskDiscoveryDemand } from "@/lib/chats/activity-discovery-demand";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: () => ({
    data: { epics: {}, chats: {} },
    copy: { kind: "released" as const },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock(
  "@/hooks/epic/use-epic-task-pinned-states-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-task-pinned-states-query")
      >();
    return {
      ...actual,
      useEpicTaskPinnedStates: () => new Map<string, TaskPinnedState>(),
    };
  },
);
vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-pinned-mutation")
    >();
  return {
    ...actual,
    useEpicSetPinned: () => ({ mutate: vi.fn() }),
    usePendingSetPinnedEpicIds: () => new Set<string>(),
  };
});
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
// The controls around the list need the runner host and sign-in providers;
// neither lists a task.
vi.mock("@/components/layout/tabs/side-strip/side-strip-foot", () => ({
  SideStripFoot: () => null,
}));
vi.mock("@/components/layout/tabs/side-strip/side-strip-top-block", () => ({
  SideStripTopBlock: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useEpicPinLocalHomeSupported: () => false,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => ({
      getActiveHostId: () => "host-a",
      onChange: () => () => undefined,
    }),
  };
});

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const ALPHA: TabRef = { kind: "epic", id: "e-alpha" };

function seedTabs(): void {
  useEpicCanvasStore
    .getState()
    .seedEpic(ALPHA.id, { tabId: ALPHA.id, name: "alpha" }, []);
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(ALPHA), ref: ALPHA }],
    activeItemId: tabItemId(ALPHA),
    stripOrder: [ALPHA],
    systemTabs: { history: null, settings: null },
  });
}

function Registered(props: { readonly children: ReactNode }): ReactNode {
  const demand = useTaskDiscoveryDemand(ALPHA.id);
  return (
    <>
      <output data-testid="registered">
        {demand === null ? "none" : JSON.stringify(demand)}
      </output>
      {props.children}
    </>
  );
}

interface Shell {
  readonly form: MobileStripForm | null;
  /** Whether the window's first task has painted. */
  readonly painted: boolean;
}

async function mountIn(shell: Shell, list: ReactNode): Promise<void> {
  const gate = new FirstTaskPaintGate();
  if (shell.painted) gate.markPainted();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RootDndProvider>
            <GateContext.Provider value={gate}>
              <MobileStripFormContext.Provider value={shell.form}>
                <Registered>{list}</Registered>
              </MobileStripFormContext.Provider>
            </GateContext.Provider>
          </RootDndProvider>
        </TooltipProvider>
      </QueryClientProvider>
    ),
  });
  const elsewhere = createRoute({
    getParentRoute: () => rootRoute,
    path: "/elsewhere",
    component: () => null,
  });
  const epicTabRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([elsewhere, epicTabRoute]),
    history: createMemoryHistory({ initialEntries: ["/elsewhere"] }),
  });
  await act(async () => {
    render(<RouterProvider router={router} />);
    await router.load();
  });
  await screen.findByTestId("registered");
}

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  resetTabDetachHandler();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  seedTabs();
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    arrangement: {
      ...DEFAULT_ARRANGEMENT,
      tabStripPlacement: "left",
    },
  });
});

afterEach(() => {
  cleanup();
  resetTabDetachHandler();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSideTabStripStore.setState(useSideTabStripStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("the demand the strip registers for a listed task", () => {
  const LISTED = JSON.stringify({ tabHostIds: [] });

  it.each<Shell & { readonly collapsed: boolean; readonly registered: string }>(
    [
      {
        form: "expanded",
        painted: false,
        collapsed: false,
        registered: LISTED,
      },
      { form: "hidden", painted: true, collapsed: true, registered: LISTED },
      { form: "hidden", painted: false, collapsed: true, registered: "none" },
      { form: null, painted: true, collapsed: false, registered: LISTED },
      { form: null, painted: true, collapsed: true, registered: "none" },
    ],
  )(
    "registers $registered in form $form with the strip's collapse set to $collapsed and the first task painted $painted",
    async ({ form, painted, collapsed, registered }) => {
      useSideTabStripStore.getState().setCollapsed(collapsed);
      await mountIn(
        { form, painted },
        <SideTabStrip edge="left" ownsTitleBar={false} />,
      );

      expect(screen.getByTestId("registered").textContent).toBe(registered);
    },
  );

  it("registers it from the upright phone's menu, which no strip surrounds", async () => {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: { ...DEFAULT_ARRANGEMENT, tabStripPlacement: "top" },
    });
    await mountIn(
      { form: null, painted: true },
      <SidebarTaskHistory onNavigate={() => undefined} shown surface="menu" />,
    );

    expect(screen.getByTestId("registered").textContent).toBe(LISTED);
  });
});
