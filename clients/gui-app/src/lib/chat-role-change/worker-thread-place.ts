import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import { owningBotId } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

export type ThreadPlace = Extract<ChatRolePlace, { readonly kind: "thread" }>;

/**
 * Where a worker goes as a thread: under the nearest thread above it that can
 * take it, else directly under its bot. `null` while its bot cannot take it.
 */
export function workerThreadPlace(
  state: TaskChatCensusState,
  chatId: string,
): ThreadPlace | null {
  const { byId } = state.chats;
  const worker = chatRow(byId, chatId);
  const botChatId = owningBotId(byId, chatId, taskChatCensus(state));
  if (worker === null || botChatId === null) return null;
  const canTake = (chat: ChatProjection): boolean =>
    chat.ownedByViewer &&
    chat.archivedAt === null &&
    chat.hostId === worker.hostId &&
    !chat.pendingMove;
  const bot = chatRow(byId, botChatId);
  if (bot === null || bot.chatKind !== "bot" || !canTake(bot)) return null;
  const seen = new Set<string>([botChatId]);
  let above = worker.parentId;
  while (above !== null && !seen.has(above)) {
    seen.add(above);
    const chat = chatRow(byId, above);
    if (chat === null) break;
    if (
      chat.chatKind === "thread" &&
      chat.threadOf === botChatId &&
      !chat.external &&
      canTake(chat)
    )
      return { kind: "thread", botChatId, parentChatId: chat.id };
    // A thread's `parentId` is its bot, also when it stands under a thread.
    above = chat.originThreadId ?? chat.parentId;
  }
  return { kind: "thread", botChatId, parentChatId: botChatId };
}
