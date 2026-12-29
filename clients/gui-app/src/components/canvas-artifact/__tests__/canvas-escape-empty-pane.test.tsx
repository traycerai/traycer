// Whom Escape is for. A canvas in a split's other pane, or behind another tab
// of its own, must not take the key for its box or its pick. While no tile is
// active, as for a person with no role in the task, it is for the tab in front
// in the pane in use. The real TabGroupView says which tile is active, the real
// TileFindScope registers it, and the real selection provider and comment box
// hear the key.
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { use, type ReactNode } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { composerEditorAt } from "@/components/comments/__tests__/comment-submit-test-support";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { EpicCanvasTileRef, TilePane } from "@/stores/epics/canvas/types";
import { useTileFindStore } from "@/stores/tile-find";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import { quotedSelection } from "./canvas-edit-test-support";

vi.mock("@/components/epic-canvas/renderers/epic-node-tile", async () => {
  const { TileFindScope } =
    await import("@/components/epic-canvas/tile-find/tile-find-scope");
  const { CanvasSelectionProvider } =
    await import("../canvas-selection-provider");
  // As `renderTile` wraps a canvas: the scope around what draws its comments.
  return {
    EpicNodeTile: (props: {
      readonly node: EpicCanvasTileRef;
      readonly viewTabId: string;
      readonly tileId: string;
      readonly epicId: string;
      readonly isActive: boolean;
    }) => (
      <TileFindScope {...props}>
        {props.node.type !== "canvas" ? null : (
          <CanvasSelectionProvider
            draftOwner={props.node.instanceId}
            epicId={props.epicId}
            artifactId={props.node.id}
            artifactTitle="Canvas"
            artifactType="canvas"
            hostId="host-A"
            viewTabId={props.viewTabId}
          >
            <CanvasStandIn />
          </CanvasSelectionProvider>
        )}
      </TileFindScope>
    ),
  };
});
vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("../canvas-comments", () => ({
  CanvasCommentIndex: () => null,
}));
// A tile is active only for a person with a role in the task.
const person = vi.hoisted((): { role: "owner" | null } => ({ role: "owner" }));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifact: (id: string) => ({ id }),
  useEpicPermissionRole: () => person.role,
}));

const EPIC_ID = "epic-escape";
const TAB_ID = "view-escape";
const CANVAS: EpicCanvasTileRef = {
  id: "canvas-1",
  instanceId: "inst-canvas",
  type: "canvas",
  name: "Canvas",
  hostId: "host-A",
};
/** A second tab of the canvas's pane, behind it until it is pressed. */
const OTHER: EpicCanvasTileRef = {
  ...CANVAS,
  id: "spec-1",
  instanceId: "inst-other",
  type: "spec",
  name: "Other",
};

/** The canvas's own part in a comment: a press on blank canvas and its box. */
function CanvasStandIn() {
  const events = use(CanvasFrameEventsContext);
  return (
    <>
      <button
        type="button"
        onClick={() =>
          events?.onPaneComment?.({
            canvas: { x: 1, y: 2 },
            page: "page",
            on: null,
          })
        }
      >
        Pin a comment
      </button>
      {events?.renderCommentDraft?.(STILL_COMMENT_SURFACE)}
    </>
  );
}

function pane(id: string, tiles: ReadonlyArray<EpicCanvasTileRef>): TilePane {
  return {
    kind: "pane",
    id,
    tabInstanceIds: tiles.map((tile) => tile.instanceId),
    activeTabId: tiles.at(0)?.instanceId ?? null,
    previewTabId: null,
    activationHistory: tiles.map((tile) => tile.instanceId),
  };
}

function Split(): ReactNode {
  const root = useEpicCanvasStore((state) => state.canvasByTabId[TAB_ID]?.root);
  if (root?.kind !== "group") return null;
  return root.children.map((child) =>
    child.kind === "pane" ? (
      <section key={child.id} data-testid={child.id}>
        <TabGroupView epicId={EPIC_ID} tabId={TAB_ID} pane={child} />
      </section>
    ) : null,
  );
}

/** The canvas in one pane and nothing in the other, the canvas's in use. */
function renderSplit(): void {
  useEpicCanvasStore.setState({
    tabsById: {
      [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Task" },
    },
    canvasByTabId: {
      [TAB_ID]: {
        activePaneId: "pane-canvas",
        root: {
          kind: "group",
          id: "split",
          direction: "horizontal",
          children: [
            pane("pane-canvas", [CANVAS, OTHER]),
            pane("pane-empty", []),
          ],
        },
        tilesByInstanceId: {
          [CANVAS.instanceId]: CANVAS,
          [OTHER.instanceId]: OTHER,
        },
        sizesByGroupId: { split: [0.5, 0.5] },
      },
    },
  });
  const session = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  session.store.setState({
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
  });
  onTestFinished(() => {
    cleanup();
    session.dispose();
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={session}>
          <PaneVisibilityContext.Provider value>
            <Split />
          </PaneVisibilityContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** Makes that pane the one in use. */
function moveTo(paneId: string): void {
  act(() => useEpicCanvasStore.getState().setActiveTilePane(TAB_ID, paneId));
}

function bringToFront(tile: EpicCanvasTileRef): void {
  fireEvent.click(screen.getByTestId(`tab-item-${tile.instanceId}`));
}

/** Whether nothing took the key for itself. */
const escapeGoesOn = (): boolean =>
  fireEvent.keyDown(document.body, { key: "Escape" });

/** A comment on the canvas with words typed into its box. */
function writeComment(): void {
  fireEvent.click(screen.getByRole("button", { name: "Pin a comment" }));
  act(() => {
    composerEditorAt(0).commands.insertContent("half a thought");
  });
}

function answerDiscardQuestion(discard: boolean) {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);
  onTestFinished(() => confirm.mockRestore());
  return confirm;
}

afterEach(() => {
  cleanup();
  useAnchoredDraftStore.getState().clearDrafts();
  useCanvasSelectionStore.getState().clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTileFindStore.getState().setOwnerBlocker(null);
  person.role = "owner";
});

describe("Escape in a split with the canvas beside an empty pane", () => {
  it.each([
    { who: "with a role", role: "owner", activeTile: CANVAS.instanceId },
    { who: "with no role", role: null, activeTile: undefined },
  ] as const)(
    "leaves the box and its words while the empty pane is in use, and is for the box again back on the canvas, for a person $who",
    ({ role, activeTile }) => {
      person.role = role;
      renderSplit();
      writeComment();
      const confirm = answerDiscardQuestion(false);
      expect(useTileFindStore.getState().activeOwner?.tileInstanceId).toBe(
        activeTile,
      );
      moveTo("pane-empty");
      expect(useTileFindStore.getState().activeOwner).toBeNull();

      expect(escapeGoesOn()).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(composerEditorAt(0).getText()).toBe("half a thought");

      moveTo("pane-canvas");

      expect(escapeGoesOn()).toBe(false);
      expect(confirm).toHaveBeenCalledOnce();
    },
  );

  it("leaves an element picked on the canvas", () => {
    renderSplit();
    const picked = {
      ...quotedSelection("Hello big world", 6, 9, {
        tid: "t",
        tagName: "p",
        marker: 0,
      }),
      artifactId: CANVAS.id,
    };
    act(() => useCanvasSelectionStore.getState().select(picked));
    moveTo("pane-empty");

    expect(escapeGoesOn()).toBe(true);
    expect(useCanvasSelectionStore.getState().selection).toEqual(picked);

    moveTo("pane-canvas");

    expect(escapeGoesOn()).toBe(false);
    expect(useCanvasSelectionStore.getState().selection).toBeNull();
  });

  it.each([
    { who: "a person with a role", role: "owner", overlay: false },
    { who: "a person with no role", role: null, overlay: false },
    {
      who: "a person with a role, under an overlay",
      role: "owner",
      overlay: true,
    },
  ] as const)(
    "is not for a canvas behind another tab of its pane: $who",
    ({ role, overlay }) => {
      person.role = role;
      renderSplit();
      writeComment();
      const confirm = answerDiscardQuestion(false);
      bringToFront(OTHER);
      if (overlay)
        act(() =>
          useTileFindStore
            .getState()
            .setOwnerBlocker({ reason: "app-dialog", ownerId: "overlay" }),
        );

      expect(escapeGoesOn()).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(composerEditorAt(0).getText()).toBe("half a thought");

      bringToFront(CANVAS);

      expect(escapeGoesOn()).toBe(false);
      expect(confirm).toHaveBeenCalledOnce();
    },
  );

  it("is for the box with the keys flagged as an overlay's, which leaves no tile active", () => {
    renderSplit();
    writeComment();
    const confirm = answerDiscardQuestion(false);
    act(() =>
      useTileFindStore
        .getState()
        .setOwnerBlocker({ reason: "app-dialog", ownerId: "overlay" }),
    );

    escapeGoesOn();

    expect(confirm).toHaveBeenCalledOnce();
  });
});
