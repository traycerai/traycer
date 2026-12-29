import { useShallow } from "zustand/react/shallow";
import {
  tileMatchesRef,
  type TileIdentity,
} from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  collectPanes,
  findPaneById,
  resolveActivePaneTab,
} from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import {
  selectHostActiveSurfaceRefs,
  selectHostFocusedRef,
} from "@/stores/tabs/selectors";
import { useTabsStore, type TabsStoreState } from "@/stores/tabs/store";

/** The tile a chat is showing in, for a chat that is on screen. */
export interface AgentOnScreen {
  readonly instanceId: string;
  /** The tile is in the focused pane of the focused task. */
  readonly focused: boolean;
}

type TaskPresence = "focused" | "visible" | "hidden";

/**
 * Whether a task's canvas is in front: the focused task, its split partner
 * (both are showing), or neither.
 */
function taskPresence(state: TabsStoreState, tabId: string): TaskPresence {
  if (selectHostFocusedRef(state)?.id === tabId) return "focused";
  return selectHostActiveSurfaceRefs(state).some((ref) => ref.id === tabId)
    ? "visible"
    : "hidden";
}

/**
 * The tile `node` shows in, when it is the visible tab of a pane of a task
 * that is in front. A chat can have more than one open view, so check the
 * focused pane first and only consider the tab each pane is showing.
 */
function onScreenTileOf(
  canvas: EpicCanvasState,
  node: TileIdentity,
  presence: Exclude<TaskPresence, "hidden">,
): AgentOnScreen | null {
  const focused =
    canvas.activePaneId === null
      ? null
      : findPaneById(canvas.root, canvas.activePaneId);
  const panes = collectPanes(canvas.root);
  const ordered =
    focused === null
      ? panes
      : [focused, ...panes.filter((pane) => pane !== focused)];
  for (const pane of ordered) {
    const instanceId = resolveActivePaneTab(
      pane.activeTabId,
      pane.tabInstanceIds,
    );
    if (instanceId === null) continue;
    const ref = canvas.tilesByInstanceId[instanceId];
    if (ref !== undefined && tileMatchesRef(ref, node)) {
      return {
        instanceId,
        focused: presence === "focused" && pane === focused,
      };
    }
  }
  return null;
}

/** Where the chat `node` is showing on `tabId`'s task, or `null` off screen. */
export function useAgentOnScreen(
  tabId: string,
  node: TileIdentity,
): AgentOnScreen | null {
  const presence = useTabsStore((state) => taskPresence(state, tabId));
  return useEpicCanvasStore(
    useShallow((state) => {
      const canvas = state.canvasByTabId[tabId];
      if (presence === "hidden" || canvas === undefined) return null;
      return onScreenTileOf(canvas, node, presence);
    }),
  );
}
