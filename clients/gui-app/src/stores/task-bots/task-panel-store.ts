import { create } from "zustand";
import type { LeftPanelId } from "@/lib/left-panel-ids";

/** The panel's six tabs, in their order. */
export const TASK_PANEL_TABS = [
  "bots",
  "agents",
  "artifacts",
  "threads",
  "changes",
  "open",
] as const;

export type TaskPanelTab = (typeof TASK_PANEL_TABS)[number];

/** What the panel shows: a tab, or one of the bodies its More menu opens. */
export type TaskPanelView = TaskPanelTab | "files" | "comments" | "sharing";

export type TaskThreadFilter = "mine" | "all";

/**
 * How the Agents tab is narrowed: one bot's group or all of them (`bot` is the
 * group's key, `null` for all), whether only working agents show, and the
 * groups folded shut.
 */
export interface TaskAgentsView {
  readonly bot: string | null;
  readonly working: boolean;
  readonly folded: ReadonlyArray<string>;
}

export const DEFAULT_AGENTS_VIEW: TaskAgentsView = {
  bot: null,
  working: false,
  folded: [],
};

/** A view asked for, with the Threads filter it needs; null keeps the tab's. */
export interface TaskPanelRequest {
  readonly view: TaskPanelView;
  readonly threadFilter: TaskThreadFilter | null;
}

interface TaskPanelState {
  readonly viewByTabId: Readonly<Record<string, TaskPanelView>>;
  /** A view asked for a task before its view tab existed, applied once it mounts. */
  readonly pendingViewByEpicId: Readonly<Record<string, TaskPanelRequest>>;
  /** Each view tab's Threads filter, so one task's choice stays its own. */
  readonly threadFilterByTabId: Readonly<Record<string, TaskThreadFilter>>;
  /**
   * Each view tab's Agents view, kept in memory while the tab is open, as the
   * Threads filter is: a task's choice stays its own, and a restart starts
   * from every bot.
   */
  readonly agentsViewByTabId: Readonly<Record<string, TaskAgentsView>>;
  readonly showView: (tabId: string, view: TaskPanelView) => void;
  readonly requestView: (epicId: string, request: TaskPanelRequest) => void;
  /** The pending request for `epicId`, cleared as it is read. */
  readonly takePendingView: (epicId: string) => TaskPanelRequest | null;
  readonly setThreadFilter: (tabId: string, filter: TaskThreadFilter) => void;
  readonly setAgentsView: (tabId: string, view: TaskAgentsView) => void;
}

const DEFAULT_VIEW: TaskPanelView = "bots";
const DEFAULT_THREAD_FILTER: TaskThreadFilter = "mine";

export const useTaskPanelStore = create<TaskPanelState>()((set, get) => ({
  viewByTabId: {},
  pendingViewByEpicId: {},
  threadFilterByTabId: {},
  agentsViewByTabId: {},
  showView: (tabId, view) => {
    set((state) => {
      if (state.viewByTabId[tabId] === view) return state;
      return { viewByTabId: { ...state.viewByTabId, [tabId]: view } };
    });
  },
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
  setAgentsView: (tabId, view) => {
    set((state) => ({
      agentsViewByTabId: { ...state.agentsViewByTabId, [tabId]: view },
    }));
  },
}));

export function useTaskPanelView(tabId: string): TaskPanelView {
  return useTaskPanelStore((state) => state.viewByTabId[tabId] ?? DEFAULT_VIEW);
}

export function useTaskThreadFilter(tabId: string): TaskThreadFilter {
  return useTaskPanelStore(
    (state) => state.threadFilterByTabId[tabId] ?? DEFAULT_THREAD_FILTER,
  );
}

export function useTaskAgentsView(tabId: string): TaskAgentsView {
  return useTaskPanelStore(
    (state) => state.agentsViewByTabId[tabId] ?? DEFAULT_AGENTS_VIEW,
  );
}

/**
 * The panel view that shows what a sidebar panel used to: callers that reveal
 * a panel (a comment thread, a tile's "reveal in sidebar") keep landing on the
 * same content. Skills have no view: a task's skills are its environment's,
 * and the task panel lists none.
 */
function viewForLeftPanel(panelId: LeftPanelId): TaskPanelView | null {
  switch (panelId) {
    case "bots":
    case "chats":
      return "bots";
    case "threads":
      return "threads";
    case "skills":
      return null;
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
      return "files";
  }
}

/**
 * The rail panels that show a panel view on desktop, in order of preference:
 * Changes is Git Diff's stack, Open is Terminals', and Agents is the task's
 * whole chat tree, which also lists the bots and threads when their own
 * panels are switched off.
 */
const RAIL_PANELS_FOR_VIEW: Readonly<
  Record<TaskPanelView, ReadonlyArray<LeftPanelId>>
> = {
  bots: ["bots", "chats"],
  agents: ["chats"],
  artifacts: ["artifacts"],
  threads: ["threads", "chats"],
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
  switchedOff: (panelId: LeftPanelId) => boolean,
): LeftPanelId | null {
  return (
    RAIL_PANELS_FOR_VIEW[view].find((panelId) => !switchedOff(panelId)) ?? null
  );
}

export function showTaskPanelViewForLeftPanel(
  tabId: string,
  panelId: LeftPanelId,
): void {
  const view = viewForLeftPanel(panelId);
  if (view !== null) useTaskPanelStore.getState().showView(tabId, view);
}
