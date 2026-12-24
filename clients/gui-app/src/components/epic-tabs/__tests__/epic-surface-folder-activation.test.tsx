/**
 * The real `EpicSurface` opens the folders above an artifact activated while
 * the task panel is not drawn: the phone's drawer closed, or its landscape
 * layout, which has no drawer at all.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { create } from "zustand";
import { EpicSurface } from "@/components/epic-tabs/epic-surface";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  openSeededArtifactStore,
  seededFile,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "surface-folders";

/** The phone's layout: portrait draws the drawer, landscape the panes. */
const phone = vi.hoisted(() => ({ tabId: "" }));
const useLayout = create<"portrait" | "landscape">(() => "portrait");
const sessions = vi.hoisted(() => ({
  handle: null as OpenedStoreForTest | null,
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouterState: (options: {
    readonly select: (state: { readonly matches: readonly [] }) => unknown;
  }) => options.select({ matches: [] }),
  useNavigate: () => () => Promise.resolve(),
}));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => true,
}));

vi.mock("@/components/epic-canvas/mobile/use-tab-presented", () => ({
  useTabPresented: () => true,
}));

// The session boundary supplies the seeded store the real provider would.
vi.mock("@/providers/epic-session-provider", async () => {
  const { EpicSessionContext: Context } =
    await import("@/lib/registries/epic-session-registry");
  return {
    EpicSessionProvider: (props: { readonly children: ReactNode }) => (
      <Context.Provider value={sessions.handle}>
        {props.children}
      </Context.Provider>
    ),
  };
});

vi.mock("@/components/epic-canvas/mobile/epic-mobile-header-actions", () => ({
  MobileEpicHeaderActionsBinder: () => null,
}));
vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-column", () => ({
  EpicSidebarColumn: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock(
  "@/components/epic-canvas/renderers/simulator-catalog-provider",
  () => ({
    SimulatorCatalogProvider: (props: { readonly children: ReactNode }) => (
      <>{props.children}</>
    ),
  }),
);
vi.mock("@/components/epic-canvas/pip/agent-browser-pip", () => ({
  AgentBrowserPip: () => null,
}));
vi.mock("@/components/task-bots/bot-settings-dialog", () => ({
  BotSettingsDialogMount: () => null,
}));

// What the phone shell draws in the task's body: the drawer, in portrait only.
vi.mock("@/components/epic-canvas/epic-route-session-body", () => ({
  EpicRouteSessionBody: (props: {
    readonly epicId: string;
    readonly tabId: string;
  }) => {
    const layout = useLayout();
    return layout === "portrait" ? (
      <MobileTaskPanelDrawer
        epicId={props.epicId}
        tabId={props.tabId}
        slot="primary"
        frontInstanceId={null}
        frontChat={null}
      />
    ) : null;
  },
}));

// The drawer's content is the artifact tree; the rest of the panel is not
// under test.
vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskPanel: () => (
    <ArtifactTreePanelBody epicId="surface-folders" tabId={phone.tabId} />
  ),
  TaskPanelLoading: () => null,
}));

function activate(id: string, name: string): void {
  act(() => {
    useEpicCanvasStore.getState().openTileInTab(phone.tabId, {
      id,
      instanceId: `tile-${id}`,
      type: "file",
      name,
      hostId: "test-host",
    });
  });
}

function setDrawerOpen(open: boolean): void {
  act(() => {
    useMobileTaskPanelStore.getState().setOpen(phone.tabId, open);
  });
}

function deepRow(): HTMLElement | null {
  return screen.queryByTestId("epic-sidebar-item-deep");
}

beforeEach(() => {
  taskPanelLayout.reset();
  useLayout.setState("portrait");
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},
  });
  useEpicCanvasStore.setState({ canvasByTabId: {} });
  phone.tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  sessions.handle = openSeededArtifactStore(
    EPIC_ID,
    [
      seededFile("deep", "scratch/deep.txt", 2, null),
      seededFile("elsewhere", "other/x.txt", 1, null),
    ],
    null,
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
          <EpicSurface epicId={EPIC_ID} tabId={phone.tabId} />
        </TabSurfaceActivityProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  sessions.handle?.dispose();
  sessions.handle = null;
});

describe("the task surface on a phone", () => {
  it("opens the folders above an artifact activated while the drawer was closed", () => {
    setDrawerOpen(true);
    activate("deep", "deep.txt");
    expect(deepRow()).not.toBeNull();
    fireEvent.click(screen.getByTestId("epic-sidebar-folder-scratch"));
    expect(deepRow()).toBeNull();

    setDrawerOpen(false);
    activate("elsewhere", "x.txt");
    activate("deep", "deep.txt");
    setDrawerOpen(true);

    expect(deepRow()).not.toBeNull();
  });

  it("opens them for an artifact activated in the landscape layout, which has no drawer", () => {
    setDrawerOpen(true);
    activate("deep", "deep.txt");
    fireEvent.click(screen.getByTestId("epic-sidebar-folder-scratch"));
    expect(deepRow()).toBeNull();

    act(() => {
      useLayout.setState("landscape");
    });
    activate("elsewhere", "x.txt");
    activate("deep", "deep.txt");
    act(() => {
      useLayout.setState("portrait");
    });
    setDrawerOpen(true);

    expect(deepRow()).not.toBeNull();
  });
});
