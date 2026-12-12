import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { useChatFailuresIn } from "@/components/notifications/notification-indicator-context";
import { useChatIndicatorHostScopes } from "@/components/notifications/use-chat-indicator-host-scopes";
import {
  chatWorkerRows,
  taskChatRowOf,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { useTaskChatIndicatorHostScopes } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { uncheckedTaskChatIds } from "@/lib/bots-in-tasks/task-chat-census";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import {
  setWorkerListOpen,
  workerListOpen,
  type WorkerList,
} from "@/stores/task-bots/working-agents-open-store";

/** One worker of a bot or thread chat, as its lists above the box show it. */
export interface CourierWorker {
  readonly id: string;
  /** As the task holds it; empty while it has none. */
  readonly title: string;
  readonly hostId: string | null;
  readonly updatedAt: number;
  readonly harnessId: string | null;
  /** Its chat is still being moved, so it cannot be opened yet. */
  readonly pendingMove: boolean;
  /**
   * `working` while it is in a turn, `waiting` while it works only in the
   * background (a command, a monitor, a timer), else `null`.
   */
  readonly activity: "working" | "waiting" | null;
  /** Whether its chat shows a failure the person has not read. */
  readonly failed: boolean;
}

/**
 * A chat's workers, counted once per list each belongs to: those working or
 * waiting (working first), and those that failed. A worker that failed and
 * runs again is in both.
 */
export interface CourierWorkerLists {
  readonly working: ReadonlyArray<CourierWorker>;
  readonly failed: ReadonlyArray<CourierWorker>;
}

const NO_WORKERS: ReadonlyArray<CourierWorker> = [];

export const NO_WORKER_LISTS: CourierWorkerLists = {
  working: NO_WORKERS,
  failed: NO_WORKERS,
};

const CourierWorkersContext =
  createContext<CourierWorkerLists>(NO_WORKER_LISTS);

/** The worker lists of the bot or thread chat below its provider. */
export function useCourierWorkerLists(): CourierWorkerLists {
  return use(CourierWorkersContext);
}

const NO_FAILURES: ReadonlyMap<string, boolean> = new Map();

/**
 * Provides the worker lists of the chat `chatId` while it is drawn as a bot's
 * conversation, and nothing otherwise. A list that empties is closed, so it
 * does not open again by itself with the next worker.
 *
 * Each worker's failure is read under its own host by a reader mounted beside
 * the children only while the chat has workers, so a chat with none (every
 * chat outside the bots view) asks no host anything. The reader folds the
 * answers itself and hands them up rather than providing them below, so
 * nothing else under this chat reads other indicators than before. Its slot
 * comes first and is kept when empty, so the children are never remounted.
 */
export function CourierWorkersProvider(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, chatId } = props;
  const enabled = useCourierSkin();
  const rows = useChatWorkerRows(chatId, enabled);
  const activity = useEpicAgentActivity(epicId);
  const [failures, setFailures] =
    useState<ReadonlyMap<string, boolean>>(NO_FAILURES);
  const lists = useStableValue(
    useMemo(
      () => courierWorkerLists(rows, activity, failures),
      [rows, activity, failures],
    ),
    sameLists,
  );
  useCloseEmptiedList(chatId, lists);
  return (
    <>
      {rows.chats.length === 0 ? null : (
        <WorkerFailuresReader
          epicId={epicId}
          chats={rows.chats}
          onFailures={setFailures}
        />
      )}
      <CourierWorkersContext value={lists}>
        {props.children}
      </CourierWorkersContext>
    </>
  );
}

/**
 * Reads each of `chats`' failure under its own host, by the rule a chat's icon
 * draws its failure tone with, and reports every new answer. Draws nothing.
 */
function WorkerFailuresReader(props: {
  readonly epicId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly onFailures: (failures: ReadonlyMap<string, boolean>) => void;
}): ReactNode {
  const { epicId, chats, onFailures } = props;
  const scopes = useTaskChatIndicatorHostScopes(epicId, chats);
  const { indicators } = useChatIndicatorHostScopes(scopes);
  const entities = useMemo(
    () =>
      chats.flatMap((chat) =>
        chat.hostId === null
          ? []
          : [{ epicId, chatId: chat.id, originHostId: chat.hostId }],
      ),
    [epicId, chats],
  );
  const failures = useChatFailuresIn(entities, indicators);
  useEffect(() => {
    onFailures(failures);
  }, [failures, onFailures]);
  return null;
}

export interface WorkerRows {
  readonly chats: ReadonlyArray<TaskChatRow>;
  /** By chat id. */
  readonly harnessIds: ReadonlyMap<string, string>;
}

const NO_ROWS: WorkerRows = { chats: [], harnessIds: new Map() };

/** The chat's workers in the open task, `NO_ROWS` while `enabled` is off. */
function useChatWorkerRows(chatId: string, enabled: boolean): WorkerRows {
  const handle = useMaybeOpenEpicHandle();
  const select = useMemo(
    () => (enabled ? workerRowsSelector(chatId) : () => NO_ROWS),
    [chatId, enabled],
  );
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const getSnapshot = useCallback(
    () => (handle === null ? NO_ROWS : select(handle.store.getState())),
    [handle, select],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * A selector of the chat's workers that answers the same object until the
 * task's chats, artifacts or chat checks change, and while what it would
 * answer is equal.
 */
function workerRowsSelector(
  chatId: string,
): (state: OpenEpicState) => WorkerRows {
  let last: {
    readonly chats: OpenEpicState["chats"];
    readonly artifacts: OpenEpicState["artifacts"];
    readonly deletedArtifacts: OpenEpicState["deletedArtifacts"];
    readonly chatMigration: OpenEpicState["chatMigration"];
    readonly result: WorkerRows;
  } | null = null;
  return (state) => {
    if (
      last !== null &&
      last.chats === state.chats &&
      last.artifacts === state.artifacts &&
      last.deletedArtifacts === state.deletedArtifacts &&
      last.chatMigration === state.chatMigration
    ) {
      return last.result;
    }
    const { byId } = state.chats;
    const chats = chatWorkerRows({
      chatId,
      chats: state.chats.allIds.flatMap((id) =>
        Object.hasOwn(byId, id) ? [taskChatRowOf(byId[id])] : [],
      ),
      artifactIds: taskArtifactIds(state),
      uncheckedChatIds: uncheckedTaskChatIds(state),
    });
    const harnessIds = new Map<string, string>();
    for (const chat of chats) {
      const harnessId = byId[chat.id].settings?.harnessId;
      if (harnessId !== undefined) harnessIds.set(chat.id, harnessId);
    }
    const next: WorkerRows =
      chats.length === 0 ? NO_ROWS : { chats, harnessIds };
    const result =
      last !== null && sameRows(last.result, next) ? last.result : next;
    last = {
      chats: state.chats,
      artifacts: state.artifacts,
      deletedArtifacts: state.deletedArtifacts,
      chatMigration: state.chatMigration,
      result,
    };
    return result;
  };
}

/**
 * The two lists: Working before Waiting in the first, each part and the
 * failed list most recently updated first, ties by id.
 */
export function courierWorkerLists(
  rows: WorkerRows,
  activity: EpicAgentActivity,
  failures: ReadonlyMap<string, boolean>,
): CourierWorkerLists {
  if (rows.chats.length === 0) return NO_WORKER_LISTS;
  const workers = rows.chats.map((chat): CourierWorker => ({
    id: chat.id,
    title: chat.title,
    hostId: chat.hostId,
    updatedAt: chat.updatedAt,
    harnessId: rows.harnessIds.get(chat.id) ?? null,
    pendingMove: chat.pendingMove,
    activity: activity.turn.has(chat.id)
      ? "working"
      : activity.working.has(chat.id)
        ? "waiting"
        : null,
    failed:
      chat.hostId !== null &&
      failures.get(chatFailureKey(chat.hostId, chat.id)) === true,
  }));
  const working = workers
    .filter((worker) => worker.activity !== null)
    .sort(
      (left, right) =>
        activityRank(left) - activityRank(right) || newestFirst(left, right),
    );
  const failed = workers.filter((worker) => worker.failed).sort(newestFirst);
  return {
    working: working.length === 0 ? NO_WORKERS : working,
    failed: failed.length === 0 ? NO_WORKERS : failed,
  };
}

function activityRank(worker: CourierWorker): number {
  return worker.activity === "working" ? 0 : 1;
}

function newestFirst(left: CourierWorker, right: CourierWorker): number {
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt - left.updatedAt;
  }
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

/**
 * Closes the chat's open list once the count it lists falls to zero: not
 * when it opens at zero, as it does when the panel opens a bot's chat with
 * the list showing before its workers have arrived.
 */
function useCloseEmptiedList(chatId: string, lists: CourierWorkerLists): void {
  const working = lists.working.length;
  const failed = lists.failed.length;
  const previous = useRef<Readonly<Record<WorkerList, number>>>({
    working,
    failed,
  });
  useEffect(() => {
    const before = previous.current;
    previous.current = { working, failed };
    const open = workerListOpen(chatId);
    if (open === null) return;
    const now = open === "working" ? working : failed;
    if (before[open] > 0 && now === 0) setWorkerListOpen(chatId, null);
  }, [chatId, working, failed]);
}

function sameRows(left: WorkerRows, right: WorkerRows): boolean {
  if (left === right) return true;
  if (left.chats.length !== right.chats.length) return false;
  if (left.harnessIds.size !== right.harnessIds.size) return false;
  for (const [id, harnessId] of left.harnessIds) {
    if (right.harnessIds.get(id) !== harnessId) return false;
  }
  return left.chats.every((chat, index) => {
    const other = right.chats.at(index);
    return (
      other !== undefined &&
      chat.id === other.id &&
      chat.title === other.title &&
      chat.hostId === other.hostId &&
      chat.updatedAt === other.updatedAt &&
      chat.pendingMove === other.pendingMove
    );
  });
}

function sameLists(
  left: CourierWorkerLists,
  right: CourierWorkerLists,
): boolean {
  return (
    sameWorkers(left.working, right.working) &&
    sameWorkers(left.failed, right.failed)
  );
}

function sameWorkers(
  left: ReadonlyArray<CourierWorker>,
  right: ReadonlyArray<CourierWorker>,
): boolean {
  return (
    left.length === right.length &&
    left.every((worker, index) => {
      const other = right.at(index);
      return (
        other !== undefined &&
        worker.id === other.id &&
        worker.title === other.title &&
        worker.hostId === other.hostId &&
        worker.updatedAt === other.updatedAt &&
        worker.harnessId === other.harnessId &&
        worker.pendingMove === other.pendingMove &&
        worker.activity === other.activity &&
        worker.failed === other.failed
      );
    })
  );
}
