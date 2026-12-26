/**
 * The phone drawer's tab row is the person's rail: one tab per panel in the
 * rail's order, panels switched off in the layout under More, and the shown
 * panel is the task's active one (the rail's first until one is chosen).
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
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
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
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
// Comments are artifact-scoped; which artifact the drawer hands the panel is
// the claim, so the panel is a marker naming it.
vi.mock("@/components/comments", () => ({
  CommentSidebarPanel: (props: { readonly activeArtifactId: string }) => (
    <div>comments for {props.activeArtifactId}</div>
  ),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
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

function renderPanel(close: () => void): RenderResult {
  return render(
    <TaskPanelDrawerContext value={close}>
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
  assistant.task = false;
  vi.restoreAllMocks();
  cleanup();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useLeftPanelStore.setState({ activePanelIdByTabId: {} });
});

function specTile(n: number): EpicCanvasTileRef {
  return {
    id: `spec-${n}`,
    instanceId: `inst-${n}`,
    type: "spec",
    name: `Release plan ${n}`,
    hostId: "host-a",
  };
}

/**
 * The shown panel as a person meets it: one selected tab carrying its name,
 * and the one visible body, which that tab labels.
 */
function expectShownPanel(panelId: string, name: string): void {
  const selected = screen.getAllByRole("tab", { selected: true });
  expect(selected).toHaveLength(1);
  expect(selected[0].dataset.testid).toBe(`mobile-switcher-tab-${panelId}`);
  expect(within(selected[0]).getByText(name)).toBeTruthy();
  const bodies = screen.getAllByRole("tabpanel");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toBe(screen.getByRole("tabpanel", { name }));
  expect(bodies[0].dataset.testid).toBe(`task-panel-view-${panelId}`);
}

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

    renderPanel(vi.fn());

    expect(rowPanelIds().slice(0, 2)).toEqual(["artifacts", "bots"]);
  });

  it("offers no Bots, folder or sharing panel in the assistant task, as a tab or under More", async () => {
    assistant.task = true;
    for (const region of [
      "railSimulators",
      "railGitDiff",
      "railPullRequests",
      "railFileTree",
    ] as const) {
      useLayoutStore.getState().setRegionValues(region, { shown: "shown" });
    }
    // Browsers is a panel the task has, so More is there to read.
    for (const region of ["railSharing", "railBrowsers"] as const) {
      useLayoutStore.getState().setRegionValues(region, { shown: "hidden" });
    }
    renderPanel(vi.fn());
    const missing = [
      "bots",
      "simulators",
      "git-diff",
      "pull-requests",
      "file-tree",
      "sharing",
    ];
    expect(rowPanelIds().filter((id) => missing.includes(id))).toEqual([]);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "More categories" }));
    expect(
      await screen.findByRole("menuitem", { name: "Browsers" }),
    ).toBeTruthy();
    for (const name of [
      "Bots",
      "Mobile simulators",
      "Git Diff",
      "Pull Requests",
      "File Tree",
      "Sharing",
    ]) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }
  });

  it("opens the assistant task on Artifacts when Bots is the stored panel", () => {
    assistant.task = true;
    useLeftPanelStore.getState().setActivePanelId(tabId, "bots");

    renderPanel(vi.fn());

    expectShownPanel("artifacts", "Artifacts");
  });

  it("keeps a panel switched off in the layout out of the row and under More, where picking it shows its body", async () => {
    useLayoutStore.getState().setRegionValues("railSharing", {
      shown: "hidden",
    });
    renderPanel(vi.fn());
    expect(rowPanelIds()).not.toContain("sharing");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More categories" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sharing" }));

    expectShownPanel("sharing", "Sharing");
  });

  it("keeps a panel opened from More selected, named and labelling its body, after the drawer is closed and drawn again", async () => {
    useLayoutStore.getState().setRegionValues("railSharing", {
      shown: "hidden",
    });
    const first = renderPanel(vi.fn());
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More categories" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sharing" }));
    first.unmount();

    renderPanel(vi.fn());

    expectShownPanel("sharing", "Sharing");
  });

  it("opens a task with no chosen panel on the rail's first panel, with no Threads tab", () => {
    renderPanel(vi.fn());

    expect(rowPanelIds()[0]).toBe("bots");
    expect(rowPanelIds()).not.toContain("threads");
    expect(screen.queryByRole("tab", { name: "Threads" })).toBeNull();
    expectShownPanel("bots", "Bots");
  });

  it("honours the panel the task has chosen", () => {
    useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");

    renderPanel(vi.fn());

    expectShownPanel("artifacts", "Artifacts");
  });

  describe("with Artifacts reordered before Bots on the rail", () => {
    beforeEach(() => {
      useLayoutStore.setState({
        arrangement: {
          ...useLayoutStore.getState().arrangement,
          rail: railFromPanelIdOrder([
            "artifacts",
            "bots",
            ...LEFT_PANEL_IDS.filter(
              (id) => id !== "artifacts" && id !== "bots",
            ),
          ]),
        },
      });
    });

    it("opens a task with no chosen panel on Bots, the default, not on the rail's first panel", () => {
      renderPanel(vi.fn());

      expect(rowPanelIds()[0]).toBe("artifacts");
      expectShownPanel("bots", "Bots");
    });

    it("opens on the panel the task has chosen", () => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "terminals");

      renderPanel(vi.fn());

      expectShownPanel("terminals", "Terminals");
    });
  });

  it("has no Workers tab, in the row or under More, since Bots lists the workers", async () => {
    useLayoutStore.getState().setRegionValues("railSharing", {
      shown: "hidden",
    });
    renderPanel(vi.fn());

    expect(rowPanelIds()).not.toContain("chats");
    expect(screen.queryByRole("tab", { name: "Workers" })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More categories" }));
    expect(
      await screen.findByRole("menuitem", { name: "Sharing" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Workers" })).toBeNull();
  });

  it("opens on the rail's first panel when Workers is the stored panel, as an earlier build left it", () => {
    Reflect.set(
      useLeftPanelStore.getState().activePanelIdByTabId,
      tabId,
      "chats",
    );

    renderPanel(vi.fn());

    expectShownPanel("bots", "Bots");
  });

  it("opens on the rail's first panel when the stored panel is one this build does not list", () => {
    // What an older or newer build left behind: an id this one has no panel for.
    Reflect.set(
      useLeftPanelStore.getState().activePanelIdByTabId,
      tabId,
      "retired-panel",
    );

    renderPanel(vi.fn());

    expectShownPanel("bots", "Bots");
  });

  it("honours a stored panel the layout switched off", () => {
    useLayoutStore.getState().setRegionValues("railSharing", {
      shown: "hidden",
    });
    useLeftPanelStore.getState().setActivePanelId(tabId, "sharing");

    renderPanel(vi.fn());

    expectShownPanel("sharing", "Sharing");
  });

  describe("the Comments panel", () => {
    function seedTiles(
      tiles: ReadonlyArray<EpicCanvasTileRef>,
      activePaneId: string | null,
    ): void {
      useEpicCanvasStore.setState({
        canvasByTabId: {
          [tabId]: {
            root: {
              kind: "pane",
              id: "pane-A",
              tabInstanceIds: tiles.map((tile) => tile.instanceId),
              activeTabId: tiles[0].instanceId,
              previewTabId: null,
              activationHistory: [tiles[0].instanceId],
            },
            activePaneId,
            tilesByInstanceId: Object.fromEntries(
              tiles.map((tile) => [tile.instanceId, tile]),
            ),
            sizesByGroupId: {},
          },
        },
      });
      useLeftPanelStore.getState().setActivePanelId(tabId, "comments");
    }

    it("is for the artifact on screen even while the canvas has no active pane", () => {
      seedTiles([specTile(1)], null);

      renderPanel(vi.fn());

      expect(
        screen.getByRole("tabpanel", { name: "Comments" }).textContent,
      ).toContain("comments for spec-1");
    });

    it("asks for an artifact over a chat", () => {
      seedTiles(
        [
          {
            id: "chat-1",
            instanceId: "inst-chat",
            type: "chat",
            name: "A chat",
            hostId: "host-a",
          },
        ],
        "pane-A",
      );

      renderPanel(vi.fn());

      expect(
        screen.getByRole("tabpanel", { name: "Comments" }).textContent,
      ).toContain("Open an artifact to read its comments.");
    });
  });

  describe("the tile last open", () => {
    function spec(n: number): EpicCanvasTileRef {
      return {
        id: `spec-${n}`,
        instanceId: `inst-${n}`,
        type: "spec",
        name: `Release plan ${n}`,
        hostId: "host-a",
      };
    }

    /** One pane holding two specs, the first on screen. */
    function seedTwoTiles(secondOnScreenSlot: boolean): void {
      const tiles = [spec(1), spec(2)];
      useEpicCanvasStore.setState({
        canvasByTabId: {
          [tabId]: {
            root: {
              kind: "pane",
              id: "pane-A",
              tabInstanceIds: ["inst-1", "inst-2"],
              activeTabId: "inst-1",
              previewTabId: null,
              activationHistory: ["inst-1"],
            },
            activePaneId: "pane-A",
            tilesByInstanceId: { "inst-1": tiles[0], "inst-2": tiles[1] },
            sizesByGroupId: {},
          },
        },
      });
      if (secondOnScreenSlot) {
        useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
          instanceId: "inst-2",
          transient: false,
        });
      }
    }

    function shownInstanceId(): string | undefined {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      return canvas === undefined
        ? undefined
        : selectMobileTile(canvas)?.ref.instanceId;
    }

    it("heads the drawer with the hidden second tile, and a tap brings it back, trades places and closes the drawer", async () => {
      seedTwoTiles(true);
      const close = vi.fn();
      renderPanel(close);

      const row = screen.getByTestId("switcher-last-tile");
      expect(row.textContent).toContain("Release plan 2");
      expect(row.textContent).toContain("Last open");
      expect(shownInstanceId()).toBe("inst-1");

      await userEvent
        .setup()
        .click(screen.getByTestId("switcher-last-tile-select"));

      expect(shownInstanceId()).toBe("inst-2");
      expect(
        useEpicCanvasStore.getState().mobileSecondaryTileByTabId[tabId],
      ).toEqual({ instanceId: "inst-1", transient: false });
      expect(close).toHaveBeenCalledTimes(1);
    });

    /** One pane holding `tiles` in order, `activeId` on screen. */
    function seedPane(
      tiles: ReadonlyArray<EpicCanvasTileRef>,
      activeId: string,
      secondary: { readonly instanceId: string; readonly transient: boolean },
    ): void {
      useEpicCanvasStore.setState({
        canvasByTabId: {
          [tabId]: {
            root: {
              kind: "pane",
              id: "pane-A",
              tabInstanceIds: tiles.map((tile) => tile.instanceId),
              activeTabId: activeId,
              previewTabId: null,
              activationHistory: [activeId],
            },
            activePaneId: "pane-A",
            tilesByInstanceId: Object.fromEntries(
              tiles.map((tile) => [tile.instanceId, tile]),
            ),
            sizesByGroupId: {},
          },
        },
      });
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, secondary);
    }

    function named(
      id: string,
      instanceId: string,
      name: string,
    ): EpicCanvasTileRef {
      return { id, instanceId, type: "spec", name, hostId: "host-a" };
    }

    function paneInstances(): ReadonlyArray<string> {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      return canvas?.root?.kind === "pane" ? canvas.root.tabInstanceIds : [];
    }

    function secondarySlot() {
      return useEpicCanvasStore.getState().mobileSecondaryTileByTabId[tabId];
    }

    it("brings back the tab the row names when an earlier tab holds a copy of its content", async () => {
      seedPane(
        [
          named("spec-notes", "extra", "Rollout notes"),
          named("spec-notes", "inst-notes", "Rollout notes"),
          named("spec-plan", "inst-plan", "Release plan"),
        ],
        "inst-plan",
        { instanceId: "inst-notes", transient: false },
      );
      renderPanel(vi.fn());

      await userEvent
        .setup()
        .click(screen.getByTestId("switcher-last-tile-select"));

      expect(shownInstanceId()).toBe("inst-notes");
      expect(secondarySlot()).toEqual({
        instanceId: "inst-plan",
        transient: false,
      });
    });

    it("keeps a preview in the second slot open and in front when an earlier tab holds a copy of it", async () => {
      seedPane(
        [
          named("spec-plan", "extra", "Release plan"),
          named("spec-notes", "inst-notes", "Rollout notes"),
          named("spec-plan", "inst-plan", "Release plan"),
        ],
        "inst-notes",
        { instanceId: "inst-plan", transient: true },
      );
      renderPanel(vi.fn());

      await userEvent
        .setup()
        .click(screen.getByTestId("switcher-last-tile-select"));

      expect(shownInstanceId()).toBe("inst-plan");
      expect(paneInstances()).toEqual(["extra", "inst-notes", "inst-plan"]);
    });

    it("clears the slot and keeps the drawer open when the tab was closed between drawing the row and the tap", async () => {
      seedPane(
        [
          named("spec-notes", "inst-notes", "Rollout notes"),
          named("spec-plan", "inst-plan", "Release plan"),
        ],
        "inst-notes",
        { instanceId: "inst-plan", transient: false },
      );
      const close = vi.fn();
      renderPanel(close);
      // The tab goes before the tap lands: nothing can be brought forward.
      vi.spyOn(
        useEpicCanvasStore.getState(),
        "prepareSetActiveTileTabFocusTarget",
      ).mockReturnValue(null);

      await userEvent
        .setup()
        .click(screen.getByTestId("switcher-last-tile-select"));

      expect(shownInstanceId()).toBe("inst-notes");
      expect(secondarySlot()).toBeUndefined();
      expect(close).not.toHaveBeenCalled();
    });

    it("draws no row while the task has no second tile", () => {
      seedTwoTiles(false);
      renderPanel(vi.fn());

      expect(screen.queryByTestId("switcher-last-tile")).toBeNull();
    });
  });
});
