import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMobileApp } from "@/lib/mobile-app";
import { TabSwitcherSheet } from "@/components/epic-canvas/mobile/tab-switcher-sheet";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { railFromPanelIdOrder } from "@/lib/layout/rail";
import { LEFT_PANEL_IDS, isRailPanelId } from "@/lib/left-panel-ids";
import type {
  EpicArtifactRef,
  EpicCanvasTileRef,
  PrDetailTileRef,
  TilePane,
  WorkspaceFileRef,
} from "@/stores/epics/canvas/types";

// Source of the mobile-shell hit-slop CSS the sheet imports (via
// `data-mobile-shell-touch-scope`), read so the root-fix invariant - the slop
// `::after` must never paint - is asserted against the real rule; jsdom can't
// compute a coarse-pointer pseudo-element. Vitest's cwd is the gui-app root.
const touchTargetsCss = readFileSync(
  join(
    process.cwd(),
    "src/components/layout/shell/mobile-shell-touch-targets.css",
  ),
  "utf8",
);

const mobileState = vi.hoisted(() => ({ value: true }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mobileState.value,
  isMobileViewport: () => mobileState.value,
}));
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

// The category bodies pull the epic projection / host queries; this test covers
// the shell + tabs + persistence, so stub the lists to markers.
vi.mock("@/components/epic-canvas/mobile/switcher-terminals-list", () => ({
  SwitcherTerminalsList: () => <div data-testid="mock-terminals-list" />,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-browsers-list", () => ({
  // Named for what it stands in FOR, not for what the real list renders. A
  // stub that reproduces the real component's own accessible name would let
  // this assertion read as "the browsers list rendered" when all it can ever
  // witness is "the sheet routed this category to its body" - which is the
  // claim this file exists to make.
  SwitcherBrowsersList: () => (
    <div role="note" aria-label="browsers category body" />
  ),
}));
vi.mock("@/components/epic-canvas/mobile/switcher-simulators-list", () => ({
  SwitcherSimulatorsList: () => <div data-testid="mock-simulators-list" />,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-artifacts-list", () => ({
  SwitcherArtifactsList: () => <div data-testid="mock-artifacts-list" />,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-comments-list", () => ({
  SwitcherCommentsList: () => <div data-testid="mock-comments-list" />,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-panel-embed", () => ({
  SwitcherPanelEmbed: (props: { readonly category: string }) => (
    <div data-testid="mock-panel-embed" data-category={props.category} />
  ),
}));
vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskPanelBotsList: (props: { readonly onClose: () => void }) => (
    <div data-testid="switcher-task-panel-bots">
      <button type="button" onClick={props.onClose}>
        Open from bots
      </button>
    </div>
  ),
}));
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => HOST_ID,
}));

const TAB_ID = "tab-switcher-test";
const EPIC_ID = "epic-1";
const HOST_ID = "host-A";
function resetSwitcherInputs(): void {
  // File Tree is off in the shipped layout; the switcher cases list every
  // category, so it starts on.
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    overrides: { railFileTree: { shown: "shown" } },
  });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    commentsPanelRevealedByTabId: {},
  });
}

function tabIds(): ReadonlyArray<string | null> {
  return screen
    .getAllByRole("tab")
    .map((tab) => tab.getAttribute("data-testid"));
}

function renderSheet(open: boolean, onOpenChange: (open: boolean) => void) {
  return render(
    <TabSwitcherSheet
      epicId={EPIC_ID}
      tabId={TAB_ID}
      open={open}
      onOpenChange={onOpenChange}
      target={{ tabId: TAB_ID, slot: "primary" }}
    />,
  );
}

describe("<TabSwitcherSheet />", () => {
  beforeEach(() => {
    mobileState.value = true;
    // Reset every input the bar is derived from, so nothing leaks.
    resetSwitcherInputs();
  });
  afterEach(() => {
    cleanup();
    setMobileApp(false);
  });

  it("opens the installed app selector from the right with a bottom safe inset", () => {
    setMobileApp(true);
    renderSheet(true, () => {});
    const panel = screen.getByTestId("mobile-tab-switcher-sheet");
    expect(panel.getAttribute("data-vaul-drawer-direction")).toBe("right");
    expect(panel.classList.contains("pb-safe-bottom")).toBe(true);
  });

  it("renders every sheet category in the rail's order, with Bots and no Threads, Workers, or More entry", () => {
    // No PR presence and no revealed comment: on the phone Auto still reads as
    // shown, so Pull Requests and Comments are chips like the rest.
    renderSheet(true, () => {});
    expect(tabIds()).toEqual([
      "mobile-switcher-tab-bots",
      "mobile-switcher-tab-artifacts",
      "mobile-switcher-tab-terminals",
      "mobile-switcher-tab-browsers",
      "mobile-switcher-tab-simulators",
      "mobile-switcher-tab-git-diff",
      "mobile-switcher-tab-pull-requests",
      "mobile-switcher-tab-file-tree",
      "mobile-switcher-tab-sharing",
      "mobile-switcher-tab-comments",
    ]);
    expect(screen.queryByRole("tab", { name: "Threads" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Workers" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More categories" }),
    ).toBeNull();
  });

  it("orders the bar by the user's rail order from Settings > Layout", () => {
    const reversed = LEFT_PANEL_IDS.filter(isRailPanelId).reverse();
    useLayoutStore.setState({
      arrangement: {
        ...useLayoutStore.getState().arrangement,
        rail: railFromPanelIdOrder(reversed),
      },
    });
    renderSheet(true, () => {});
    expect(tabIds()).toEqual(
      reversed
        .filter((panelId) => panelId !== "threads")
        .map((panelId) => `mobile-switcher-tab-${panelId}`),
    );
  });

  it("moves a panel turned off in Settings into More, and picking it selects it like its chip", async () => {
    const user = userEvent.setup();
    useLayoutStore.getState().setRegionValues("railSharing", {
      shown: "hidden",
    });
    renderSheet(true, () => {});
    expect(screen.queryByRole("tab", { name: "Sharing" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More categories" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sharing" }));
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "sharing",
    );
    const embed = await screen.findByTestId("mock-panel-embed");
    expect(embed.dataset.category).toBe("sharing");
  });

  it("renders the active tab as an underline, not a box", () => {
    renderSheet(true, () => {});
    const active = screen.getByRole("tab", { selected: true });
    expect(active.getAttribute("data-state")).toBe("active");
    // The visible active indicator is a collision-free `::before` underline. The
    // trigger's single `::after` is claimed by the mobile touch hit-slop, so
    // ui/tabs' `after:bg-foreground` indicator legitimately stays in the class
    // list (the shared touch CSS neutralises its paint) and is NOT re-overridden
    // here - re-adding `after:bg-transparent` would be a redundant second
    // mechanism.
    expect(active.className).toContain("after:bg-foreground");
    expect(active.className).toContain("before:bg-foreground");
    // That the underline actually fires, and that the base fill is neutralised
    // rather than merely competed with, both hang on the bar spelling its
    // active-state modifier the way ui/tabs spells its own. Restating that
    // spelling here would only re-assert what the bar's own source says, so
    // `switcher-category-tabs.test.tsx` derives it from the primitive instead.
  });

  it("forces the mobile touch hit-slop ::after transparent so a merged indicator can't box the tab", () => {
    // Root fix (mobile-shell-touch-targets.css): the hit-slop shares each
    // trigger's single `::after`; without a transparent background it merges with
    // ui/tabs' `after:bg-foreground` active indicator and paints a full-cover,
    // near-white box over the label on touch (coarse-pointer) devices.
    expect(touchTargetsCss).toMatch(
      /tabs-trigger"\][^)]*\)(?::not\([^)]*\))?::after\s*\{[^}]*background:\s*transparent/,
    );
  });

  it("takes no hit-slop from a control that marks its own hit area", () => {
    // A tree row's controls size their own hit areas, as the rows are 28px
    // apart and the 44px slop would reach into the ones above and below.
    expect(touchTargetsCss).toContain(":not([data-own-hit-area])::after");
  });

  it("gives every slop slot a positioned box of its own", () => {
    // The contract is set equality, not membership: the two rules must address
    // the SAME slots, whatever those slots are. One establishes the containing
    // block, the other places the `::after` against it, so a slot in the second
    // list only anchors its hit area to whatever ancestor happens to be
    // positioned - invisible until a tap lands somewhere else. Stated this way
    // it holds for every slot added later without being restated.
    const slotLists = [...touchTargetsCss.matchAll(/:is\(([^)]*)\)/g)].map(
      (match) =>
        [...match[1].matchAll(/data-slot="([^"]+)"/g)]
          .map((slot) => slot[1])
          .sort(),
    );
    expect(slotLists).toHaveLength(2);
    // Positive control: an empty parse would satisfy the equality vacuously.
    expect(slotLists[0].length).toBeGreaterThan(0);
    expect(slotLists[0]).toEqual(slotLists[1]);
  });

  it("shows Bots for a stored active Workers panel", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:left-panel",
      JSON.stringify({
        state: { activePanelIdByTabId: { [TAB_ID]: "chats" } },
        version: 0,
      }),
    );
    await useLeftPanelStore.persist.rehydrate();
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe("bots");

    renderSheet(true, () => {});

    expect(
      screen.getByRole("tab", { name: "Bots" }).getAttribute("data-state"),
    ).toBe("active");
    expect(screen.getByTestId("switcher-task-panel-bots")).toBeTruthy();
  });

  it("opens straight onto bots when the left-panel store already chose it", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "bots");

    renderSheet(true, () => {});

    const selected = screen.getAllByRole("tab", { selected: true });
    expect(selected.map((tab) => tab.getAttribute("data-testid"))).toEqual([
      "mobile-switcher-tab-bots",
    ]);
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(screen.getByRole("tabpanel", { name: "Bots" })).toBeTruthy();
    expect(screen.getByTestId("switcher-task-panel-bots")).toBeTruthy();
  });

  it("opens on the first sheet tab when the left-panel store chose threads, without overwriting the selection", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "threads");

    renderSheet(true, () => {});

    expect(screen.queryByRole("tab", { name: "Threads" })).toBeNull();
    const selected = screen.getAllByRole("tab", { selected: true });
    expect(selected.map((tab) => tab.getAttribute("data-testid"))).toEqual([
      "mobile-switcher-tab-bots",
    ]);
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(screen.getByRole("tabpanel", { name: "Bots" })).toBeTruthy();
    expect(screen.getByTestId("switcher-task-panel-bots")).toBeTruthy();
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "threads",
    );
  });

  it("shows a Bots chip, renders switcher-task-panel-bots when chosen, and closes the sheet on selection", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");

    renderSheet(true, onOpenChange);

    await user.click(screen.getByRole("tab", { name: "Bots" }));
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe("bots");
    expect(screen.getByTestId("switcher-task-panel-bots")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Open from bots" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("carries no visible 'Switch tab' heading - the DrawerTitle is screen-reader only", () => {
    renderSheet(true, () => {});
    const heading = screen.getByText("Switch tab");
    expect(heading.className).toContain("sr-only");
  });

  it("persists a category selection to the left-panel store and swaps the body", async () => {
    const user = userEvent.setup();
    renderSheet(true, () => {});
    await user.click(screen.getByRole("tab", { name: "Terminals" }));
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "terminals",
    );
    expect(screen.getByTestId("mock-terminals-list")).toBeTruthy();
    expect(screen.queryByTestId("mock-artifacts-list")).toBeNull();
  });

  it("carries a Browsers tab, so an agent's browser tab is reachable", () => {
    renderSheet(true, () => {});
    expect(screen.getByRole("tab", { name: "Browsers" })).toBeTruthy();
  });

  it("shows the browsers list when the category is selected", async () => {
    const user = userEvent.setup();
    renderSheet(true, () => {});
    await user.click(screen.getByRole("tab", { name: "Browsers" }));
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "browsers",
    );
    expect(
      screen.getByRole("note", { name: "browsers category body" }),
    ).toBeTruthy();
  });

  it("opens straight onto a browsers selection the desktop rail persisted", () => {
    // Selection is shared with the rail through this one store; clamping it
    // away would strand a phone user on the first chip after choosing Browsers on the
    // desktop.
    useLeftPanelStore.setState({
      activePanelIdByTabId: { [TAB_ID]: "browsers" },
    });
    renderSheet(true, () => {});
    expect(
      screen.getByRole("tab", { name: "Browsers" }).getAttribute("data-state"),
    ).toBe("active");
    expect(
      screen.getByRole("note", { name: "browsers category body" }),
    ).toBeTruthy();
  });

  it("shows the comments panel when the category is selected", async () => {
    const user = userEvent.setup();
    renderSheet(true, () => {});
    await user.click(screen.getByRole("tab", { name: "Comments" }));
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "comments",
    );
    expect(screen.getByTestId("mock-comments-list")).toBeTruthy();
  });

  it("opens straight onto a comments selection written by an anchor tap", () => {
    // The tap path selects the category in this same store and opens the sheet;
    // the thread is only reachable if the sheet lands on that category with no
    // further click.
    useLeftPanelStore.setState({
      activePanelIdByTabId: { [TAB_ID]: "comments" },
    });
    renderSheet(true, () => {});
    expect(
      screen.getByRole("tab", { name: "Comments" }).getAttribute("data-state"),
    ).toBe("active");
    expect(screen.getByTestId("mock-comments-list")).toBeTruthy();
  });

  it("shows the embedded desktop sharing panel body when the category is selected", async () => {
    const user = userEvent.setup();
    renderSheet(true, () => {});
    await user.click(screen.getByRole("tab", { name: "Sharing" }));
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "sharing",
    );
    const embed = await screen.findByTestId("mock-panel-embed");
    expect(embed.dataset.category).toBe("sharing");
  });

  it("opens straight onto a persisted sharing selection instead of clamping it away", async () => {
    // `sharing` is shared with the desktop rail through this one store, so a
    // selection made on a desktop lands here on the phone. While the category
    // was uncurated `clampToSwitcherCategory` sent it back to Chats, which is
    // the regression this guards: the tab must be the active one on first
    // paint, with no click to get there.
    useLeftPanelStore.setState({
      activePanelIdByTabId: { [TAB_ID]: "sharing" },
    });
    renderSheet(true, () => {});
    expect(
      screen.getByRole("tab", { name: "Sharing" }).getAttribute("data-state"),
    ).toBe("active");
    const embed = await screen.findByTestId("mock-panel-embed");
    expect(embed.dataset.category).toBe("sharing");
  });

  it("shows the embedded desktop PR panel body when the category is selected", async () => {
    const user = userEvent.setup();
    renderSheet(true, () => {});
    await user.click(screen.getByRole("tab", { name: "Pull Requests" }));
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "pull-requests",
    );
    // The embed is lazy-mounted behind Suspense, so wait for the chunk.
    const embed = await screen.findByTestId("mock-panel-embed");
    expect(embed.dataset.category).toBe("pull-requests");
  });

  it("keeps a persisted pull-requests selection with no presence cache", () => {
    useLeftPanelStore.setState({
      activePanelIdByTabId: { [TAB_ID]: "pull-requests" },
    });
    renderSheet(true, () => {});
    expect(
      screen
        .getByRole("tab", { name: "Pull Requests" })
        .getAttribute("data-state"),
    ).toBe("active");
  });

  it("keeps a persisted pull-requests selection when stream support is unknown", () => {
    useLeftPanelStore.setState({
      activePanelIdByTabId: { [TAB_ID]: "pull-requests" },
    });
    renderSheet(true, () => {});
    expect(screen.getByRole("tab", { name: "Pull Requests" })).toBeTruthy();
  });

  it("renders nothing when closed (controlled open prop)", () => {
    renderSheet(false, () => {});
    expect(screen.queryByTestId("mobile-tab-switcher-sheet")).toBeNull();
  });

  it("renders nothing on desktop even when asked to open", () => {
    mobileState.value = false;
    renderSheet(true, () => {});
    expect(screen.queryByTestId("mobile-tab-switcher-sheet")).toBeNull();
  });
});

function artifactRef(id: string, instanceId: string): EpicArtifactRef {
  return { id, instanceId, type: "spec", name: id, hostId: "host-A" };
}

function workspaceFileRef(id: string, instanceId: string): WorkspaceFileRef {
  return {
    id,
    instanceId,
    type: "workspace-file",
    name: id,
    hostId: "host-A",
    workspacePath: "/ws",
    filePath: id,
  };
}

function prDetailRef(id: string, instanceId: string): PrDetailTileRef {
  return {
    id,
    instanceId,
    type: "pr-detail",
    name: "acme/widgets#7",
    hostId: HOST_ID,
    githubHost: "github.com",
    owner: "acme",
    repo: "widgets",
    prNumber: 7,
  };
}

/** A live pane holding no tiles - what the user sees after closing the last tab. */
function seedCanvasWithNoTiles(): void {
  const root: TilePane = {
    kind: "pane",
    id: "pane-A",
    tabInstanceIds: [],
    activeTabId: null,
    previewTabId: null,
    activationHistory: [],
  };
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic 1" } },
    canvasByTabId: {
      [TAB_ID]: {
        root,
        activePaneId: "pane-A",
        tilesByInstanceId: {},
        sizesByGroupId: {},
      },
    },
  });
}

function seedCanvas(
  tilesByInstanceId: Record<string, EpicCanvasTileRef>,
  activeTabId: string,
): void {
  const root: TilePane = {
    kind: "pane",
    id: "pane-A",
    tabInstanceIds: Object.keys(tilesByInstanceId),
    activeTabId,
    previewTabId: null,
    activationHistory: [activeTabId],
  };
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: "epic-1", name: "Epic 1" } },
    canvasByTabId: {
      [TAB_ID]: {
        root,
        activePaneId: "pane-A",
        tilesByInstanceId,
        sizesByGroupId: {},
      },
    },
  });
}

describe("<TabSwitcherSheet /> close-on-open", () => {
  beforeEach(() => {
    mobileState.value = true;
    useLeftPanelStore.setState({ activePanelIdByTabId: {} });
  });
  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("closes when a file-tree/git-diff tap lands an embed-originated tile", () => {
    const tiles = {
      "inst-1": artifactRef("a1", "inst-1"),
      "inst-2": workspaceFileRef("f1", "inst-2"),
    };
    seedCanvas(tiles, "inst-1");
    const onOpenChange = vi.fn();
    renderSheet(true, onOpenChange);
    expect(onOpenChange).not.toHaveBeenCalled();
    act(() => seedCanvas(tiles, "inst-2")); // shown tile -> workspace-file
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes when the FIRST tile of an empty pane is a PR detail", () => {
    // The switcher is the way back from an empty pane, so its first observation
    // there is `null` - which must not read as "nothing observed yet" and
    // suppress the close, leaving the drawer over the tile just opened.
    seedCanvasWithNoTiles();
    const onOpenChange = vi.fn();
    renderSheet(true, onOpenChange);
    expect(onOpenChange).not.toHaveBeenCalled();
    act(() =>
      seedCanvas({ "inst-1": prDetailRef("pr-7", "inst-1") }, "inst-1"),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes when the FIRST tile of an empty pane is a file-tree tap", () => {
    seedCanvasWithNoTiles();
    const onOpenChange = vi.fn();
    renderSheet(true, onOpenChange);
    act(() =>
      seedCanvas({ "inst-1": workspaceFileRef("f1", "inst-1") }, "inst-1"),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("stays open when an empty pane grows a background chat/artifact tile", () => {
    seedCanvasWithNoTiles();
    const onOpenChange = vi.fn();
    renderSheet(true, onOpenChange);
    act(() => seedCanvas({ "inst-1": artifactRef("a1", "inst-1") }, "inst-1"));
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("closes when a PR row tap lands its detail tile", () => {
    const tiles = {
      "inst-1": artifactRef("a1", "inst-1"),
      "inst-2": prDetailRef("pr-7", "inst-2"),
    };
    seedCanvas(tiles, "inst-1");
    const onOpenChange = vi.fn();
    renderSheet(true, onOpenChange);
    expect(onOpenChange).not.toHaveBeenCalled();
    act(() => seedCanvas(tiles, "inst-2")); // shown tile -> pr-detail
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("stays open when a background chat/artifact open changes the shown tile", () => {
    const tiles = {
      "inst-1": artifactRef("a1", "inst-1"),
      "inst-2": artifactRef("a2", "inst-2"),
    };
    seedCanvas(tiles, "inst-1");
    const onOpenChange = vi.fn();
    renderSheet(true, onOpenChange);
    // A background handoff/remote-delete lands a non-embed tile as shown.
    act(() => seedCanvas(tiles, "inst-2"));
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("stays open when only the category changes (no tile opened)", async () => {
    const user = userEvent.setup();
    seedCanvas({ "inst-1": artifactRef("a1", "inst-1") }, "inst-1");
    const onOpenChange = vi.fn();
    renderSheet(true, onOpenChange);
    await user.click(screen.getByRole("tab", { name: "Git Diff" }));
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

/**
 * vaul decides whether a touch that starts inside the drawer may drag it, and
 * which gestures it claims depends on the drawer's direction. A sideways
 * (right) drawer claims EVERY pan unless the touch lands in a
 * `data-vaul-no-drag` subtree - the rail's own `overflow-x-auto` is no
 * protection - so a rightward pan on the rail would dismiss the sheet. The
 * bottom drawer used by the browser is the opposite: the rail must still hand
 * a downward pan to the sheet so it can be dismissed from there. jsdom has no
 * touch arbitration, but it runs vaul's real pointer handlers, and a drag
 * shows up as the transform vaul writes onto the panel.
 */
describe("<TabSwitcherSheet /> category rail pan", () => {
  function pointer(
    target: Element,
    type: string,
    at: { readonly x: number; readonly y: number },
  ): void {
    const event = new PointerEvent(type, {
      bubbles: true,
      clientX: at.x,
      clientY: at.y,
      pointerId: 1,
      pointerType: "touch",
    });
    act(() => {
      target.dispatchEvent(event);
    });
  }

  function pan(
    target: Element,
    to: { readonly x: number; readonly y: number },
  ): string {
    pointer(target, "pointerdown", { x: 100, y: 300 });
    pointer(target, "pointermove", to);
    return screen.getByTestId("mobile-tab-switcher-sheet").style.transform;
  }

  function railRow(): Element {
    const row = screen.getByRole("tablist").parentElement;
    if (row === null) throw new Error("rail row missing");
    return row;
  }

  beforeEach(() => {
    mobileState.value = true;
    resetSwitcherInputs();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setMobileApp(false);
  });

  describe("in the installed app (right drawer)", () => {
    beforeEach(() => {
      setMobileApp(true);
    });

    it("does not drag the sheet when a rightward pan starts on the rail", () => {
      renderSheet(true, () => {});
      expect(
        pan(screen.getByRole("tab", { name: "Artifacts" }), { x: 220, y: 300 }),
      ).toBe("");
    });

    it("still drags the sheet for the same pan on the rest of the panel", () => {
      renderSheet(true, () => {});
      expect(pan(railRow(), { x: 220, y: 300 })).toBe(
        "translate3d(120px, 0, 0)",
      );
    });
  });

  describe("in the browser (bottom drawer)", () => {
    // vaul lets a touch scroll, not drag, for the first 500ms after it opens.
    function renderPastOpenGuard(): void {
      vi.useFakeTimers({ toFake: ["Date"] });
      renderSheet(true, () => {});
      vi.setSystemTime(Date.now() + 600);
    }

    it("drags the sheet down when a downward pan starts on the rail", () => {
      renderPastOpenGuard();
      expect(
        pan(screen.getByRole("tab", { name: "Artifacts" }), { x: 100, y: 420 }),
      ).toBe("translate3d(0, 120px, 0)");
    });

    it("drags the sheet down for the same pan on the rest of the panel", () => {
      renderPastOpenGuard();
      expect(pan(railRow(), { x: 100, y: 420 })).toBe(
        "translate3d(0, 120px, 0)",
      );
    });
  });
});
