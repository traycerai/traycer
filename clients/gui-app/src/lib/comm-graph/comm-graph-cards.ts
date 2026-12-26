/**
 * What the held messages bring about the chats they name: the agents the task's
 * chat list does not hold, and which end of a message is in another task.
 */
import { knownHarnessId } from "@/lib/chat/sender-display";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphForeignEndAmong,
  type CommGraphAgentNode,
  type CommGraphEnd,
  type CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import type { StretchChat } from "@/lib/comm-graph/held-stretch";
import { displayTitle } from "@/lib/display-title";

type StretchCard = Extract<StretchChat, { readonly result: "card" }>;

const ENDS: ReadonlyArray<CommGraphEnd> = ["sender", "receiver"];

/**
 * Whether the chat at `end` is in the message's other task: as the message says
 * it, or by the task its entry is of. `null` where neither does.
 */
function isInOtherTask(
  event: CommGraphEvent,
  end: CommGraphEnd,
  endOf: CommGraphHeldFeed["endOf"],
): boolean | null {
  const told = endOf(event, end);
  if (told.isInOtherTask !== null) return told.isInOtherTask;
  const taskId = told.chat?.taskId ?? null;
  return taskId === null ? null : taskId === event.peerEpicId;
}

/**
 * Which end of a message is in its other task. Where neither the message nor
 * its entries say, `listedIds` settle it. Agents known only by a card do not
 * count there, or the answer would depend on which other messages are held.
 */
export function commGraphForeignEnds(
  endOf: CommGraphHeldFeed["endOf"],
  listedIds: ReadonlySet<string>,
): CommGraphForeignEndOf {
  const amongListed = commGraphForeignEndAmong(listedIds);
  return (event) => {
    if (event.peerEpicId === null) return null;
    const sender = isInOtherTask(event, "sender", endOf);
    const receiver = isInOtherTask(event, "receiver", endOf);
    // Exactly one end is, so one answer gives the other. Two equal ones do not.
    if (sender === receiver) return amongListed(event);
    return sender === true || receiver === false ? "sender" : "receiver";
  };
}

/** What the task's chat list says of the chats it holds. */
export interface CommGraphListedChats {
  readonly agentIds: ReadonlySet<string>;
  /** The bot of each thread, by the thread's id. */
  readonly botIdByThreadId: ReadonlyMap<string, string>;
}

/**
 * A card's parent as the chat list would give it. A thread is its bot's, and
 * its card can name the thread it was started or moved under instead.
 */
function parentIdOfCard(
  card: StretchCard,
  chatOf: CommGraphHeldFeed["chatOf"],
  botIdByThreadId: ReadonlyMap<string, string>,
): string | null {
  if (card.kind !== "thread") return card.parentChatId;
  const passed = new Set<string>();
  let parentId = card.parentChatId;
  while (parentId !== null && !passed.has(parentId)) {
    const botId = botIdByThreadId.get(parentId);
    if (botId !== undefined) return botId;
    const parent = chatOf(card.taskId, parentId);
    if (parent?.result !== "card" || parent.kind !== "thread") return parentId;
    passed.add(parentId);
    parentId = parent.parentChatId;
  }
  return parentId;
}

function agentOfCard(
  card: StretchCard,
  parentId: string | null,
): CommGraphAgentNode {
  return {
    id: card.chatId,
    kind: "chat",
    name: displayTitle(card.title ?? "", card.kind ?? "chat"),
    hostId: card.hostId,
    parentId,
    harnessId: card.harnessId === null ? null : knownHarnessId(card.harnessId),
    model: null,
    archived: card.archived,
    archivedAt: card.archivedAt,
    createdAt: card.createdAt,
    card: { kind: card.kind, ownerUserId: card.ownerUserId },
  };
}

/**
 * This task's agents that the held messages name and `listed` lacks, by
 * creation. Their order must not say which messages are held.
 */
export function commGraphCardAgents(
  held: Pick<CommGraphHeldFeed, "chatOf" | "endOf" | "events">,
  listed: CommGraphListedChats,
): ReadonlyArray<CommGraphAgentNode> {
  const { chatOf, endOf, events } = held;
  const cards = new Map<string, StretchCard>();
  for (const event of events) {
    for (const end of ENDS) {
      const { chat } = endOf(event, end);
      if (chat?.result !== "card") continue;
      if (listed.agentIds.has(chat.chatId) || cards.has(chat.chatId)) continue;
      if (isInOtherTask(event, end, endOf) !== false) continue;
      cards.set(chat.chatId, chat);
    }
  }
  return Array.from(cards.values(), (card) =>
    agentOfCard(card, parentIdOfCard(card, chatOf, listed.botIdByThreadId)),
  ).sort(
    (left, right) =>
      left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1),
  );
}
