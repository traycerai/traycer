import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { MoveOverview } from "@/lib/task-move/task-move-overview";
import { taskMoveFreezes } from "@/lib/task-move/task-move-progress";
import {
  latestLandedSetupRecord,
  taskMoveSetupRecordKey,
  useTaskMoveSetupStore,
  type TaskMoveSetupRecord,
} from "@/stores/task-move/task-move-setup-store";
import type { Review } from "./reads";

/** Keeps what the moving bots use, to say after the move what is missing. */
export function keepSetup(review: Review, overview: MoveOverview): void {
  const { computer, task, destination, moveId } = review;
  const userId = computer.remote?.userId ?? "";
  const { target } = overview;
  if (userId === "" || target === null) return;
  useTaskMoveSetupStore.getState().saveRecord({
    userId,
    taskId: task.id,
    moveId,
    destinationKind: destination.toPerson ? "personal" : "team",
    destinationEnvironmentId: destination.environmentId,
    destinationLabel: destination.name,
    targetHostId: target.hostId,
    targetHostLabel: target.label,
    targetIsSandbox: target.sandbox,
    snapshot: overview.setupSnapshot,
  });
}

/** Lets the setup of a finished move show, and drops that of an undone one. */
export function settleSetup(
  userId: string,
  taskId: string,
  { moveId, state, pausedThreads }: TaskMove,
): void {
  if (userId === "") return;
  const store = useTaskMoveSetupStore.getState();
  if (state === "done")
    store.markLanded({ userId, taskId, moveId, pausedThreads });
  else if (state === "cancelled") store.discardPending(userId, taskId, moveId);
}

export interface SetupSource {
  readonly moveId: string;
  /** What this phone kept when it started the move. Null for another's move. */
  readonly record: TaskMoveSetupRecord | null;
  readonly paused: ReadonlyArray<TaskMove["pausedThreads"][number]>;
}

/** The finished move whose setup the task still shows, or null. */
export function findSetup({
  userId,
  taskId,
  move,
  records,
  dismissedKeys,
}: {
  readonly userId: string;
  readonly taskId: string;
  /** The task's newest move, or null while it is unknown. */
  readonly move: TaskMove | null;
  readonly records: ReadonlyMap<string, TaskMoveSetupRecord>;
  readonly dismissedKeys: ReadonlySet<string>;
}): SetupSource | null {
  if (taskMoveFreezes(move) || move?.state === "requested") return null;
  const moved =
    move?.state === "done" && move.endReason === "moved" ? move : null;
  const latest =
    moved === null
      ? latestLandedSetupRecord(records, dismissedKeys, userId, taskId)
      : null;
  const moveId = moved?.moveId ?? latest?.moveId;
  if (moveId === undefined) return null;
  const key = taskMoveSetupRecordKey(userId, taskId, moveId);
  const record = records.get(key) ?? null;
  if (dismissedKeys.has(key) || record?.dismissed === true) return null;
  return {
    moveId,
    record,
    paused: moved?.pausedThreads ?? record?.pausedThreads ?? [],
  };
}
