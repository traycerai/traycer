/**
 * The live task panel's tab row: each tab draws its own icon, and in the
 * phone's drawer the name of a More view shows at the row's end while the
 * desktop column never names it.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { TaskPanel } from "../task-panel";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));
// The sidebar panels the views draw have their own suites; the tab row is the
// claim here.
vi.mock("@/components/epic-canvas/sidebar/epic-sidebar", () => ({
  EpicLeftPanelSlots: () => null,
  EpicLeftPanelLoneSection: () => null,
}));
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    EpicConnectionStatusReader: () => null,
  }),
);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-tab-row";

let queryClient: QueryClient;
let tabId = "";

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderPanel(drawer: boolean): void {
  render(
    <TaskPanelDrawerContext value={drawer ? () => undefined : null}>
      {/* A More view's body is a sidebar panel, which reads the snapshot. */}
      <SnapshotLoadingProvider
        value={{ snapshotLoaded: true, snapshotFetchError: null }}
      >
        <TaskPanel epicId={EPIC_ID} tabId={tabId} />
      </SnapshotLoadingProvider>
    </TaskPanelDrawerContext>,
    { wrapper: Providers },
  );
}

/** The class of the icon a tab draws. */
function iconOf(tab: string): string {
  return (
    screen
      .getByTestId(`task-panel-tab-${tab}`)
      .querySelector("svg")
      ?.getAttribute("class") ?? ""
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  warmEpic(EPIC_ID, [
    chatProjection("c-bot", {
      title: "Deploy checker",
      parentId: null,
      chatKind: "bot",
      hostId: "host-a",
      updatedAt: 1,
    }),
  ]);
  const canvas = useEpicCanvasStore.getState();
  tabId = canvas.openEpicTab(EPIC_ID, "Task");
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
});

describe("the panel's tab icons and the shown view's name", () => {
  it.each([
    ["the phone's drawer", true],
    ["the desktop column", false],
  ])(
    "draws Workers and Threads with different icons in %s",
    (_where, drawer) => {
      renderPanel(drawer);

      expect(iconOf("agents")).toContain("lucide-bot-message-square");
      expect(iconOf("threads")).toContain("lucide-messages-square");
      expect(iconOf("agents")).not.toBe(iconOf("threads"));
    },
  );

  it("names the shown view at the row's end in the drawer only for a More view", () => {
    renderPanel(true);
    expect(screen.queryByTestId("task-panel-view-name")).toBeNull();

    act(() => {
      useTaskPanelStore.getState().showView(tabId, "files");
    });
    expect(screen.getByTestId("task-panel-view-name").textContent).toBe(
      "Files",
    );

    act(() => {
      useTaskPanelStore.getState().showView(tabId, "agents");
    });
    expect(screen.queryByTestId("task-panel-view-name")).toBeNull();
  });

  it("names no view at the row's end in the desktop column", () => {
    renderPanel(false);
    act(() => {
      useTaskPanelStore.getState().showView(tabId, "files");
    });

    expect(screen.queryByTestId("task-panel-view-name")).toBeNull();
  });
});
