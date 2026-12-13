import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { chatTitleKind, type ChatTitleKind } from "./chat-title-kind";
import {
  censusOf,
  taskArtifactIds,
  type TaskChatCensus,
} from "./classify-task-chat";

/*
 * The open task's census, shared while its ids are unchanged, and a chat's kind
 * read through it. Kept apart from `chat-title-kind.ts`, which the epic runtime
 * worker reaches through the projection: the cache below is module state, and
 * a worker importing it would get a second copy (`worker-graph-singletons`).
 * Only the main thread's task readers import this module.
 */

export type TaskChatCensusState = Pick<
  OpenEpicState,
  "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
>;

const NO_UNCHECKED_CHATS: ReadonlyArray<string> = [];

/** The last answer per migration result, kept while its content is unchanged. */
const uncheckedIdsByResult = new WeakMap<
  ChatMigrationResult,
  ReadonlyArray<string>
>();

/**
 * The open task's chats its status-lane computer says its chat update could
 * not check, stable by reference while the answer is unchanged.
 *
 * An entry names the chat its record is keyed by, its id and its owner: it
 * names this task's row with that id when the row's owner is that owner, or
 * is not known, as `chatPowers` reads it. A row with the same id and another
 * owner is another chat.
 */
export function uncheckedTaskChatIds(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
): ReadonlyArray<string> {
  const result = state.chatMigration.result;
  if (result === null || result.uncheckedChatIds.length === 0) {
    return NO_UNCHECKED_CHATS;
  }
  const { byId } = state.chats;
  const ids = result.uncheckedChatIds.flatMap((entry) => {
    if (!Object.hasOwn(byId, entry.chatId)) return [];
    const owner = byId[entry.chatId].userId;
    return owner === null || owner === entry.ownerUserId ? [entry.chatId] : [];
  });
  if (ids.length === 0) return NO_UNCHECKED_CHATS;
  const previous = uncheckedIdsByResult.get(result);
  if (
    previous !== undefined &&
    previous.length === ids.length &&
    previous.every((id, index) => id === ids[index])
  ) {
    return previous;
  }
  uncheckedIdsByResult.set(result, ids);
  return ids;
}

interface CachedCensus {
  readonly artifactIds: readonly string[];
  readonly deletedArtifactIds: readonly string[];
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly census: TaskChatCensus;
}

/**
 * The last census built per chat id list. A census reads ids only, and each id
 * list keeps its reference until a chat or an artifact is added or removed, or
 * the unchecked chats change, so every reader of an unchanged task shares one.
 */
const censusByChatIds = new WeakMap<readonly string[], CachedCensus>();

/** The open task's chats and artifacts, as the task panel reads its chats. */
export function taskChatCensus(state: TaskChatCensusState): TaskChatCensus {
  const chatIds = state.chats.allIds;
  const uncheckedChatIds = uncheckedTaskChatIds(state);
  const cached = censusByChatIds.get(chatIds);
  if (
    cached !== undefined &&
    cached.artifactIds === state.artifacts.allIds &&
    cached.deletedArtifactIds === state.deletedArtifacts.allIds &&
    cached.uncheckedChatIds === uncheckedChatIds
  ) {
    return cached.census;
  }
  const census = censusOf({
    chatIds,
    artifactIds: taskArtifactIds(state),
    uncheckedChatIds,
  });
  censusByChatIds.set(chatIds, {
    artifactIds: state.artifacts.allIds,
    deletedArtifactIds: state.deletedArtifacts.allIds,
    uncheckedChatIds,
    census,
  });
  return census;
}

/** {@link chatTitleKind} of a chat in a task's state; `chat` when it has no row there. */
export function chatTitleKindIn(
  state: TaskChatCensusState,
  chatId: string,
): ChatTitleKind {
  if (!Object.hasOwn(state.chats.byId, chatId)) return "chat";
  return chatTitleKind(state.chats.byId[chatId], taskChatCensus(state));
}
