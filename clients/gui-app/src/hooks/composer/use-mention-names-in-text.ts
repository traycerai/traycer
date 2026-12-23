import { useCallback, useSyncExternalStore } from "react";
import {
  mentionedEpicIds,
  mentionNamesInText,
  type MentionLineMarks,
  type MentionNameLookup,
} from "@/lib/composer/mentions/mention-names-in-text";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * `text`, a message's plain text, with each mention in it read as its name
 * (`mentionNamesInText`), from the tasks open in this window, with markdown's
 * marks `kept` or `dropped` around them. It follows a rename, and a task that
 * opens or closes.
 */
export function useMentionNamesInText(
  text: string,
  marks: MentionLineMarks,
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
    () => mentionNamesFromOpenTasks(text, marks),
    [marks, text],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** {@link useMentionNamesInText} as the names stand now, for a reader outside render. */
export function mentionNamesFromOpenTasks(
  text: string,
  marks: MentionLineMarks,
): string {
  return mentionNamesInText(text, OPEN_TASK_NAMES, marks);
}

function openTask(epicId: string): OpenEpicState | null {
  return getOpenEpicRegistry().peek(epicId)?.store.getState() ?? null;
}

/**
 * An artifact's title, or a deleted one's as it was, an untitled one by its
 * kind's untitled name; `null` for neither.
 */
function artifactTitleIn(
  task: OpenEpicState,
  artifactId: string,
): string | null {
  if (Object.hasOwn(task.artifacts.byId, artifactId)) {
    const artifact = task.artifacts.byId[artifactId];
    return displayTitle(artifact.title, artifact.kind);
  }
  if (Object.hasOwn(task.deletedArtifacts.byId, artifactId)) {
    const artifact = task.deletedArtifacts.byId[artifactId];
    return displayTitle(artifact.title, artifact.kind);
  }
  return null;
}

const OPEN_TASK_NAMES: MentionNameLookup = {
  chatTitle: (epicId, chatId) => {
    const task = openTask(epicId);
    if (task === null || !Object.hasOwn(task.chats.byId, chatId)) return null;
    // An untitled bot or thread by its own untitled name, as its chip has it.
    return displayTitle(
      task.chats.byId[chatId].title,
      chatTitleKindIn(task, chatId),
    );
  },
  artifactTitle: (epicId, artifactId) => {
    const task = openTask(epicId);
    return task === null ? null : artifactTitleIn(task, artifactId);
  },
  taskTitle: (epicId) => {
    const task = openTask(epicId);
    return task === null ? null : taskMentionTitleFromRawTitle(task.epic.title);
  },
};
