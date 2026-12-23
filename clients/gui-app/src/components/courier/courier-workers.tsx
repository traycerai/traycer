import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  courierWorkerLists,
  CourierWorkersContext,
  NO_WORKER_LISTS,
  NO_WORKER_MODELS,
  NO_WORKER_ROWS,
  PreloadedWorkerModelsContext,
  sameWorkerLists,
  sameWorkerRows,
  type CourierWorkerLists,
  type WorkerModels,
  type WorkerRows,
} from "@/components/courier/courier-worker-lists";
import { useCourierLine } from "@/components/courier/courier-skin-context";
import { WorkerModelsPreload } from "@/components/courier/worker-models";
import { useChatFailuresIn } from "@/components/notifications/notification-indicator-context";
import { useChatIndicatorHostScopes } from "@/components/notifications/use-chat-indicator-host-scopes";
import {
  chatWorkerRows,
  taskChatRowOf,
} from "@/components/task-bots/task-panel/task-bots-model";
import { useTaskChatIndicatorHostScopes } from "@/components/task-bots/task-panel/task-chat-indicator-host-scopes";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { uncheckedTaskChatIds } from "@/lib/bots-in-tasks/task-chat-census";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  markWorkerListShown,
  setWorkerListOpen,
  useWorkerListEntry,
} from "@/stores/task-bots/working-agents-open-store";

/**
 * Provides the worker lists of the chat `chatId` while it is a bot's or a
 * thread's, in either view, and nothing otherwise.
 *
 * The lists are read by a reader mounted beside the children only while the
 * chat has workers: what each worker is doing, and its failure under its own
 * host. A chat with none (every chat that is not a bot's) reads no activity
 * and asks no host anything. The reader folds the hosts' answers itself and
 * hands its lists up before the frame is painted, rather than providing the
 * answers below, so nothing else under this chat reads other indicators than
 * before. Its slot comes first and is kept when empty, so the children are
 * never remounted.
 *
 * A list that has shown workers and has none left is closed, so it does not
 * open again by itself with the next worker (see `WorkerListEntry`).
 */
export function CourierWorkersProvider(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, chatId } = props;
  const enabled = useCourierLine();
  const rows = useChatWorkerRows(chatId, enabled);
  const [read, setRead] = useState<CourierWorkerLists | null>(null);
  const [models, setModels] = useState<WorkerModels>(NO_WORKER_MODELS);
  const hasWorkers = rows.chats.length > 0;
  const lists = hasWorkers ? (read ?? NO_WORKER_LISTS) : NO_WORKER_LISTS;
  // Known once the reader has answered, or at once for a chat with none.
  const known = !hasWorkers || read !== null;
  useCloseEmptiedList({ epicId, chatId, lists, known, enabled });
  return (
    <>
      {hasWorkers ? (
        <>
          <WorkerListsReader epicId={epicId} rows={rows} onLists={setRead} />
          <WorkerModelsPreload
            epicId={epicId}
            lists={lists}
            onModels={setModels}
          />
        </>
      ) : null}
      <PreloadedWorkerModelsContext value={models}>
        <CourierWorkersContext value={lists}>
          {props.children}
        </CourierWorkersContext>
      </PreloadedWorkerModelsContext>
    </>
  );
}

/**
 * Reads what each of the chat's workers is doing and each one's failure under
 * its own host, by the rule a chat's icon draws its failure tone with, and
 * reports every new pair of lists, `null` when it goes. Draws nothing.
 */
function WorkerListsReader(props: {
  readonly epicId: string;
  readonly rows: WorkerRows;
  readonly onLists: (lists: CourierWorkerLists | null) => void;
}): ReactNode {
  const { epicId, rows, onLists } = props;
  const activity = useEpicAgentActivity(epicId);
  const scopes = useTaskChatIndicatorHostScopes(epicId, rows.chats);
  const { indicators } = useChatIndicatorHostScopes(scopes);
  const entities = useMemo(
    () =>
      rows.chats.flatMap((chat) =>
        chat.hostId === null
          ? []
          : [{ epicId, chatId: chat.id, originHostId: chat.hostId }],
      ),
    [epicId, rows],
  );
  const failures = useChatFailuresIn(entities, indicators);
  const lists = useStableValue(
    useMemo(
      () => courierWorkerLists(rows, activity, failures),
      [rows, activity, failures],
    ),
    sameWorkerLists,
  );
  // Before paint, so the chips never show a frame late.
  useLayoutEffect(() => {
    onLists(lists);
  }, [lists, onLists]);
  useLayoutEffect(
    () => () => {
      onLists(null);
    },
    [onLists],
  );
  return null;
}

/**
 * The chat's workers in the open task; `NO_WORKER_ROWS`, with no subscription
 * to the task, while `enabled` is off.
 */
function useChatWorkerRows(chatId: string, enabled: boolean): WorkerRows {
  const handle = useMaybeOpenEpicHandle();
  const store = enabled ? (handle?.store ?? null) : null;
  const select = useMemo(() => workerRowsSelector(chatId), [chatId]);
  const subscribe = useCallback(
    (onChange: () => void) =>
      store === null ? () => undefined : store.subscribe(onChange),
    [store],
  );
  const getSnapshot = useCallback(
    () => (store === null ? NO_WORKER_ROWS : select(store.getState())),
    [store, select],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * A selector of the chat's workers that answers the same object until the
 * task's chats, artifacts, chat checks or chat starters change, and while
 * what it would answer is equal.
 */
function workerRowsSelector(
  chatId: string,
): (state: OpenEpicState) => WorkerRows {
  let last: {
    readonly chats: OpenEpicState["chats"];
    readonly artifacts: OpenEpicState["artifacts"];
    readonly deletedArtifacts: OpenEpicState["deletedArtifacts"];
    readonly chatMigration: OpenEpicState["chatMigration"];
    readonly chatRecordStarters: OpenEpicState["chatRecordStarters"];
    readonly result: WorkerRows;
  } | null = null;
  return (state) => {
    if (
      last !== null &&
      last.chats === state.chats &&
      last.artifacts === state.artifacts &&
      last.deletedArtifacts === state.deletedArtifacts &&
      last.chatMigration === state.chatMigration &&
      last.chatRecordStarters === state.chatRecordStarters
    ) {
      return last.result;
    }
    const { byId } = state.chats;
    const chats = chatWorkerRows({
      chatId,
      chats: state.chats.allIds.flatMap((id) =>
        Object.hasOwn(byId, id)
          ? [taskChatRowOf(byId[id], state.chatRecordStarters)]
          : [],
      ),
      artifactIds: taskArtifactIds(state),
      uncheckedChatIds: uncheckedTaskChatIds(state),
    });
    const harnessIds = new Map<string, string>();
    for (const chat of chats) {
      // The record row's summary is the synced, current answer; a document
      // entry's settings are a frozen copy, read only where no row states one.
      const row = byId[chat.id];
      const harnessId = row.runSettingsSummary ?? row.settings?.harnessId;
      if (harnessId !== undefined) harnessIds.set(chat.id, harnessId);
    }
    const next: WorkerRows =
      chats.length === 0 ? NO_WORKER_ROWS : { chats, harnessIds };
    const result =
      last !== null && sameWorkerRows(last.result, next) ? last.result : next;
    last = {
      chats: state.chats,
      artifacts: state.artifacts,
      deletedArtifacts: state.deletedArtifacts,
      chatMigration: state.chatMigration,
      chatRecordStarters: state.chatRecordStarters,
      result,
    };
    return result;
  };
}

/**
 * Keeps the chat's open list honest: marks it shown once it has workers, and
 * closes it once a list that has shown workers has none, as soon as the
 * counts are known. A list asked for before its workers arrive (the panel's
 * way in) stays open until they do.
 */
function useCloseEmptiedList(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly lists: CourierWorkerLists;
  readonly known: boolean;
  readonly enabled: boolean;
}): void {
  const { epicId, chatId, lists, known, enabled } = input;
  const entry = useWorkerListEntry(epicId, chatId);
  const working = lists.working.length;
  const failed = lists.failed.length;
  useEffect(() => {
    if (entry === null) return;
    if (!enabled) {
      setWorkerListOpen(epicId, chatId, null);
      return;
    }
    const count = entry.list === "working" ? working : failed;
    if (count > 0) {
      markWorkerListShown(epicId, chatId);
      return;
    }
    if (entry.shown && known) setWorkerListOpen(epicId, chatId, null);
  }, [epicId, chatId, entry, working, failed, known, enabled]);
}
