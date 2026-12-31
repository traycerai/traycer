import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

export function skeletonEntry(
  rowId: string,
  role: "user" | "assistant",
  preview: string | null,
): RowSkeletonEntry {
  return {
    rowId,
    createdAt: 1000,
    role,
    byteLength: 32,
    bodyDigest: `d-${rowId}`,
    ...(preview === null ? {} : { preview }),
  };
}

export function userModel(id: string, content: string): ChatMessageModel {
  return {
    id,
    role: "user",
    content,
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1000,
    completedAt: 1000,
    stopped: null,
    persistentMessageId: id,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

export function assistantModel(id: string, content: string): ChatMessageModel {
  return { ...userModel(id, content), role: "assistant" };
}

export function windowWith(
  entries: ReadonlyArray<RowSkeletonEntry>,
): TranscriptWindow {
  return {
    epoch: 1,
    rowCount: entries.length,
    indexRevision: 1,
    indexRevisionRebuilding: false,
    skeleton: entries,
    skeletonRevision: 0,
    skeletonComplete: true,
    // Fully delivered: the prefix reached the end of the index.
    skeletonStreamCoveredThrough: entries.length,
    // The assistant row is hydrated - it is the one taking tokens. It
    // draws no ledger record in this fixture (the minimap derive reads only
    // `skeleton`/`spans` shape, never record bodies or byte figures), so
    // the ledger stays empty and the span references nothing.
    records: { messages: new Map(), events: new Map(), revision: 0 },
    spans: [
      {
        fromOrdinal: 1,
        rowIds: ["r-1"],
        messageIds: [],
        eventIds: [],
        rowContext: {},
        contextBytes: 0,
      },
    ],
    staleSpans: [],
    carriedSkeleton: [],
    interruptedSendOrdinals: null,
    liveMessages: [],
    liveEvents: [],
    snapshotProvisionalMessageIds: [],
    snapshotProvisionalEventIds: [],
    unavailableRowIds: [],
    unavailableRowOrdinals: [],
    unavailableRowProofWithheld: new Map(),
    retainedBodyRestream: null,
    passiveFollowBodyFences: new Map(),
    retainedAssistantSiblings: new Map(),
    untrackedRetainedSiblingRows: new Set(),
    hydratedBytes: 0,
    evictionTerminal: "none",
    unsettledByteMessageIds: [],
    invalidated: false,
    visibleOrdinals: null,
    focused: null,
    exchangePeers: new Set<string>(),
    epochStartedAfter: 0,
    clock: 1,
  };
}
