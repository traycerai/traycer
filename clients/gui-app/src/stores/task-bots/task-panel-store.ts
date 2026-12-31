import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { RailPanelId } from "@/lib/left-panel-ids";

/**
 * What a control asks the task's panel to show. The desktop column and the
 * phone's drawer each show it as a rail panel (`railPanelForTaskPanelView`,
 * `drawerPanelForTaskPanelView`).
 */
export type TaskPanelView =
  | "bots"
  | "artifacts"
  | "changes"
  | "open"
  | "files"
  | "comments"
  | "sharing";

export type TaskThreadFilter = "mine" | "all";

/**
 * A view asked for, with the threads filter (My threads or All threads) Bots
 * needs for it; null keeps the tab's.
 */
export interface TaskPanelRequest {
  readonly view: TaskPanelView;
  readonly threadFilter: TaskThreadFilter | null;
}

interface TaskPanelState {
  /** A view asked for a task before its view tab existed, applied once it mounts. */
  readonly pendingViewByEpicId: Readonly<Record<string, TaskPanelRequest>>;
  /** Each view tab keeps its own choice of which threads and workers to list. */
  readonly showWorkersByTabId: Readonly<Record<string, boolean>>;
  readonly threadFilterByTabId: Readonly<Record<string, TaskThreadFilter>>;
  /**
   * How many times each view tab was asked to clear Bots' search, so a
   * control that opens the list (not a search's results) can say so.
   */
  readonly searchClearsByTabId: Readonly<Record<string, number>>;
  readonly requestView: (epicId: string, request: TaskPanelRequest) => void;
  /** The pending request for `epicId`, cleared as it is read. */
  readonly takePendingView: (epicId: string) => TaskPanelRequest | null;
  readonly setShowWorkers: (tabId: string, show: boolean) => void;
  readonly setThreadFilter: (tabId: string, filter: TaskThreadFilter) => void;
  readonly clearSearch: (tabId: string) => void;
}

const DEFAULT_THREAD_FILTER: TaskThreadFilter = "mine";

export const useTaskPanelStore = create<TaskPanelState>()((set, get) => ({
  pendingViewByEpicId: {},
  threadFilterByTabId: {},
  showWorkersByTabId: {},
  searchClearsByTabId: {},
  requestView: (epicId, request) => {
    set((state) => ({
      pendingViewByEpicId: { ...state.pendingViewByEpicId, [epicId]: request },
    }));
  },
  takePendingView: (epicId) => {
    const pending = get().pendingViewByEpicId;
    if (!Object.hasOwn(pending, epicId)) return null;
    const request = pending[epicId];
    set((state) => {
      const next = { ...state.pendingViewByEpicId };
      delete next[epicId];
      return { pendingViewByEpicId: next };
    });
    return request;
  },
  setShowWorkers: (tabId, show) => {
    set((state) => {
      if (state.showWorkersByTabId[tabId] === show) return state;
      return {
        showWorkersByTabId: { ...state.showWorkersByTabId, [tabId]: show },
      };
    });
  },
  setThreadFilter: (tabId, filter) => {
    set((state) => {
      if (state.threadFilterByTabId[tabId] === filter) return state;
      return {
        threadFilterByTabId: { ...state.threadFilterByTabId, [tabId]: filter },
      };
    });
  },
  clearSearch: (tabId) => {
    set((state) => ({
      searchClearsByTabId: {
        ...state.searchClearsByTabId,
        [tabId]: (state.searchClearsByTabId[tabId] ?? 0) + 1,
      },
    }));
  },
}));

export function useTaskThreadFilter(tabId: string): TaskThreadFilter {
  return useTaskPanelStore(
    (state) => state.threadFilterByTabId[tabId] ?? DEFAULT_THREAD_FILTER,
  );
}

export function useTaskBotsFilters(tabId: string) {
  return useTaskPanelStore(
    useShallow((state) => ({
      threadFilter: state.threadFilterByTabId[tabId] ?? DEFAULT_THREAD_FILTER,
      showWorkers: state.showWorkersByTabId[tabId] ?? false,
    })),
  );
}

/**
 * The rail panels that show a panel view on desktop, in order of preference:
 * Changes is Git Diff's stack, and Open starts at Terminals.
 */
const RAIL_PANELS_FOR_VIEW: Readonly<
  Record<TaskPanelView, readonly [RailPanelId, ...RailPanelId[]]>
> = {
  bots: ["bots"],
  artifacts: ["artifacts"],
  changes: ["git-diff", "pull-requests"],
  open: ["terminals", "browsers", "simulators"],
  files: ["file-tree"],
  comments: ["comments"],
  sharing: ["sharing"],
};

/**
 * The rail panel a desktop column opens for `view`: the first that the
 * person has not switched off, or null when every one is off.
 */
export function railPanelForTaskPanelView(
  view: TaskPanelView,
  switchedOff: (panelId: RailPanelId) => boolean,
): RailPanelId | null {
  return (
    RAIL_PANELS_FOR_VIEW[view].find((panelId) => !switchedOff(panelId)) ?? null
  );
}

/**
 * The panel the phone's drawer shows for `view`. The drawer lists every rail
 * panel, those switched off under its More, so it takes the first.
 */
export function drawerPanelForTaskPanelView(view: TaskPanelView): RailPanelId {
  return RAIL_PANELS_FOR_VIEW[view][0];
}
