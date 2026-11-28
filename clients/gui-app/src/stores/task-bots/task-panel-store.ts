import { create } from "zustand";
import type { LeftPanelId } from "@/lib/left-panel-ids";

/** The panel's six tabs, in their order. */
export const TASK_PANEL_TABS = [
  "bots",
  "artifacts",
  "skills",
  "threads",
  "changes",
  "open",
] as const;

export type TaskPanelTab = (typeof TASK_PANEL_TABS)[number];

/** What the panel shows: a tab, or one of the bodies its More menu opens. */
export type TaskPanelView = TaskPanelTab | "comments" | "sharing";

export type TaskThreadFilter = "mine" | "all";

interface TaskPanelState {
  readonly viewByTabId: Readonly<Record<string, TaskPanelView>>;
  /** A view asked for a task before its view tab existed, applied once it mounts. */
  readonly pendingViewByEpicId: Readonly<Record<string, TaskPanelView>>;
  readonly threadFilter: TaskThreadFilter;
  readonly showView: (tabId: string, view: TaskPanelView) => void;
  readonly requestView: (epicId: string, view: TaskPanelView) => void;
  /** The pending view for `epicId`, cleared as it is read. */
  readonly takePendingView: (epicId: string) => TaskPanelView | null;
  readonly setThreadFilter: (filter: TaskThreadFilter) => void;
}

const DEFAULT_VIEW: TaskPanelView = "bots";

export const useTaskPanelStore = create<TaskPanelState>()((set, get) => ({
  viewByTabId: {},
  pendingViewByEpicId: {},
  threadFilter: "mine",
  showView: (tabId, view) => {
    set((state) => {
      if (state.viewByTabId[tabId] === view) return state;
      return { viewByTabId: { ...state.viewByTabId, [tabId]: view } };
    });
  },
  requestView: (epicId, view) => {
    set((state) => ({
      pendingViewByEpicId: { ...state.pendingViewByEpicId, [epicId]: view },
    }));
  },
  takePendingView: (epicId) => {
    const pending = get().pendingViewByEpicId;
    if (!Object.hasOwn(pending, epicId)) return null;
    const view = pending[epicId];
    set((state) => {
      const next = { ...state.pendingViewByEpicId };
      delete next[epicId];
      return { pendingViewByEpicId: next };
    });
    return view;
  },
  setThreadFilter: (filter) => {
    set({ threadFilter: filter });
  },
}));

export function useTaskPanelView(tabId: string): TaskPanelView {
  return useTaskPanelStore((state) => state.viewByTabId[tabId] ?? DEFAULT_VIEW);
}

/**
 * The panel view that shows what a sidebar panel used to: callers that reveal
 * a panel (a comment thread, a tile's "reveal in sidebar") keep landing on the
 * same content. The file tree has no place in the panel, so it moves nothing.
 */
function viewForLeftPanel(panelId: LeftPanelId): TaskPanelView | null {
  switch (panelId) {
    case "chats":
      return "bots";
    case "artifacts":
      return "artifacts";
    case "git-diff":
    case "pull-requests":
      return "changes";
    case "terminals":
    case "browsers":
    case "simulators":
      return "open";
    case "comments":
      return "comments";
    case "sharing":
      return "sharing";
    case "file-tree":
      return null;
  }
}

export function showTaskPanelViewForLeftPanel(
  tabId: string,
  panelId: LeftPanelId,
): void {
  const view = viewForLeftPanel(panelId);
  if (view === null) return;
  useTaskPanelStore.getState().showView(tabId, view);
}
