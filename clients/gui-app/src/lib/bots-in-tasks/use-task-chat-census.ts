import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { taskChatCensus } from "./task-chat-census";
import { censusOf, type TaskChatCensus } from "./classify-task-chat";

/** No task in context: no chat of it, artifacts not known. */
const NO_TASK_CENSUS: TaskChatCensus = censusOf({
  chatIds: [],
  artifactIds: null,
  uncheckedChatIds: [],
});

type CensusSlice = "chats" | "artifacts" | "deletedArtifacts" | "chatMigration";

/** One slice of the open task's state, stable by reference until it changes. */
function useMaybeTaskSlice<Key extends CensusSlice>(
  handle: OpenEpicStoreHandle | null,
  key: Key,
): OpenEpicState[Key] | null {
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const getSnapshot = useCallback(
    () => (handle === null ? null : handle.store.getState()[key]),
    [handle, key],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * The open task's census, recomputed when its chats, its artifacts or the
 * chats its computer could not check change.
 * Tolerant, like `useMaybeEpicStore`: outside a task session it is empty, and
 * a chat reads as the panel would read it knowing no other chat of the task.
 */
export function useTaskChatCensus(): TaskChatCensus {
  const handle = useMaybeOpenEpicHandle();
  const chats = useMaybeTaskSlice(handle, "chats");
  const artifacts = useMaybeTaskSlice(handle, "artifacts");
  const deletedArtifacts = useMaybeTaskSlice(handle, "deletedArtifacts");
  const chatMigration = useMaybeTaskSlice(handle, "chatMigration");
  return useMemo(
    () =>
      chats === null ||
      artifacts === null ||
      deletedArtifacts === null ||
      chatMigration === null
        ? NO_TASK_CENSUS
        : taskChatCensus({ chats, artifacts, deletedArtifacts, chatMigration }),
    [chats, artifacts, deletedArtifacts, chatMigration],
  );
}
