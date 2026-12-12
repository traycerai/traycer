import type {
  ChatMigrationResult,
  ChatMigrationSlice,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";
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

type TaskChatsState = Pick<
  OpenEpicState,
  "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
>;

const NO_UNCHECKED_CHATS: ReadonlyArray<string> = [];

const uncheckedIdsByResult = new WeakMap<
  ChatMigrationResult,
  ReadonlyArray<string>
>();

/**
 * The chats the open task's status-lane computer says its chat update could
 * not check, stable by reference while that answer is unchanged.
 */
export function uncheckedTaskChatIds(state: {
  readonly chatMigration: ChatMigrationSlice;
}): ReadonlyArray<string> {
  const result = state.chatMigration.result;
  if (result === null || result.uncheckedChatIds.length === 0) {
    return NO_UNCHECKED_CHATS;
  }
  const cached = uncheckedIdsByResult.get(result);
  if (cached !== undefined) return cached;
  const ids = result.uncheckedChatIds.map((chat) => chat.chatId);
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
export function taskChatCensus(state: TaskChatsState): TaskChatCensus {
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
  state: TaskChatsState,
  chatId: string,
): ChatTitleKind {
  if (!Object.hasOwn(state.chats.byId, chatId)) return "chat";
  return chatTitleKind(state.chats.byId[chatId], taskChatCensus(state));
}
