/**
 * The phone drawer's tab row is the person's rail: one tab per panel in the
 * rail's order, panels switched off in the layout under More, and the shown
 * panel is the task's active one (the rail's first until one is chosen).
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { railFromPanelIdOrder } from "@/lib/layout/rail";
import { LEFT_PANEL_IDS } from "@/lib/left-panel-ids";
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

function renderPanel(): void {
  render(
    <TaskPanelDrawerContext value={() => undefined}>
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
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useLeftPanelStore.setState({ activePanelIdByTabId: {} });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useLeftPanelStore.setState({ activePanelIdByTabId: {} });
});

/** The panels the row lists, in order, from its tab testids. */
function rowPanelIds(): ReadonlyArray<string> {
  const prefix = "mobile-switcher-tab-";
  return screen
    .getAllByRole("tab")
    .map((tab) => tab.getAttribute("data-testid") ?? "")
    .filter((id) => id.startsWith(prefix))
    .map((id) => id.slice(prefix.length));
}

describe("the phone drawer's tab row", () => {
  it("follows the rail's order rather than a fixed one", () => {
    const rearranged = [
      "artifacts",
      "bots",
      ...LEFT_PANEL_IDS.filter((id) => id !== "artifacts" && id !== "bots"),
    ];
    useLayoutStore.setState({
      arrangement: {
        ...useLayoutStore.getState().arrangement,
        rail: railFromPanelIdOrder(rearranged),
      },
    });

    renderPanel();

    expect(rowPanelIds().slice(0, 2)).toEqual(["artifacts", "bots"]);
  });

  it("keeps a panel switched off in the layout out of the row and under More, where picking it shows its body", async () => {
    useLayoutStore.getState().setRegionValues("railSharing", {
      shown: "hidden",
    });
    renderPanel();
    expect(rowPanelIds()).not.toContain("sharing");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More categories" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sharing" }));

    expect(screen.getByTestId("task-panel-view-sharing")).toBeTruthy();
    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "sharing",
    );
  });

  it("opens a task with no chosen panel on the rail's first panel", () => {
    renderPanel();

    expect(screen.getByRole("tab", { selected: true }).dataset.testid).toBe(
      `mobile-switcher-tab-${rowPanelIds()[0]}`,
    );
    expect(rowPanelIds()[0]).toBe("bots");
    expect(screen.getByTestId("task-panel-view-bots")).toBeTruthy();
  });

  it("honours the panel the task has chosen, the default Workers included", () => {
    useLeftPanelStore.getState().setActivePanelId(tabId, "chats");

    renderPanel();

    expect(screen.getByTestId("task-panel-view-chats")).toBeTruthy();
    expect(screen.queryByTestId("task-panel-view-bots")).toBeNull();
  });

  it("leaves Files, Comments and Sharing out of the ⋯ menu: they are tabs of the row", async () => {
    renderPanel();

    await userEvent.setup().click(screen.getByTestId("task-panel-more"));
    const menu = await screen.findByRole("menu");

    for (const name of ["Files", "Comments", "Sharing"]) {
      expect(within(menu).queryByRole("menuitem", { name })).toBeNull();
    }
  });
});
