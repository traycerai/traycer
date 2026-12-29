/**
 * The task drawer opened for a comment thread, over the real canvas and tabs
 * stores. On a phone: the empty pane's drawer while the task shows no tile, the
 * tile's own drawer once it does. In a side-by-side view: its one drawer.
 */
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileEmptyPaneLevel2 } from "@/components/epic-canvas/mobile/mobile-empty-pane-level2";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { SideBySideTaskPanelDrawer } from "@/components/epic-canvas/mobile/side-by-side-task-panel-drawer";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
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
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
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

function focusTask(viewTabId: string): void {
  const ref = { kind: "epic" as const, id: viewTabId };
  const layout = {
    ...emptyTabStripLayout(),
    items: [{ kind: "tab" as const, id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    activationHistory: [ref],
  };
  act(() => {
    useTabsStore.setState({
      ...layout,
      stripOrder: flattenLayoutRefs(layout),
    });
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
    { epicId: EPIC_ID, artifactId: tile.id, viewTabId: tabId, usesModal: true },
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

const drawer = () => screen.queryByTestId("mobile-task-panel-drawer");

beforeEach(() => {
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  focusTask(tabId);
});

afterEach(() => {
  cleanup();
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

  it("closes over a tile that comes when it was opened for no thread", () => {
    render(<Task>{null}</Task>);
    act(() => useMobileTaskPanelStore.getState().setOpen(tabId, true));
    expect(drawer()).not.toBeNull();

    show(X);

    expect(drawer()).toBeNull();
  });
});

describe("a side-by-side view's drawer for a comment thread", () => {
  it("stays closed when the task, still in front, rejoins the view", () => {
    show(X);
    const view = render(<SideBySide shown />);
    act(() => openThreadOf(X));
    expect(drawer()).not.toBeNull();

    view.rerender(<SideBySide shown={false} />);
    view.rerender(<SideBySide shown />);

    expect(drawer()).toBeNull();
  });
});
