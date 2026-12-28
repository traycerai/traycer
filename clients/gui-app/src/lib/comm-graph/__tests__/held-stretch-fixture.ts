import type {
  StretchPage,
  StretchPlace,
  StretchRow,
} from "@/lib/comm-graph/held-stretch";

export function at(capturedAt: number, eventId: string): StretchPlace {
  return { capturedAt, eventId };
}

/** A row as the live feed delivers it. */
export function live(
  eventId: string,
  capturedAt: number,
  ingestVersion: number,
): StretchRow {
  return {
    hostId: "host-a",
    id: ingestVersion,
    eventId,
    ingestVersion,
    environmentId: null,
    timestamp: capturedAt,
    kind: "a2a_message",
    senderAgentId: "k-sender",
    receiverAgentId: "k-receiver",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: null,
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    peerEnd: undefined,
  };
}

/** The same row as a page brings it. */
export function paged(
  eventId: string,
  capturedAt: number,
  ingestVersion: number,
): StretchRow {
  return {
    ...live(eventId, capturedAt, ingestVersion),
    peerEnd: null,
    detailsMissing: true,
  };
}

export function page(
  rows: ReadonlyArray<StretchRow>,
  next: StretchPlace | null,
  readAt: number,
): StretchPage {
  return { taskId: "task", rows, next, readAt, chats: [] };
}
