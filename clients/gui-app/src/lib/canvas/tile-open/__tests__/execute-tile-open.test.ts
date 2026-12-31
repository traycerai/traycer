/**
 * The executor is a dispatcher, so this suite pins the dispatch table: one
 * plan kind -> one `prepare*FocusTarget`, always wrapped in `navigateNested`
 * (the nested-focus boundary), except `pip`, which leaves the tile tree and
 * therefore commits no route.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import { convertBrowserTabToPip } from "@/lib/browser-view/pip/pip-store";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import {
  trackOpenedCanvasTile,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  rootPane,
  SPEC_A,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { TileOpenPlan } from "../intent";
import {
  executeTileOpen,
  executeTileOpenReportingPlacement,
} from "../execute-tile-open";
import {
  notePersonTileOpening,
  takePersonTileOpening,
} from "@/lib/browser-view/tiles/person-tile-opening";

vi.mock("@/lib/browser-view/pip/pip-store", () => ({
  convertBrowserTabToPip: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

// The real store, minus the analytics call - `focus-existing` must not count
// as an open, and only a spy can prove a call that did NOT happen.
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  return { ...actual, trackOpenedCanvasTile: vi.fn() };
});

const EPIC_ID = "epic-exec";
const TAB_ID = "view-tab-exec";
const SOURCE = "direct_ui" as const;
const FOCUS: NestedFocusTarget = {
  paneId: "pane-new",
  tileInstanceId: "inst-new",
};

const BROWSER_A = makeBrowserSessionTileRef({
  hostId: TEST_HOST_ID,
  sessionId: "session-1",
  tabId: "browser-tab-1",
});

/**
 * Replace exactly the prepare* actions the executor may reach, so a wrong
 * dispatch shows up as "the other spy was called" rather than a canvas diff.
 */
function installPrepareSpies() {
  const spies = {
    setActiveTileTab: vi.fn(() => FOCUS),
    openInTab: vi.fn(() => FOCUS),
    openPreviewInTab: vi.fn(() => FOCUS),
    openInBackgroundTab: vi.fn(() => null),
    openInPane: vi.fn(() => FOCUS),
    splitWithNode: vi.fn((): NestedFocusTarget | null => FOCUS),
    restorePreview: vi.fn(),
    promotePreview: vi.fn(),
  };
  useEpicCanvasStore.setState({
    prepareSetActiveTileTabFocusTarget: spies.setActiveTileTab,
    prepareOpenTileInTabFocusTargetFromSource: spies.openInTab,
    prepareOpenTilePreviewInTabFocusTargetFromSource: spies.openPreviewInTab,
    prepareOpenTileInBackgroundTabFocusTargetFromSource:
      spies.openInBackgroundTab,
    prepareOpenTileInPaneFocusTargetFromSource: spies.openInPane,
    prepareSplitPaneWithNodeFocusTarget: spies.splitWithNode,
    restorePreviewInTab: spies.restorePreview,
    promotePreviewInTab: spies.promotePreview,
  });
  return spies;
}

const navigateNested = vi.fn<NavigateNestedFocus>((_epicId, _tabId, prepare) =>
  prepare(),
);

function run(plan: TileOpenPlan): NestedFocusTarget | null {
  return executeTileOpen({
    plan,
    node: plan.kind === "pip" ? BROWSER_A : SPEC_A,
    source: SOURCE,
    store: useEpicCanvasStore.getState(),
    navigateNested,
    epicId: EPIC_ID,
    pipOrigin: "manual",
    provenance: "user",
    // Dispatch-table cases are the sidebar path: never adopt a version.
    adoptHtmlVersion: false,
  });
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  navigateNested.mockClear();
  vi.mocked(convertBrowserTabToPip).mockClear();
  vi.mocked(trackOpenedCanvasTile).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe("executeTileOpen", () => {
  it("focuses an existing tile through the active-tab preparer", () => {
    const spies = installPrepareSpies();

    expect(
      run({
        kind: "focus-existing",
        tabId: TAB_ID,
        paneId: "pane-1",
        instanceId: "inst-1",
        promote: false,
      }),
    ).toEqual(FOCUS);
    expect(spies.setActiveTileTab).toHaveBeenCalledWith(
      TAB_ID,
      "pane-1",
      "inst-1",
    );
    expect(spies.promotePreview).not.toHaveBeenCalled();
    // Focusing an open tile is not an open.
    expect(trackOpenedCanvasTile).not.toHaveBeenCalled();
    expect(navigateNested).toHaveBeenCalledWith(
      EPIC_ID,
      TAB_ID,
      expect.any(Function),
      "user",
    );
  });

  // A permanent re-open of the pane's preview pins it.
  it("clears the pane's preview slot for a promoting focus", () => {
    const spies = installPrepareSpies();

    expect(
      run({
        kind: "focus-existing",
        tabId: TAB_ID,
        paneId: "pane-1",
        instanceId: "inst-1",
        promote: true,
      }),
    ).toEqual(FOCUS);
    expect(spies.promotePreview).toHaveBeenCalledWith(TAB_ID, "pane-1");
    expect(trackOpenedCanvasTile).not.toHaveBeenCalled();
  });

  // Expand names the version its card shows (including Latest: no pin). The
  // sidebar row does not, and must leave a picked version alone.
  it("adopts the intent's html version only when the opener asked to", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Exec");
    const htmlVersion = (capturedAt: number): HtmlArtifactVersionSelection => ({
      manifest: {
        files: {
          "index.html": {
            sha256: "a".repeat(64),
            byteLength: 10,
            mediaType: "text/html",
          },
        },
        capturedAt,
      },
      entryPath: "index.html",
    });
    const open: EpicNodeRef = {
      id: "art-html",
      instanceId: "inst-html-open",
      type: "html",
      name: "Page",
      hostId: TEST_HOST_ID,
      htmlVersion: htmlVersion(1_000),
    };
    store.openTileInTab(tabId, open);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("Expected the tab's canvas.");
    const pane = rootPane(canvas);
    const plan: TileOpenPlan = {
      kind: "focus-existing",
      tabId,
      paneId: pane.id,
      instanceId: open.instanceId,
      promote: false,
    };
    const focusWith = (node: EpicNodeRef, adoptHtmlVersion: boolean) =>
      executeTileOpen({
        plan,
        node,
        source: SOURCE,
        store: useEpicCanvasStore.getState(),
        navigateNested,
        epicId: EPIC_ID,
        pipOrigin: "manual",
        provenance: "user",
        adoptHtmlVersion,
      });
    const tileVersion = () => {
      const ref =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          open.instanceId
        ];
      return ref?.type === "html" ? ref.htmlVersion : undefined;
    };

    focusWith(
      {
        ...open,
        instanceId: "inst-html-second",
        htmlVersion: htmlVersion(2_000),
      },
      true,
    );
    expect(tileVersion()).toEqual(htmlVersion(2_000));

    focusWith(
      {
        ...open,
        instanceId: "inst-html-sidebar",
        htmlVersion: undefined,
      },
      false,
    );
    expect(tileVersion()).toEqual(htmlVersion(2_000));

    // Expand on a current-version card: no pin on the node, adopt Latest.
    focusWith(
      {
        ...open,
        instanceId: "inst-html-expand-latest",
        htmlVersion: undefined,
      },
      true,
    );
    expect(tileVersion()).toBeUndefined();
  });

  // A background open of an already-open tile touches nothing.
  it("does nothing at all for a noop plan", () => {
    const spies = installPrepareSpies();

    expect(run({ kind: "noop" })).toBeNull();
    expect(spies.setActiveTileTab).not.toHaveBeenCalled();
    expect(spies.openInPane).not.toHaveBeenCalled();
    expect(navigateNested).not.toHaveBeenCalled();
    expect(trackOpenedCanvasTile).not.toHaveBeenCalled();
  });

  it("opens into an explicit pane with the plan's mode and index", () => {
    const spies = installPrepareSpies();

    expect(
      run({
        kind: "open-in-pane",
        tabId: TAB_ID,
        paneId: "pane-2",
        mode: "preview",
        index: 3,
      }),
    ).toEqual(FOCUS);
    expect(spies.openInPane).toHaveBeenCalledWith(TAB_ID, "pane-2", SPEC_A, {
      mode: "preview",
      index: 3,
      source: SOURCE,
    });
    expect(spies.openPreviewInTab).not.toHaveBeenCalled();
    expect(navigateNested).toHaveBeenCalledTimes(1);
  });

  it("falls back to the whole-canvas openers when no pane resolved", () => {
    const spies = installPrepareSpies();

    run({
      kind: "open-in-pane",
      tabId: TAB_ID,
      paneId: null,
      mode: "permanent",
      index: null,
    });
    run({
      kind: "open-in-pane",
      tabId: TAB_ID,
      paneId: null,
      mode: "preview",
      index: null,
    });
    expect(
      run({
        kind: "open-in-pane",
        tabId: TAB_ID,
        paneId: null,
        mode: "background",
        index: null,
      }),
    ).toBeNull();

    expect(spies.openInTab).toHaveBeenCalledWith(TAB_ID, SPEC_A, SOURCE);
    expect(spies.openPreviewInTab).toHaveBeenCalledWith(TAB_ID, SPEC_A, SOURCE);
    expect(spies.openInBackgroundTab).toHaveBeenCalledWith(
      TAB_ID,
      SPEC_A,
      SOURCE,
    );
    expect(spies.openInPane).not.toHaveBeenCalled();
    expect(navigateNested).toHaveBeenCalledTimes(3);
  });

  it("splits, and claims the new pane's preview slot for a preview split", () => {
    const spies = installPrepareSpies();

    run({
      kind: "split",
      tabId: TAB_ID,
      paneId: "pane-3",
      edge: "right",
      mode: "permanent",
    });
    expect(spies.splitWithNode).toHaveBeenCalledWith(
      TAB_ID,
      "pane-3",
      "right",
      SPEC_A,
    );
    expect(spies.restorePreview).not.toHaveBeenCalled();

    run({
      kind: "split",
      tabId: TAB_ID,
      paneId: "pane-3",
      edge: "right",
      mode: "preview",
    });
    expect(spies.restorePreview).toHaveBeenCalledWith(
      TAB_ID,
      FOCUS.paneId,
      FOCUS.tileInstanceId,
    );
  });

  // `insertPaneAtEdge` refuses past MAX_TREE_DEPTH and the prepare returns
  // null; the tile still has to land somewhere.
  it("falls back to a tab in the anchor pane when the split is refused", () => {
    const spies = installPrepareSpies();
    spies.splitWithNode.mockReturnValue(null);

    expect(
      run({
        kind: "split",
        tabId: TAB_ID,
        paneId: "pane-3",
        edge: "right",
        mode: "preview",
      }),
    ).toEqual(FOCUS);
    expect(spies.openInPane).toHaveBeenCalledWith(TAB_ID, "pane-3", SPEC_A, {
      mode: "preview",
      index: null,
      source: SOURCE,
    });
    expect(spies.restorePreview).not.toHaveBeenCalled();
  });

  it("converts to PiP without touching the canvas or the route", () => {
    const spies = installPrepareSpies();

    expect(run({ kind: "pip", tabId: TAB_ID })).toBeNull();
    expect(convertBrowserTabToPip).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: EPIC_ID,
        hostId: TEST_HOST_ID,
        sessionId: "session-1",
        tabId: "browser-tab-1",
        origin: "manual",
      }),
    );
    expect(navigateNested).not.toHaveBeenCalled();
    expect(spies.openInPane).not.toHaveBeenCalled();
  });

  it("toasts a manual PiP failure and stays silent for an agent push", () => {
    installPrepareSpies();

    run({ kind: "pip", tabId: TAB_ID });
    // Asserted rather than optional-chained: a PiP that stopped being
    // requested at all must not read as "stayed silent".
    expect(convertBrowserTabToPip).toHaveBeenCalledOnce();
    vi.mocked(convertBrowserTabToPip).mock.calls[0][0].onError("boom");
    expect(toast.error).toHaveBeenCalledWith("boom");

    vi.mocked(toast.error).mockClear();
    executeTileOpen({
      plan: { kind: "pip", tabId: TAB_ID },
      node: BROWSER_A,
      source: SOURCE,
      store: useEpicCanvasStore.getState(),
      navigateNested,
      epicId: EPIC_ID,
      // A failed auto-PiP leaves the tab reachable in the sidebar; toasting
      // about background automation is the regression this pins (L4).
      pipOrigin: "agent",
      provenance: "automatic",
      adoptHtmlVersion: false,
    });
    expect(convertBrowserTabToPip).toHaveBeenCalledTimes(2);
    vi.mocked(convertBrowserTabToPip).mock.calls[1][0].onError("boom");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("ignores a PiP plan for a node that is not a browser tab", () => {
    installPrepareSpies();

    expect(
      executeTileOpen({
        plan: { kind: "pip", tabId: TAB_ID },
        node: SPEC_A,
        source: SOURCE,
        store: useEpicCanvasStore.getState(),
        navigateNested,
        epicId: EPIC_ID,
        pipOrigin: "manual",
        provenance: "user",
        adoptHtmlVersion: false,
      }),
    ).toBeNull();
    expect(convertBrowserTabToPip).not.toHaveBeenCalled();
  });

  it("opens without a route commit when the tab has no epic", () => {
    const spies = installPrepareSpies();

    expect(
      executeTileOpen({
        plan: {
          kind: "open-in-pane",
          tabId: TAB_ID,
          paneId: "pane-4",
          mode: "permanent",
          index: null,
        },
        node: SPEC_A,
        source: SOURCE,
        store: useEpicCanvasStore.getState(),
        navigateNested,
        epicId: null,
        pipOrigin: "manual",
        provenance: "user",
        adoptHtmlVersion: false,
      }),
    ).toEqual(FOCUS);
    expect(spies.openInPane).toHaveBeenCalledTimes(1);
    expect(navigateNested).not.toHaveBeenCalled();
  });
});

describe("executeTileOpen - whether a person opened the tile", () => {
  /** A real canvas whose one pane shows `SPEC_A`. */
  function seedPane() {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Epic");
    store.openTileInTab(tabId, SPEC_A);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("Expected the tab's canvas.");
    const pane = rootPane(canvas);
    const shown = pane.activeTabId;
    if (shown === null) throw new Error("expected a shown tile");
    return { tabId, paneId: pane.id, shown };
  }

  function openArgs(
    tabId: string,
    paneId: string,
    mode: "permanent" | "background",
    provenance: "user" | "automatic",
  ): Parameters<typeof executeTileOpen>[0] {
    return {
      plan: { kind: "open-in-pane", tabId, paneId, mode, index: null },
      node: BROWSER_A,
      source: SOURCE,
      store: useEpicCanvasStore.getState(),
      navigateNested,
      epicId: EPIC_ID,
      pipOrigin: "manual",
      provenance,
      adoptHtmlVersion: false,
    };
  }

  // Forget an opening an earlier case left behind.
  beforeEach(() => {
    notePersonTileOpening("reset");
    takePersonTileOpening("reset");
  });

  it.each([
    { name: "executeTileOpen", openTile: executeTileOpen },
    {
      name: "executeTileOpenReportingPlacement",
      openTile: (args: Parameters<typeof executeTileOpen>[0]) =>
        executeTileOpenReportingPlacement(args, () => undefined),
    },
  ])("$name notes the instance a person opened", ({ openTile }) => {
    const { tabId, paneId } = seedPane();

    const target = openTile(openArgs(tabId, paneId, "permanent", "user"));

    const opened = target?.tileInstanceId;
    if (opened === undefined) throw new Error("expected an opened instance");
    expect(takePersonTileOpening(opened)).toBe(true);
  });

  it("notes nothing for an automatic open", () => {
    const { tabId, paneId } = seedPane();

    const target = executeTileOpen(
      openArgs(tabId, paneId, "permanent", "automatic"),
    );

    const opened = target?.tileInstanceId;
    if (opened === undefined) throw new Error("expected an opened instance");
    expect(takePersonTileOpening(opened)).toBe(false);
  });

  it("does not note the tile the person stays on for a background open", () => {
    const { tabId, paneId, shown } = seedPane();

    executeTileOpen(openArgs(tabId, paneId, "background", "user"));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("Expected the tab's canvas.");
    const pane = rootPane(canvas);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.activeTabId).toBe(shown);
    expect(takePersonTileOpening(shown)).toBe(false);
  });
});
