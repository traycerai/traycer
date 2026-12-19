/**
 * What the real expanded row list registers for the Activity discovery of
 * each listed task, under the form the strip is drawn in: the phone form's
 * rows ask the tabs' hosts only, and a strip with no room for live agents
 * registers nothing.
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
  MobileStripFormContext,
  type MobileStripForm,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { SideStripRowList } from "@/components/layout/tabs/side-strip/side-strip-row-list";
import { StripNeedsYouScope } from "@/components/layout/tabs/side-strip/strip-needs-you-scope";
import { StripSectionsScope } from "@/components/layout/tabs/side-strip/strip-sections-scope";
import { resetTabDetachHandler } from "@/components/layout/tabs/tab-detach-channel";
import { useTabStripController } from "@/components/layout/tabs/tab-strip-controller";
import { TabStripIndicatorScope } from "@/components/layout/tabs/tab-strip-indicator-scope";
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
    useHostClient: () => ({ getActiveHostId: () => "host-a" }),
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

function SideStripHost(props: { readonly epicId: string }): ReactNode {
  const controller = useTabStripController();
  const demand = useTaskDiscoveryDemand(props.epicId);
  return (
    <>
      <output data-testid="registered">
        {demand === null ? "none" : JSON.stringify(demand)}
      </output>
      <StripNeedsYouScope controller={controller}>
        <TabStripIndicatorScope indicators={controller.indicators}>
          <StripSectionsScope controller={controller}>
            <SideStripRowList
              controller={controller}
              edge="left"
              variant="expanded"
            />
          </StripSectionsScope>
        </TabStripIndicatorScope>
      </StripNeedsYouScope>
      {controller.dialogs}
    </>
  );
}

async function mountSideStrip(form: MobileStripForm | null): Promise<void> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RootDndProvider>
            <MobileStripFormContext.Provider value={form}>
              <SideStripHost epicId={ALPHA.id} />
            </MobileStripFormContext.Provider>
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
      sideStripView: "activity",
    },
  });
});

afterEach(() => {
  cleanup();
  resetTabDetachHandler();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("the demand the expanded row list registers for a listed task", () => {
  it.each<{
    readonly form: MobileStripForm | null;
    readonly registered: string;
  }>([
    {
      form: "expanded",
      registered: JSON.stringify({ ownOrigins: false, tabHostIds: [] }),
    },
    {
      form: null,
      registered: JSON.stringify({ ownOrigins: false, tabHostIds: [] }),
    },
    { form: "rail", registered: "none" },
  ])(
    "registers $registered when the strip is drawn in form $form",
    async ({ form, registered }) => {
      await mountSideStrip(form);

      expect(screen.getByTestId("registered").textContent).toBe(registered);
    },
  );
});
