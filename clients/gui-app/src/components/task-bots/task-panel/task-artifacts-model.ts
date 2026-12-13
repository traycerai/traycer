import type {
  ArtifactProjection,
  ArtifactsSlice,
  CommentThreadsSlice,
} from "@/stores/epics/open-epic/types";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";

export interface TaskArtifactEntry {
  readonly artifact: ArtifactProjection;
  readonly bot: TaskChatRow | null;
  /** Every comment thread on the artifact, resolved ones included. */
  readonly comments: number;
}

/**
 * The task's artifacts, newest first. A bot is named when the artifact sits
 * under one of the task's chats.
 */
export function taskArtifactEntries(input: {
  readonly artifacts: ArtifactsSlice;
  readonly comments: CommentThreadsSlice;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReadonlyArray<TaskArtifactEntry> {
  const chatsById = new Map(input.chats.map((chat) => [chat.id, chat]));
  const botsById = new Map(input.bots.map((bot) => [bot.chat.id, bot.chat]));
  const entries: TaskArtifactEntry[] = [];
  for (const id of input.artifacts.allIds) {
    if (!Object.hasOwn(input.artifacts.byId, id)) continue;
    const artifact = input.artifacts.byId[id];
    const comments = Object.hasOwn(input.comments.byArtifactId, id)
      ? input.comments.byArtifactId[id].length
      : 0;
    const botId =
      artifact.parentId === null
        ? null
        : owningBotId(artifact.parentId, chatsById, botsById);
    entries.push({
      artifact,
      bot: botId === null ? null : (botsById.get(botId) ?? null),
      comments,
    });
  }
  return entries.sort(
    (left, right) => right.artifact.updatedAt - left.artifact.updatedAt,
  );
}

/** The bot a chat answers to: itself, its thread's bot, or its parent's. */
function owningBotId(
  chatId: string,
  chats: ReadonlyMap<string, TaskChatRow>,
  bots: ReadonlyMap<string, TaskChatRow>,
): string | null {
  const seen = new Set<string>();
  let current: string | null = chatId;
  while (current !== null && !seen.has(current)) {
    if (bots.has(current)) return current;
    seen.add(current);
    const row = chats.get(current);
    if (row === undefined) return null;
    current = row.threadOf ?? row.parentId;
  }
  return null;
}
