import { create } from "zustand";

type MoveEnd = "watched" | "final" | "told";

/** The task and the team the overview dialog moves it to. */
export interface TaskMoveDialogTarget {
  readonly taskId: string;
  /** `null`: the dialog reads the open task's title itself. */
  readonly taskTitle: string | null;
  readonly environmentId: string;
  readonly teamName: string;
}

/** A team's request that one of its members take a task, as that member opens it. */
export interface TaskMoveAcceptTarget {
  readonly taskId: string;
  /** The request's move id: accepting starts that move. */
  readonly moveId: string;
  /** `null`: the dialog reads the open task's title itself. */
  readonly taskTitle: string | null;
  /**
   * Opens straight at the overview: an Admin who asked themself has nothing
   * to read before choosing a computer.
   */
  readonly atOverview: boolean;
}

/**
 * A request waiting on a task, as the task's moving layer last read it: the
 * quiet line above its tabs, and what the viewer may do about it.
 */
export interface WaitingTaskMoveRequest {
  readonly moveId: string;
  /** "Waiting for Dana Whitfield. Expires 14 Mar 09:30." */
  readonly line: string;
  /** `open`: the viewer is asked; `cancel`: they may cancel it. */
  readonly action: "open" | "cancel" | null;
  /** The team that asked, by name. */
  readonly teamName: string;
}

/** A move the overview started; the moving dialog shows it. */
export interface StartedTaskMove {
  readonly taskId: string;
  readonly moveId: string;
  readonly teamName: string;
  /**
   * Whether the plan it started with brings unpushed work, `null` when only
   * the polled move showed the start.
   */
  readonly bringUnpushedWork: boolean | null;
}

/**
 * A move freezing a task, as the task's moving layer last read it: what the
 * task's read-only surfaces need, published so they read no move themselves.
 */
export interface FrozenTaskMove {
  readonly moveId: string;
  /** Where the task goes, by name. */
  readonly toName: string;
  /** The hidden dialog's line: "Moving to Acme · 2 of 6 agents". */
  readonly line: string;
}

interface TaskMoveDialogState {
  /** The overview dialog's subject; `null` is closed. */
  readonly target: TaskMoveDialogTarget | null;
  /**
   * The team task whose Admin picks a member to ask (`environmentId` and
   * `teamName` are the team that owns it); `null` is closed.
   */
  readonly requestTarget: TaskMoveDialogTarget | null;
  /** The request its recipient answers; `null` is closed. */
  readonly acceptTarget: TaskMoveAcceptTarget | null;
  /** Requests waiting on a task, by task id. */
  readonly requests: ReadonlyMap<string, WaitingTaskMoveRequest>;
  /**
   * The move the overview started. The moving dialog over the task reads the
   * move from the server; this only names the team before the first answer
   * and says whether unpushed work comes along.
   */
  readonly started: StartedTaskMove | null;
  /** Moves whose dialog the person hid, by move id: the task shows a bar. */
  readonly hiddenMoveIds: ReadonlySet<string>;
  /**
   * Where this window is with each move's end, by move id. `watched`: it saw
   * the move freeze its task, so its end is told. `final`: told, and the
   * "Moved to" view stands until Done. `told`: never told again.
   */
  readonly moveEnds: ReadonlyMap<string, MoveEnd>;
  /** Tasks a move freezes now, by task id. */
  readonly frozenTasks: ReadonlyMap<string, FrozenTaskMove>;
  readonly openOverview: (target: TaskMoveDialogTarget) => void;
  readonly closeOverview: () => void;
  readonly openRequest: (target: TaskMoveDialogTarget) => void;
  readonly closeRequest: () => void;
  readonly openAccept: (target: TaskMoveAcceptTarget) => void;
  readonly closeAccept: () => void;
  readonly setTaskRequest: (
    taskId: string,
    request: WaitingTaskMoveRequest | null,
  ) => void;
  readonly showStarted: (started: StartedTaskMove) => void;
  readonly setMoveHidden: (moveId: string, hidden: boolean) => void;
  readonly setMoveEnd: (moveId: string, end: MoveEnd) => void;
  readonly setFrozenTask: (
    taskId: string,
    frozen: FrozenTaskMove | null,
  ) => void;
}

/**
 * The overview opens from the Sharing panel ("Move here"), the task menu
 * ("Move to…") and the line on a lent task, and is mounted once, app-wide.
 */
export const useTaskMoveDialogStore = create<TaskMoveDialogState>((set) => ({
  target: null,
  requestTarget: null,
  acceptTarget: null,
  requests: new Map(),
  started: null,
  hiddenMoveIds: new Set(),
  moveEnds: new Map(),
  frozenTasks: new Map(),
  openOverview: (target) => set({ target }),
  closeOverview: () => set({ target: null }),
  openRequest: (requestTarget) => set({ requestTarget }),
  closeRequest: () => set({ requestTarget: null }),
  openAccept: (acceptTarget) => set({ acceptTarget }),
  closeAccept: () => set({ acceptTarget: null }),
  setTaskRequest: (taskId, request) =>
    set((state) => {
      const current = state.requests.get(taskId) ?? null;
      if (
        current?.moveId === request?.moveId &&
        current?.line === request?.line &&
        current?.action === request?.action &&
        current?.teamName === request?.teamName
      ) {
        return state;
      }
      const next = new Map(state.requests);
      if (request === null) next.delete(taskId);
      else next.set(taskId, request);
      return { requests: next };
    }),
  showStarted: (started) => set({ target: null, acceptTarget: null, started }),
  setMoveHidden: (moveId, hidden) =>
    set((state) => {
      const next = new Set(state.hiddenMoveIds);
      if (hidden) next.add(moveId);
      else next.delete(moveId);
      return { hiddenMoveIds: next };
    }),
  setMoveEnd: (moveId, end) =>
    set((state) =>
      state.moveEnds.get(moveId) === end
        ? state
        : { moveEnds: new Map(state.moveEnds).set(moveId, end) },
    ),
  setFrozenTask: (taskId, frozen) =>
    set((state) => {
      const current = state.frozenTasks.get(taskId) ?? null;
      if (
        current?.moveId === frozen?.moveId &&
        current?.toName === frozen?.toName &&
        current?.line === frozen?.line
      ) {
        return state;
      }
      const next = new Map(state.frozenTasks);
      if (frozen === null) next.delete(taskId);
      else next.set(taskId, frozen);
      return { frozenTasks: next };
    }),
}));
