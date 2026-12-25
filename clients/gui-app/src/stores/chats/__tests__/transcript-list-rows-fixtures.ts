import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

/** The windowed-transcript fixtures the transcript list suites share. */

/*
 * Built FULL rather than cast into shape. A narrowing `as ChatMessage` does
 * not type-check here and the repo bans the `as unknown` escape - and the
 * fork-boundary suite already recorded why that is a good thing: a fixture
 * that asserts its own incomplete shape agrees with nothing real.
 */
export function model(id: string): ChatMessageModel {
  return {
    id,
    role: "assistant",
    content: `body of ${id}`,
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1000,
    completedAt: null,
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

export function skeletonEntry(rowId: string): RowSkeletonEntry {
  return {
    rowId,
    createdAt: 1000,
    role: "assistant",
    byteLength: 32,
    bodyDigest: `d-${rowId}`,
  };
}

/**
 * The old per-span fixture shape (`fromOrdinal`, `rowIds`, and optionally the
 * records a span used to carry directly, plus its warmth/serve clocks).
 *
 * `class E` moved records and clocks off the span onto the window's ledger, so
 * `windowOf` is what actually seats a fixture's `messages`/`events` into
 * `records` and turns this into a real `HydratedSpan` holding only ids. Kept
 * as a plain data shape (not a `HydratedSpan`) so a call site can still spread
 * one and override `servedAt`/`touchedAt` the way the old per-span fields let
 * it - those overrides now describe the LEDGER entry the fixture seats, not a
 * field on the span itself.
 */
export interface SpanFixture {
  readonly fromOrdinal: number;
  readonly rowIds: readonly string[];
  readonly messages?: readonly Message[];
  readonly events?: readonly ChatEvent[];
  readonly servedAt?: number;
  readonly touchedAt?: number;
}

export function span(
  fromOrdinal: number,
  rowIds: readonly string[],
): SpanFixture {
  return { fromOrdinal, rowIds };
}

export function windowOf(input: {
  rowCount: number;
  spans: readonly SpanFixture[];
  skeleton: readonly (RowSkeletonEntry | undefined)[];
  skeletonComplete: boolean;
  invalidated: boolean;
  liveMessages?: readonly Message[];
  liveEvents?: readonly ChatEvent[];
  staleSpans?: readonly SpanFixture[];
  carriedSkeleton?: readonly (RowSkeletonEntry | undefined)[];
}): TranscriptWindow {
  const messageLedger = new Map<
    string,
    { record: Message; bytes: number; servedAt: number; touchedAt: number }
  >();
  const eventLedger = new Map<
    string,
    { record: ChatEvent; bytes: number; servedAt: number; touchedAt: number }
  >();

  // Fresh spans seated before stale ones, so where a fixture id is shared
  // across the two tiers the LATER (stale) fixture's stamps win - single
  // ownership means there is only one ledger entry to hold them.
  const seat = (fixture: SpanFixture) => {
    const servedAt = fixture.servedAt ?? 1;
    const touchedAt = fixture.touchedAt ?? 1;
    for (const message of fixture.messages ?? []) {
      messageLedger.set(message.messageId, {
        record: message,
        bytes: recordByteLength(message),
        servedAt,
        touchedAt,
      });
    }
    for (const event of fixture.events ?? []) {
      eventLedger.set(event.eventId, {
        record: event,
        bytes: recordByteLength(event),
        servedAt,
        touchedAt,
      });
    }
    return {
      fromOrdinal: fixture.fromOrdinal,
      rowIds: fixture.rowIds,
      messageIds: (fixture.messages ?? []).map((message) => message.messageId),
      eventIds: (fixture.events ?? []).map((event) => event.eventId),
      rowContext: {},
      contextBytes: 0,
    };
  };

  const spans = input.spans.map(seat);
  const staleSpans = (input.staleSpans ?? []).map(seat);

  const freshMessageIds = new Set(spans.flatMap((held) => held.messageIds));
  const freshEventIds = new Set(spans.flatMap((held) => held.eventIds));
  let hydratedBytes = 0;
  for (const id of freshMessageIds) {
    hydratedBytes += messageLedger.get(id)?.bytes ?? 0;
  }
  for (const id of freshEventIds) {
    hydratedBytes += eventLedger.get(id)?.bytes ?? 0;
  }

  return {
    epoch: 1,
    rowCount: input.rowCount,
    indexRevision: 1,
    indexRevisionRebuilding: false,
    skeleton: input.skeleton,
    skeletonRevision: 0,
    skeletonComplete: input.skeletonComplete,
    skeletonStreamCoveredThrough: input.skeletonComplete ? input.rowCount : 0,
    records: { messages: messageLedger, events: eventLedger, revision: 0 },
    spans,
    staleSpans,
    carriedSkeleton: input.carriedSkeleton ?? [],
    interruptedSendOrdinals: null,
    liveMessages: [...(input.liveMessages ?? [])],
    liveEvents: [...(input.liveEvents ?? [])],
    snapshotProvisionalMessageIds: [],
    snapshotProvisionalEventIds: [],
    unavailableRowIds: [],
    unavailableRowOrdinals: [],
    unavailableRowProofWithheld: new Map(),
    retainedBodyRestream: null,
    passiveFollowBodyFences: new Map(),
    retainedAssistantSiblings: new Map(),
    untrackedRetainedSiblingRows: new Set(),
    hydratedBytes,
    evictionTerminal: "none",
    unsettledByteMessageIds: [],
    invalidated: input.invalidated,
    visibleOrdinals: null,
    focused: null,
    exchangePeers: new Set<string>(),
    epochStartedAfter: 0,
    clock: 1,
  };
}
