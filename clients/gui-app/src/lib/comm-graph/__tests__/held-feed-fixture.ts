import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import type { StretchChat } from "@/lib/comm-graph/held-stretch";

type StretchCard = Extract<StretchChat, { readonly result: "card" }>;

/** A message from agent `a` to agent `b`, with `parts` in place of its own. */
export function commGraphMessageOf(
  parts: Partial<CommGraphEvent> & { readonly id: number },
): CommGraphEvent {
  return {
    timestamp: parts.id,
    hostId: "host-a",
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hello",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    ...parts,
  };
}

/** The card of a chat that says nothing of itself, with `parts` in place. */
export function stretchCardOf(
  parts: Partial<StretchCard> & {
    readonly chatId: string;
    readonly taskId: string;
  },
): StretchCard {
  return {
    result: "card",
    named: true,
    title: null,
    tenantKind: "chat",
    kind: null,
    parentChatId: null,
    ownerUserId: "user-1",
    hostId: "host-a",
    harnessId: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
    ...parts,
  };
}

/**
 * The `endOf` and `chatOf` of a feed that holds `entries`. No message says
 * which of its ends is in another task.
 */
export function heldChatsOf(
  entries: ReadonlyArray<StretchChat>,
): Pick<CommGraphHeldFeed, "chatOf" | "endOf"> {
  const byId = new Map(entries.map((entry) => [entry.chatId, entry]));
  return {
    endOf: (event, end) => {
      const chatId =
        end === "sender" ? event.senderAgentId : event.receiverAgentId;
      return {
        isInOtherTask: event.peerEpicId === null ? false : null,
        chat: chatId === null ? null : (byId.get(chatId) ?? null),
      };
    },
    chatOf: (taskId, chatId) => {
      const entry = byId.get(chatId);
      return entry?.taskId === taskId ? entry : null;
    },
  };
}

/** A feed held whole and drawn live, with `parts` in place of its own. */
export function heldFeedOf(
  parts: Partial<CommGraphHeldFeed>,
): CommGraphHeldFeed {
  return {
    position: null,
    events: [],
    older: "end",
    newer: "end",
    state: "ready",
    opened: true,
    lastArrival: null,
    hosts: [],
    retry: () => undefined,
    endOf: (event) => ({
      isInOtherTask: event.peerEpicId === null ? false : null,
      chat: null,
    }),
    chatOf: () => null,
    ...parts,
  };
}
