import { create } from "zustand";
import type { RailPanelId } from "@/lib/left-panel-ids";

/**
 * What a control asks the task's panel to show. The desktop column and the
 * phone's drawer each show it as a rail panel (`railPanelForTaskPanelView`,
 * `drawerPanelForTaskPanelView`).
 */
export type TaskPanelView =
  | "bots"
  | "agents"
  | "artifacts"
  | "skills"
  | "threads"
  | "changes"
  | "open"
  | "files"
  | "comments"
  | "sharing";

export type TaskThreadFilter = "mine" | "all";

/** A view asked for, with the Threads filter it needs; null keeps the tab's. */
export interface TaskPanelRequest {
  readonly view: TaskPanelView;
  readonly threadFilter: TaskThreadFilter | null;
}

interface TaskPanelState {
  /** A view asked for a task before its view tab existed, applied once it mounts. */
  readonly pendingViewByEpicId: Readonly<Record<string, TaskPanelRequest>>;
  /** Each view tab's Threads filter, so one task's choice stays its own. */
  readonly threadFilterByTabId: Readonly<Record<string, TaskThreadFilter>>;
  readonly requestView: (epicId: string, request: TaskPanelRequest) => void;
  /** The pending request for `epicId`, cleared as it is read. */
  readonly takePendingView: (epicId: string) => TaskPanelRequest | null;
  readonly setThreadFilter: (tabId: string, filter: TaskThreadFilter) => void;
}

const DEFAULT_THREAD_FILTER: TaskThreadFilter = "mine";

export const useTaskPanelStore = create<TaskPanelState>()((set, get) => ({
  pendingViewByEpicId: {},
  threadFilterByTabId: {},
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
  setThreadFilter: (tabId, filter) => {
    set((state) => {
      if (state.threadFilterByTabId[tabId] === filter) return state;
      return {
        threadFilterByTabId: { ...state.threadFilterByTabId, [tabId]: filter },
      };
    });
  },
}));

export function useTaskThreadFilter(tabId: string): TaskThreadFilter {
  return useTaskPanelStore(
    (state) => state.threadFilterByTabId[tabId] ?? DEFAULT_THREAD_FILTER,
  );
}

/**
 * The rail panels that show a panel view on desktop, in order of preference:
 * Changes is Git Diff's stack, Open is Terminals', and a bot's workers are in
 * Bots, which is always on the rail and stands in for Threads, with the
 * threads the person follows, while Threads is switched off.
 */
const RAIL_PANELS_FOR_VIEW: Readonly<
  Record<TaskPanelView, readonly [RailPanelId, ...RailPanelId[]]>
> = {
  bots: ["bots"],
  agents: ["bots"],
  artifacts: ["artifacts"],
  skills: ["skills", "artifacts"],
  threads: ["threads", "bots"],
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
