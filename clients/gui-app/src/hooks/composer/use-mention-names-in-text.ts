import { useCallback, useSyncExternalStore } from "react";
import {
  mentionedEpicIds,
  mentionNamesInText,
  type MentionNameLookup,
} from "@/lib/composer/mentions/mention-names-in-text";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * `text`, a message's plain text, with each mention in it read as its name
 * (`mentionNamesInText`), from the tasks open in this window, and the text
 * around the names passed through `outside` when given. It follows a rename,
 * and a task that opens or closes. `outside` must keep its identity across
 * renders.
 */
export function useMentionNamesInText(
  text: string,
  outside: ((text: string) => string) | null,
): string {
  const epicIdsKey = mentionedEpicIds(text).join(" ");
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (epicIdsKey.length === 0) return () => undefined;
      const epicIds = epicIdsKey.split(" ");
      const registry = getOpenEpicRegistry();
      let unsubscribeStores: ReadonlyArray<() => void> = [];
      const bindStores = (): void => {
        for (const unsubscribe of unsubscribeStores) unsubscribe();
        unsubscribeStores = epicIds.flatMap((epicId) => {
          const handle = registry.peek(epicId);
          return handle === null ? [] : [handle.store.subscribe(listener)];
        });
      };
      bindStores();
      // A task opened or closed here changes the names without any store
      // this holds emitting.
      const unsubscribeRegistry = registry.subscribe(() => {
        bindStores();
        listener();
      });
      return () => {
        unsubscribeRegistry();
        for (const unsubscribe of unsubscribeStores) unsubscribe();
      };
    },
    [epicIdsKey],
  );
  const getSnapshot = useCallback(
    () => mentionNamesInText(text, OPEN_TASK_NAMES, outside),
    [outside, text],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function openTask(epicId: string): OpenEpicState | null {
  return getOpenEpicRegistry().peek(epicId)?.store.getState() ?? null;
}

/** An artifact's title, or a deleted one's as it was; `""` for neither. */
function artifactTitleIn(task: OpenEpicState, artifactId: string): string {
  if (Object.hasOwn(task.artifacts.byId, artifactId)) {
    return task.artifacts.byId[artifactId].title;
  }
  if (Object.hasOwn(task.deletedArtifacts.byId, artifactId)) {
    return task.deletedArtifacts.byId[artifactId].title;
  }
  return "";
}

const OPEN_TASK_NAMES: MentionNameLookup = {
  chatTitle: (epicId, chatId) => {
    const chats = openTask(epicId)?.chats.byId;
    if (chats === undefined || !Object.hasOwn(chats, chatId)) return null;
    return displayTitle(chats[chatId].title, "chat");
  },
  artifactTitle: (epicId, artifactId) => {
    const task = openTask(epicId);
    if (task === null) return null;
    const title = artifactTitleIn(task, artifactId);
    return title.length > 0 ? title : null;
  },
  taskTitle: (epicId) => {
    const task = openTask(epicId);
    return task === null ? null : taskMentionTitleFromRawTitle(task.epic.title);
  },
};
