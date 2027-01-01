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
import { ensureChatsHeld } from "@/lib/chats/ensure-chats-held";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";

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
  const { epicIdsKey, artifactsKey, chatsKey } = mentionKeys(text);
  const subscribe = useCallback(
    (listener: () => void): (() => void) =>
      subscribeToNames({ epicIdsKey, artifactsKey, chatsKey }, listener),
    [epicIdsKey, artifactsKey, chatsKey],
  );
  const getSnapshot = useCallback(
    () => mentionNamesFromOpenTasks(text, marks),
    [marks, text],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Separators for the mentions key; no task or artifact id holds them. */
const KEY_PART = "\u0000";
const KEY_ENTRY = "\u0001";

/**
 * Calls `listener` when a name `mentionNamesFromOpenTasks` gives a mention in
 * `text` may have changed, and holds its named rows until it is stopped.
 */
export function subscribeToMentionNames(
  text: string,
  listener: () => void,
): () => void {
  return subscribeToNames(mentionKeys(text), listener);
}

/** What `text` mentions, as strings that stand while its mentions do. */
interface MentionKeys {
  readonly epicIdsKey: string;
  readonly artifactsKey: string;
  readonly chatsKey: string;
}

function mentionKeys(text: string): MentionKeys {
  const artifacts = new Set<string>();
  const chats = new Set<string>();
  mentionNamesInText(
    text,
    {
      chatTitle: (epicId, chatId) => {
        chats.add(`${epicId}${KEY_PART}${chatId}`);
        return null;
      },
      artifactTitle: (epicId, artifactId) => {
        artifacts.add(`${epicId}${KEY_PART}${artifactId}`);
        return null;
      },
      taskTitle: () => null,
    },
    "kept",
  );
  return {
    epicIdsKey: mentionedEpicIds(text).join(" "),
    artifactsKey: [...artifacts].join(KEY_ENTRY),
    chatsKey: [...chats].join(KEY_ENTRY),
  };
}

function namesByTask(key: string): ReadonlyMap<string, readonly string[]> {
  const byTask = new Map<string, string[]>();
  for (const entry of key.split(KEY_ENTRY)) {
    if (entry.length === 0) continue;
    const cut = entry.indexOf(KEY_PART);
    const epicId = entry.slice(0, cut);
    const id = entry.slice(cut + KEY_PART.length);
    const ids = byTask.get(epicId);
    if (ids === undefined) byTask.set(epicId, [id]);
    else ids.push(id);
  }
  return byTask;
}

function subscribeToNames(
  { epicIdsKey, artifactsKey, chatsKey }: MentionKeys,
  listener: () => void,
): () => void {
  if (epicIdsKey.length === 0) return () => undefined;
  const epicIds = epicIdsKey.split(" ");
  const artifacts = namesByTask(artifactsKey);
  const chats = namesByTask(chatsKey);
  const registry = getOpenEpicRegistry();
  const controller = getEpicSessionController();
  let boundTo: ReadonlyArray<object | null> = [];
  let unbindStores: ReadonlyArray<() => void> = [];
  const bindStores = (): boolean => {
    const handles = epicIds.map((epicId) => registry.peek(epicId));
    const indexSessions = epicIds.map((epicId) =>
      controller.readArtifactIndexDisplaySession(epicId),
    );
    const next = [...handles, ...indexSessions];
    if (
      next.length === boundTo.length &&
      next.every((bound, index) => bound === boundTo[index])
    ) {
      return false;
    }
    for (const unbind of unbindStores) unbind();
    boundTo = next;
    unbindStores = epicIds.flatMap((epicId, index) => {
      const handle = handles[index];
      const bound = handle === null ? [] : [handle.store.subscribe(listener)];
      const chatIds = chats.get(epicId);
      if (handle !== null && chatIds !== undefined) {
        bound.push(ensureChatsHeld(handle, chatIds, handle.hostId));
      }
      // A task read through the index lane names its artifacts from
      // their pins, held while the text is shown.
      const indexSession = indexSessions[index];
      if (indexSession === null) return bound;
      const pins = (artifacts.get(epicId) ?? []).map(
        (artifactId) =>
          indexSession.labels?.hold(artifactId) ??
          indexSession.acquirePin(artifactId, "row"),
      );
      return [...bound, indexSession.store.subscribe(listener), ...pins];
    });
    return true;
  };
  bindStores();
  // A task opened or closed here, or its index session opening, changes
  // the names without any store this holds emitting.
  const unsubscribeRegistry = registry.subscribe(() => {
    bindStores();
    listener();
  });
  const unsubscribeController = controller.subscribe(() => {
    if (bindStores()) listener();
  });
  return () => {
    unsubscribeRegistry();
    unsubscribeController();
    for (const unbind of unbindStores) unbind();
  };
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
 * An artifact's title from its pin in a task read through the index lane: a
 * live one's, a deleted one's as it was, or while it waits or the index is
 * held the last one heard; `null` for none.
 */
function pinnedArtifactTitle(
  indexSession: ArtifactIndexSession,
  artifactId: string,
): string | null {
  const label = indexSession.labels?.title(artifactId);
  if (label !== undefined && label !== null)
    return displayTitle(label.title, label.kind);
  const view = readArtifactPin(indexSession, artifactId, "row");
  const answer = view.state === "pending" ? view.previous : view;
  if (answer === null) return null;
  switch (answer.state) {
    case "live":
      return displayTitle(answer.row.artifact.title, answer.row.artifact.kind);
    case "deleted":
      return answer.marker === null
        ? null
        : displayTitle(answer.marker.title, answer.marker.kind);
    case "unknownId":
      return null;
  }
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
    const open = openTask(epicId);
    if (open === null) return null;
    const task = taskAsDrawn(open);
    if (!Object.hasOwn(task.chats.byId, chatId)) return null;
    // An untitled bot or thread by its own untitled name, as its chip has it.
    return displayTitle(
      task.chats.byId[chatId].title,
      chatTitleKindIn(task, chatId),
    );
  },
  artifactTitle: (epicId, artifactId) => {
    const task = openTask(epicId);
    if (task === null) return null;
    const indexSession =
      getEpicSessionController().readArtifactIndexDisplaySession(epicId);
    return indexSession === null
      ? artifactTitleIn(task, artifactId)
      : pinnedArtifactTitle(indexSession, artifactId);
  },
  taskTitle: (epicId) => {
    const task = openTask(epicId);
    return task === null ? null : taskMentionTitleFromRawTitle(task.epic.title);
  },
};
