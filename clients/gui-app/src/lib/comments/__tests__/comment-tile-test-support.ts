import { createMemoryHistory } from "@tanstack/react-router";
import { registerCommentEditor } from "@/lib/comments/comment-editor-registry";
import { navigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";

/** The one pane {@link showTiles} puts in a view. */
export const TEST_PANE_ID = "comment-test-pane";

/** One pane holding these tiles, with `front` as the one the person is at. */
export function canvasOfTiles(
  tileInstanceIds: readonly string[],
  front: string,
): EpicCanvasState {
  return {
    root: {
      kind: "pane",
      id: TEST_PANE_ID,
      tabInstanceIds: [...tileInstanceIds],
      activeTabId: front,
      previewTabId: null,
      activationHistory: [],
    },
    activePaneId: TEST_PANE_ID,
    tilesByInstanceId: Object.fromEntries(
      tileInstanceIds.map((instanceId) => [
        instanceId,
        {
          id: instanceId,
          instanceId,
          type: "spec",
          name: instanceId,
          hostId: "host-test",
        },
      ]),
    ),
    sizesByGroupId: {},
  };
}

/** Gives the view these tiles in the real canvas store. */
export function showTiles(
  viewTabId: string,
  tileInstanceIds: readonly string[],
  front: string,
): void {
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [viewTabId]: canvasOfTiles(tileInstanceIds, front),
    },
  }));
}

export function putTileInFront(
  viewTabId: string,
  tileInstanceId: string,
): void {
  showTiles(viewTabId, [tileInstanceId], tileInstanceId);
}

/** A surface of an artifact, on screen in a tile, whose places `reveal` shows. */
export function registerShownSurface(
  place: {
    readonly epicId: string;
    readonly artifactId: string;
    readonly tileInstanceId: string;
  },
  reveal: (threadId: string) => boolean,
): void {
  registerCommentEditor({
    ...place,
    isActive: true,
    isOnScreen: true,
    reveal,
  });
}

/** The person goes to a tile of {@link showTiles}'s pane, as a click does. */
export function personChoosesTile(
  epicId: string,
  viewTabId: string,
  tileInstanceId: string,
): void {
  navigateNestedFocus(
    {
      history: createMemoryHistory(),
      navigate: () => Promise.resolve(),
      getLocation: () => ({ pathname: "/", search: {} }),
    },
    { epicId, tabId: viewTabId },
    () =>
      useEpicCanvasStore
        .getState()
        .prepareSetActiveTileTabFocusTarget(
          viewTabId,
          TEST_PANE_ID,
          tileInstanceId,
        ),
    "user",
  );
}
