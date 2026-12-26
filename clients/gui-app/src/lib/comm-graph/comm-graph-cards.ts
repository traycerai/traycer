/**
 * What the held messages bring about the chats they name: this task's agents
 * the app holds no record of, and which end of a message is in another task.
 */
import { knownHarnessId } from "@/lib/chat/sender-display";
import {
  commGraphAgentAt,
  type CommGraphEnd,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphForeignEndAmong,
  type CommGraphAgentNode,
  type CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import type {
  CommGraphHeldEnd,
  CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import type { StretchChat } from "@/lib/comm-graph/held-stretch";
import { displayTitle } from "@/lib/display-title";

type StretchCard = Extract<StretchChat, { readonly result: "card" }>;

const ENDS: ReadonlyArray<CommGraphEnd> = ["sender", "receiver"];

/**
 * The end in the other task, by one kind of evidence on both. Exactly one end
 * is, so one answer gives the other, and two equal ones settle nothing.
 */
function foreignEndBy(
  senderIsForeign: boolean | null,
  receiverIsForeign: boolean | null,
): CommGraphEnd | null {
  if (senderIsForeign === receiverIsForeign) return null;
  return senderIsForeign === true || receiverIsForeign === false
    ? "sender"
    : "receiver";
}

/**
 * The end a message says is in its other task, or else the one its entries say
 * by the task each is of. `null` where neither does.
 */
function toldForeignEnd(
  event: CommGraphEvent,
  endOf: CommGraphHeldFeed["endOf"],
): CommGraphEnd | null {
  const { peerEpicId } = event;
  if (peerEpicId === null) return null;
  const sender = endOf(event, "sender");
  const receiver = endOf(event, "receiver");
  const isPeers = ({ chat }: CommGraphHeldEnd): boolean | null => {
    const taskId = chat?.taskId ?? null;
    return taskId === null ? null : taskId === peerEpicId;
  };
  return (
    foreignEndBy(sender.isInOtherTask, receiver.isInOtherTask) ??
    foreignEndBy(isPeers(sender), isPeers(receiver))
  );
}

/**
 * Which end of a message is in its other task. Where neither the message nor
 * its entries say, `localIds` settle it: the agents known to be this task's.
 * They must be the same however the position was reached, so an agent known
 * only by a card counts there by the messages of the picture alone.
 */
export function commGraphForeignEnds(
  endOf: CommGraphHeldFeed["endOf"],
  localIds: ReadonlySet<string>,
): CommGraphForeignEndOf {
  const amongLocal = commGraphForeignEndAmong(localIds);
  // Asked of the same rows by everything drawn, at every step.
  const answers = new WeakMap<CommGraphEvent, CommGraphEnd | null>();
  return (event) => {
    if (event.peerEpicId === null) return null;
    const held = answers.get(event);
    if (held !== undefined) return held;
    const answer = toldForeignEnd(event, endOf) ?? amongLocal(event);
    answers.set(event, answer);
    return answer;
  };
}

/** Every id a message names that is not told to be in another task. */
export function commGraphLocalIds(
  events: ReadonlyArray<CommGraphEvent>,
  endOf: CommGraphHeldFeed["endOf"],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const event of events) {
    const foreignEnd = toldForeignEnd(event, endOf);
    for (const end of ENDS) {
      const id = commGraphAgentAt(event, end);
      if (id !== null && end !== foreignEnd) ids.add(id);
    }
  }
  return ids;
}

/**
 * The cards of this task's agents that `events` name and the app holds no
 * record of. A card of the message's other task is never one, whatever the
 * message says of its end.
 */
export function commGraphLocalCards(
  events: ReadonlyArray<CommGraphEvent>,
  endOf: CommGraphHeldFeed["endOf"],
  recordedIds: ReadonlySet<string>,
): ReadonlyMap<string, StretchCard> {
  const cards = new Map<string, StretchCard>();
  for (const event of events) {
    const foreignEnd = toldForeignEnd(event, endOf);
    for (const end of ENDS) {
      const { chat } = endOf(event, end);
      if (chat?.result !== "card") continue;
      if (end === foreignEnd || chat.taskId === event.peerEpicId) continue;
      if (recordedIds.has(chat.chatId) || cards.has(chat.chatId)) continue;
      cards.set(chat.chatId, chat);
    }
  }
  return cards;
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

/** The agents `cards` are of, in no order. */
export function commGraphCardAgents(
  cards: ReadonlyMap<string, StretchCard>,
  chatOf: CommGraphHeldFeed["chatOf"],
  botIdByThreadId: ReadonlyMap<string, string>,
): ReadonlyArray<CommGraphAgentNode> {
  return Array.from(cards.values(), (card) =>
    agentOfCard(card, parentIdOfCard(card, chatOf, botIdByThreadId)),
  );
}
