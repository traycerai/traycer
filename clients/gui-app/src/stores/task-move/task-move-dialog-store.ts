import type { ReviewedMove, MoveResult } from "@/lib/task-move/task-move-end";
import {
  clearWindowMoves,
  rememberMove,
  rememberedMove,
} from "./task-move-window";
import { create } from "zustand";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { MoveChoices } from "@/lib/task-move/task-move-overview";
import { samePausedThreads } from "@/stores/task-move/task-move-setup-store";

type MoveEnd = "watched" | "told" | "presented";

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
}

/**
 * The latest request on a task, as the moving layer last read it: the
 * quiet line above its tabs, and what the viewer may do about it.
 */
export interface WaitingTaskMoveRequest {
  readonly sourceEnvironmentId: string | null;
  readonly moveId: string;
  /** Sender cancellation has no banner but still determines which setup may appear. */
  readonly line: string | null;
  /** `open`: the viewer is asked; `cancel`: they may cancel it. */
  readonly action: "open" | "cancel" | "closed" | null;
  readonly teamName: string;
}

/** A move the overview started; the moving dialog shows it. */
export interface StartedTaskMove {
  readonly viewerId: string;
  readonly taskId: string;
  readonly moveId: string;
  readonly teamName: string;
}

/**
 * A move freezing a task, as the task's moving layer last read it: what the
 * task's read-only surfaces need, published so they read no move themselves.
 */
export interface FrozenTaskMove {
  readonly moveId: string;
  readonly toName: string;
  readonly line: string;
}

/**
 * Latest completed move published by the task's moving layer so the top setup
 * strip can render post-move items without duplicating the task-move query.
 */
export interface CompletedTaskMove {
  readonly moveId: string;
  readonly to: TaskMove["to"];
  readonly toName: string;
  readonly targetHostId: string | null;
  readonly targetHostLabel: string;
  readonly pausedThreads: TaskMove["pausedThreads"];
  readonly agentTitles: ReadonlyMap<string, string>;
  readonly agentAppearances: ReadonlyMap<string, ChatAppearance | null>;
  readonly endReason: TaskMove["endReason"];
}

/** A dialog temporarily suspended while the user connects Slack in Settings. */
export type SuspendedMoveForConnectors =
  | {
      readonly kind: "overview";
      readonly target: TaskMoveDialogTarget;
      readonly draftKey: string;
      readonly returnPathname: string;
    }
  | {
      readonly kind: "accept";
      readonly target: TaskMoveAcceptTarget;
      readonly draftKey: string;
      readonly returnPathname: string;
    };

export function moveDraftKey(taskId: string, environmentId: string): string {
  return `${taskId}\n${environmentId}`;
}

export function acceptDraftKey(
  target: Pick<TaskMoveAcceptTarget, "taskId" | "moveId">,
): string {
  return `${target.taskId}\naccept\n${target.moveId}`;
}

export function taskMoveInstanceKey(taskId: string, moveId: string): string {
  return `${taskId}\n${moveId}`;
}

export interface ChatMoveSwapRecord {
  readonly verifiedHostId: string | null;
  readonly verifiedEpoch: number | null;
  readonly fallbackApplied: boolean;
  readonly lineageHostIds: ReadonlySet<string>;
  readonly foreignHostIds: ReadonlySet<string>;
}

export function chatMoveSwapKey(
  epicId: string,
  moveId: string,
  chatId: string,
): string {
  return `${epicId}\n${moveId}\n${chatId}`;
}

interface RequestDraft {
  readonly moveId: string;
  readonly recipientUserId: string;
}

export interface StartAttempt {
  readonly taskId: string;
  readonly moveId: string;
  readonly previousMoveId: string | undefined;
  readonly pressedAt: number;
  readonly state: "starting" | "checking";
  readonly delay: number;
}

interface TaskMoveDialogData {
  readonly attempts: ReadonlyMap<string, StartAttempt>;
  readonly reviews: ReadonlyMap<string, ReviewedMove>;
  readonly results: ReadonlyMap<string, MoveResult>;
  readonly target: TaskMoveDialogTarget | null;
  readonly requestTarget: TaskMoveDialogTarget | null;
  readonly acceptTarget: TaskMoveAcceptTarget | null;
  /** Retry ids survive closing the menu and expiry of the failed mutation. */
  readonly requestDrafts: ReadonlyMap<string, RequestDraft>;
  /** Preserved review choices keyed by destination or request, surviving Settings link-out. */
  readonly draftsByKey: ReadonlyMap<string, MoveChoices>;
  /** Suspended dialog resumed automatically on return from Settings › Connectors. */
  readonly suspendedForConnectors: SuspendedMoveForConnectors | null;
  /** Restores the review with its setup row open. */
  readonly resumeOnDetails: boolean;
  readonly requests: ReadonlyMap<string, WaitingTaskMoveRequest>;
  readonly started: StartedTaskMove | null;
  /** Keyed by `taskMoveInstanceKey(taskId, moveId)`. */
  readonly hiddenMoveIds: ReadonlySet<string>;
  /** Keyed by `taskMoveInstanceKey(taskId, moveId)`. */
  readonly moveEnds: ReadonlyMap<string, MoveEnd>;
  /** Keyed by `chatMoveSwapKey(epicId, moveId, chatId)`. */
  readonly chatMoveSwaps: ReadonlyMap<string, ChatMoveSwapRecord>;
  readonly frozenTasks: ReadonlyMap<string, FrozenTaskMove>;
  /** Tasks whose move this window asks for, whatever role it knows. */
  readonly askedTasks: ReadonlySet<string>;
  readonly completedMoves: ReadonlyMap<string, CompletedTaskMove>;
}

interface TaskMoveDialogState extends TaskMoveDialogData {
  readonly openOverview: (target: TaskMoveDialogTarget) => void;
  readonly closeOverview: (target: TaskMoveDialogTarget) => void;
  readonly openRequest: (target: TaskMoveDialogTarget) => void;
  readonly closeRequest: () => void;
  readonly setRequestDraft: (key: string, draft: RequestDraft | null) => void;
  readonly openAccept: (target: TaskMoveAcceptTarget) => void;
  readonly closeAccept: (target: TaskMoveAcceptTarget) => void;
  readonly setDraftChoices: (key: string, choices: MoveChoices) => void;
  readonly suspendForConnectors: (
    suspended: SuspendedMoveForConnectors,
  ) => void;
  readonly resumeFromConnectors: () => void;
  readonly cancelSuspendedForConnectors: () => void;
  readonly clearResumeOnDetails: () => void;
  readonly setTaskRequest: (
    taskId: string,
    request: WaitingTaskMoveRequest | null,
  ) => void;
  readonly settleStart: (taskId: string, moveId: string) => void;
  readonly setAttempt: (attempt: StartAttempt) => void;
  readonly captureStart: (review: ReviewedMove) => void;
  readonly setWaiting: (
    taskId: string,
    moveId: string,
    waiting: boolean,
  ) => void;
  readonly finishMove: (taskId: string, result: MoveResult) => void;
  readonly forgetMove: (
    viewerId: string,
    taskId: string,
    moveId: string,
  ) => void;
  readonly showStarted: (started: StartedTaskMove) => void;
  readonly setMoveHidden: (
    taskId: string,
    moveId: string,
    hidden: boolean,
  ) => void;
  readonly setMoveEnd: (taskId: string, moveId: string, end: MoveEnd) => void;
  readonly recordChatMoveSwap: (
    epicId: string,
    moveId: string,
    chatId: string,
    update: ChatMoveSwapRecord,
  ) => void;
  readonly setFrozenTask: (
    taskId: string,
    frozen: FrozenTaskMove | null,
  ) => void;
  readonly setTaskAsked: (taskId: string, asked: boolean) => void;
  readonly setCompletedMove: (
    taskId: string,
    completed: CompletedTaskMove | null,
  ) => void;
  readonly reset: () => void;
}

function samePlace(left: TaskMove["to"], right: TaskMove["to"]): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "personal" && right.kind === "personal") {
    return left.userId === right.userId;
  }
  if (left.kind === "team" && right.kind === "team") {
    return left.environmentId === right.environmentId;
  }
  return true;
}

function emptyDialogFields(): TaskMoveDialogData {
  return {
    target: null,
    requestTarget: null,
    requestDrafts: new Map(),
    acceptTarget: null,
    draftsByKey: new Map(),
    suspendedForConnectors: null,
    resumeOnDetails: false,
    requests: new Map(),
    started: null,
    hiddenMoveIds: new Set(),
    attempts: new Map(),
    reviews: new Map(),
    results: new Map(),
    moveEnds: new Map(),
    chatMoveSwaps: new Map(),
    frozenTasks: new Map(),
    askedTasks: new Set(),
    completedMoves: new Map(),
  };
}

function sameStringSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}

function advanceVerifiedSwap(
  current: ChatMoveSwapRecord | undefined,
  update: ChatMoveSwapRecord,
): Pick<ChatMoveSwapRecord, "verifiedHostId" | "verifiedEpoch"> {
  const heldHostId = current?.verifiedHostId ?? null;
  const heldEpoch = current?.verifiedEpoch ?? null;
  if (update.verifiedHostId === null) {
    return { verifiedHostId: heldHostId, verifiedEpoch: heldEpoch };
  }
  if (heldHostId === null || heldEpoch === null) {
    return {
      verifiedHostId: update.verifiedHostId,
      verifiedEpoch: update.verifiedEpoch,
    };
  }
  if (
    update.verifiedEpoch !== null &&
    (update.verifiedEpoch > heldEpoch ||
      (update.verifiedEpoch === heldEpoch &&
        update.verifiedHostId === heldHostId))
  ) {
    return {
      verifiedHostId: update.verifiedHostId,
      verifiedEpoch: update.verifiedEpoch,
    };
  }
  return { verifiedHostId: heldHostId, verifiedEpoch: heldEpoch };
}

function mergeChatMoveSwapRecord(
  current: ChatMoveSwapRecord | undefined,
  update: ChatMoveSwapRecord,
): ChatMoveSwapRecord {
  const verified = advanceVerifiedSwap(current, update);
  const lineageHostIds = new Set<string>([
    ...(current?.lineageHostIds ?? []),
    ...update.lineageHostIds,
  ]);
  if (verified.verifiedHostId !== null) {
    lineageHostIds.add(verified.verifiedHostId);
  }
  const foreignHostIds = new Set<string>();
  for (const hostId of [
    ...(current?.foreignHostIds ?? []),
    ...update.foreignHostIds,
  ]) {
    if (!lineageHostIds.has(hostId)) foreignHostIds.add(hostId);
  }
  return {
    verifiedHostId: verified.verifiedHostId,
    verifiedEpoch: verified.verifiedEpoch,
    fallbackApplied:
      update.fallbackApplied || (current?.fallbackApplied ?? false),
    lineageHostIds,
    foreignHostIds,
  };
}

function sameChatMoveSwapRecord(
  left: ChatMoveSwapRecord | undefined,
  right: ChatMoveSwapRecord,
): boolean {
  return (
    left !== undefined &&
    left.verifiedHostId === right.verifiedHostId &&
    left.verifiedEpoch === right.verifiedEpoch &&
    left.fallbackApplied === right.fallbackApplied &&
    sameStringSet(left.lineageHostIds, right.lineageHostIds) &&
    sameStringSet(left.foreignHostIds, right.foreignHostIds)
  );
}

function dropReplacedSuspendedDraft(
  state: TaskMoveDialogState,
  incomingKey: string | null,
): ReadonlyMap<string, MoveChoices> {
  const suspended = state.suspendedForConnectors;
  if (suspended === null || suspended.draftKey === incomingKey) {
    return state.draftsByKey;
  }
  if (!state.draftsByKey.has(suspended.draftKey)) return state.draftsByKey;
  const next = new Map(state.draftsByKey);
  next.delete(suspended.draftKey);
  return next;
}

/**
 * The move dialogs open from the Sharing panel ("Move here"), the task menu
 * ("Move to…") and notifications, and are mounted once app-wide.
 */
export const useTaskMoveDialogStore = create<TaskMoveDialogState>((set) => ({
  ...emptyDialogFields(),
  openOverview: (target) =>
    set((state) => ({
      target,
      draftsByKey: dropReplacedSuspendedDraft(
        state,
        moveDraftKey(target.taskId, target.environmentId),
      ),
      suspendedForConnectors: null,
      resumeOnDetails: false,
    })),
  closeOverview: (target) =>
    set((state) => {
      if (state.target !== target) return state;
      const key = moveDraftKey(target.taskId, target.environmentId);
      const nextDrafts = new Map(state.draftsByKey);
      nextDrafts.delete(key);
      return {
        target: null,
        draftsByKey: nextDrafts,
        resumeOnDetails: false,
      };
    }),
  openRequest: (requestTarget) => set({ requestTarget }),
  closeRequest: () => set({ requestTarget: null }),
  setRequestDraft: (key, draft) =>
    set((state) => {
      const requestDrafts = new Map(state.requestDrafts);
      if (draft === null) requestDrafts.delete(key);
      else requestDrafts.set(key, draft);
      return { requestDrafts };
    }),
  openAccept: (acceptTarget) =>
    set((state) => ({
      acceptTarget,
      draftsByKey: dropReplacedSuspendedDraft(
        state,
        acceptDraftKey(acceptTarget),
      ),
      suspendedForConnectors: null,
      resumeOnDetails: false,
    })),
  closeAccept: (target) =>
    set((state) => {
      const key = acceptDraftKey(target);
      if (
        state.acceptTarget !== target &&
        state.acceptTarget &&
        acceptDraftKey(state.acceptTarget) === key
      )
        return state;
      const nextDrafts = new Map(state.draftsByKey);
      nextDrafts.delete(key);
      if (state.acceptTarget !== target) return { draftsByKey: nextDrafts };
      return {
        acceptTarget: null,
        draftsByKey: nextDrafts,
        resumeOnDetails: false,
      };
    }),
  setDraftChoices: (key, choices) =>
    set((state) => ({
      draftsByKey: new Map(state.draftsByKey).set(key, choices),
    })),
  suspendForConnectors: (suspended) =>
    set({
      target: null,
      acceptTarget: null,
      suspendedForConnectors: suspended,
      resumeOnDetails: false,
    }),
  resumeFromConnectors: () =>
    set((state) => {
      const suspended = state.suspendedForConnectors;
      if (suspended === null) return state;
      return suspended.kind === "overview"
        ? {
            target: suspended.target,
            suspendedForConnectors: null,
            resumeOnDetails: true,
          }
        : {
            acceptTarget: suspended.target,
            suspendedForConnectors: null,
            resumeOnDetails: true,
          };
    }),
  cancelSuspendedForConnectors: () =>
    set((state) => {
      const suspended = state.suspendedForConnectors;
      if (suspended === null) return state;
      const nextDrafts = new Map(state.draftsByKey);
      nextDrafts.delete(suspended.draftKey);
      return {
        suspendedForConnectors: null,
        draftsByKey: nextDrafts,
        resumeOnDetails: false,
      };
    }),
  clearResumeOnDetails: () =>
    set((state) =>
      state.resumeOnDetails ? { resumeOnDetails: false } : state,
    ),
  setTaskRequest: (taskId, request) =>
    set((state) => {
      const current = state.requests.get(taskId) ?? null;
      if (
        current === request ||
        (current !== null &&
          request !== null &&
          current.moveId === request.moveId &&
          current.line === request.line &&
          current.action === request.action &&
          current.sourceEnvironmentId === request.sourceEnvironmentId &&
          current.teamName === request.teamName)
      ) {
        return state;
      }
      const next = new Map(state.requests);
      if (request === null) next.delete(taskId);
      else next.set(taskId, request);
      return { requests: next };
    }),
  settleStart: (taskId, moveId) =>
    set((state) => {
      if (state.attempts.get(taskId)?.moveId !== moveId) return state;
      const attempts = new Map(state.attempts);
      attempts.delete(taskId);
      return { attempts };
    }),
  setAttempt: (attempt) =>
    set((state) => ({
      attempts: new Map(state.attempts).set(attempt.taskId, attempt),
    })),
  captureStart: (review) =>
    set((state) => {
      const { taskId, moveId, viewerId } = review;
      if (state.moveEnds.has(taskMoveInstanceKey(taskId, moveId))) return state;
      rememberMove(viewerId, taskId, moveId);
      const results = new Map(state.results);
      results.delete(taskId);
      return { reviews: new Map(state.reviews).set(taskId, review), results };
    }),
  setWaiting: (taskId, moveId, waiting) =>
    set((state) => {
      const result = state.results.get(taskId);
      if (
        !result ||
        result.waiting === false ||
        result.waiting === waiting ||
        result.moveId !== moveId
      )
        return state;
      return {
        results: new Map(state.results).set(taskId, {
          ...result,
          waiting,
        }),
      };
    }),
  finishMove: (taskId, result) =>
    set((state) => {
      const key = taskMoveInstanceKey(taskId, result.moveId);
      const previous = state.moveEnds.get(key);
      if (previous === "told" || previous === "presented") return state;
      const reviews = new Map(state.reviews);
      reviews.delete(taskId);
      return {
        reviews,
        results: new Map(state.results).set(taskId, result),
        moveEnds: new Map(state.moveEnds).set(key, "presented"),
      };
    }),
  forgetMove: (viewerId, taskId, moveId) =>
    set((state) => {
      if (rememberedMove(viewerId, taskId) === moveId)
        rememberMove(viewerId, taskId, null);
      const reviews = new Map(state.reviews);
      const results = new Map(state.results);
      if (reviews.get(taskId)?.moveId === moveId) reviews.delete(taskId);
      if (results.get(taskId)?.moveId === moveId) results.delete(taskId);
      return { reviews, results };
    }),
  showStarted: (started) =>
    set((state) => {
      // A new review may have opened while this start was in flight.
      const target =
        state.target?.taskId === started.taskId ? null : state.target;
      const acceptTarget =
        state.acceptTarget?.taskId === started.taskId &&
        state.acceptTarget.moveId === started.moveId
          ? null
          : state.acceptTarget;
      const nextDrafts = new Map(state.draftsByKey);
      nextDrafts.delete(acceptDraftKey(started));
      if (state.target && !target)
        nextDrafts.delete(
          moveDraftKey(started.taskId, state.target.environmentId),
        );
      const suspended = state.suspendedForConnectors;
      const clearSuspended =
        suspended?.target.taskId === started.taskId &&
        (suspended.kind === "overview" ||
          suspended.target.moveId === started.moveId);
      if (clearSuspended) nextDrafts.delete(suspended.draftKey);
      return {
        target,
        acceptTarget,
        suspendedForConnectors: clearSuspended ? null : suspended,
        resumeOnDetails:
          state.resumeOnDetails && (target !== null || acceptTarget !== null),
        draftsByKey: nextDrafts,
        started,
      };
    }),
  setMoveHidden: (taskId, moveId, hidden) =>
    set((state) => {
      const key = taskMoveInstanceKey(taskId, moveId);
      const next = new Set(state.hiddenMoveIds);
      if (hidden) next.add(key);
      else next.delete(key);
      return { hiddenMoveIds: next };
    }),
  setMoveEnd: (taskId, moveId, end) =>
    set((state) => {
      const key = taskMoveInstanceKey(taskId, moveId);
      return state.moveEnds.get(key) === end
        ? state
        : { moveEnds: new Map(state.moveEnds).set(key, end) };
    }),
  recordChatMoveSwap: (epicId, moveId, chatId, update) =>
    set((state) => {
      const key = chatMoveSwapKey(epicId, moveId, chatId);
      const current = state.chatMoveSwaps.get(key);
      const next = mergeChatMoveSwapRecord(current, update);
      if (sameChatMoveSwapRecord(current, next)) return state;
      return {
        chatMoveSwaps: new Map(state.chatMoveSwaps).set(key, next),
      };
    }),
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
  setTaskAsked: (taskId, asked) =>
    set((state) => {
      if (state.askedTasks.has(taskId) === asked) return state;
      const next = new Set(state.askedTasks);
      if (asked) next.add(taskId);
      else next.delete(taskId);
      return { askedTasks: next };
    }),
  setCompletedMove: (taskId, completed) =>
    set((state) => {
      const current = state.completedMoves.get(taskId) ?? null;
      if (current === null && completed === null) {
        return state;
      }
      if (
        current !== null &&
        completed !== null &&
        current.moveId === completed.moveId &&
        samePlace(current.to, completed.to) &&
        current.toName === completed.toName &&
        current.targetHostId === completed.targetHostId &&
        current.targetHostLabel === completed.targetHostLabel &&
        current.endReason === completed.endReason &&
        current.agentTitles.size === completed.agentTitles.size &&
        samePausedThreads(current.pausedThreads, completed.pausedThreads)
      ) {
        return state;
      }
      const next = new Map(state.completedMoves);
      if (completed === null) next.delete(taskId);
      else next.set(taskId, completed);
      return { completedMoves: next };
    }),
  reset: () => {
    clearWindowMoves();
    set(emptyDialogFields());
  },
}));
