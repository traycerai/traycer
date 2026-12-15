import { jsonValuesEqual } from "@/lib/json-values-equal";
import type {
  OpenChatRangeResponse,
  OpenChatTranscriptWindow,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  hydratedRecords,
  hydratedRowContext,
  planPassiveFollowBodyRefresh,
  transcriptHydrationGaps,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

// One frame per preview row, plus the separate anchor and shed tail.
export const MAX_OPENING_RANGE_SCOPES = 52;
export const MAX_OPENING_RANGE_ATTEMPTS = 2;
export const MAX_OPENING_OVERLAP_KEYS = MAX_OPENING_RANGE_SCOPES * 16;

/** A held index can accompany a newer tail, including records shared by slices. */
export function openingSnapshotPreservesRead(
  before: TranscriptWindow,
  seated: TranscriptWindow,
): boolean {
  return (
    before.epoch === seated.epoch &&
    before.rowCount === seated.rowCount &&
    before.skeletonComplete &&
    seated.skeletonComplete &&
    !seated.invalidated &&
    before.skeleton === seated.skeleton &&
    (before.indexRevisionRebuilding ||
      before.indexRevision === seated.indexRevision) &&
    jsonValuesEqual(hydratedRecords(before), hydratedRecords(seated))
  );
}

/** Context and records can extend outside a range's served ordinals. */
type OpeningRangeMaterial = Pick<
  OpenChatRangeResponse,
  "rowIds" | "rowContext" | "messages" | "events"
>;

export function openingRangeKeys(range: OpeningRangeMaterial): Set<string> {
  const keys = new Set<string>();
  for (const id of [...range.rowIds, ...Object.keys(range.rowContext)]) {
    keys.add(`row:${id}`);
    const turn = assistantRowTurnKey(id);
    if (turn !== null) keys.add(`turn:${turn}`);
  }
  for (const message of range.messages) {
    keys.add(`message:${message.messageId}`);
    if (message.role === "assistant")
      keys.add(`turn:${assistantTurnKey(message)}`);
  }
  for (const event of range.events) {
    keys.add(`event:${event.eventId}`);
    if ("turnId" in event && typeof event.turnId === "string")
      keys.add(`turn:${event.turnId}`);
  }
  return keys;
}

/** Changes an overtaking snapshot can put on the same durable read. */
export function openingSnapshotChangedKeys(
  before: TranscriptWindow,
  seated: TranscriptWindow,
  tail: OpenChatTranscriptWindow,
): Set<string> {
  const beforeContext = hydratedRowContext(before);
  const seatedContext = hydratedRowContext(seated);
  const rowIds = new Set(tail.incompleteRowIds);
  for (const id of tail.rowIds ?? []) {
    if (!jsonValuesEqual(beforeContext[id], seatedContext[id])) rowIds.add(id);
  }
  return openingRangeKeys({
    rowIds: [...rowIds],
    rowContext: {},
    messages: tail.messages.filter(
      ({ messageId }) =>
        !jsonValuesEqual(
          before.records.messages.get(messageId)?.record,
          seated.records.messages.get(messageId)?.record,
        ),
    ),
    events: tail.events.filter(
      ({ eventId }) =>
        !jsonValuesEqual(
          before.records.events.get(eventId)?.record,
          seated.records.events.get(eventId)?.record,
        ),
    ),
  });
}

/** Overlapping offers share one obligation, even when their reply IDs differ. */
export function addOpeningRangeScope(
  scopes: readonly OrdinalRange[],
  received: OrdinalRange,
): readonly OrdinalRange[] {
  const combined = [...scopes, received].sort(
    (left, right) => left.fromOrdinal - right.fromOrdinal,
  );
  const merged: OrdinalRange[] = [];
  for (const scope of combined) {
    const previous = merged.at(-1);
    if (previous === undefined || previous.toOrdinal < scope.fromOrdinal) {
      merged.push(scope);
      continue;
    }
    merged[merged.length - 1] = {
      fromOrdinal: previous.fromOrdinal,
      toOrdinal: Math.max(previous.toOrdinal, scope.toOrdinal),
    };
  }
  return merged.length <= MAX_OPENING_RANGE_SCOPES ? merged : scopes;
}

export function nextOpeningRecoveryRange(
  window: TranscriptWindow,
  scopes: readonly OrdinalRange[],
  attempts: ReadonlyMap<number, number>,
): OrdinalRange | null {
  for (const scope of scopes) {
    let fromOrdinal = scope.fromOrdinal;
    while (fromOrdinal < scope.toOrdinal) {
      const range = { fromOrdinal, toOrdinal: scope.toOrdinal };
      const gap = transcriptHydrationGaps(window, range).at(0);
      const refresh = planPassiveFollowBodyRefresh(window, range);
      const next =
        refresh !== null &&
        (gap === undefined || refresh.fromOrdinal < gap.fromOrdinal)
          ? refresh
          : gap;
      if (next === undefined) break;
      if ((attempts.get(next.fromOrdinal) ?? 0) < MAX_OPENING_RANGE_ATTEMPTS)
        return next;
      fromOrdinal = next.fromOrdinal + 1;
    }
  }
  return null;
}
