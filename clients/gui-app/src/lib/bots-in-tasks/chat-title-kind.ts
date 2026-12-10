import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  censusOf,
  classifiableChat,
  settledTaskChatRole,
  taskArtifactIds,
  type TaskChatCensus,
  type TaskChatSource,
} from "./classify-task-chat";

/**
 * The kind a chat is named by (`displayTitle`'s kind for it): a `bot` reads
 * "New bot" untitled, a `thread` "New thread", an `agent` "Untitled agent".
 * `chat` is a chat whose kind is not settled - an old chat on an artifact, one
 * whose parent has not arrived, one still being moved in - and keeps the
 * word every other chat surface uses, "Untitled agent".
 */
export type ChatTitleKind = "bot" | "thread" | "agent" | "chat";

/**
 * What a chat is called as a thing, where the app names its kind beside or in
 * place of its title (the mobile sync indicator). A `chat` keeps "Agent", the
 * word every other chat surface uses.
 */
export const CHAT_TITLE_KIND_LABELS: Readonly<Record<ChatTitleKind, string>> = {
  bot: "Bot",
  thread: "Thread",
  agent: "Agent",
  chat: "Agent",
};

type TaskChatsState = Pick<
  OpenEpicState,
  "chats" | "artifacts" | "deletedArtifacts"
>;

interface CachedCensus {
  readonly artifactIds: readonly string[];
  readonly deletedArtifactIds: readonly string[];
  readonly census: TaskChatCensus;
}

/**
 * The last census built per chat id list. A census reads ids only, and each id
 * list keeps its reference until a chat or an artifact is added or removed, so
 * every reader of an unchanged task shares one.
 */
const censusByChatIds = new WeakMap<readonly string[], CachedCensus>();

/** The open task's chats and artifacts, as the task panel reads its chats. */
export function taskChatCensus(state: TaskChatsState): TaskChatCensus {
  const chatIds = state.chats.allIds;
  const cached = censusByChatIds.get(chatIds);
  if (
    cached !== undefined &&
    cached.artifactIds === state.artifacts.allIds &&
    cached.deletedArtifactIds === state.deletedArtifacts.allIds
  ) {
    return cached.census;
  }
  const census = censusOf({ chatIds, artifactIds: taskArtifactIds(state) });
  censusByChatIds.set(chatIds, {
    artifactIds: state.artifacts.allIds,
    deletedArtifactIds: state.deletedArtifacts.allIds,
    census,
  });
  return census;
}

/**
 * A chat of the open task by the role the task panel settles for it
 * (`settledTaskChatRole`): its stated kind, else its position.
 */
export function chatTitleKind(
  chat: TaskChatSource,
  census: TaskChatCensus,
): ChatTitleKind {
  const role = settledTaskChatRole(classifiableChat(chat), census);
  return role === "bot" || role === "thread" || role === "agent"
    ? role
    : "chat";
}

/** {@link chatTitleKind} of a chat in a task's state; `chat` when it has no row there. */
export function chatTitleKindIn(
  state: TaskChatsState,
  chatId: string,
): ChatTitleKind {
  if (!Object.hasOwn(state.chats.byId, chatId)) return "chat";
  return chatTitleKind(state.chats.byId[chatId], taskChatCensus(state));
}

/**
 * A cloud list row: only the kind its owning computer stated. The list never
 * places a row by its position (`cloud-chat-kind.ts`), and neither does the
 * task panel's teammate list; a row that states none keeps `chat`.
 */
export function statedChatTitleKind(
  row: CloudChatSummary | CloudChatSummaryV13,
): ChatTitleKind {
  return "chatKind" in row && row.chatKind !== undefined
    ? row.chatKind
    : "chat";
}
