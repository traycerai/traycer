import {
  commGraphAgentAt,
  type CommGraphEnd,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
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
 * The `endOf` and `chatOf` of a feed of the task `taskId` that holds `entries`.
 * An entry is found by its task and its id together, as two tasks can hold a
 * chat with the same id. `peerEndOf` is which end a message between two tasks
 * says is in the other one. Where it says none, neither end is known to be in
 * either task, so only an entry without a task is found there.
 */
export function heldChatsOf(
  taskId: string,
  entries: ReadonlyArray<StretchChat>,
  peerEndOf: (event: CommGraphEvent) => CommGraphEnd | null,
): Pick<CommGraphHeldFeed, "chatOf" | "endOf"> {
  const keyOf = (ofTaskId: string | null, chatId: string): string =>
    JSON.stringify([ofTaskId, chatId]);
  const byKey = new Map(
    entries.map((entry) => [keyOf(entry.taskId, entry.chatId), entry]),
  );
  const entryOf = (
    ofTaskId: string | null,
    chatId: string | null,
  ): StretchChat | null =>
    chatId === null ? null : (byKey.get(keyOf(ofTaskId, chatId)) ?? null);
  return {
    endOf: (event, end) => {
      const chatId = commGraphAgentAt(event, end);
      if (event.peerEpicId === null) {
        return { isInOtherTask: false, chat: entryOf(taskId, chatId) };
      }
      const peerEnd = peerEndOf(event);
      if (peerEnd === null) {
        return { isInOtherTask: null, chat: entryOf(null, chatId) };
      }
      return end === peerEnd
        ? { isInOtherTask: true, chat: entryOf(event.peerEpicId, chatId) }
        : { isInOtherTask: false, chat: entryOf(taskId, chatId) };
    },
    chatOf: entryOf,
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
