/**
 * The task drawer opened for a comment thread, over the real canvas and tabs
 * stores. On a phone: the empty pane's drawer while the task shows no tile, the
 * tile's own drawer once it does. In a side-by-side view: its one drawer. The
 * phone's window is narrow; the side-by-side view's is wide, its task in a
 * split. Where a phone shows two tiles, each has its own drawer.
 */
import { StrictMode, use, useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileEmptyPaneLevel2 } from "@/components/epic-canvas/mobile/mobile-empty-pane-level2";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { SideBySideTaskPanelDrawer } from "@/components/epic-canvas/mobile/side-by-side-task-panel-drawer";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import { clearCommentEditorRegistryForTests } from "@/lib/comments/comment-editor-registry";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useActiveEpicArtifactId } from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvas, useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  emptyTabStripLayout,
  flattenLayoutRefs,
  tabItemId,
  type StripItem,
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { useEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
}));

const viewport = vi.hoisted(() => ({ twoTilesFit: false }));

vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-mobile-layout-form")
  >()),
  readMobileTwoTilesFit: () => viewport.twoTilesFit,
}));

// The panel says whose drawer it is in: the second tile's drawer names its
// slot to what it holds, the first's names none.
vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskPanel: () => null,
  TaskPanelLoading: () => (
    <span
      data-testid={`drawer-of-${use(MobileTileOpenTargetContext)?.slot ?? "primary"}`}
    />
  ),
}));

const EPIC_ID = "drawer-comment-link-task";

type Kind = "html" | "canvas" | "spec" | "file";

function tileOf(id: string, instanceId: string, type: Kind): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id,
    instanceId,
    type,
    name: id,
    hostId: "host-test",
  });
}

const X = tileOf("artifact-x", "tile-x", "spec");
const Y = tileOf("artifact-y", "tile-y", "spec");
const Z = tileOf("artifact-z", "tile-z", "spec");

let tabId = "";

function showStripItem(
  item: StripItem,
  ref: { readonly kind: "epic"; readonly id: string },
): void {
  const layout = {
    ...emptyTabStripLayout(),
    items: [item],
    activeItemId: item.id,
    activationHistory: [ref],
  };
  act(() => {
    useTabsStore.setState({
      ...layout,
      stripOrder: flattenLayoutRefs(layout),
    });
  });
}

function focusTask(viewTabId: string): void {
  const ref = { kind: "epic" as const, id: viewTabId };
  showStripItem({ kind: "tab", id: tabItemId(ref), ref }, ref);
}

/** The task in front, beside another task in a side-by-side view. */
function splitTask(): void {
  const ref = { kind: "epic" as const, id: tabId };
  showStripItem(
    {
      kind: "split",
      id: "split-1",
      left: { kind: "tab", ref },
      right: { kind: "tab", ref: { kind: "epic", id: "another-task-tab" } },
      focusedSide: "left",
      routeBackingSide: "left",
      leftRatio: 0.5,
    },
    ref,
  );
}

function resizeWindow(width: number): void {
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
}

/** Puts the tile on screen, as an open of it does. */
function show(tile: EpicCanvasTileRef): void {
  act(() => {
    useEpicCanvasStore.getState().openTileInTab(tabId, tile);
  });
}

/** A second tile of an artifact that already has one, in front. */
function showSecondTileOf(first: EpicCanvasTileRef, instanceId: string): void {
  act(() => {
    useEpicCanvasStore.setState((state) => {
      const canvas = state.canvasByTabId[tabId];
      const root = canvas?.root;
      if (canvas === undefined || root?.kind !== "pane")
        throw new Error("expected one pane");
      return {
        canvasByTabId: {
          ...state.canvasByTabId,
          [tabId]: {
            ...canvas,
            root: {
              ...root,
              tabInstanceIds: [...root.tabInstanceIds, instanceId],
              activeTabId: instanceId,
            },
            tilesByInstanceId: {
              ...canvas.tilesByInstanceId,
              [instanceId]: { ...first, instanceId },
            },
          },
        },
      };
    });
  });
}

function openThreadOf(tile: EpicCanvasTileRef): void {
  openCommentThread(
    {
      epicId: EPIC_ID,
      artifactId: tile.id,
      viewTabId: tabId,
      tileInstanceId: tile.instanceId,
      usesModal: true,
    },
    "thread-1",
  );
}

/** What a link to a thread does once its artifact is the active one. */
function Link(props: { readonly tile: EpicCanvasTileRef }): null {
  const { tile } = props;
  const active = useActiveEpicArtifactId(tabId);
  useEffect(() => {
    if (active === tile.id) openThreadOf(tile);
  }, [active, tile]);
  return null;
}

function TaskView(): ReactNode {
  const front = selectMobileTile(useEpicCanvas(tabId));
  if (front === null) {
    return (
      <MobileEmptyPaneLevel2 epicId={EPIC_ID} tabId={tabId}>
        {null}
      </MobileEmptyPaneLevel2>
    );
  }
  return (
    <div>
      <MobileTaskPanelDrawer
        epicId={EPIC_ID}
        tabId={tabId}
        slot="primary"
        frontInstanceId={front.ref.instanceId}
        frontChat={null}
      />
    </div>
  );
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <EpicViewTabContext value={tabId}>{props.children}</EpicViewTabContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function Task(props: { readonly children: ReactNode }): ReactNode {
  return (
    <Providers>
      {props.children}
      <TaskView />
    </Providers>
  );
}

function SideBySide(props: { readonly shown: boolean }): ReactNode {
  return (
    <Providers>
      {props.shown ? (
        <SideBySideTaskPanelDrawer
          epicId={EPIC_ID}
          tabId={tabId}
          container={document.body}
          side="left"
        />
      ) : null}
    </Providers>
  );
}

/** The phone's view, drawn only while the window is narrow, as the app does. */
function PhoneApp(): ReactNode {
  const mobile = useIsMobileViewport();
  return <Providers>{mobile ? <TaskView /> : null}</Providers>;
}

/** The side-by-side view's drawer, drawn only while the task is in a split. */
function SplitApp(): ReactNode {
  return <SideBySide shown={useEpicTabInTopLevelSplit(tabId)} />;
}

/** A phone's tiles, each with its drawer; the second only while it fits. */
function TwoTileView(props: { readonly split: boolean }): ReactNode {
  const canvas = useEpicCanvas(tabId);
  const held = useEpicCanvasStore(
    (state) => state.mobileSecondaryTileByTabId[tabId],
  );
  const front = selectMobileTile(canvas);
  const second = selectMobileSecondaryTile(canvas, held, front);
  return (
    <Providers>
      <MobileTaskPanelDrawer
        epicId={EPIC_ID}
        tabId={tabId}
        slot="primary"
        frontInstanceId={front?.ref.instanceId ?? null}
        frontChat={null}
      />
      {props.split ? (
        <MobileTaskPanelDrawer
          epicId={EPIC_ID}
          tabId={tabId}
          slot="secondary"
          frontInstanceId={second?.ref.instanceId ?? null}
          frontChat={null}
        />
      ) : null}
    </Providers>
  );
}

const drawer = () => screen.queryByTestId("mobile-task-panel-drawer");
const drawerOf = (slot: "primary" | "secondary") =>
  screen.queryByTestId(`drawer-of-${slot}`);

const originalWidth = window.innerWidth;

beforeEach(() => {
  viewport.twoTilesFit = false;
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  focusTask(tabId);
});

afterEach(() => {
  cleanup();
  window.innerWidth = originalWidth;
  clearCommentEditorRegistryForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useCommentThreadsStore.setState(
    useCommentThreadsStore.getInitialState(),
    true,
  );
  useMobileTaskPanelStore.setState(
    useMobileTaskPanelStore.getInitialState(),
    true,
  );
});

describe("the phone's drawer for a comment thread", () => {
  beforeEach(() => {
    window.innerWidth = 390;
  });

  it.each(["html", "canvas", "spec", "file"] as const)(
    "stays open when the %s tile comes and the link then opens it, in Strict Mode",
    (kind) => {
      const tile = tileOf("linked", "linked-tile", kind);
      render(
        <StrictMode>
          <Task>
            <Link tile={tile} />
          </Task>
        </StrictMode>,
      );
      expect(drawer()).toBeNull();

      show(tile);

      expect(drawer()).not.toBeNull();
    },
  );

  it.each(["html", "canvas", "spec", "file"] as const)(
    "stays open when it was opened before the %s tile came",
    (kind) => {
      const tile = tileOf("linked", "linked-tile", kind);
      render(<Task>{null}</Task>);
      act(() => openThreadOf(tile));

      show(tile);

      expect(drawer()).not.toBeNull();
    },
  );

  it("stays open when its tile takes the place of another in front", () => {
    show(Y);
    render(<Task>{null}</Task>);
    act(() => openThreadOf(X));

    show(X);

    expect(drawer()).not.toBeNull();
  });

  it.each([
    { comes: "another artifact's tile", next: () => show(Y) },
    {
      comes: "another tile of the same artifact",
      next: () => showSecondTileOf(X, "tile-x2"),
    },
  ])("closes when, over its own tile, $comes comes", ({ next }) => {
    show(X);
    render(<Task>{null}</Task>);
    act(() => openThreadOf(X));
    expect(drawer()).not.toBeNull();

    next();

    expect(drawer()).toBeNull();
  });

  it("closes when a third tile comes first, and stays closed when its own follows", () => {
    show(Y);
    render(<Task>{null}</Task>);
    act(() => openThreadOf(X));

    show(Z);
    expect(drawer()).toBeNull();
    show(X);

    expect(drawer()).toBeNull();
  });

  it("closes when the person goes to another task, and stays closed when they return", () => {
    show(X);
    render(<Task>{null}</Task>);
    act(() => openThreadOf(X));
    expect(drawer()).not.toBeNull();

    focusTask("another-task-tab");
    expect(drawer()).toBeNull();
    focusTask(tabId);

    expect(drawer()).toBeNull();
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
  });

  it("stays closed when the window is widened and narrow again", () => {
    show(X);
    render(<PhoneApp />);
    act(() => openThreadOf(X));
    expect(drawer()).not.toBeNull();

    resizeWindow(1280);
    expect(drawer()).toBeNull();
    resizeWindow(390);

    expect(drawer()).toBeNull();
  });

  it("closes over a tile that comes when it was opened for no thread", () => {
    render(<Task>{null}</Task>);
    act(() => useMobileTaskPanelStore.getState().setOpen(tabId, true));
    expect(drawer()).not.toBeNull();

    show(X);

    expect(drawer()).toBeNull();
  });
});

describe("the drawers of a phone's two tiles for a comment thread", () => {
  beforeEach(() => {
    window.innerWidth = 390;
    viewport.twoTilesFit = true;
    show(Y);
    show(X);
    act(() => {
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
        instanceId: Y.instanceId,
        transient: false,
      });
    });
  });

  it("opens the second tile's drawer for a thread of its artifact", () => {
    render(<TwoTileView split />);

    act(() => openThreadOf(Y));

    expect(drawerOf("secondary")).not.toBeNull();
    expect(drawerOf("primary")).toBeNull();
  });

  it("keeps the second tile's drawer open when first drawn with its thread open, in Strict Mode", () => {
    act(() => openThreadOf(Y));

    render(
      <StrictMode>
        <TwoTileView split />
      </StrictMode>,
    );

    expect(drawerOf("secondary")).not.toBeNull();
  });

  it("brings the first tile's drawer for its thread while the second's is open", () => {
    render(<TwoTileView split />);
    act(() => openThreadOf(Y));

    act(() => openThreadOf(X));

    expect(drawerOf("primary")).not.toBeNull();
    expect(drawerOf("secondary")).toBeNull();
  });

  it("closes the second tile's drawer for good once that tile leaves the screen", () => {
    const view = render(<TwoTileView split />);
    act(() => openThreadOf(Y));
    expect(drawerOf("secondary")).not.toBeNull();

    viewport.twoTilesFit = false;
    view.rerender(<TwoTileView split={false} />);
    expect(drawer()).toBeNull();
    act(() => useMobileTaskPanelStore.getState().setOpen(tabId, true));

    expect(drawerOf("primary")).not.toBeNull();
  });

  it("opens the first tile's drawer for the second's thread where only one tile fits", () => {
    viewport.twoTilesFit = false;
    render(<TwoTileView split={false} />);

    act(() => openThreadOf(Y));

    expect(drawerOf("primary")).not.toBeNull();
  });
});

describe("a side-by-side view's drawer for a comment thread", () => {
  beforeEach(() => {
    window.innerWidth = 1280;
    splitTask();
  });

  it("stays closed when the task, still in front, leaves the split and joins it again", () => {
    show(X);
    render(<SplitApp />);
    act(() => openThreadOf(X));
    expect(drawer()).not.toBeNull();

    focusTask(tabId);
    expect(drawer()).toBeNull();
    splitTask();

    expect(drawer()).toBeNull();
  });

  it("stays open when it is drawn again while the task stays in the split", () => {
    show(X);
    const view = render(<SideBySide shown />);
    act(() => openThreadOf(X));
    expect(drawer()).not.toBeNull();

    view.rerender(<SideBySide shown={false} />);
    view.rerender(<SideBySide shown />);

    expect(drawer()).not.toBeNull();
  });
});

describe("a drawer first drawn with a link's thread already open, in Strict Mode", () => {
  it.each([
    {
      drawnAs: "a phone's tile drawer",
      arrange: () => {
        window.innerWidth = 390;
      },
      view: () => <Task>{null}</Task>,
    },
    {
      drawnAs: "a side-by-side view's drawer",
      arrange: () => {
        window.innerWidth = 1280;
        splitTask();
      },
      view: () => <SideBySide shown />,
    },
  ])("is open as $drawnAs", ({ arrange, view }) => {
    arrange();
    show(X);
    act(() => openThreadOf(X));

    render(<StrictMode>{view()}</StrictMode>);

    expect(drawer()).not.toBeNull();
  });
});
