import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import { owningBotId } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

export interface ChatToSend {
  readonly id: string;
  /** What the person saw it to be. */
  readonly kind: ChatKind;
  /** The picked chats that come along with it, so that they are not sent. */
  readonly along: readonly string[];
}

/** Whether the chat is what it is to become, a worker also under a worker. */
export function isThere(
  state: TaskChatCensusState,
  { id, chatKind }: ChatProjection,
  place: ChatRolePlace,
): boolean {
  return (
    chatKind === place.kind &&
    (place.kind === "bot" ||
      owningBotId(state.chats.byId, id, taskChatCensus(state)) ===
        place.botChatId)
  );
}

/** What to send for the picked chats, by the computer it goes to. */
export function planRoleChanges(
  state: TaskChatCensusState,
  picked: readonly ChatProjection[],
  place: ChatRolePlace,
): ReadonlyMap<string, readonly ChatToSend[]> {
  const moving = picked.filter((chat) => !isThere(state, chat, place));
  const movingIds = new Set(moving.map(({ id }) => id));
  const leaders = new Map(
    moving.map((chat) => [
      chat.id,
      // Only a worker keeps its place under a chat that changes.
      place.kind === "agent"
        ? leaderOf(chat, movingIds, state.chats.byId)
        : null,
    ]),
  );
  const plan = new Map<string, readonly ChatToSend[]>();
  for (const { id, hostId, chatKind } of moving) {
    if (hostId === null || chatKind === undefined || leaders.get(id) !== null)
      continue;
    const along = moving
      .filter((other) => leaders.get(other.id) === id)
      .map((other) => other.id);
    const chats = plan.get(hostId) ?? [];
    plan.set(hostId, [...chats, { id, kind: chatKind, along }]);
  }
  return plan;
}

/**
 * The topmost of the moving chats that a worker is under by workers alone. A
 * thread in between becomes a bot of its own and keeps its workers.
 */
function leaderOf(
  chat: ChatProjection,
  movingIds: ReadonlySet<string>,
  byId: Readonly<Record<string, ChatProjection>>,
): string | null {
  const seen = new Set<string>();
  let leader: string | null = null;
  let at: ChatProjection | null = chat;
  while (at?.chatKind === "agent" && !seen.has(at.id)) {
    seen.add(at.id);
    at = chatRow(byId, at.originThreadId || at.parentId || "");
    if (at !== null && movingIds.has(at.id)) leader = at.id;
  }
  return leader;
}
