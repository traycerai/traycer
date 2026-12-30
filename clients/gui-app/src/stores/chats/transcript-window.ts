import {
  addOpeningPart,
  isOpeningFallback,
  openingRows,
  type OpeningPositions,
  type PublishedRow,
} from "./opening-positions";
import { RecordColumn } from "./turn-slots";
import type {
  TaggedLedgerEntry,
  TurnPublication,
  TurnTarget,
} from "./turn-records";
import { carryFocusedReplies, type FocusedTurn } from "./focused-replies";
import type { CheckingPosts } from "./checking-post-reads";
import { displayedIds } from "./drawn-screen";
import {
  imageResolutionEntriesEqual,
  type ImageWitnessStore,
} from "@/stores/chats/image-witness-store";
import type { OpenChatWindowedSnapshot } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatIndexChange,
  OpenChatRangeResponse,
  ChatSkeletonChunk,
  OpenChatTranscriptWindow,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  fingerprintRecord,
  recordByteLength,
  RecordFingerprintMemo,
} from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  legacySetupCardEventsBodyDigest,
  setupCardEventsBodyDigest,
  transcriptRowBodyDigests,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  assistantRowId,
  assistantSliceRowId,
  assistantRowTurnKey,
  autoJudgeNoticeRowId,
  autoJudgeUnattendedDenialRowId,
  chatTranscriptEventRowId,
  forkedChatLinkRowId,
  importedChatMarkerRowId,
  isTurnDecoratingEvent,
  projectTranscriptRows,
  queueSteerRowId,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  rowRecordIds,
  TRANSCRIPT_RANGE_MAX_BYTES,
  type RowRecordIds,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  partitionSetupCardWindows,
  type SetupCardWindow,
} from "@traycer/protocol/persistence/chat-transcript/setup-card-windows";
import { contentBlocksById } from "@traycer/protocol/persistence/chat-transcript/pinned-todo-fold";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  EMPTY_ROW_CONTEXT,
  type TranscriptRowContext,
} from "@traycer/protocol/persistence/chat-transcript/row-context";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { isInterviewBlockSettled } from "@traycer/protocol/host/agent/gui/interview-settlement";
import { courierGreetingEndRowId } from "@/lib/bots-in-tasks/bot-greeting-row";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import {
  decodedLocalImageSource,
  findAssistantImageResolution,
} from "@/lib/images/assistant-image-resolution";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  interviewBlockIdIsRepeated,
  reconcileRangeInterviews,
  type ReconciledRangeInterviews,
  retireTransferredInterviews,
  type RangeInterviewProgress,
  type RangeInterviewObservation,
} from "@/stores/chats/range-interview-authority";
import type {
  ProtectedBytes,
  ProtectedRegionKind,
} from "@traycer-clients/shared/replica-runtime";

/**
 * # The client half of the windowed transcript
 *
 * The host serves a chat as a bounded snapshot, a row SKELETON streamed in
 * chunks, and RANGES of bodies fetched on demand. This module is what holds
 * that on the client: the skeleton for the whole session, whichever spans of
 * bodies are currently hydrated, and the arithmetic that decides what to
 * request and what to throw away.
 *
 * Deliberately a pure module rather than a zustand store. Every operation is a
 * `(window, frame) -> window` fold, so the interesting behaviour - identity
 * checks, eviction order, what a `reindexed` costs - is testable without a
 * renderer, and the session store holds one of these in state like any other
 * value. A store here would put React in the way of the part that needs the
 * most testing.
 *
 * ## The coordinate is `(epoch, ordinal)`, and the row id is the check
 *
 * An ordinal is an index into the projection the host published. It is stable
 * only under one epoch, and it is never trusted on its own: every hydration
 * response carries the ROW IDS it served, and those are matched against the
 * skeleton before a body is seated. That check is what makes a missed
 * invalidation cost a wasted round trip instead of bodies rendered under the
 * wrong rows - a failure that looks like a subtly shuffled chat and is silent.
 *
 * ## What this module does NOT do
 *
 * It does not fold rows. The renderer's `useRenderedMessages` does that, from
 * the records this hands it, and `row-projection-equivalence.test.tsx` is what
 * pins the two enumerations to the same list. Adding a second fold here would
 * be a third implementation of the same rules.
 */

/**
 * A contiguous run of hydrated rows.
 *
 * `messageIds`/`eventIds` are REFERENCES into the window's record ledger
 * ({@link RecordLedger}), the deduplicated union of the records these rows
 * render from - not a parallel array to `rowIds`: one folded assistant turn is
 * many rows and one record set, and the steer bubbles between its slices share
 * it. The span holds ids rather than record objects because the same record
 * routinely sits in several spans ({@link SPAN_MERGE_MAX_BYTES} means a turn's
 * slices are not always merged), and every defect class that motivated the
 * ledger - double-charged bytes, per-holder rewrites, position-vs-body dedupe -
 * came from those copies being allowed to diverge. Single ownership makes
 * divergence unrepresentable.
 *
 * A span carries NO byte figure and NO clocks of its own. Its charge and its
 * warmth are DERIVED from the ledger records it references (see
 * {@link derivedSpanBytes} and {@link spanDraws}), so a streaming rewrite
 * touches one ledger entry and every span referencing it reads the new truth -
 * no per-holder re-measure, and no retained figure to go stale.
 */
interface SetupSpanEvidence {
  /** Exhaustive setup dependencies, retained only with the owned rows. */
  readonly setupEventIdsByRow?: ReadonlyMap<string, readonly string[]>;
  /** Digest-matched members of rows whose surplus has yet to be assigned. */
  readonly setupEventMembersByRow?: ReadonlyMap<string, readonly string[]>;
  /** The original serve for each held ordinal still awaiting setup ownership. */
  readonly pendingSetupServesByOrdinal?: ReadonlyMap<number, PendingSetupServe>;
}

type PositionalAbsence = "declared" | "overtaken-by-write" | "superseded";

interface PendingPositionalServe extends RowRecordIds {
  readonly retained: boolean;
  readonly unavailable: ReadonlyMap<string, PositionalAbsence>;
  readonly rowContext: HydratedSpan["rowContext"];
}

export interface HydratedSpan extends SetupSpanEvidence {
  readonly fromOrdinal: number;
  /** One id per covered row, in order. Its length is the span's extent. */
  readonly rowIds: readonly string[];
  /** Each pending slot refers to the original positional serve that owns it. */
  readonly positionalServesByOrdinal?: ReadonlyMap<
    number,
    PendingPositionalServe
  >;
  /**
   * What these rows render WITH, by row id - the host's answer to derivations
   * this client cannot make from a bounded subset (`row-context.ts`).
   *
   * Held per SPAN rather than per window so it is evicted with the rows it
   * describes: a window-level map would outlive them and grow for the life of
   * the tab, which is the shape of a bug this file already carries one of.
   *
   * Sparse by construction - only rows with something to say appear.
   */
  readonly rowContext: Readonly<Record<string, TranscriptRowContext>>;
  /** Ledger references, in transcript order. See the interface doc. */
  readonly messageIds: readonly string[];
  readonly eventIds: readonly string[];
  /**
   * What {@link rowContext} alone costs, measured once.
   *
   * The one byte figure that stays PER SPAN, deliberately: two spans sharing a
   * turn's records legitimately hold different context maps, so the structural
   * charge is not aliased and needs no dedupe. It is immutable for a span's
   * life - written only where a span is BUILT (a range response, the snapshot
   * tail) or MERGED, never by record rewrites - so retaining it cannot go
   * stale the way a retained record figure could.
   */
  readonly contextBytes: number;
}

/**
 * One record's ledger entry: the single owned copy plus its clocks and charge.
 *
 * `bytes` is the SETTLED measure. A streaming rewrite may leave it stale by
 * design - {@link TranscriptWindow.unsettledByteMessageIds} records the debt,
 * and {@link settleWindowBytes} re-measures here, once, instead of once per
 * holding span as the retired `resettledSpanBytes` did.
 *
 * `servedAt` is the window `clock` at which the HOST last served this body;
 * `touchedAt` is the clock of its last read or write. Both are per-RECORD
 * rather than per-span because every span-level copy of them was an aggregate
 * over records that a viewport report and a streamed rewrite both wrote to -
 * the tie factory the warmth findings kept rediscovering. A span's warmth and
 * serve recency are now derived (max over the records it DRAWS), so bumping a
 * record once warms every span drawing it identically, and a span holding a
 * record only as a rider inherits nothing from it.
 */
interface LedgerRecordEntry<T> {
  readonly tag?: string;
  readonly record: T;
  readonly bytes: number;
  readonly servedAt: number;
  readonly touchedAt: number;
}

interface TurnLayout {
  readonly epoch: number;
  readonly generation: number | undefined;
  readonly unchecked: ReadonlySet<string>;
  readonly hasPreview: boolean;
  readonly rows: readonly PublishedRow[];
  readonly messageOwners: ReadonlyMap<string, string>;
  readonly eventOwners: ReadonlyMap<string, string>;
  readonly messageIndex: ReadonlyMap<string, number>;
  readonly eventIndex: ReadonlyMap<string, number>;
  readonly assistantIndices: ReadonlyMap<string, readonly number[]>;
  readonly messages: RecordColumn<OpenMessage>;
  readonly events: RecordColumn<OpenChatEvent>;
  readonly rowContext: HydratedSpan["rowContext"];
  readonly touched: ReadonlyMap<string, number>;
}

// Parts are read in order. Until delta replay catches up, only the final
// run of parts has the newest revision. The old suffix is display-only.
function indexedOrdinal(window: TranscriptWindow, rowId: string) {
  const ordinal = skeletonOrdinalByRowId(window.skeleton).get(rowId);
  if (
    ordinal !== undefined &&
    ordinal >= (window.recordParts?.at(-1)?.from ?? 0) &&
    (window.skeletonComplete || ordinal < window.skeletonStreamCoveredThrough)
  )
    return ordinal;
  // A tagged suffix proves the named positions even before the prefix
  // reaches them. Never accept the older, carried part of that same array.
  if (
    window.skeletonComplete ||
    window.recordParts?.length ||
    window.openingSuffixFrom === undefined
  )
    return null;
  const tail = skeletonOrdinalByRowId(window.carriedSkeleton).get(rowId);
  return tail !== undefined &&
    tail >= window.openingSuffixFrom &&
    tail >= window.skeletonStreamCoveredThrough
    ? tail
    : null;
}

/** A missing send is meaningful only after all parts of this index and
 * their matching replay have arrived. An empty transcript has no parts to prove. */
export function completeSendIndex(window: TranscriptWindow): boolean {
  return (
    !window.invalidated &&
    !window.recordParts?.length &&
    (window.rowCount === 0 || window.skeletonComplete)
  );
}

/** A send can be confirmed before the window has its body. The current
 * targets include staged and unplaced records, unlike the drawn rows.
 * Frozen rows from a previous subscription are not evidence here. */
export function namesSentMessage(
  window: TranscriptWindow | undefined,
  messageId: string,
): boolean {
  if (!window?.turns) return false;
  const ordinal = indexedOrdinal(window, messageId);
  if (ordinal !== null) {
    const row = window.skeleton[ordinal];
    const entry =
      row?.rowId === messageId ? row : window.carriedSkeleton[ordinal];
    if (entry?.role === "user") return true;
  }
  for (const target of window.turns.targets?.values() ?? []) {
    if (
      target.manifest.order.some(
        (ref) => ref.kind === "message" && ref.id === messageId,
      )
    )
      return true;
  }
  return false;
}

function placementRevision(window: TranscriptWindow) {
  return window.recordParts?.at(-1)?.revision ?? window.indexRevision;
}

// An index transition re-seats the same publication. A new manifest may
// arrive before that transition, so keep its epoch separate from the index.
function placementEpoch(
  window: TranscriptWindow,
  publication: TurnPublication,
) {
  const prior = window.turnLayout;
  if (window.turns === publication) return window.epoch;
  for (const [id, { manifest }] of publication.published) {
    if (
      publication.frozen.has(id) ||
      !manifest.placement.rows.some((row) => row.ordinal !== null)
    )
      continue;
    const old = window.turns?.published.get(id)?.manifest.placement;
    if (
      !old ||
      prior?.unchecked.has(id) ||
      old.epoch !== manifest.placement.epoch ||
      old.indexRevision !== manifest.placement.indexRevision
    )
      return manifest.placement.epoch;
  }
  return prior?.epoch ?? window.epoch;
}

// The snapshot and the freeze can be installed in either order. No
// selection carried over a subscription boundary proves its new position.
function placementRevisions(
  window: TranscriptWindow,
  publication: TurnPublication,
) {
  const prior = window.turnLayout;
  const epoch = placementEpoch(window, publication);
  const unchecked = new Set<string>();
  let hasPreview = false;
  const revisions = new Map<string, number>();
  const index = window.epoch === epoch ? placementRevision(window) : null;
  let newest = index ?? -1;
  for (const [id, { manifest }] of publication.published) {
    const { placement } = manifest;
    // A cached opening has no certified coordinates on this subscription.
    if (manifest.order[0]?.tag === "") {
      hasPreview = true;
      unchecked.add(id);
    } else if (
      prior &&
      (prior.generation !== window.recordGeneration ||
        (prior.unchecked.has(id) &&
          (window.turns === publication || publication.frozen.has(id))))
    ) {
      unchecked.add(id);
    } else if (placement.epoch === epoch) {
      revisions.set(id, placement.indexRevision);
      newest = Math.max(newest, placement.indexRevision);
    }
  }
  return { epoch, revisions, unchecked, newest, index, hasPreview };
}

function publishedRows(window: TranscriptWindow, publication: TurnPublication) {
  const placement = placementRevisions(window, publication);
  const { epoch, unchecked, hasPreview } = placement;
  const rows = window.opening
    ? openingRows(window.opening, publication)
    : placedRows(window, publication, placement);
  return {
    rows,
    epoch,
    unchecked,
    hasPreview,
    generation: window.recordGeneration,
  };
}

// A completed index can still be ahead of delta replay. Only named
// opening bodies may remain visible while ordinary retirement waits.
function completedOpening(window: TranscriptWindow, hasPreview: boolean) {
  return hasPreview && window.skeletonComplete
    ? skeletonOrdinalByRowId(window.skeleton)
    : null;
}

function placedRows(
  window: TranscriptWindow,
  publication: TurnPublication,
  {
    revisions,
    newest,
    index,
    hasPreview,
  }: {
    revisions: ReadonlyMap<string, number>;
    newest: number;
    index: number | null;
    hasPreview: boolean;
  },
) {
  const rows: PublishedRow[] = [];
  const waiting = new Map<string, PublishedRow>();
  const complete = completedOpening(window, hasPreview);
  for (const [turnId, { manifest }] of publication.published) {
    for (const row of manifest.placement.rows) {
      if (row.ordinal === null) continue;
      const { rowId, hidden } = row;
      if (complete && isOpeningFallback(publication, turnId)) {
        const at = complete.get(rowId);
        if (at !== undefined)
          rows.push({ turnId, rowId, hidden, ordinal: at, at });
        continue;
      }
      const indexed = index === newest ? indexedOrdinal(window, rowId) : null;
      const ordinal =
        indexed ?? (revisions.get(turnId) === newest ? row.ordinal : null);
      const seat = {
        turnId,
        rowId,
        hidden,
        ordinal,
        at: ordinal ?? 0,
      };
      if (ordinal === null) waiting.set(rowId, seat);
      else rows.push(seat);
    }
  }
  if (waiting.size)
    retainNeighbours(rows, waiting, window.turnLayout?.rows ?? []);
  rows.sort(
    (a, b) =>
      a.at - b.at || Number(a.ordinal !== null) - Number(b.ordinal !== null),
  );
  return rows;
}

// Each retained run follows its preceding row. Only a split extends that
// position, and only at the last old row of the turn. Other turns can
// already be interleaved between its slices.
function retainNeighbours(
  rows: PublishedRow[],
  waiting: Map<string, PublishedRow>,
  previous: readonly PublishedRow[],
) {
  const after = new Map<string, number>();
  const groups = new Map<
    string,
    { before: number; now: number; end: number; last: string }
  >();
  for (const { turnId, rowId } of previous) {
    const group = groups.get(turnId) ?? {
      before: 0,
      now: 0,
      end: 0,
      last: rowId,
    };
    group.before++;
    group.last = rowId;
    groups.set(turnId, group);
  }
  for (const row of rows) {
    after.set(row.rowId, row.at + 1);
    const group = groups.get(row.turnId);
    if (!group) continue;
    group.now++;
    group.end = Math.max(group.end, row.at + 1);
  }
  for (const { before, now, end, last } of groups.values()) {
    if (now > before) after.set(last, end);
  }
  let at = 0;
  for (const { rowId } of previous) {
    const row = waiting.get(rowId);
    if (row) {
      rows.push({ ...row, at });
      waiting.delete(rowId);
    }
    at = after.get(rowId) ?? at;
  }
  rows.push(...waiting.values());
}

function publishedSpans(
  rows: readonly PublishedRow[],
  rowCount: number,
  frozen: ReadonlySet<string>,
  {
    members,
    rowContext,
  }: {
    members: ReadonlyMap<string, Pick<HydratedSpan, "messageIds" | "eventIds">>;
    rowContext: HydratedSpan["rowContext"];
  },
) {
  const spans: HydratedSpan[] = [];
  for (const { turnId, rowId, ordinal } of rows) {
    if (ordinal === null || frozen.has(turnId) || ordinal >= rowCount) continue;
    const ids = members.get(turnId);
    if (!ids) continue;
    const context = Object.hasOwn(rowContext, rowId)
      ? { [rowId]: rowContext[rowId] }
      : {};
    spans.push({
      fromOrdinal: ordinal,
      rowIds: [rowId],
      rowContext: context,
      contextBytes: contextByteLength(context),
      ...ids,
    });
  }
  return spans;
}

function includeDependencies(
  turns: TurnPublication,
  order: Set<string>,
  charge: (entry: TaggedLedgerEntry) => void,
) {
  // Keep unplaced dependencies. A displaced body is still held and
  // charged, but it must not contribute messages to this projection.
  for (const [id, selection] of turns.published) {
    if (order.has(id)) continue;
    if (selection.manifest.placement.rows.some((row) => row.ordinal !== null)) {
      for (const entry of selection.entries()) charge(entry);
    } else order.add(id);
  }
}

/** Rebuild only on membership, placement or proof changes, never per token. */
function seatTurnPublication(
  window: TranscriptWindow,
  turns: TurnPublication,
): TranscriptWindow {
  const placement = publishedRows(window, turns);
  const { rows } = placement;
  const order = new Set(rows.map((row) => row.turnId));
  const messages: OpenMessage[] = [];
  const messageOwners = new Map<string, string>();
  const events: OpenChatEvent[] = [];
  const eventOwners = new Map<string, string>();
  const messageIndex = new Map<string, number>();
  const eventIndex = new Map<string, number>();
  const assistantIndices = new Map<string, number[]>();
  const touched = new Map<string, number>();
  const members = new Map<
    string,
    Pick<HydratedSpan, "messageIds" | "eventIds">
  >();
  const rowContext = Object.create(null) as Record<
    string,
    TranscriptRowContext
  >;
  const seen = new Set<object>();
  let bytes = 0;
  const charge = (entry: TaggedLedgerEntry) => {
    if (seen.has(entry.record)) return;
    seen.add(entry.record);
    bytes += entry.bytes;
  };
  includeDependencies(turns, order, charge);
  for (const id of order) {
    const selection = turns.published.get(id);
    if (!selection) continue;
    const messageIds: string[] = [];
    const eventIds: string[] = [];
    members.set(id, { messageIds, eventIds });
    touched.set(id, window.turnLayout?.touched.get(id) ?? window.clock + 1);
    for (const entry of selection.entries()) {
      charge(entry);
      const record = entry.record;
      if ("eventId" in record) {
        eventIndex.set(record.eventId, events.length);
        eventIds.push(record.eventId);
        events.push(record);
        eventOwners.set(record.eventId, id);
      } else {
        if (record.role === "assistant" && record.turnId !== null) {
          const indices = assistantIndices.get(record.turnId) ?? [];
          indices.push(messages.length);
          assistantIndices.set(record.turnId, indices);
        }
        messageIndex.set(record.messageId, messages.length);
        messageIds.push(record.messageId);
        messages.push(record);
        messageOwners.set(record.messageId, id);
      }
    }
    for (const { rowId, context } of selection.manifest.placement.rows)
      if (Object.keys(context).length) rowContext[rowId] = context;
  }
  for (const entry of turns.staged) charge(entry);
  const spans = publishedSpans(rows, window.rowCount, turns.frozen, {
    members,
    rowContext,
  });
  const turnLayout = {
    ...placement,
    messageIndex,
    eventIndex,
    assistantIndices,
    touched,
    rowContext,
    messages: RecordColumn.from(messages),
    events: RecordColumn.from(events),
    messageOwners,
    eventOwners,
  };
  return {
    ...clearPublishedDenials(window, rows),
    turns,
    turnLayout,
    messageUpdate: undefined,
    clock: window.clock + 1,
    records: selectedLedger(turnLayout, turns, window.records.revision + 1),
    spans,
    staleSpans: [],
    liveMessages: [],
    liveEvents: [],
    unsettledByteMessageIds: [],
    hydratedBytes: bytes + contextByteLength(rowContext),
  };
}

/**
 * @1.83 only. The reducer owns proof and pins. Never walk a manifest on a
 * single rewrite: the index is stable and the entry brings its own charge.
 */
export function installTurnPublication(
  window: TranscriptWindow,
  turns: TurnPublication,
): TranscriptWindow {
  const layout = window.turnLayout;
  if (window.turns === turns) return window;
  if (
    layout &&
    turns.stagedChange &&
    window.turns?.frozen.has(turns.stagedChange.turnId)
  ) {
    const { before, after } = turns.stagedChange;
    return {
      ...window,
      // Do not pin the superseded body through the change description.
      turns: { ...turns, stagedChange: undefined },
      hydratedBytes:
        window.hydratedBytes + (after?.bytes ?? 0) - (before?.bytes ?? 0),
    };
  }
  const change = turns.changed;
  if (!layout || !change) return seatTurnPublication(window, turns);
  const { turnId, ref } = change;
  const next = turns.published.get(turnId)?.get(ref);
  if (!next || next.tag !== ref.tag) return seatTurnPublication(window, turns);
  return updatePublishedEntry(window, layout, turns, { ...change, next });
}

function updatePublishedEntry(
  window: TranscriptWindow,
  layout: TurnLayout,
  turns: TurnPublication,
  {
    turnId,
    ref,
    next,
  }: NonNullable<TurnPublication["changed"]> & { next: TaggedLedgerEntry },
): TranscriptWindow {
  // A body displaced during opening is still pinned. Updating it does
  // not affect the visible columns or require another placement pass.
  const column =
    ref.kind === "message" ? layout.messageIndex : layout.eventIndex;
  if (!column.has(ref.id)) {
    const held = window.turns?.published.get(turnId)?.get(ref);
    if (held)
      return {
        ...window,
        turns,
        hydratedBytes: window.hydratedBytes + next.bytes - held.bytes,
      };
  }
  return replaceTurnEntry(window, layout, turns, { ref, next });
}

function assistantOwner(message: OpenMessage) {
  return message.role === "assistant" ? message.turnId : null;
}

function replaceTurnEntry(
  window: TranscriptWindow,
  layout: TurnLayout,
  turns: TurnPublication,
  {
    ref,
    next,
  }: {
    ref: NonNullable<TurnPublication["changed"]>["ref"];
    next: TaggedLedgerEntry;
  },
): TranscriptWindow {
  const { records } = window;
  const clock = window.clock + 1;
  const { id } = ref;
  if (ref.kind === "message") {
    const index = layout.messageIndex.get(id);
    const before = records.messages.get(id);
    if (!before || index === undefined)
      return seatTurnPublication(window, turns);
    const entry = next as TaggedLedgerEntry<OpenMessage>;
    // A whole record can change its owner. Rebuild the index and
    // invalidate both tiles' cached projection in that case.
    const assistant = assistantOwner(entry.record);
    if (assistantOwner(before.record) !== assistant)
      return seatTurnPublication(window, turns);
    const messages = layout.messages.with(index, entry.record);
    const ledger = selectedLedger(layout, turns, records.revision);
    inPlaceSteps.set(ledger, { from: new WeakRef(records), messageId: id });
    const indices =
      assistant !== null && layout.assistantIndices.get(assistant);
    let messageUpdate: TranscriptWindow["messageUpdate"];
    if (assistant !== null && indices) {
      messageUpdate =
        window.messageUpdate?.turnId === assistant
          ? window.messageUpdate
          : { turnId: assistant, indices, rest: {} };
    }
    return {
      ...window,
      turns,
      clock,
      records: ledger,
      turnLayout: { ...layout, messages },
      messageUpdate,
      hydratedBytes: window.hydratedBytes + entry.bytes - before.bytes,
    };
  }
  const index = layout.eventIndex.get(id);
  const before = records.events.get(id);
  if (!before || index === undefined) return seatTurnPublication(window, turns);
  const entry = next as TaggedLedgerEntry<OpenChatEvent>;
  const events = layout.events.with(index, entry.record);
  return {
    ...window,
    turns,
    clock,
    messageUpdate: undefined,
    turnLayout: { ...layout, events },
    records: selectedLedger(layout, turns, records.revision),
    hydratedBytes: window.hydratedBytes + entry.bytes - before.bytes,
  };
}

// Use the reducer's persistent slots directly. Copying a Map here would
// visit every sibling on a delta and keep another set of entry references.
class SelectionMap<
  T extends OpenMessage | OpenChatEvent,
> implements ReadonlyMap<string, TaggedLedgerEntry<T>> {
  constructor(
    private readonly kind: "message" | "event",
    private readonly owners: ReadonlyMap<string, string>,
    private readonly published: TurnPublication["published"],
  ) {}
  get size() {
    return this.owners.size;
  }
  has(id: string) {
    return this.owners.has(id);
  }
  private matches(entry: TaggedLedgerEntry): entry is TaggedLedgerEntry<T> {
    return "role" in entry.record === (this.kind === "message");
  }
  get(id: string): TaggedLedgerEntry<T> | undefined {
    const owner = this.owners.get(id);
    if (owner === undefined) return undefined;
    const entry = this.published.get(owner)?.get({ kind: this.kind, id });
    return entry && this.matches(entry) ? entry : undefined;
  }
  keys() {
    return this.owners.keys();
  }
  private held(id: string) {
    const entry = this.get(id);
    if (!entry) throw new Error("Missing published transcript record");
    return entry;
  }
  *values(): MapIterator<TaggedLedgerEntry<T>> {
    for (const id of this.keys()) yield this.held(id);
  }
  *entries(): MapIterator<[string, TaggedLedgerEntry<T>]> {
    for (const id of this.keys()) yield [id, this.held(id)];
  }
  [Symbol.iterator]() {
    return this.entries();
  }
  readonly forEach: ReadonlyMap<string, TaggedLedgerEntry<T>>["forEach"] = (
    callback,
    thisArg,
  ) => {
    for (const id of this.keys())
      callback.call(thisArg, this.held(id), id, this);
  };
}

function selectedLedger(
  layout: TurnLayout,
  turns: TurnPublication,
  revision: number,
): RecordLedger {
  return {
    messages: new SelectionMap<OpenMessage>(
      "message",
      layout.messageOwners,
      turns.published,
    ),
    events: new SelectionMap<OpenChatEvent>(
      "event",
      layout.eventOwners,
      turns.published,
    ),
    revision,
  };
}

function protectedTurns(
  window: TranscriptWindow,
  layout: TurnLayout,
  turns: TurnPublication,
  {
    visible,
    required,
  }: Parameters<typeof evictTranscriptWindowWithRecordOverhead>[2],
) {
  const held = new Set<string>();
  const pinned = new Set(required);
  const screen = displayedIds(window);
  const tail = transcriptTailEnd(window) - 1;
  const needed = (rowId: string, ordinal: number | null) =>
    ordinal === null ||
    ordinal === tail ||
    ordinal === window.rowCount - 1 ||
    screen?.has(rowId) ||
    pinned.has(ordinal) ||
    (visible && overlapsDemand(visible, ordinal, ordinal + 1));
  for (const { turnId, ordinal, rowId } of layout.rows)
    if (needed(rowId, ordinal)) held.add(turnId);
  // A requested group can be waiting for its first complete selection.
  // Honour both its new placement and any picture it will replace.
  for (const id of turns.frozen) {
    // A complete index may relocate a frozen seat before the next
    // viewport report. Protect the published coordinates as well.
    const shown = turns.published.get(id);
    if (
      shown?.manifest.placement.rows.some((row) =>
        needed(row.rowId, row.ordinal),
      )
    )
      held.add(id);
    const placement = turns.targets?.get(id)?.manifest.placement;
    if (!placement) continue;
    for (const row of placement.rows) {
      const indexed =
        placement.indexRevision <= placementRevision(window)
          ? indexedOrdinal(window, row.rowId)
          : null;
      if (needed(row.rowId, indexed ?? row.ordinal)) held.add(id);
    }
  }
  for (const id of held)
    for (const dependency of turns.linked.get(id) ?? []) held.add(dependency);
  return held;
}

// A producer may supply an iterator. Account for each offer and pin it
// in the replacement during the same traversal.
function evictionPins(turns: TurnPublication, candidates: readonly string[]) {
  const accounted = new Set<object>();
  if (!turns.offers || !candidates.length) return { pins: turns, accounted };
  const offers: TaggedLedgerEntry[] = [];
  for (const entry of turns.offers) {
    accounted.add(entry.record);
    offers.push(entry);
  }
  return { pins: { ...turns, offers }, accounted };
}

// Detach the old staging iterator. The session forwards removed ids to
// the reducer and releases their reads.
function withoutTurns(
  turns: TurnPublication,
  dropped: ReadonlySet<string>,
): TurnPublication {
  const published = new Map(turns.published);
  const frozen = new Set(turns.frozen);
  const linked = new Map(turns.linked);
  const targets = new Map(turns.targets);
  for (const id of dropped) {
    published.delete(id);
    frozen.delete(id);
    linked.delete(id);
    targets.delete(id);
  }
  const staged = [...(turns.offers ?? turns.staged)];
  if (turns.offers) {
    for (const id of frozen) {
      const target = targets.get(id);
      if (!target) continue;
      for (const entry of target.entries()) staged.push(entry);
    }
  }
  return {
    ...turns,
    published,
    frozen,
    linked,
    targets,
    staged,
    changed: undefined,
    stagedChange: undefined,
  };
}

/** Publication is also the unit of eviction. A span may contain only one
 * slice of a turn, or none of it yet. Never evict a picture's dependency. */
function evictTurns(
  window: TranscriptWindow,
  maxBytes: number,
  options: Parameters<typeof evictTranscriptWindowWithRecordOverhead>[2],
): TranscriptWindow {
  const overhead = options.recordOverheadBytes;
  const { turns, turnLayout: layout } = window;
  if (!turns || !layout) return window;
  const size = (value: TranscriptWindow) =>
    value.hydratedBytes +
    overhead * (value.records.messages.size + value.records.events.size);
  if (size(window) <= maxBytes)
    return window.evictionTerminal === "none"
      ? window
      : { ...window, evictionTerminal: "none" as const };
  const held = protectedTurns(window, layout, turns, options);
  const eligible = new Set(turns.published.keys());
  for (const id of turns.frozen) if (turns.targets?.has(id)) eligible.add(id);
  const candidates = [...eligible]
    .filter((id) => !held.has(id))
    .sort(
      (a, b) => (layout.touched.get(a) ?? 0) - (layout.touched.get(b) ?? 0),
    );
  const dropped = new Set<string>();
  let bytes = size(window);
  // A retag, or a move between linked owners, can share the old body.
  // Only the final release of a body can count towards the budget.
  const { pins, accounted } = evictionPins(turns, candidates);
  const release = (entry: TaggedLedgerEntry) => {
    if (accounted.has(entry.record)) return;
    bytes -= entry.bytes;
    accounted.add(entry.record);
  };
  const drop = (id: string) => {
    if (dropped.has(id)) return;
    dropped.add(id);
    const published = turns.published.get(id);
    const staged = turns.frozen.has(id) && turns.targets?.get(id);
    for (const entry of published?.entries() ?? []) {
      bytes -= overhead;
      release(entry);
    }
    if (staged) for (const entry of staged.entries()) release(entry);
  };
  for (const id of candidates) {
    if (bytes <= maxBytes) break;
    drop(id);
    for (const member of turns.linked.get(id) ?? []) drop(member);
  }
  const next = dropped.size
    ? seatTurnPublication(window, withoutTurns(pins, dropped))
    : window;
  const evictionTerminal =
    size(next) > maxBytes ? "over-budget-accepted" : "none";
  return next.evictionTerminal === evictionTerminal
    ? next
    : { ...next, evictionTerminal };
}

interface InterruptedSeat {
  readonly ordinal: number;
  /** Null only for a directly served row that arrived before the index. */
  readonly createdAt: number | null;
}

/**
 * The window's single-ownership record store - class E's spine.
 *
 * Spans reference records by id; this holds the one copy of each. An entry
 * exists exactly while some span (fresh or stale) references it - live records
 * stay in {@link TranscriptWindow.liveMessages}/`liveEvents`, which predate
 * placement and are not aliased - and {@link pruneUnreferencedRecords} is the
 * reference-counted release: evicting a span never un-charges a record another
 * span still references.
 *
 * `revision` is the cache-key half the spans array cannot carry: it moves on
 * MEMBERSHIP changes and on serve stamps (both structural moments), and
 * deliberately NOT on in-place content rewrites or warmth bumps - so a memo
 * keyed on (spans array, revision) survives every streaming token, which is
 * the per-token protection `transcript-list-rows.ts` is arranged around, while
 * a merge that changes what a span's records can back still invalidates.
 */
export interface RecordLedger {
  readonly messages: ReadonlyMap<string, LedgerRecordEntry<OpenMessage>>;
  readonly events: ReadonlyMap<string, LedgerRecordEntry<OpenChatEvent>>;
  readonly revision: number;
}

/** Each in-place ledger's source and replaced message (`null`: none), weakly. */
const inPlaceSteps = new WeakMap<
  RecordLedger,
  { readonly from: WeakRef<RecordLedger>; readonly messageId: string | null }
>();

/**
 * The messages in-place rewrites replaced from `before` to `after`; `null`
 * when anything else changed the ledger, or the way back is not known.
 */
export function messagesRewrittenInPlace(
  before: RecordLedger,
  after: RecordLedger,
): ReadonlySet<string> | null {
  if (before.revision !== after.revision) return null;
  const replaced = new Set<string>();
  let ledger = after;
  while (ledger !== before) {
    const step = inPlaceSteps.get(ledger);
    const from = step?.from.deref();
    if (step === undefined || from === undefined) return null;
    if (step.messageId !== null) replaced.add(step.messageId);
    ledger = from;
  }
  return replaced;
}

interface RetainedBodyRestream {
  readonly unchecked: readonly OrdinalRange[];
  readonly changed: ReadonlyMap<number, string>;
  /** Complete body seats made while this skeleton was still streaming. */
  readonly served: readonly OrdinalRange[];
  /** Dependencies from a complete seat that served a single setup card. */
}

export const MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES = 128;

type AssistantTextBlock = Extract<OpenContentBlock, { type: "text" }>;

interface RetainedSiblingPrefix {
  readonly blockId: string;
  readonly length: number;
  readonly fingerprint: string;
  readonly rows: ReadonlyMap<number, string>;
}

interface RetainedAssistantSiblings {
  readonly turnId: string;
  readonly prefixes: readonly RetainedSiblingPrefix[];
}

/** Which of a chat's two row indexes a window counts its ordinals in. */
export type TranscriptIndex = "detailed" | "focused";

export interface FocusedIndexIdentity {
  readonly ruleVersion: number;
}

/** The agents whose messages the Focused view of a chat draws a line for. */
export interface ExchangePeerIds {
  readonly has: (agentId: string) => boolean;
}

export function transcriptIndexOf(
  window: Pick<TranscriptWindow, "focused">,
): TranscriptIndex {
  return window.focused === null ? "detailed" : "focused";
}

export interface TranscriptWindow {
  /** Present only on the manifest line. Published entries also own unplaced rows. */
  readonly turns?: TurnPublication;
  readonly turnLayout?: TurnLayout;
  /** Coordinates for record placement, independent of the delta gap detector. */
  readonly recordGeneration?: number | undefined;
  readonly opening?: OpeningPositions | undefined;
  readonly recordParts?:
    | readonly { readonly from: number; readonly revision: number }[]
    | undefined;
  /** Same rest token while only this assistant turn changes. */
  readonly messageUpdate?: {
    readonly turnId: string;
    readonly rest: object;
    readonly indices: readonly number[];
  };
  /** Display-only ownership, shared across rebases within this session. */
  readonly screenScope?: object | undefined;
  /** Changes for a new index stream, even in the same epoch. */
  readonly screenStream?: object | undefined;
  /** Only this suffix of the carried order came with the current snapshot. */
  readonly openingSuffixFrom?: number | undefined;
  /** The opening read timed out. Let the list show and retry the missing rows. */
  readonly openingReadExpired?: true | undefined;
  /**
   * The rule the host built this window's index by when it is the Focused
   * index: only the rows Focused lists, with reduced bodies. `null` for the
   * index of every row, which is also what a host without one serves.
   */
  readonly focused: FocusedIndexIdentity | null;
  /** Background post status is valid only for the matching row and digest. */
  readonly checkingPosts?:
    | Pick<ReadonlyMap<string, CheckingPosts>, "get">
    | undefined;
  /** Which view opens folded activity from an index that describes it. */
  readonly outsideView?: "worker" | "focused" | undefined;
  /** A named, empty Focused reply between the auxiliary snapshot and its class update. */
  readonly emptyPendingTail?: string | undefined;
  /**
   * The task's bots and threads as the chat's tile last named them. The host
   * that builds a Focused index does not know them, so it lists every row one
   * of them could make drawn ({@link focusedIndexLeavesOut}).
   */
  readonly exchangePeers: ExchangePeerIds;
  readonly epoch: number;
  readonly rowCount: number;
  /**
   * Skeleton entries by ordinal, SPARSE while chunks are still streaming.
   *
   * A hole is "not delivered yet", never "no such row" - `rowCount` is the
   * authority on length. Consumers must treat a hole as an unknown row rather
   * than as the end of the transcript.
   */
  readonly skeleton: readonly (RowSkeletonEntry | undefined)[];
  /**
   * Moves whenever the skeleton names a row it did not name before - an
   * ordinal that was a hole, or one that now holds a different row id - and
   * never otherwise. A chunk beyond a dropped one moves it while
   * `skeletonStreamCoveredThrough` stands still. Chat find keys what it could
   * not conclude over a partial skeleton on it.
   */
  readonly skeletonRevision: number;
  /** Set by the chunk carrying `isFinal`, once its length agrees with `rowCount`. */
  readonly skeletonComplete: boolean;
  /**
   * Exclusive end of the contiguous prefix the CURRENT skeleton stream has
   * delivered, counted from ordinal 0.
   *
   * Completeness has to be answered per STREAM, and the merged `skeleton` array
   * cannot answer it. A rebuild re-streams the whole skeleton into the array
   * the previous one left, so a dropped chunk of the REPLACEMENT stream is
   * filled by the entries already sitting at those ordinals: the array has no
   * holes, `coversEveryOrdinal` succeeds, and the client declares a delivery
   * complete whose missing chunk carried the very `updated` metadata it needed.
   * The stale entries - and the bodies they vouch for - then survive the whole
   * connection.
   *
   * A contiguous prefix is sufficient because the producer chunks the whole
   * skeleton from ordinal 0 in order (`chunkRowSkeleton` over `view.skeleton`),
   * so "the stream reached `rowCount` without a gap" is exactly the question,
   * and it costs one comparison per chunk rather than a scan.
   *
   * Reset to 0 wherever a new stream begins: a rebase, a void index, and the
   * `indexRevision === null` rebuild boundary.
   */
  readonly skeletonStreamCoveredThrough: number;
  /** Body authority while the replacement skeleton is being assembled. */
  readonly retainedBodyRestream: RetainedBodyRestream | null;
  /** Live index deltas that overtook unnamed positional seats in this stream. */
  readonly positionalIndexUpdates?:
    | ReadonlyMap<number, RowSkeletonEntry>
    | undefined;
  /** Bodies that need a serve taken after their replacement index entry arrived. */
  readonly passiveFollowBodyFences: ReadonlyMap<number, string>;
  /** Locally extended text awaiting confirmation, keyed by durable record ID. */
  readonly retainedAssistantSiblings: ReadonlyMap<
    string,
    RetainedAssistantSiblings
  >;
  /** Rows whose detailed prefix evidence exceeded the capacity of this epoch. */
  readonly untrackedRetainedSiblingRows: ReadonlySet<string>;
  /**
   * The host index revision this window's skeleton reflects, within its epoch.
   *
   * The ONLY signal that an `updated`-only index delta was lost. That frame
   * moves neither the epoch (an update renumbers nothing) nor `rowCount` (it
   * adds no row), so the append-count detector below cannot see it and a
   * later same-epoch snapshot retains the skeleton rather than restreaming it.
   * The result was a superseded body rendered indefinitely - and a VISIBLE
   * row's span is protected from eviction, so nothing refetched it either.
   */
  readonly indexRevision: number;
  /**
   * Whether the next CONCRETE revision may legitimately be lower than the held
   * one - i.e. whether a rebuild boundary has been crossed since it was set.
   *
   * ## Why the direction of a revision is not self-describing
   *
   * `indexRevision` is continuous within one host-side index, and the client
   * leans on that twice: a revision that skips means a delta was lost, and a
   * revision at or below the held one means a duplicate or a straggler
   * (`applyIndexChange`). Both readings assume the counter this client holds
   * and the counter the host is sending from are the SAME counter.
   *
   * A rebuild is exactly where they stop being the same. The counter is
   * per-VIEW - `TranscriptViewCache` starts `epoch = 0, indexRevision = 0` and
   * advances the epoch only when `rowIdsPreserveOrdinals` fails BETWEEN TWO
   * READS of one instance, so a fresh instance's first read never advances it.
   * A host restart therefore hands a chat that has never been reindexed a fresh
   * counter at the SAME epoch, which is not a rebase: the client keeps its
   * window (it resets one only for a fresh store or the windowed->legacy
   * downgrade) and the host's revision is genuinely below the one held.
   *
   * Without this flag one assignment has to serve two opposite cases, and it
   * gets one of them wrong whichever way it is written:
   *
   * - adopt the lower number, and a REORDERED older snapshot rewinds a valid
   *   index, so the host's next delta is misclassified as a gap and voids it;
   * - refuse it, and after a restart every delta the fresh host sends is at or
   *   below the held revision, so `applyIndexChange` discards each one until
   *   the host's counter climbs past a number it knows nothing about.
   *
   * ## The boundary is announced, and the host guarantees it
   *
   * `chat-session-manager.ts:34710-34717` stamps a snapshot's revision as
   * `subscriber.windowedIndex.state.kind === "held" ? state.indexRevision
   * : null`. A restart necessarily meets a FRESH subscriber, whose state is not
   * `held` - so every full-skeleton restream is announced by `null` before any
   * concrete revision, and a concrete revision only ever rides a frame to a
   * subscriber the host already believes is in sync. That makes `null` a sound
   * discriminator rather than a heuristic: armed here, the first concrete
   * revision from EITHER applier is adopted as the new baseline whatever its
   * direction, and disarms the flag.
   *
   * Armed at construction, at every rebase, and at every void, because each of
   * those is a client with no counter it can trust yet.
   *
   * ## What this does NOT defend
   *
   * A reordered snapshot is only reachable because the snapshot's byte bound is
   * unenforced: `windowedSnapshotFitsFrame` exists and no producer calls it, so
   * an oversized snapshot can cross `BULK_QOS_BODY_THRESHOLD_BYTES` and be
   * reclassified onto the bulk lane, where it can pass an interactive delta.
   * Enforcing that bound is the host's job. This guard is not belt-and-braces
   * for it: a client talks to hosts older than any such fix, so the skew
   * defense has to live here regardless.
   */
  readonly indexRevisionRebuilding: boolean;
  /**
   * The single owned copy of every span-referenced record. See
   * {@link RecordLedger}; spans hold ids into it.
   */
  readonly records: RecordLedger;
  /** Disjoint and sorted by `fromOrdinal`. */
  readonly spans: readonly HydratedSpan[];
  /**
   * Spans a rebase or index void discarded, retained for DISPLAY ONLY.
   *
   * A completion rebase renumbers ordinals but barely changes row IDENTITY:
   * nearly every row of the old space exists in the new one under the same row
   * id. Dropping the bodies outright therefore repaints the whole transcript
   * as placeholders for the length of a resnapshot round trip - the completion
   * "flash" - when the client is holding perfectly renderable bodies for rows
   * the replacement index is about to name again.
   *
   * These spans keep their PREVIOUS coordinates. They answer no hydration
   * question: {@link transcriptHydrationGaps} and every planner read the fresh
   * spans only, so everything a stale span covers is still refetched. The row
   * merger alone consumes them, by row id against the replacement skeleton
   * where one exists and by old ordinal into entry-less holes where it does
   * not - so a mispositioned guess can survive at most until the entry for
   * that ordinal arrives.
   *
   * Retired by authority, never by trust: a freshly served span covering all
   * of a stale span's rows replaces it; a complete replacement skeleton
   * retires every stale span it does not name, and settles the rows it does
   * not name inside a span it keeps, so a span mixing survivors with deleted
   * rows leaves once its survivors land; a zero-row authority clears them
   * outright.
   *
   * Shares ONE {@link TRANSCRIPT_WINDOW_MAX_BYTES} with the fresh tier, and
   * the share is re-applied wherever either side moves: at the carry, at every
   * seat that grows the fresh tier, and - because a streamed copy can be held
   * only here - wherever a rewrite grows a stale span
   * ({@link boundStaleTierToBudget}).
   */
  readonly staleSpans: readonly HydratedSpan[];
  /**
   * The skeleton a void discarded, retained for DISPLAY ONLY.
   *
   * A void empties `skeleton`, and a row projection keyed on it then
   * names every ordinal with a synthetic placeholder key until the replacement
   * index streams back - so every row in the list changes identity at once,
   * and a list virtualizer that caches sizes by key re-walks the whole
   * transcript against sizes it measured for OTHER rows under those synthetic
   * keys. Nearly every row of the voided index exists in the replacement under
   * the same row id, so the client is already holding the identities it needs.
   *
   * These entries keep their PREVIOUS coordinates and are never written into
   * `skeleton`: range validation, seating and completeness read `skeleton`
   * alone, so nothing a carried entry claims can validate a placement. Only an
   * authoritative `skeleton` ever fills it, so a synthetic key cannot enter it.
   *
   * A replacement prefix cannot take the place of the last complete list.
   * Before the first complete index we keep the first available prefix.
   * A zero-row authority clears it.
   * Retired by authority: the moment `skeletonComplete` becomes true.
   */
  readonly carriedSkeleton: readonly (RowSkeletonEntry | undefined)[];
  /** Display seats of held sends absent from an interrupted replacement prefix. */
  readonly interruptedSendOrdinals: ReadonlyMap<string, InterruptedSeat> | null;
  /**
   * Records the client holds that the INDEX has not placed yet.
   *
   * The client-side mirror of an asymmetry the host cannot avoid: a
   * body-bearing frame (`messageAccepted`, `eventAppended`) carries a record
   * and no ordinal, while an index frame carries an ordinal and no body. The
   * host emits the first as soon as the append commits and moves the index only
   * on its next snapshot, so between those two moments a record exists on the
   * client with nowhere in the ordinal space to live.
   *
   * They are held HERE rather than appended to the tail span because a span
   * entry claims an ordinal and carries a row id, and the client can compute
   * neither - row ids are the host's projection, and inventing one to satisfy
   * the identity check is the same as deleting the check. "I have this record
   * and I do not know where it goes" is the honest statement, and it is what
   * this field says.
   *
   * Superseded rather than merged: once the same record id arrives inside a
   * span, the authoritative copy wins and this one is pruned. A transient
   * frozen assistant and an accepted user may cross a rebase provisionally,
   * because neither is bound to an ordinal and either interactive frame can
   * overtake the bulk snapshot. Other live records clear.
   */
  readonly liveMessages: readonly OpenMessage[];
  readonly liveEvents: readonly OpenChatEvent[];
  /**
   * Live messages carried across the latest snapshot boundary.
   *
   * A bulk snapshot can be overtaken by the interactive record frame, so the
   * replacement skeleton may not use absence to retire these immediately.
   * Once that skeleton completes, the NEXT snapshot is later authority: it
   * may retire only these recorded ids while preserving messages appended
   * after the boundary.
   */
  readonly snapshotProvisionalMessageIds: readonly string[];
  /**
   * Row-producing live events carried across a snapshot boundary. A setup
   * event keeps this provenance until a serve supplies it or the live copy
   * expires. Naming a lifecycle alone cannot verify its members.
   */
  readonly snapshotProvisionalEventIds: readonly string[];
  /** Rows the current authority declared incomplete; do not hot-loop them. */
  readonly unavailableRowIds: readonly string[];
  /** Ordinals paired with unavailable row ids, including pre-skeleton serves. */
  readonly unavailableRowOrdinals: readonly number[];
  /** Incomplete serves that still throttle hydration but cannot prove the tail. */
  readonly unavailableRowProofWithheld: ReadonlyMap<number, string>;
  /**
   * The FRESH tier's charge: every ledger record a fresh span references
   * (fresh-exclusive AND shared with stale, counted once) plus the fresh
   * spans' structural bytes. See {@link freshTierBytes}. Sharing with the
   * stale tier keeps the over-count in the tier that caused it: evicting a
   * fresh span demotes its shared records to stale-exclusive and this figure
   * genuinely drops, which is what lets eviction make progress post-rebase
   * when the carry holds every fresh span's records too.
   *
   * PLUS the live tail - records the index has not placed in a span yet. Those
   * used to sit outside this figure, and a session that only sends never seats
   * a span, so the live set could grow while the budget still read zero: that
   * is how a huge in-flight turn failed to evict the cold scrollback it was
   * competing with. They are charged so eviction of *unprotected spans* can
   * make room; the live records themselves stay, having no ordinal by which
   * range hydration could recover them.
   *
   * The two terms cannot double-count. A record a fresh span references is
   * removed from the live set by {@link pruneSupersededLiveRecords} - that
   * filter is what keeps `live` and `span-referenced` disjoint, and it is the
   * reason this figure can be a plain sum. See {@link chargedWindowBytes}.
   */
  readonly hydratedBytes: number;
  /**
   * How the last eviction pass ended - `"none"` until one runs over budget.
   *
   * `"over-budget-accepted"` is the soft-budget concession protected spans
   * (tail, viewport, required) already get; `"alias-group-unbreakable"` means
   * a zero-marginal alias closure containing a protected member was skipped.
   * The two are different states and only a mislabeled second one hides a
   * leak - the steered-turn shape accumulates closures across a session, so
   * this distinction is what makes drift observable rather than silent.
   */
  readonly evictionTerminal:
    | "none"
    | "over-budget-accepted"
    | "alias-group-unbreakable";
  /**
   * MESSAGE ids whose latest rewrite is not yet reflected in
   * {@link hydratedBytes}.
   *
   * Message ids, not row ids, and the distinction is worth the longer name:
   * everywhere else in this module an identity is the host's PROJECTION id,
   * and this one is matched against `span.messages[].messageId` because a
   * rewrite names a record. The two spaces are not interchangeable - one
   * folded assistant turn is many rows over one record set.
   *
   * The streaming path's answer to a cost that has no cheap exact form.
   * `recordByteLength` serializes a whole record, and the active turn's row is
   * rewritten on every buffered delta while GROWING - so charging it per write
   * is O(row) per delta, quadratic across a turn, and precisely the per-token
   * O(history) work this feature exists to delete.
   *
   * Deferring is sound because the byte figure has exactly one consumer:
   * {@link evictTranscriptWindowToBudget}. Nothing renders it and nothing else
   * branches on it, so it does not need to be right continuously - it needs to
   * be right when it is READ, which is what {@link settleWindowBytes} makes it.
   * The cost lands once per eviction instead of once per delta.
   *
   * Deliberately not "skip the streaming row's bytes entirely": the tail span
   * is exempt from eviction, so an under-count would not protect the live turn
   * (it is already protected) - it would only stop a genuinely huge turn from
   * evicting the cold scrollback it is competing with, which is the one moment
   * that budget is for.
   */
  readonly unsettledByteMessageIds: readonly string[];
  /**
   * The index is void and only a `resnapshot` repairs it.
   *
   * Set by a `reindexed` change; by a final skeleton chunk whose assembled
   * length disagrees with `rowCount` (chunks were lost); and by a `range`
   * response whose row ids contradict the skeleton under the CURRENT epoch.
   * All three are cases where continuing to serve ordinals would be serving a
   * coordinate the client knows is wrong.
   *
   * The third is also the only one that would otherwise SPIN rather than
   * merely be wrong - see {@link applyRangeResponse}.
   */
  readonly invalidated: boolean;
  /**
   * The ordinals the reader last reported looking at, or `null` before any
   * report.
   *
   * Retained because the STALE tier is bounded from places the viewport is not
   * a parameter of. The fresh tier's eviction takes `visible` and `required`
   * from its caller and exempts what they name; `boundedStaleSpans` runs from
   * a rebase, a seat and a rewrite, none of which carry a range - so before
   * this the carry had no protection except warmth, and warmth is a scalar two
   * different claims write to. A viewport report and a streamed rewrite both
   * moved it, so every fix that made one of them legible made the other less
   * so, and the span the reader was looking at could still be the one a
   * squeeze dropped.
   *
   * Recording the range makes visibility a PROTECTION rather than a bid for
   * warmth, which is the same shape the fresh tier already has and leaves
   * `touchedAt` to mean recency alone.
   *
   * In CURRENT coordinates. A carry keeps its previous ones, and
   * {@link staleSpanVisibleIn} is what bridges the two - so this is compared
   * through that predicate and never against a stale span's own ordinals.
   * Carried across a rebase and a void because the reader has not moved; the
   * next report corrects it either way, and an over-broad range costs budget
   * where a missing one costs the placeholder flash the tier exists to prevent.
   */
  readonly visibleOrdinals: OrdinalRange | null;
  /** Last clock before the current epoch. Older serves may still be displayed as carry. */
  readonly epochStartedAfter: number;
  /** Monotonic counter backing `servedAt` and `touchedAt`. */
  readonly clock: number;
}

interface OrdinalRun {
  readonly fromOrdinal: number;
  readonly toOrdinal: number;
}

export interface OrdinalRange extends OrdinalRun {
  /** Exact disjoint reads when a folded transcript skips the intervening bodies. */
  readonly runs?: readonly OrdinalRun[];
}

export function sameOrdinalDemand(a: OrdinalRange, b: OrdinalRange): boolean {
  if (a.fromOrdinal !== b.fromOrdinal || a.toOrdinal !== b.toOrdinal)
    return false;
  if (a.runs === b.runs) return true;
  const runs = b.runs;
  return (
    runs !== undefined &&
    a.runs?.length === runs.length &&
    a.runs.every(
      (run, i) =>
        run.fromOrdinal === runs[i].fromOrdinal &&
        run.toOrdinal === runs[i].toOrdinal,
    )
  );
}

function overlapsDemand(
  range: OrdinalRange,
  from: number,
  to: number,
): boolean {
  if (range.fromOrdinal >= to || range.toOrdinal <= from) return false;
  return (
    !range.runs ||
    range.runs.some((run) => run.fromOrdinal < to && run.toOrdinal > from)
  );
}

/**
 * How many bodies to keep hydrated before evicting the coldest span.
 *
 * The point of the whole feature is that a client never holds a whole 20-40 MB
 * transcript, so this has to be well under that while still being large enough
 * that ordinary scrolling does not thrash: a reader paging back through a long
 * chat should find the rows they just left still hydrated.
 *
 * Defined once in `budget-limits.ts` so the process-wide pool and this
 * per-window unit cannot drift. Imported as well as re-exported: this module
 * reads it itself, and a bare `export ... from` binds nothing in local scope.
 */
export { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";

import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";

/**
 * How large a span may grow by absorbing the span NEXT to it.
 *
 * Eviction drops whole spans, so a span is the smallest thing the budget can
 * reclaim - and merging is what decides how big that unit is. Without a cap,
 * the ordinary way to read a long chat defeats the budget completely: scroll
 * up from the tail and every response is adjacent to the last, so the whole
 * transcript coalesces into ONE span whose end touches `rowCount`. That span
 * is the tail span, the tail is exempt from eviction, and the exemption then
 * covers every row the reader has ever visited. The window grows without
 * bound while `hydratedBytes` says it is over budget and eviction finds
 * nothing it is allowed to drop.
 *
 * Capping adjacency keeps contiguous coverage represented as SEVERAL touching
 * spans, so the exemption lands on a bounded tail rather than on everything
 * behind it. Overlapping spans are always merged whatever their size - two
 * spans claiming the same ordinal is a correctness problem, not a size one.
 *
 * Sized against the host's own range ceiling (`TRANSCRIPT_RANGE_MAX_BYTES`),
 * so a single response stays one span and the budget divides into enough
 * spans to have an eviction ORDER at all.
 */
export const SPAN_MERGE_MAX_BYTES = 1024 * 1024;

/**
 * How many rows to hydrate when a snapshot arrives with an EMPTY tail.
 *
 * The host's tail is bounded by `TRANSCRIPT_TAIL_MAX_BYTES` and it walks
 * backwards with a hard ceiling and no always-serve-one exception - so a chat
 * whose last row is a 1.27 MB tool result ships a tail of zero rows, which is
 * the correct answer to "what fits". The client must notice that and ask,
 * rather than render an empty chat that has rows in it.
 */
export const EAGER_TAIL_ROW_COUNT = 20;
export const MAX_HISTORY_READ_ROWS = 80;

/**
 * How many row-less live events the window keeps.
 *
 * Generous, because these are small and the cap is a leak backstop rather than
 * a working limit: a chat would have to run hundreds of sends and queue changes
 * on one connection to reach it, and everything a row needs is re-served by
 * that row's hydration regardless.
 */
export const MAX_LIVE_EVENTS = 512;

const NO_EXCHANGE_PEER_IDS: ExchangePeerIds = new Set<string>();

export function emptyTranscriptWindow(): TranscriptWindow {
  return {
    screenScope: {},
    screenStream: {},
    focused: null,
    exchangePeers: NO_EXCHANGE_PEER_IDS,
    epoch: 0,
    rowCount: 0,
    skeleton: [],
    skeletonRevision: 0,
    skeletonComplete: false,
    skeletonStreamCoveredThrough: 0,
    retainedBodyRestream: null,
    passiveFollowBodyFences: new Map(),
    retainedAssistantSiblings: new Map(),
    untrackedRetainedSiblingRows: new Set(),
    indexRevision: 0,
    // ARMED, not clear. A window with no counter behind it must adopt the first
    // concrete revision it is given rather than compare against a zero it never
    // received. A fresh subscription meets a fresh subscriber and is announced
    // by `null` anyway, so this is the robust default rather than a second
    // mechanism.
    indexRevisionRebuilding: true,
    records: { messages: new Map(), events: new Map(), revision: 0 },
    spans: [],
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
    hydratedBytes: 0,
    evictionTerminal: "none",
    unsettledByteMessageIds: [],
    invalidated: false,
    visibleOrdinals: null,
    epochStartedAfter: 0,
    clock: 0,
  };
}

/**
 * A span's message records, resolved through the ledger, in span order.
 *
 * A reference with no entry is a defect (the ledger invariant is "entry exists
 * while referenced"), and it is skipped rather than crashed on: rendering the
 * rest of the span beats taking the transcript down, and the missing body
 * surfaces as the placeholder its row falls back to.
 */
export function spanMessages(
  window: TranscriptWindow,
  span: HydratedSpan,
): readonly OpenMessage[] {
  const out: OpenMessage[] = [];
  for (const id of span.messageIds) {
    const entry = window.records.messages.get(id);
    if (entry !== undefined) out.push(entry.record);
  }
  return out;
}

/** The event half of {@link spanMessages}. */
export function spanEvents(
  window: TranscriptWindow,
  span: HydratedSpan,
): readonly OpenChatEvent[] {
  const out: OpenChatEvent[] = [];
  for (const id of span.eventIds) {
    const entry = window.records.events.get(id);
    if (entry !== undefined) out.push(entry.record);
  }
  return out;
}

/**
 * Seat served records into the ledger: each gets the one owned copy, a fresh
 * measure, and `servedAt`/`touchedAt` at the seating clock.
 *
 * A record already present is REPLACED - the seat's body is the chosen winner
 * (the held-copy preference has already run by the time this is called), and a
 * re-serve is a serve, so its stamp moves even when the body did not. Both
 * spans referencing a shared record then read the identical record-level
 * figure, which is what makes the stale tier's contested-row award and
 * `seatStaleRows`' draw agree by construction.
 *
 * `revision` bumps here because a seat is a structural moment (membership or
 * serve identity moved) - unlike the in-place rewrites, which must NOT move it
 * or every (spans, revision)-keyed memo would recompute per streaming token.
 */
function seatLedgerRecords(
  ledger: RecordLedger,
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  clock: number,
): RecordLedger {
  if (messages.length === 0 && events.length === 0) return ledger;
  const nextMessages = new Map(ledger.messages);
  for (const message of messages) {
    nextMessages.set(message.messageId, {
      record: message,
      bytes: recordByteLength(message),
      servedAt: clock,
      touchedAt: clock,
    });
  }
  const nextEvents = new Map(ledger.events);
  for (const event of events) {
    nextEvents.set(event.eventId, {
      record: event,
      bytes: recordByteLength(event),
      servedAt: clock,
      touchedAt: clock,
    });
  }
  return {
    messages: nextMessages,
    events: nextEvents,
    revision: ledger.revision + 1,
  };
}

/** Every record id referenced by any span in `tiers`, both id spaces. */
function referencedRecordIds(tiers: readonly (readonly HydratedSpan[])[]): {
  readonly messageIds: Set<string>;
  readonly eventIds: Set<string>;
} {
  const messageGroups = new Set<readonly string[]>();
  const eventGroups = new Set<readonly string[]>();
  for (const spans of tiers) {
    for (const span of spans) {
      messageGroups.add(span.messageIds);
      eventGroups.add(span.eventIds);
    }
  }
  const messageIds = new Set<string>();
  const eventIds = new Set<string>();
  for (const group of messageGroups) for (const id of group) messageIds.add(id);
  for (const group of eventGroups) for (const id of group) eventIds.add(id);
  return { messageIds, eventIds };
}

/**
 * The reference-counted release: drop every ledger entry no span references.
 *
 * Run at the end of every fold that can shrink a tier. Evicting a span never
 * un-charges a record another span references, because the charge is derived
 * from the surviving references - this only reclaims the memory of records
 * nothing references at all. Identity-stable when nothing is unreferenced, so
 * the per-token path (where drops are rare) does not churn the ledger.
 */
function pruneUnreferencedRecords(window: TranscriptWindow): TranscriptWindow {
  // The published selection owns all records, including unindexed ones.
  if (window.turns) return window;
  const referenced = referencedRecordIds([window.spans, window.staleSpans]);
  if (
    referenced.messageIds.size === window.records.messages.size &&
    referenced.eventIds.size === window.records.events.size
  ) {
    return window;
  }
  const messages = new Map(
    [...window.records.messages].filter(([id]) =>
      referenced.messageIds.has(id),
    ),
  );
  const events = new Map(
    [...window.records.events].filter(([id]) => referenced.eventIds.has(id)),
  );
  return {
    ...window,
    records: {
      messages,
      events,
      revision: window.records.revision + 1,
    },
  };
}

/**
 * The ledger a carry takes into a rebased or voided window: exactly the
 * entries the carried spans reference. Deferred debt rides along - the caller
 * carries `unsettledByteMessageIds` beside this (filtered by the same
 * retention), so a completed long turn's true measure is still owed and
 * {@link settleWindowBytes} still collects it, which is what retired the
 * settle-before-carry pass.
 */
function retainLedgerForSpans(
  ledger: RecordLedger,
  spans: readonly HydratedSpan[],
): RecordLedger {
  const referenced = referencedRecordIds([spans]);
  return {
    messages: new Map(
      [...ledger.messages].filter(([id]) => referenced.messageIds.has(id)),
    ),
    events: new Map(
      [...ledger.events].filter(([id]) => referenced.eventIds.has(id)),
    ),
    revision: ledger.revision + 1,
  };
}

/**
 * Once the outgoing index has placed a person's send it is history, even
 * when its own range never arrived. At a rebase keep it in the display-only
 * tier. A live tail would imply the whole suffix was known for edits and
 * survive deletion from the replacement index. Truly unplaced acceptances
 * can still overtake a snapshot and need their usual grace period.
 */
function carryIndexedSends(window: TranscriptWindow): TranscriptWindow {
  if (!window.liveMessages.some((message) => message.role === "user"))
    return window;
  const indexed = skeletonOrdinalByRowId(window.skeleton);
  const sends: OpenMessage[] = [];
  const spans: HydratedSpan[] = [];
  const liveMessages = window.liveMessages.filter((message) => {
    if (message.role !== "user") return true;
    const id = message.messageId;
    const ordinal = indexed.get(id);
    if (ordinal === undefined || ordinal >= window.rowCount) return true;
    const entry = window.skeleton[ordinal];
    if (entry?.role !== "user") return true;
    if (!window.records.messages.has(id)) sends.push(message);
    spans.push({
      fromOrdinal: ordinal,
      rowIds: [id],
      messageIds: [id],
      eventIds: [],
      rowContext: {},
      contextBytes: 0,
    });
    return false;
  });
  if (spans.length === 0) return window;
  return {
    ...window,
    liveMessages,
    staleSpans: [...window.staleSpans, ...spans].sort(
      (left, right) => left.fromOrdinal - right.fromOrdinal,
    ),
    records: seatLedgerRecords(window.records, sends, [], window.clock),
  };
}

function reconcileSnapshotForEpoch(
  window: TranscriptWindow,
  rebased: boolean,
  rowCount: number,
): TranscriptWindow {
  const reconciled = reconcileSnapshotProvisionalRecords(window);
  return rebased && rowCount > 0 ? carryIndexedSends(reconciled) : reconciled;
}

/**
 * The stale tier a snapshot carries across an index boundary, with the ledger
 * cut down to what it references. Off the boundary (`crossing` false) nothing
 * is carried and the ledger passes through untouched; a zero `rowCount` means
 * the replacement transcript is empty, so there is nothing the carry could be
 * drawn under and it is dropped rather than retained.
 */
function carriedStaleTier(
  window: TranscriptWindow,
  crossing: boolean,
  rowCount: number,
): {
  readonly spans: readonly HydratedSpan[];
  readonly ledger: RecordLedger;
} {
  if (!crossing) return { spans: [], ledger: window.records };
  const spans = rowCount > 0 ? staleCarrySpans(window) : [];
  return { spans, ledger: retainLedgerForSpans(window.records, spans) };
}

/**
 * The fresh tier's charge - see {@link TranscriptWindow.hydratedBytes}.
 *
 * Deduplicated across spans by construction: each referenced record is one
 * ledger entry, summed once however many fresh spans reference it. The
 * structural bytes stay per-span (context maps are not aliased).
 */
function freshTierBytes(
  ledger: RecordLedger,
  spans: readonly HydratedSpan[],
): number {
  const referenced = referencedRecordIds([spans]);
  let bytes = 0;
  for (const id of referenced.messageIds) {
    bytes += ledger.messages.get(id)?.bytes ?? 0;
  }
  for (const id of referenced.eventIds) {
    bytes += ledger.events.get(id)?.bytes ?? 0;
  }
  for (const span of spans) bytes += span.contextBytes;
  return bytes;
}

/**
 * How much an in-place rewrite moved the LIVE term of
 * {@link TranscriptWindow.hydratedBytes} - the symmetric half of
 * `rewriteWindowMessage`'s `freshReferenced` adjustment, and the only thing
 * that maintains this term.
 *
 * A live-only record (no ledger entry) skips that fresh adjustment entirely
 * while still being rewritten, so without this the figure would go on
 * describing the pre-rewrite body. `updateWindowMessage` reaches exactly that
 * case by design - its contract is "wherever the window holds it, live or
 * hydrated" - and an image resolving on the in-flight row is the everyday
 * instance.
 *
 * Zero for a `deferred` charge, for the same reason the fresh term is
 * unmoved by one: that charge leaves the figure untouched BY CONSTRUCTION, or
 * a streaming row's growth starts tripping the eviction gate the deferred
 * charge exists to keep it out of.
 */
function liveRewriteByteDelta(
  charge: "now" | "deferred",
  before: readonly OpenMessage[],
  after: readonly OpenMessage[],
  index: number,
): number {
  if (charge !== "now" || index < 0) return 0;
  const previous = before[index];
  const next = after[index];
  if (next === previous) return 0;
  return liveRecordBytes(next) - liveRecordBytes(previous);
}

// Live records have no ledger entry. A rewrite replaces the object even
// when the id stays the same, so budget checks can reuse its byte count
// without keeping the record or its serialized body alive.
const liveByteCounts = new WeakMap<OpenMessage | OpenChatEvent, number>();

function liveRecordBytes(record: OpenMessage | OpenChatEvent): number {
  const cached = liveByteCounts.get(record);
  if (cached !== undefined) return cached;
  const bytes = recordByteLength(record);
  liveByteCounts.set(record, bytes);
  return bytes;
}

function recordsByteLength(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): number {
  let bytes = 0;
  for (const message of messages) bytes += liveRecordBytes(message);
  for (const event of events) bytes += liveRecordBytes(event);
  return bytes;
}

/**
 * The active window charge: the fresh tier PLUS the live tail. Stale carry is
 * measured separately because it is retained but excluded from this cap.
 *
 * A plain sum, and it is the disjointness that makes it one. A record a fresh
 * span references is dropped from the live set by
 * {@link pruneSupersededLiveRecords}, so no record is ever in both terms and
 * neither term needs to exclude the other. That prune is the load-bearing
 * mechanism here - not a structural accident - which is why it carries its own
 * pin rather than a second filter being added on this side to mask it.
 */
function chargedWindowBytes(
  ledger: RecordLedger,
  spans: readonly HydratedSpan[],
  liveMessages: readonly OpenMessage[],
  liveEvents: readonly OpenChatEvent[],
): number {
  return (
    freshTierBytes(ledger, spans) + recordsByteLength(liveMessages, liveEvents)
  );
}

/**
 * What the window's active tier retains, in bytes - the figure
 * {@link evictTranscriptWindowToBudget} reads. The process accountant also
 * includes {@link transcriptWindowStaleTierBytes}.
 */
export function transcriptWindowChargedBytes(window: TranscriptWindow): number {
  if (window.turns) return window.hydratedBytes;
  return chargedWindowBytes(
    window.records,
    window.spans,
    window.liveMessages,
    window.liveEvents,
  );
}

/** Stale carry is retained even though the window's eight-MiB cap excludes it. */
export function transcriptWindowStaleTierBytes(
  window: TranscriptWindow,
): number {
  return staleTierBytes(window);
}

/**
 * The stale tier's charge against remaining headroom: stale-EXCLUSIVE record
 * bytes (a record the fresh tier also references is already inside
 * {@link TranscriptWindow.hydratedBytes} - charging it here would bill the
 * alias twice, the exact over-count the ledger exists to remove) plus the
 * stale spans' structural bytes.
 */
function staleTierBytes(window: TranscriptWindow): number {
  if (window.staleSpans.length === 0) return 0;
  const fresh = referencedRecordIds([window.spans]);
  const stale = referencedRecordIds([window.staleSpans]);
  let bytes = 0;
  for (const id of stale.messageIds) {
    if (fresh.messageIds.has(id)) continue;
    bytes += window.records.messages.get(id)?.bytes ?? 0;
  }
  for (const id of stale.eventIds) {
    if (fresh.eventIds.has(id)) continue;
    bytes += window.records.events.get(id)?.bytes ?? 0;
  }
  for (const span of window.staleSpans) bytes += span.contextBytes;
  return bytes;
}

/**
 * One span's charge-inclusive figure: every referenced record at full size
 * (aliases NOT deduped - a deduped ceiling would let spans sharing a turn's
 * records merge into the unbounded tail the cap exists to prevent) plus its
 * structural bytes.
 *
 * Derived from the ledger at the moment it is needed and NEVER retained - a
 * retained figure is stored-at-insert with a different source, and a streaming
 * rewrite between merges makes it stale again. Records whose charge is
 * deferred (`unsettled`) are re-measured here so a tail that grew 900 KB while
 * streaming cannot absorb a neighbour the cap should refuse.
 */
function derivedSpanBytes(
  ledger: RecordLedger,
  span: HydratedSpan,
  unsettled: ReadonlySet<string>,
): number {
  let bytes = span.contextBytes;
  for (const id of span.messageIds) {
    const entry = ledger.messages.get(id);
    if (entry === undefined) continue;
    bytes += unsettled.has(id) ? recordByteLength(entry.record) : entry.bytes;
  }
  for (const id of span.eventIds) {
    bytes += ledger.events.get(id)?.bytes ?? 0;
  }
  return bytes;
}

/** The record ids a span DRAWS - they back at least one of its rows. */
interface SpanDraws {
  readonly messageIds: ReadonlySet<string>;
  readonly eventIds: ReadonlySet<string>;
}

/**
 * Cached per span object at a ledger revision: span identity survives every
 * in-place rewrite (spans hold ids), and a rewrite changes no membership and
 * no row id, so the drawn SET is stable across tokens - only the stamps read
 * through it move. Structural changes replace the span object or bump the
 * revision, and either invalidates.
 */
const spanDrawsCache = new WeakMap<
  HydratedSpan,
  { readonly revision: number; readonly draws: SpanDraws }
>();

/**
 * Which of a span's records it DRAWS, as opposed to merely holds.
 *
 * The draws relation is the row->record backing shapes the tier-parameterized
 * registry uses ({@link addRecordBackedRowIds}), intersected with the span's
 * own `rowIds` - plus the turn-key linkage, because an assistant record backs
 * its turn's `assistant:` slice rows whose ids never name the record. A record
 * riding along to render a sibling row a DIFFERENT span draws is a hold, not a
 * draw, and inherits no warmth from it - the holds-vs-draws conflation was the
 * tie factory behind the warmth findings.
 */
function spanDraws(window: TranscriptWindow, span: HydratedSpan): SpanDraws {
  const cached = spanDrawsCache.get(span);
  if (cached !== undefined && cached.revision === window.records.revision) {
    return cached.draws;
  }
  const rowIds = new Set<string>();
  const rowTurnKeys = new Set<string>();
  for (const rowId of span.rowIds) {
    if (rowId === "") continue;
    rowIds.add(rowId);
    const turnKey = assistantRowTurnKey(rowId);
    if (turnKey !== null) rowTurnKeys.add(turnKey);
  }
  const draws = spanDrawsForRows(window, span, rowIds, rowTurnKeys);
  spanDrawsCache.set(span, { revision: window.records.revision, draws });
  return draws;
}

/**
 * The row->record half of {@link spanDraws}, over a caller-chosen subset of
 * the span's rows. {@link touchTranscriptRange} passes only the rows the span
 * is actually drawing IN the touched range - the same per-row refusals
 * {@link staleRowDrawnIn} makes - so a record backing a row the fresh tier
 * draws, or one outside the viewport, earns no bump through this span even
 * though the span structurally lists it. Under the shared ledger that
 * precision is load-bearing: bumping a shared record warms EVERY span drawing
 * it, so a span-grain bump would launder one span's viewport warmth into
 * another tier's rider.
 */
function spanDrawsForRows(
  window: TranscriptWindow,
  span: HydratedSpan,
  rowIds: ReadonlySet<string>,
  rowTurnKeys: ReadonlySet<string>,
): SpanDraws {
  const messageIds = new Set<string>();
  for (const id of span.messageIds) {
    if (rowIds.has(id)) {
      messageIds.add(id);
      continue;
    }
    const entry = window.records.messages.get(id);
    if (
      entry !== undefined &&
      entry.record.role === "assistant" &&
      rowTurnKeys.has(assistantTurnKey(entry.record))
    ) {
      messageIds.add(id);
    }
  }
  const eventIds = new Set<string>();
  for (const id of span.eventIds) {
    const entry = window.records.events.get(id);
    if (entry === undefined) continue;
    const backed = new Set<string>();
    addRecordBackedRowIds(backed, [], [entry.record]);
    for (const backedId of backed) {
      if (rowIds.has(backedId)) {
        eventIds.add(id);
        break;
      }
    }
  }
  return { messageIds, eventIds };
}

/**
 * A span's derived warmth: the greatest `touchedAt` among the records it
 * draws. A span drawing nothing (all riders - reachable only through a defect,
 * since every row is backed by something) falls back to its held records so it
 * still has an eviction order at all.
 */
export function spanTouchStamp(
  window: TranscriptWindow,
  span: HydratedSpan,
): number {
  const draws = spanDraws(window, span);
  let stamp = 0;
  let sawDraw = false;
  for (const id of draws.messageIds) {
    const entry = window.records.messages.get(id);
    if (entry === undefined) continue;
    sawDraw = true;
    if (entry.touchedAt > stamp) stamp = entry.touchedAt;
  }
  for (const id of draws.eventIds) {
    const entry = window.records.events.get(id);
    if (entry === undefined) continue;
    sawDraw = true;
    if (entry.touchedAt > stamp) stamp = entry.touchedAt;
  }
  if (sawDraw) return stamp;
  for (const id of span.messageIds) {
    const entry = window.records.messages.get(id);
    if (entry !== undefined && entry.touchedAt > stamp) stamp = entry.touchedAt;
  }
  for (const id of span.eventIds) {
    const entry = window.records.events.get(id);
    if (entry !== undefined && entry.touchedAt > stamp) stamp = entry.touchedAt;
  }
  return stamp;
}

/** The serve half of {@link spanTouchStamp}: greatest `servedAt` over draws. */
export function spanServeStamp(
  window: TranscriptWindow,
  span: HydratedSpan,
): number {
  const draws = spanDraws(window, span);
  let stamp = 0;
  let sawDraw = false;
  for (const id of draws.messageIds) {
    const entry = window.records.messages.get(id);
    if (entry === undefined) continue;
    sawDraw = true;
    if (entry.servedAt > stamp) stamp = entry.servedAt;
  }
  for (const id of draws.eventIds) {
    const entry = window.records.events.get(id);
    if (entry === undefined) continue;
    sawDraw = true;
    if (entry.servedAt > stamp) stamp = entry.servedAt;
  }
  if (sawDraw) return stamp;
  for (const id of span.messageIds) {
    const entry = window.records.messages.get(id);
    if (entry !== undefined && entry.servedAt > stamp) stamp = entry.servedAt;
  }
  for (const id of span.eventIds) {
    const entry = window.records.events.get(id);
    if (entry !== undefined && entry.servedAt > stamp) stamp = entry.servedAt;
  }
  return stamp;
}

/**
 * One span's charge-inclusive figure, derived on demand - the metric the
 * merge ceiling reads ({@link derivedSpanBytes}), exported so a test can pin
 * the ceiling against the ledger without any retained per-span field
 * existing to read.
 */
export function spanChargeBytes(
  window: TranscriptWindow,
  span: HydratedSpan,
): number {
  return derivedSpanBytes(
    window.records,
    span,
    new Set(window.unsettledByteMessageIds),
  );
}

/**
 * Fold one record set's BACKABLE identities into `into` - the derived id
 * shapes every tier produces the same way: a message backs the row carrying
 * its id, an event backs its transcript row, its forked-chat-link row, its
 * imported-chat-marker row, its unattended-auto-denial row and its auto-judge
 * notice row, and a stopped
 * turn's event backs that turn's assistant row.
 *
 * Every SHAPE is added for every event, unconditionally: this is the set of
 * ids an event COULD back, not the one it does, so a row source added to the
 * projection must be added here or the span that hydrates its event never
 * counts the row as backed.
 *
 * Lives HERE (not in `transcript-list-rows.ts`, which imports it) because the
 * draws relation above and both tiers' backing channels consume the same fold
 * - a derived shape landing in one consumer and not the others is the drift
 * the shared fold exists to prevent.
 */
export function addRecordBackedRowIds(
  into: Set<string>,
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): void {
  for (const message of messages) into.add(message.messageId);
  for (const event of events) {
    into.add(chatTranscriptEventRowId(event.eventId));
    into.add(forkedChatLinkRowId(event.eventId));
    into.add(importedChatMarkerRowId(event.eventId));
    into.add(autoJudgeUnattendedDenialRowId(event.eventId));
    into.add(autoJudgeNoticeRowId(event.eventId));
    if (event.type === "turn.stopped" && event.turnId !== null) {
      into.add(assistantRowId(event.turnId));
    }
  }
}

/**
 * Take a record the client received with no ordinal.
 *
 * The write-through half of the decision that `state.messages` is DERIVED on
 * this line. An applier that wrote to the published array instead would have
 * its work erased by the next windowed frame of any kind - a skeleton chunk, an
 * index delta, a range - because that array is rebuilt from this window every
 * time. Nothing else in the store has that property, which is exactly why it
 * was easy to miss.
 *
 * Already-known records are dropped rather than duplicated, checking BOTH the
 * live set and the spans: the host re-sends `messageAccepted` for a duplicate
 * user-message id (a reconnect retransmitting an accepted send), and the
 * hydrated copy of a record is the one to keep.
 */
export function appendLiveRecords(
  window: TranscriptWindow,
  input: {
    readonly messages: readonly OpenMessage[];
    readonly events: readonly OpenChatEvent[];
  },
): TranscriptWindow {
  if (window.turns) return window;
  const knownMessages = new Set<string>(
    window.liveMessages.map((message) => message.messageId),
  );
  const knownEvents = new Set<string>(
    window.liveEvents.map((event) => event.eventId),
  );
  // The ledger IS the span tiers' membership - fresh and the stale carry
  // alike. The carry counting as known is load-bearing: a reconnect can
  // retransmit an accepted record whose only copy rode a span into
  // `staleSpans`, and re-admitting it as live would draw it a second time as
  // an unplaced tail row wherever its stale row cannot occupy its old ordinal.
  for (const id of window.records.messages.keys()) knownMessages.add(id);
  for (const id of window.records.events.keys()) knownEvents.add(id);
  const messages = input.messages.filter(
    (message) => !knownMessages.has(message.messageId),
  );
  const events = input.events.filter(
    (event) => !knownEvents.has(event.eventId),
  );
  if (messages.length === 0 && events.length === 0) return window;
  // Capped here as well as in `pruneSupersededLiveRecords`, because that runs
  // after a SPAN mutation and this path does not need one: a session that only
  // sends - no scrolling, no eviction, no range - never seats a span, so the
  // prune never runs and the row-less events would still accumulate unbounded.
  // This is the append the cap actually has to hold.
  const appendedEvents = [...window.liveEvents, ...events];
  const overflow = appendedEvents.length - MAX_LIVE_EVENTS;
  const trimmed = overflow > 0 ? appendedEvents.slice(0, overflow) : [];
  const liveEvents =
    overflow > 0 ? appendedEvents.slice(overflow) : appendedEvents;
  const liveMessages = [...window.liveMessages, ...messages];
  return {
    ...window,
    liveMessages,
    liveEvents,
    snapshotProvisionalEventIds:
      overflow > 0
        ? provisionalIdsStillLive(
            window.snapshotProvisionalEventIds,
            liveEvents,
          )
        : window.snapshotProvisionalEventIds,
    // Delta of the NEW records minus any events the cap just dropped.
    // Walking the whole live set here would revisit every retained
    // event on each append - quadratic in the cap. This path does not
    // populate `unsettledByteMessageIds`, so `settleWindowBytes` will not
    // remeasure it; the trim's bytes have to leave here.
    //
    // Only appended records are measured, and an appended record is by
    // definition not in any span (the filters above reject anything the
    // ledger already holds), so this delta cannot double-count against the
    // fresh term.
    hydratedBytes:
      window.hydratedBytes +
      recordsByteLength(messages, events) -
      recordsByteLength([], trimmed),
    clock: window.clock + 1,
  };
}

/**
 * Drop live records the spans now carry authoritatively.
 *
 * Runs after every span mutation. Without it the live set would grow for the
 * life of the session, and - worse - a record the host later REWROTE would
 * still have its original sitting here, ready to reappear the moment its span
 * is evicted.
 */
function pruneSupersededLiveRecords(
  window: TranscriptWindow,
  freshlyServedAssistantTurns: ReadonlyMap<
    string,
    Extract<OpenMessage, { role: "assistant" }>
  >,
  retainedLiveInterviews: ReadonlySet<string> | undefined,
): TranscriptWindow {
  if (window.liveMessages.length === 0 && window.liveEvents.length === 0) {
    return window;
  }
  const freshReferenced = referencedRecordIds([window.spans]);
  const spanHeldMessages = freshReferenced.messageIds;
  const spanHeldEvents = freshReferenced.eventIds;
  const liveMessages = window.liveMessages.filter((message) => {
    if (spanHeldMessages.has(message.messageId)) return false;
    if (
      message.role !== "assistant" ||
      !isTransientLiveAssistantMessageId(message.messageId)
    ) {
      return true;
    }
    if (retainedLiveInterviews?.has(message.messageId) === true) return true;
    const served = freshlyServedAssistantTurns.get(assistantTurnKey(message));
    return (
      served === undefined ||
      served.timestamp < message.timestamp ||
      (served.timestamp === message.timestamp &&
        !assistantRenderBodyEqual(served, message))
    );
  });
  const supersededEvents = window.liveEvents.filter(
    (event) => !spanHeldEvents.has(event.eventId),
  );
  // Span-supersession alone cannot bound this set, and that is not a tuning
  // matter - it is a whole CLASS of event the rule can never reach.
  //
  // A live record leaves via a span carrying it, which requires the record to
  // belong to a row. Plenty do not: `send.accepted`, the `queue.*` family and
  // their siblings are transcript-level signals that materialize no row, so no
  // span will ever name them and no amount of scrolling will evict them. On a
  // tab left connected across many sends they accumulate for the life of the
  // session. They ARE charged to `hydratedBytes` - the live tail is a term of
  // it - so a large live set evicts unprotected spans rather than going
  // unnoticed; the events themselves stay until this cap, because a row-less
  // signal has no ordinal by which range hydration could bring it back.
  //
  // The tail is what has any chance of being live-relevant, so the cap keeps
  // the NEWEST. Dropping an older one is safe rather than lossy: anything that
  // genuinely belongs to a row is re-served by that row's hydration, which is
  // the same reason the supersession rule above can discard on sight.
  const liveEvents =
    supersededEvents.length > MAX_LIVE_EVENTS
      ? supersededEvents.slice(supersededEvents.length - MAX_LIVE_EVENTS)
      : supersededEvents;
  if (
    liveMessages.length === window.liveMessages.length &&
    liveEvents.length === window.liveEvents.length
  ) {
    return window;
  }
  // THE disjointness seam. Records that just left the live set did so because
  // a fresh span now references them, so they move from this figure's live
  // term into its fresh term - and a full recompute is what makes that a
  // hand-off rather than a double-count. Nothing else in the file re-derives
  // the figure at the moment membership crosses tiers.
  return {
    ...window,
    liveMessages,
    liveEvents,
    snapshotProvisionalEventIds: provisionalIdsStillLive(
      window.snapshotProvisionalEventIds,
      liveEvents,
    ),
    hydratedBytes: chargedWindowBytes(
      window.records,
      window.spans,
      liveMessages,
      liveEvents,
    ),
  };
}

function provisionalIdsStillLive(
  ids: readonly string[],
  events: readonly OpenChatEvent[],
): readonly string[] {
  if (ids.length === 0) return ids;
  const held = new Set(events.map((event) => event.eventId));
  const retained = ids.filter((id) => held.has(id));
  return retained.length === ids.length ? ids : retained;
}

function assistantRenderBodyEqual(
  left: Extract<OpenMessage, { role: "assistant" }>,
  right: Extract<OpenMessage, { role: "assistant" }>,
): boolean {
  return (
    stableJsonStringify([
      left.blocks,
      left.usage,
      left.imageResolutions,
      left.reasoningEffort,
      left.serviceTier,
    ]) ===
    stableJsonStringify([
      right.blocks,
      right.usage,
      right.imageResolutions,
      right.reasoningEffort,
      right.serviceTier,
    ])
  );
}

/** Canonical JSON encoding for structural comparisons across record sources. */
function stableJsonStringify(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (
      nested === null ||
      Array.isArray(nested) ||
      typeof nested !== "object"
    ) {
      return nested;
    }
    return Object.fromEntries(
      Object.entries(nested).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    );
  });
}

function servedAssistantTurns(
  rowIds: readonly string[],
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): ReadonlyMap<string, Extract<OpenMessage, { role: "assistant" }>> {
  const assistantMessages = new Map<
    string,
    Extract<OpenMessage, { role: "assistant" }>
  >();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const turnKey = assistantTurnKey(message);
    const current = assistantMessages.get(turnKey);
    if (current === undefined) {
      assistantMessages.set(turnKey, message);
      continue;
    }
    let startedAt = current.startedAt;
    if (
      startedAt === null ||
      (message.startedAt !== null && message.startedAt < startedAt)
    ) {
      startedAt = message.startedAt;
    }
    assistantMessages.set(turnKey, {
      ...current,
      messageId: message.messageId,
      blocks: [...current.blocks, ...message.blocks],
      startedAt,
      timestamp: Math.max(current.timestamp, message.timestamp),
      usage: message.usage ?? current.usage,
      reasoningEffort: current.reasoningEffort ?? message.reasoningEffort,
      serviceTier: current.serviceTier ?? message.serviceTier,
      imageResolutions: [
        ...current.imageResolutions,
        ...message.imageResolutions,
      ],
    });
  }
  const turns = new Map<string, Extract<OpenMessage, { role: "assistant" }>>();
  for (const turnKey of assistantTurnKeysForServedRows(
    rowIds,
    messages,
    events,
  )) {
    const message = assistantMessages.get(turnKey);
    if (message !== undefined) turns.set(turnKey, message);
  }
  return turns;
}

function assistantTurnKeysForServedRows(
  rowIds: readonly string[],
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): ReadonlySet<string> {
  const turnKeys = new Set<string>();
  const projectedRows = new Map(
    projectTranscriptRows({
      messages,
      events,
      activeTurnId: null,
      chatId: "",
    }).map((row) => [row.rowId, row]),
  );
  const messageById = new Map(
    messages.map((message) => [message.messageId, message]),
  );
  for (const rowId of rowIds) {
    const turnKey = assistantRowTurnKey(rowId);
    if (turnKey !== null) {
      turnKeys.add(turnKey);
      continue;
    }
    const projected = projectedRows.get(rowId);
    if (projected === undefined) continue;
    for (const messageId of rowRecordIds(projected.source).messageIds) {
      const message = messageById.get(messageId);
      if (message?.role !== "assistant") continue;
      turnKeys.add(assistantTurnKey(message));
    }
  }
  return turnKeys;
}

function incompleteRowIdsToWithhold(
  incompleteRowIds: readonly string[] | undefined,
): ReadonlySet<string> {
  return new Set(incompleteRowIds ?? []);
}

function withUnavailableRows(
  window: TranscriptWindow,
  rowIds: readonly string[],
  fromOrdinal: number,
  unavailableRowIds: ReadonlySet<string>,
): TranscriptWindow {
  const declarations = new Map<number, UnavailableDeclaration>();
  for (const [offset, rowId] of rowIds.entries()) {
    if (unavailableRowIds.has(rowId))
      declarations.set(fromOrdinal + offset, { rowId, proofWithheld: false });
  }
  return fenceRetainedAssistantSiblings(
    withUnavailableDeclarations(window, declarations),
  );
}

// A turn can still have a frozen picture while its replacement is denied.
// Never cover a painted row, even when the range and turn arrive out of order.
function clearPublishedDenials(
  window: TranscriptWindow,
  rows: readonly PublishedRow[],
): TranscriptWindow {
  if (!window.unavailableRowIds.length) return window;
  const shown = new Set(rows.map((row) => row.rowId));
  const occupied = new Set(rows.map((row) => row.ordinal));
  return retainUnavailableRows(
    window,
    window.unavailableRowOrdinals.flatMap((ordinal, i) =>
      occupied.has(ordinal) || shown.has(window.unavailableRowIds[i])
        ? []
        : [i],
    ),
  );
}

export function withUnavailableTurnRows(
  window: TranscriptWindow,
  rows: readonly Pick<PublishedRow, "ordinal" | "rowId" | "hidden">[],
): TranscriptWindow {
  const declarations = new Map<number, UnavailableDeclaration>();
  for (const { ordinal, rowId, hidden } of rows) {
    if (hidden || ordinal === null || ordinal >= window.rowCount) continue;
    const named = window.skeleton[ordinal];
    if (named && named.rowId !== rowId) continue;
    declarations.set(ordinal, { rowId, proofWithheld: false });
  }
  return clearPublishedDenials(
    withUnavailableDeclarations(window, declarations),
    window.turnLayout?.rows ?? [],
  );
}

interface UnavailableDeclaration {
  readonly rowId: string;
  readonly proofWithheld: boolean;
}

function withUnavailableDeclarations(
  window: TranscriptWindow,
  declarations: ReadonlyMap<number, UnavailableDeclaration>,
): TranscriptWindow {
  if (declarations.size === 0) return window;
  const unavailableByOrdinal = new Map<number, string>();
  for (const [index, ordinal] of window.unavailableRowOrdinals.entries()) {
    unavailableByOrdinal.set(ordinal, window.unavailableRowIds[index]);
  }
  const proofWithheld = new Map(window.unavailableRowProofWithheld);
  for (const [ordinal, declaration] of declarations) {
    unavailableByOrdinal.set(ordinal, declaration.rowId);
    if (declaration.proofWithheld)
      proofWithheld.set(ordinal, declaration.rowId);
    else proofWithheld.delete(ordinal);
  }
  const unavailableRows = [...unavailableByOrdinal.entries()];
  return {
    ...window,
    unavailableRowIds: unavailableRows.map(([, rowId]) => rowId),
    unavailableRowOrdinals: unavailableRows.map(([ordinal]) => ordinal),
    unavailableRowProofWithheld: proofWithheld,
  };
}

/** Keep the hydration and proof state for exactly the ordinals still declared. */
function retainUnavailableRows(
  window: TranscriptWindow,
  keptIndexes: readonly number[],
): TranscriptWindow {
  if (keptIndexes.length === window.unavailableRowOrdinals.length)
    return window;
  const proofWithheld = new Map<number, string>();
  const unavailableRowIds: string[] = [];
  const unavailableRowOrdinals: number[] = [];
  for (const index of keptIndexes) {
    const ordinal = window.unavailableRowOrdinals[index];
    const rowId = window.unavailableRowIds[index];
    unavailableRowOrdinals.push(ordinal);
    unavailableRowIds.push(rowId);
    if (window.unavailableRowProofWithheld.get(ordinal) === rowId) {
      proofWithheld.set(ordinal, rowId);
    }
  }
  return {
    ...window,
    unavailableRowIds,
    unavailableRowOrdinals,
    unavailableRowProofWithheld: proofWithheld,
  };
}

/** `window`, its newest row to be asked for even if the host had it incomplete. */
export function withNewestRowToAskFor(
  window: TranscriptWindow,
): TranscriptWindow {
  const newest = transcriptTailEnd(window) - 1;
  return retainUnavailableRows(
    window,
    window.unavailableRowOrdinals.flatMap((ordinal, index) =>
      ordinal === newest ? [] : [index],
    ),
  );
}

function withoutUnavailableRows(
  window: TranscriptWindow,
  rowIds: readonly string[],
  fromOrdinal: number,
): TranscriptWindow {
  if (window.unavailableRowIds.length === 0) return window;
  const completed = new Set(rowIds);
  const completedOrdinals = new Set(
    rowIds.map((_rowId, index) => fromOrdinal + index),
  );
  const keptIndexes = window.unavailableRowOrdinals.flatMap((ordinal, index) =>
    completedOrdinals.has(ordinal) ||
    completed.has(window.unavailableRowIds[index])
      ? []
      : [index],
  );
  return retainUnavailableRows(window, keptIndexes);
}

function unavailableProofDependsOnWrite(
  rowId: string,
  entry: RowSkeletonEntry | undefined,
  wroteTurn: (turnId: string | null) => boolean,
): boolean {
  const rowTurn = assistantRowTurnKey(rowId);
  return (
    !rowId.startsWith(chatTranscriptEventRowId("")) &&
    (rowTurn !== null || entry?.role !== "system") &&
    wroteTurn(rowTurn)
  );
}

/**
 * An accepted incomplete answer overtaken by a turn write still throttles its
 * ordinals. It cannot vouch for them after the turn ends. Earlier eligible
 * evidence of the same indexed body can stand independently of this answer.
 */
export function withholdOvertakenUnavailableProof(
  before: TranscriptWindow,
  seated: TranscriptWindow,
  response: OpenChatRangeResponse,
  wroteTurn: (turnId: string | null) => boolean,
): TranscriptWindow {
  if (
    seated === before ||
    seated.invalidated ||
    !response.incompleteRowIds?.length
  ) {
    return seated;
  }
  const incomplete = new Set(response.incompleteRowIds);
  const unavailable = new Map(
    seated.unavailableRowOrdinals.map((ordinal, index) => [
      ordinal,
      seated.unavailableRowIds[index],
    ]),
  );
  const previous = new Map(
    before.unavailableRowOrdinals.map((ordinal, index) => [
      ordinal,
      before.unavailableRowIds[index],
    ]),
  );
  const proofWithheld = new Map(seated.unavailableRowProofWithheld);
  for (const [index, rowId] of response.rowIds.entries()) {
    const ordinal = response.fromOrdinal + index;
    if (
      !incomplete.has(rowId) ||
      unavailable.get(ordinal) !== rowId ||
      !unavailableProofDependsOnWrite(
        rowId,
        seated.skeleton[ordinal],
        wroteTurn,
      )
    )
      continue;
    const previousEntry = before.skeleton[ordinal];
    if (
      previous.get(ordinal) === rowId &&
      before.unavailableRowProofWithheld.get(ordinal) !== rowId &&
      previousEntry?.rowId === rowId &&
      previousEntry.bodyDigest === seated.skeleton[ordinal]?.bodyDigest
    ) {
      continue;
    }
    proofWithheld.set(ordinal, rowId);
  }
  return proofWithheld.size === seated.unavailableRowProofWithheld.size
    ? seated
    : { ...seated, unavailableRowProofWithheld: proofWithheld };
}

/** A live write supersedes prior absence proof for the written turn. */
export function withholdUnavailableProofForTurn(
  window: TranscriptWindow,
  turnId: string,
): TranscriptWindow {
  let withheld: Map<number, string> | null = null;
  const wroteTurn = (rowTurn: string | null): boolean =>
    rowTurn === null || rowTurn === turnId;
  for (const [index, ordinal] of window.unavailableRowOrdinals.entries()) {
    const rowId = window.unavailableRowIds[index];
    if (
      window.unavailableRowProofWithheld.get(ordinal) === rowId ||
      !unavailableProofDependsOnWrite(
        rowId,
        window.skeleton[ordinal],
        wroteTurn,
      )
    )
      continue;
    withheld ??= new Map(window.unavailableRowProofWithheld);
    withheld.set(ordinal, rowId);
  }
  return updatePendingPositionalAbsences(
    withheld === null
      ? window
      : { ...window, unavailableRowProofWithheld: withheld },
    (rowId, evidence) =>
      evidence === "declared" &&
      unavailableProofDependsOnWrite(rowId, undefined, wroteTurn)
        ? "overtaken-by-write"
        : evidence,
  );
}

function replacePendingPositionalServes(
  window: TranscriptWindow,
  revise: (serve: PendingPositionalServe) => PendingPositionalServe,
): TranscriptWindow {
  let revised: Map<PendingPositionalServe, PendingPositionalServe> | undefined;
  let spans: HydratedSpan[] | undefined;
  for (const [index, span] of window.spans.entries()) {
    if (span.positionalServesByOrdinal === undefined) continue;
    revised ??= new Map();
    let seats: Map<number, PendingPositionalServe> | undefined;
    for (const [ordinal, serve] of span.positionalServesByOrdinal) {
      let next = revised.get(serve);
      if (next === undefined) {
        next = revise(serve);
        revised.set(serve, next);
      }
      if (next === serve) continue;
      seats ??= new Map(span.positionalServesByOrdinal);
      seats.set(ordinal, next);
    }
    if (seats === undefined) continue;
    spans ??= [...window.spans];
    spans[index] = { ...span, positionalServesByOrdinal: seats };
  }
  return spans === undefined ? window : { ...window, spans };
}

function updatePendingPositionalAbsences(
  window: TranscriptWindow,
  revise: (rowId: string, evidence: PositionalAbsence) => PositionalAbsence,
): TranscriptWindow {
  return replacePendingPositionalServes(window, (serve) => {
    if (serve.retained) return serve;
    let unavailable: Map<string, PositionalAbsence> | undefined;
    for (const [rowId, evidence] of serve.unavailable) {
      const next = revise(rowId, evidence);
      if (next === evidence) continue;
      unavailable ??= new Map(serve.unavailable);
      unavailable.set(rowId, next);
    }
    return unavailable === undefined ? serve : { ...serve, unavailable };
  });
}

function completeServedRowIds(
  rowIds: readonly string[],
  incompleteRowIds: readonly string[] | undefined,
): readonly string[] {
  // Field absence is an already-deployed 1.8 host: retain its pre-change
  // behavior rather than keeping a transient duplicate forever.
  if (incompleteRowIds === undefined) return rowIds;
  if (incompleteRowIds.length === 0) return rowIds;
  const incomplete = new Set(incompleteRowIds);
  return rowIds.filter((rowId) => !incomplete.has(rowId));
}

function projectRangeRecordRows(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): readonly TranscriptRowDescriptor[] {
  return projectTranscriptRows({
    messages,
    events,
    activeTurnId: null,
    chatId: "",
  });
}

export interface RangeRecordScope {
  readonly indexed: OrdinalRange;
  readonly touchesUnindexedRows: boolean;
}

/** Find the contiguous turn that shares each admitted record. */
export function rangeRecordScopes(
  window: TranscriptWindow,
  response: {
    readonly rowIds: readonly string[];
    readonly fromOrdinal: number;
    readonly messages: readonly OpenMessage[];
    readonly events: readonly OpenChatEvent[];
  },
  turnByMessageId: ReadonlyMap<string, string>,
): ReadonlyMap<string, RangeRecordScope> {
  const served = new Map(
    response.rowIds.map(
      (rowId, offset) => [rowId, response.fromOrdinal + offset] as const,
    ),
  );
  const indexed = skeletonOrdinalByRowId(window.skeleton);
  const byMessageId = new Map<
    string,
    { fromOrdinal: number; toOrdinal: number }
  >();
  for (const row of projectRangeRecordRows(
    response.messages,
    response.events,
  )) {
    const ordinal = served.get(row.rowId) ?? indexed.get(row.rowId);
    if (ordinal === undefined) continue;
    for (const id of rowRecordIds(row.source).messageIds) {
      if (!turnByMessageId.has(id)) continue;
      const extent = byMessageId.get(id);
      if (extent === undefined) {
        byMessageId.set(id, { fromOrdinal: ordinal, toOrdinal: ordinal + 1 });
      } else {
        extent.fromOrdinal = Math.min(extent.fromOrdinal, ordinal);
        extent.toOrdinal = Math.max(extent.toOrdinal, ordinal + 1);
      }
    }
  }
  const scopes = new Map<string, RangeRecordScope>();
  for (const [id, turnId] of turnByMessageId) {
    const extent = byMessageId.get(id);
    if (extent === undefined) continue;
    let { fromOrdinal, toOrdinal } = extent;
    // A steer-only response can omit the event that creates a stopped slice.
    // Any adjacent indexed assistant slice with this turn still shares its records.
    while (turnKeyAt(window, fromOrdinal - 1) === turnId) fromOrdinal -= 1;
    while (turnKeyAt(window, toOrdinal) === turnId) toOrdinal += 1;
    scopes.set(id, {
      indexed: { fromOrdinal, toOrdinal },
      touchesUnindexedRows:
        !window.skeletonComplete &&
        ((fromOrdinal > 0 && window.skeleton[fromOrdinal - 1] === undefined) ||
          (toOrdinal < window.rowCount &&
            window.skeleton[toOrdinal] === undefined)),
    });
  }
  return scopes;
}

interface SetupEventOwnership {
  readonly byRow: ReadonlyMap<string, readonly string[]>;
  readonly unassigned: readonly string[];
  readonly members: ReadonlyMap<string, readonly string[]> | undefined;
  readonly pending: PendingSetupServe | undefined;
}

const NO_SETUP_EVENTS: SetupEventOwnership = {
  byRow: new Map(),
  unassigned: [],
  members: undefined,
  pending: undefined,
};

interface SetupServeRows {
  readonly fromOrdinal: number;
  readonly rowIds: readonly string[];
  readonly rowContext: Readonly<Record<string, TranscriptRowContext>>;
  readonly incompleteRowIds?: readonly string[];
}

interface IndexedSetupRow {
  readonly rowId: string;
  readonly ordinal: number;
  readonly context: TranscriptRowContext;
  readonly incomplete: boolean;
}

type PendingSetupServe =
  | {
      readonly kind: "declared";
      /** The original order includes incomplete rows and already owned edges. */
      readonly rows: readonly IndexedSetupRow[];
      readonly eventIds: readonly string[];
    }
  | {
      readonly kind: "positional";
      readonly fromOrdinal: number;
      readonly toOrdinal: number;
      readonly incompleteRowIds: ReadonlySet<string>;
      readonly eventIds: readonly string[];
    };

function indexedSetupRows(served: SetupServeRows): IndexedSetupRow[] {
  const rows: IndexedSetupRow[] = [];
  const incomplete =
    served.incompleteRowIds === undefined
      ? null
      : new Set(served.incompleteRowIds);
  for (const [offset, rowId] of served.rowIds.entries()) {
    if (!rowId.startsWith("setup-card:")) continue;
    rows.push({
      rowId,
      ordinal: served.fromOrdinal + offset,
      context: served.rowContext[rowId] ?? EMPTY_ROW_CONTEXT,
      incomplete: incomplete?.has(rowId) === true,
    });
  }
  return rows;
}

function setupEventRecords(
  events: readonly OpenChatEvent[],
): readonly OpenChatEvent[] {
  return partitionSetupCardWindows(events).flatMap((window) => window.events);
}

function setupOwnersFromObservedBoundaries(
  rowIds: readonly string[],
  windows: readonly SetupCardWindow<OpenChatEvent>[],
  events: readonly OpenChatEvent[],
): ReadonlyMap<string, readonly string[]> | undefined {
  if (
    windows.length !== rowIds.length ||
    !events.some((event) => event.type === "worktree.missing")
  )
    return undefined;
  const setupIds = new Set(
    windows.flatMap((window) => window.events.map((event) => event.eventId)),
  );
  const observedStarts = new Set<string>();
  let sawBoundary = false;
  for (const event of events) {
    if (event.type === "worktree.missing") {
      sawBoundary = true;
    } else if (sawBoundary && setupIds.has(event.eventId)) {
      observedStarts.add(event.eventId);
      sawBoundary = false;
    }
  }
  const owners = new Map<string, readonly string[]>();
  for (const [index, window] of windows.entries()) {
    const rowId = rowIds[index];
    if (
      (index > 0 && !observedStarts.has(window.events[0].eventId)) ||
      rowId.slice(rowId.lastIndexOf(":") + 1) !== String(window.createdAt)
    )
      return undefined;
    owners.set(
      rowId,
      window.events.map((event) => event.eventId),
    );
  }
  return owners;
}

/** A setup window's records are contiguous in the serve's setup event order. */
function setupGroupMatchingBody(
  events: readonly OpenChatEvent[],
  entry: RowSkeletonEntry,
  memo: RecordFingerprintMemo,
  fingerprint: (group: readonly OpenChatEvent[]) => string,
): readonly string[] | undefined {
  if (entry.byteLength <= 0) return undefined;
  let start = 0;
  let bytes = 0;
  for (const [end, event] of events.entries()) {
    bytes += memo.lookup(event).byteLength;
    while (bytes > entry.byteLength) {
      bytes -= memo.lookup(events[start]).byteLength;
      start += 1;
    }
    if (bytes !== entry.byteLength) continue;
    const group = events.slice(start, end + 1);
    if (fingerprint(group) === entry.bodyDigest)
      return group.map((record) => record.eventId);
  }
  return undefined;
}

function matchIndexedSetupOwners(
  window: TranscriptWindow,
  rows: readonly IndexedSetupRow[],
  events: readonly OpenChatEvent[],
): Map<string, readonly string[]> {
  const owners = new Map<string, readonly string[]>();
  if (window.invalidated || events.length === 0) return owners;
  const memo = new RecordFingerprintMemo();
  for (const { rowId, ordinal, context, incomplete } of rows) {
    const entry = window.skeleton[ordinal];
    if (
      incomplete ||
      ordinal >= window.skeletonStreamCoveredThrough ||
      entry?.rowId !== rowId
    )
      continue;
    const eventIds =
      setupGroupMatchingBody(events, entry, memo, (group) =>
        setupCardEventsBodyDigest(group, context, memo),
      ) ??
      setupGroupMatchingBody(events, entry, memo, (group) =>
        legacySetupCardEventsBodyDigest(group, context),
      );
    if (eventIds !== undefined) owners.set(rowId, eventIds);
  }
  return owners;
}

/**
 * The producer emits each card's events as a contiguous group in row order.
 * A stale digest may match only part of its group. At an outer edge, every
 * surplus event belongs to the only adjacent card if its anchor is present.
 * An internal gap can belong to either adjacent card or an unmatched card.
 */
function closeIndexedSetupGroups(
  rowIds: readonly string[],
  events: readonly OpenChatEvent[],
  indexed: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  if (indexed.size === 0) return indexed;
  const positions = new Map(
    events.map((event, index) => [event.eventId, index]),
  );
  const owners = new Map(indexed);
  let previous: { rowId: string; index: number; end: number } | undefined;
  for (const [index, rowId] of rowIds.entries()) {
    const ids = indexed.get(rowId);
    if (ids === undefined) continue;
    const start = positions.get(ids[0]);
    const precedingEnd = previous?.end ?? 0;
    if (start === undefined || start < precedingEnd) return new Map();
    if (start > precedingEnd) {
      if (index === 0) {
        owners.set(rowId, [
          ...events.slice(0, start).map((event) => event.eventId),
          ...ids,
        ]);
      } else {
        if (previous !== undefined) owners.delete(previous.rowId);
        owners.delete(rowId);
      }
    }
    previous = { rowId, index, end: start + ids.length };
  }
  if (previous !== undefined && previous.end < events.length) {
    const ids = owners.get(previous.rowId);
    if (ids !== undefined && previous.index === rowIds.length - 1) {
      owners.set(previous.rowId, [
        ...ids,
        ...events.slice(previous.end).map((event) => event.eventId),
      ]);
    } else {
      owners.delete(previous.rowId);
    }
  }
  return owners;
}

/** An unchanged wider serve can corroborate ownership learned from narrower serves. */
function corroboratedSetupOwners(
  window: TranscriptWindow,
  served: SetupServeRows,
  input: {
    readonly setupRowIds: readonly string[];
    readonly events: readonly OpenChatEvent[];
    readonly verified: ReadonlyMap<string, readonly string[]>;
  },
): ReadonlyMap<string, readonly string[]> {
  const { setupRowIds, events, verified } = input;
  if (verified.size === setupRowIds.length) return verified;
  const needed = new Set(setupRowIds);
  const owners = new Map(verified);
  for (const span of window.spans) {
    for (const [rowId, ids] of span.setupEventIdsByRow ?? []) {
      if (!needed.has(rowId) || owners.has(rowId)) continue;
      const previous = span.rowContext[rowId] ?? EMPTY_ROW_CONTEXT;
      const current = served.rowContext[rowId] ?? EMPTY_ROW_CONTEXT;
      if (jsonValuesEqual(previous, current)) owners.set(rowId, ids);
    }
  }
  if (owners.size === verified.size) return verified;
  const servedIds = events.map((event) => event.eventId);
  const sameOrder =
    owners.size === setupRowIds.length
      ? jsonValuesEqual(
          servedIds,
          setupRowIds.flatMap((rowId) => owners.get(rowId) ?? []),
        )
      : previouslyHeldSetupSlice(window, served, {
          setupRows: setupRowIds,
          eventIds: servedIds,
          owners,
        });
  const corroborated =
    sameOrder &&
    events.every((event) =>
      jsonValuesEqual(window.records.events.get(event.eventId)?.record, event),
    );
  return corroborated ? owners : verified;
}

function previouslyHeldSetupSlice(
  window: TranscriptWindow,
  served: SetupServeRows,
  input: {
    readonly setupRows: readonly string[];
    readonly eventIds: readonly string[];
    readonly owners: ReadonlyMap<string, readonly string[]>;
  },
): boolean {
  const { setupRows, eventIds, owners } = input;
  let nextEvent = 0;
  for (const rowId of setupRows) {
    const ids = owners.get(rowId);
    if (ids === undefined) continue;
    const start = eventIds.indexOf(ids[0], nextEvent);
    if (
      start === -1 ||
      !jsonValuesEqual(eventIds.slice(start, start + ids.length), ids)
    )
      return false;
    nextEvent = start + ids.length;
  }
  return window.spans.some((span) => {
    const start = served.fromOrdinal - span.fromOrdinal;
    const end = start + served.rowIds.length;
    if (
      start < 0 ||
      !jsonValuesEqual(span.rowIds.slice(start, end), served.rowIds)
    )
      return false;
    const precedingSetup = span.rowIds
      .slice(0, start)
      .some((id) => id.startsWith("setup-card:"));
    const followingSetup = span.rowIds
      .slice(end)
      .some((id) => id.startsWith("setup-card:"));
    if (precedingSetup && followingSetup) return false;
    const held = setupEventRecords(spanEvents(window, span)).map(
      (event) => event.eventId,
    );
    const edge = precedingSetup ? held.length - eventIds.length : 0;
    return (
      edge >= 0 &&
      (followingSetup || edge + eventIds.length === held.length) &&
      jsonValuesEqual(held.slice(edge, edge + eventIds.length), eventIds)
    );
  });
}

function setupEventsForServe(
  window: TranscriptWindow,
  served: SetupServeRows,
  events: readonly OpenChatEvent[],
  declaredIdentities: boolean,
): SetupEventOwnership {
  if (events.length === 0) return NO_SETUP_EVENTS;
  const windows = partitionSetupCardWindows(events);
  const setupEvents = windows.flatMap((partition) => partition.events);
  if (setupEvents.length === 0) return NO_SETUP_EVENTS;
  if (!declaredIdentities) {
    const eventIds = setupEvents.map((event) => event.eventId);
    return {
      byRow: NO_SETUP_EVENTS.byRow,
      unassigned: eventIds,
      members: undefined,
      pending: {
        kind: "positional",
        fromOrdinal: served.fromOrdinal,
        toOrdinal: served.fromOrdinal + served.rowIds.length,
        incompleteRowIds: new Set(served.incompleteRowIds),
        eventIds,
      },
    };
  }
  const rows = indexedSetupRows(served);
  if (rows.length === 0) return NO_SETUP_EVENTS;
  const setupRows = rows.map((entry) => entry.rowId);
  if (setupRows.length === 1) {
    return {
      byRow: new Map([
        [setupRows[0], setupEvents.map((event) => event.eventId)],
      ]),
      unassigned: [],
      members: undefined,
      pending: undefined,
    };
  }
  const observed = setupOwnersFromObservedBoundaries(
    setupRows,
    windows,
    events,
  );
  if (observed !== undefined)
    return {
      byRow: observed,
      unassigned: [],
      members: undefined,
      pending: undefined,
    };
  const indexed = matchIndexedSetupOwners(window, rows, setupEvents);
  const verified = closeIndexedSetupGroups(setupRows, setupEvents, indexed);
  const byRow = corroboratedSetupOwners(window, served, {
    setupRowIds: setupRows,
    events: setupEvents,
    verified,
  });
  const assigned = new Set([...byRow.values()].flat());
  const unassigned = setupEvents
    .map((event) => event.eventId)
    .filter((id) => !assigned.has(id));
  return {
    byRow,
    unassigned,
    members: unresolvedSetupMembers(indexed, byRow),
    pending:
      unassigned.length === 0
        ? undefined
        : { kind: "declared", rows, eventIds: unassigned },
  };
}

function unresolvedSetupMembers(
  indexed: ReadonlyMap<string, readonly string[]>,
  known: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> | undefined {
  return selectSetupRows(
    indexed,
    [...indexed.keys()].filter((rowId) => !known.has(rowId)),
  );
}

function selectSetupRows<T>(
  byRow: ReadonlyMap<string, T> | undefined,
  rowIds: Iterable<string>,
): ReadonlyMap<string, T> | undefined {
  if (byRow === undefined || byRow.size === 0) return undefined;
  const selected = new Map<string, T>();
  for (const rowId of rowIds) {
    const ids = byRow.get(rowId);
    if (ids !== undefined) selected.set(rowId, ids);
  }
  return selected.size > 0 ? selected : undefined;
}

function setupEvidenceForRows(
  setup: SetupEventOwnership,
  served: { readonly fromOrdinal: number; readonly rowIds: readonly string[] },
): SetupSpanEvidence {
  if (setup === NO_SETUP_EVENTS) return {};
  const { fromOrdinal, rowIds } = served;
  const setupEventIdsByRow = selectSetupRows(setup.byRow, rowIds);
  const setupEventMembersByRow = selectSetupRows(setup.members, rowIds);
  const pending = setup.pending;
  const pendingSetupServesByOrdinal = new Map<number, PendingSetupServe>();
  if (pending !== undefined) {
    for (const [offset, rowId] of rowIds.entries()) {
      const ordinal = fromOrdinal + offset;
      const holdsCandidate =
        pending.kind === "positional"
          ? ordinal >= pending.fromOrdinal && ordinal < pending.toOrdinal
          : rowId.startsWith("setup-card:") && !setup.byRow.has(rowId);
      if (holdsCandidate) pendingSetupServesByOrdinal.set(ordinal, pending);
    }
  }
  return {
    ...(setupEventIdsByRow === undefined ? {} : { setupEventIdsByRow }),
    ...(setupEventMembersByRow === undefined ? {} : { setupEventMembersByRow }),
    ...(pendingSetupServesByOrdinal.size === 0
      ? {}
      : { pendingSetupServesByOrdinal }),
  };
}

function recordsForRowIds(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  served: { readonly fromOrdinal: number; readonly rowIds: readonly string[] },
  setup: SetupEventOwnership,
): {
  readonly messages: OpenMessage[];
  readonly events: OpenChatEvent[];
  readonly setupEvidence: SetupSpanEvidence;
} {
  const rowIds = new Set(served.rowIds);
  const messageIds = new Set<string>();
  const eventIds = new Set<string>();
  const projectedRows = projectRangeRecordRows(messages, events);
  for (const row of projectedRows) {
    if (row.source.kind === "setup-card" || !rowIds.has(row.rowId)) continue;
    const recordIds = rowRecordIds(row.source);
    for (const id of recordIds.messageIds) messageIds.add(id);
    for (const id of recordIds.eventIds) eventIds.add(id);
  }
  for (const rowId of rowIds) {
    if (
      !rowId.startsWith("setup-card:") &&
      !(rowId === "" && setup.pending?.kind === "positional")
    )
      continue;
    for (const id of setup.byRow.get(rowId) ?? setup.unassigned)
      eventIds.add(id);
  }
  return {
    messages: messages.filter((message) => messageIds.has(message.messageId)),
    events: events.filter((event) => eventIds.has(event.eventId)),
    setupEvidence: setupEvidenceForRows(setup, served),
  };
}

function declaredCompleteTailRowIds(
  tail: OpenChatTranscriptWindow,
): readonly string[] {
  // A legacy tail with no declared identities is seated positionally from the
  // retained skeleton. During a rebuild that skeleton may be stale, so those
  // fallback ids cannot prove which row the fresh records completed.
  if (tail.rowIds === undefined) return [];
  return completeServedRowIds(tail.rowIds, tail.incompleteRowIds);
}

/**
 * Replace a message wherever the window holds it, live or hydrated.
 *
 * The in-place half: an image resolving, a steer split moving blocks, a
 * detached-subagent event attaching to its owner. `held: false` means the row
 * is outside the window, which is NOT an error - it is the case the caller
 * answers by dropping the change and letting the eventual hydration serve the
 * host's own version.
 */
export function updateWindowMessage(
  window: TranscriptWindow,
  messageId: string,
  update: (message: OpenMessage) => OpenMessage,
  witnesses: ImageWitnessStore | null,
): { readonly window: TranscriptWindow; readonly held: boolean } {
  return rewriteWindowMessage(window, messageId, update, {
    charge: "now",
    witnesses,
  });
}

/**
 * The same rewrite, for the ACTIVE TURN's row.
 *
 * Identical in every respect except when the bytes are charged: this one defers
 * (see {@link TranscriptWindow.unsettledByteMessageIds}). Separate from
 * {@link updateWindowMessage} rather than a flag on it, because the choice is
 * not a caller preference - it follows from how often the caller runs, and a
 * row-targeted applier that started deferring would be a silent regression in
 * the accuracy of the budget rather than a visible one.
 */
export function streamWindowMessage(
  window: TranscriptWindow,
  messageId: string,
  update: (message: OpenMessage) => OpenMessage,
  witnesses: ImageWitnessStore | null,
): { readonly window: TranscriptWindow; readonly held: boolean } {
  return rewriteWindowMessage(window, messageId, update, {
    charge: "deferred",
    witnesses,
  });
}

/**
 * Rewrite EVERY message the window holds, live and hydrated.
 *
 * For a projection whose subject is a property rather than an id - the
 * steer-restart turn remap, which renames a `turnId` across however many rows
 * carry it. {@link updateWindowMessage} cannot express that: the caller does
 * not know which ids match until it has looked at each row.
 *
 * Returns the window unchanged, by reference, when `update` was identity for
 * every record - so a caller that runs on a frequent path does not force a
 * republish for a frame that changed nothing.
 *
 * Deliberately NOT for the streaming path. This re-measures every span it
 * touches, which is the cost {@link streamWindowMessage}'s deferred charge
 * exists to avoid; the callers here run at turn boundaries.
 */
export function mapWindowMessages(
  window: TranscriptWindow,
  update: (message: OpenMessage) => OpenMessage,
  witnesses: ImageWitnessStore | null,
): TranscriptWindow {
  if (window.turns) return window;
  // ONE pass over the ledger, because the ledger holds the one copy of every
  // span-referenced record - the per-tier walks this replaced were the same
  // records visited once per holder. Re-measured on the spot: a remap is
  // explicitly off the streaming path, so it can afford what the deferred
  // charge exists to avoid.
  let ledgerChanged = false;
  const nextEntries = new Map<string, LedgerRecordEntry<OpenMessage>>();
  for (const [id, entry] of window.records.messages) {
    const record = update(entry.record);
    if (record === entry.record) {
      nextEntries.set(id, entry);
      continue;
    }
    // The rewritten object descends from the held one - its image evidence
    // (stamps, capture moment) follows it, or rule 2 goes silent for every
    // source the next witnessed write does not re-stamp.
    witnesses?.carryRewrittenCopy(entry.record, record);
    ledgerChanged = true;
    nextEntries.set(id, {
      record,
      bytes: recordByteLength(record),
      servedAt: entry.servedAt,
      touchedAt: entry.touchedAt,
    });
  }
  const liveMessages = window.liveMessages.map((message) => {
    const next = update(message);
    if (next !== message) witnesses?.carryRewrittenCopy(message, next);
    return next;
  });
  const liveChanged = liveMessages.some(
    (message, index) => message !== window.liveMessages[index],
  );
  if (!ledgerChanged && !liveChanged) return window;
  // The revision moves: a remap can rename `turnId`s, which the draws
  // relation reads through the record contents - unlike a streaming block
  // delta, which never touches an identity. This runs at turn boundaries, so
  // invalidating the (spans, revision)-keyed memos here costs nothing on the
  // per-token path.
  const records = ledgerChanged
    ? {
        messages: nextEntries,
        events: window.records.events,
        revision: window.records.revision + 1,
      }
    : window.records;
  return boundStaleTierToBudget({
    ...window,
    records,
    liveMessages: liveChanged ? liveMessages : window.liveMessages,
    // `liveChanged` counts here, not just `ledgerChanged`: the live tail is a
    // TERM of this figure, so a remap that rewrote only live rows still moved
    // it. Gating on the ledger alone would leave the figure describing the
    // pre-remap live bodies.
    hydratedBytes:
      ledgerChanged || liveChanged
        ? chargedWindowBytes(
            records,
            window.spans,
            liveChanged ? liveMessages : window.liveMessages,
            window.liveEvents,
          )
        : window.hydratedBytes,
  });
}

/**
 * Bring the byte figures back in line with what the ledger actually holds.
 *
 * Re-measures only the UNSETTLED records - once each, in the ledger - not once
 * per holding span as the retired `resettledSpanBytes` did: single ownership
 * is what makes the cost proportional to what was deferred rather than to how
 * many spans reference it. Called wherever a figure is about to be READ, and
 * the deferred debt now survives a carry (the ledger and the unsettled list
 * both ride the void), so the carry no longer has to settle eagerly.
 */
export function settleWindowBytes(window: TranscriptWindow): TranscriptWindow {
  if (window.unsettledByteMessageIds.length === 0) return window;
  let ledgerChanged = false;
  let liveChanged = false;
  const nextEntries = new Map(window.records.messages);
  for (const id of window.unsettledByteMessageIds) {
    const entry = nextEntries.get(id);
    if (entry === undefined) {
      // A live-only rewrite has no ledger entry to update. Its new object
      // must still be included in the live total at settlement.
      if (window.liveMessages.some((message) => message.messageId === id)) {
        liveChanged = true;
      }
      continue;
    }
    const bytes = recordByteLength(entry.record);
    if (bytes === entry.bytes) continue;
    ledgerChanged = true;
    nextEntries.set(id, { ...entry, bytes });
  }
  // No revision bump: a settle changes charges, never membership, serve
  // identity, or anything a (spans, revision)-keyed memo reads.
  //
  // Keyed on the LEDGER's own flag, so a live-only settle leaves the ledger
  // object identical - the live term is not in it, and rebuilding the map for
  // a change it does not hold would churn every consumer keyed on it.
  const records = ledgerChanged
    ? {
        messages: nextEntries,
        events: window.records.events,
        revision: window.records.revision,
      }
    : window.records;
  if (ledgerChanged)
    inPlaceSteps.set(records, {
      from: new WeakRef(window.records),
      messageId: null,
    });
  // Bounded here rather than only where the tier is BUILT: settling is the
  // moment a deferred stale figure becomes true, so it is the first moment
  // the shared budget can be judged at all.
  return boundStaleTierToBudget({
    ...window,
    records,
    hydratedBytes:
      ledgerChanged || liveChanged
        ? chargedWindowBytes(
            records,
            window.spans,
            window.liveMessages,
            window.liveEvents,
          )
        : window.hydratedBytes,
    unsettledByteMessageIds: [],
  });
}

/**
 * Re-apply the shared budget to the stale tier, but only when it is breached.
 *
 * The tier is bounded where it is BUILT ({@link staleCarrySpans},
 * {@link retireCoveredStaleSpans}), and that holds only for as long as its
 * spans do not change size. They do: while a turn streams, its row can be held
 * ONLY by a stale copy, and {@link rewriteWindowMessage} grows that copy on
 * every delta. Nothing else re-bounds it in between -
 * {@link evictTranscriptWindowToBudget} judges `hydratedBytes`, which is the
 * FRESH tier - so a long turn would otherwise hold the carry over budget for
 * the rest of the turn.
 *
 * The cheap guard is the point. `boundedStaleSpans` scans every carried row id
 * to build its coverage set, which is proportional to the CARRY rather than to
 * the handful of records a rewrite touches; `staleTierBytes` is proportional
 * to the records the carry references - the ledger-dedup shape every other
 * byte figure here already pays. So the scan is paid at the crossing that
 * needs it and nowhere else.
 */
function boundStaleTierToBudget(window: TranscriptWindow): TranscriptWindow {
  if (window.staleSpans.length === 0) return window;
  if (
    window.hydratedBytes + staleTierBytes(window) <=
    TRANSCRIPT_WINDOW_MAX_BYTES
  ) {
    return window;
  }
  const staleSpans = boundedStaleSpans(
    window,
    window.staleSpans,
    window.hydratedBytes,
  );
  return staleSpans.length === window.staleSpans.length
    ? window
    : pruneUnreferencedRecords({ ...window, staleSpans });
}

function rewriteWindowMessage(
  window: TranscriptWindow,
  messageId: string,
  update: (message: OpenMessage) => OpenMessage,
  apply: {
    readonly charge: "now" | "deferred";
    readonly witnesses: ImageWitnessStore | null;
  },
): { readonly window: TranscriptWindow; readonly held: boolean } {
  if (window.turns)
    return { window, held: window.records.messages.has(messageId) };
  const { charge, witnesses } = apply;
  // ONE ledger entry, wherever it is referenced from - the per-holder walk
  // this replaced was the same record rewritten once per span. A record held
  // ONLY by a stale span still counts as held, and rewriting it is
  // load-bearing rather than tidy: while a turn streams, its row can be
  // demoted to stale (a rebase, a genuine rewrite of a sibling), and if the
  // deltas stopped reaching that copy the display would freeze - or worse,
  // the applier would restart an empty live accumulator and the turn would
  // render as TWO blocks, the frozen prefix and the post-demotion remainder,
  // with an in-progress block (a compaction bar) duplicated across both.
  const entry = window.records.messages.get(messageId);
  const liveIndex = window.liveMessages.findIndex(
    (message) => message.messageId === messageId,
  );
  const held = entry !== undefined || liveIndex >= 0;
  if (!held) return { window, held: false };
  const clock = window.clock + 1;
  let records = window.records;
  let hydratedBytes = window.hydratedBytes;
  if (entry !== undefined) {
    const next = update(entry.record);
    // The rewritten object descends from the held one - its image evidence
    // (stamps, capture moment) follows it. On the image-apply path the
    // caller's `stampRewrittenCopies` then MERGES the applied source's stamp
    // into the carried set; without the carry it would seed from nothing and
    // strand every other source's stamp on the discarded object.
    witnesses?.carryRewrittenCopy(entry.record, next);
    // A `now` charge measures the NEW body once and lets the entry's held
    // figure supply the old one - no serialization of the previous copy, and
    // any residual staleness in the held figure self-corrects. `deferred`
    // skips even that one measure - see `unsettledByteMessageIds` for why the
    // streaming path cannot afford a serialization of a growing row per
    // delta.
    const bytes = charge === "deferred" ? entry.bytes : recordByteLength(next);
    const nextEntries = new Map(window.records.messages);
    nextEntries.set(messageId, {
      record: next,
      bytes,
      servedAt: entry.servedAt,
      // A write, which is what `touchedAt` records - bumped ONCE, on the
      // record, so every span DRAWING it warms identically and a span merely
      // holding it as a rider inherits nothing. Warmth is the only thing
      // protecting a stale carry, so this bump is what keeps the squeeze from
      // dropping the very copy the reader is watching stream.
      touchedAt: clock,
    });
    // No revision bump: a block delta touches record contents, never
    // membership, serve identity, or an id the backing folds read - this is
    // exactly the stability the (spans, revision)-keyed memos are built on.
    records = {
      messages: nextEntries,
      events: window.records.events,
      revision: window.records.revision,
    };
    inPlaceSteps.set(records, { from: new WeakRef(window.records), messageId });
    if (charge === "now" && bytes !== entry.bytes) {
      // The fresh term moves only when a FRESH span references the record; a
      // stale-exclusive rewrite is the stale tier's business and the bound
      // below re-judges it.
      const freshReferenced = window.spans.some((span) =>
        span.messageIds.includes(messageId),
      );
      if (freshReferenced) hydratedBytes += bytes - entry.bytes;
    }
  }
  const liveMessages =
    liveIndex < 0
      ? window.liveMessages
      : window.liveMessages.map((message, index) => {
          if (index !== liveIndex) return message;
          const next = update(message);
          if (next !== message) witnesses?.carryRewrittenCopy(message, next);
          return next;
        });
  hydratedBytes += liveRewriteByteDelta(
    charge,
    window.liveMessages,
    liveMessages,
    liveIndex,
  );
  const next: TranscriptWindow = {
    ...window,
    records,
    liveMessages,
    hydratedBytes,
    // A LIVE-only record (`entry === undefined`) is marked too. It used to be
    // excluded here, correctly: with `hydratedBytes` defined as the span term
    // alone, such a record contributed nothing and marking it bought a settle
    // that had nothing to measure. Under the merged definition it contributes
    // its whole body, and this mark is the ONLY thing that carries a streaming
    // row's in-place growth to `settleWindowBytes` - the deferred charge
    // deliberately leaves the figure unmoved, so without the mark that growth
    // is never charged at all.
    unsettledByteMessageIds:
      charge === "now" || window.unsettledByteMessageIds.includes(messageId)
        ? window.unsettledByteMessageIds
        : [...window.unsettledByteMessageIds, messageId],
    clock,
  };
  return {
    // A `now` charge lands immediately, so the budget can be judged
    // immediately. A `deferred` one leaves every byte figure untouched BY
    // CONSTRUCTION, so the bound's answer cannot have changed since the last
    // structural moment - it is skipped outright rather than re-derived per
    // token, and {@link settleWindowBytes} is where the streaming path's
    // bound lives.
    window: charge === "now" ? boundStaleTierToBudget(next) : next,
    held: true,
  };
}

function spanExtent(span: HydratedSpan): number {
  return span.rowIds.length;
}

function spanEnd(span: HydratedSpan): number {
  return span.fromOrdinal + spanExtent(span);
}

/**
 * What a span's row context costs on the wire it arrived on.
 *
 * The whole map in one encode rather than a per-entry sum, because that is the
 * shape the host actually sent and the shape this span actually holds; summing
 * the values would quietly drop the row ids, which are the larger half of a map
 * whose values are often a single scalar.
 *
 * An EMPTY map is 0, not the two bytes `{}` encodes to. Sparse-by-construction
 * means most spans have no context at all, and charging them for the empty
 * object would put a constant on every span that says nothing about what it
 * retains.
 */
function contextByteLength(
  rowContext: Readonly<Record<string, TranscriptRowContext>>,
): number {
  if (Object.keys(rowContext).length === 0) return 0;
  return utf8ByteLength(JSON.stringify(rowContext));
}

/**
 * Whether the skeleton contradicts these row ids at this placement.
 *
 * Only entries the client actually HOLDS are compared. A hole is not a
 * mismatch: the tail rides the snapshot and the eager tail request goes out
 * before any skeleton chunk has landed, so requiring a full skeleton here
 * would reject exactly the hydration that has to work first. The chunk that
 * later fills the hole re-runs this check and drops the body then - see
 * {@link applySkeletonChunk}.
 */
function skeletonContradicts(
  window: TranscriptWindow,
  fromOrdinal: number,
  rowIds: readonly string[],
): boolean {
  for (let index = 0; index < rowIds.length; index += 1) {
    const known = window.skeleton[fromOrdinal + index];
    if (known !== undefined && known.rowId !== rowIds[index]) {
      return true;
    }
  }
  return false;
}

/**
 * Concatenate groups of record ids, keeping each ONCE at its first occurrence.
 *
 * POSITION comes from the first occurrence, because the groups arrive in
 * ordinal order and that ordering is what makes the result transcript-ordered.
 * The BODY question the pre-ledger merge had to answer here - which member's
 * copy wins when they disagree - no longer exists: the ids resolve through
 * the ledger, whose one entry per record was already replaced by the incoming
 * serve at the seat. Single ownership is the stronger form of the old
 * incoming-copy-wins rule: keeping a superseded body is unrepresentable.
 */
function dedupeIdsInOrder(
  groups: readonly (readonly string[])[],
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const group of new Set(groups)) {
    for (const id of group) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Does this span hold any of `recordIds`?
 *
 * One set for both id spaces, because every caller asks the same question of
 * both halves - "does this span still hold a copy of that record" - and the two
 * do not collide in any way this module depends on.
 */
function spanSharesRecord(
  span: HydratedSpan,
  recordIds: ReadonlySet<string>,
): boolean {
  if (recordIds.size === 0) return false;
  return (
    span.messageIds.some((id) => recordIds.has(id)) ||
    span.eventIds.some((id) => recordIds.has(id))
  );
}

/**
 * Insert one span, merging it with every span it touches or overlaps.
 *
 * Merging matters for more than tidiness: a reader scrolling upward produces a
 * run of abutting ranges, and left unmerged they would each keep their own
 * copy of a turn that straddles their boundary. Records are concatenated in
 * ordinal order and deduped by id, which is what preserves transcript order.
 *
 * Where two spans overlap, the INCOMING copy wins - both the row ids and the
 * record bodies (see {@link dedupePreferringIncoming}). They came from a later
 * response under the same epoch, so where the two disagree the newer one is
 * the host's current answer.
 *
 * ## One record, several spans - resolved by FRESHNESS, not by dropping a span
 *
 * A steered turn is MANY rows over ONE record set, so its slices can sit in
 * several spans that never merge: `SPAN_MERGE_MAX_BYTES` refuses to absorb a
 * touching neighbour past the cap, and a gap in the middle of a turn - `[10,14]`
 * held, `[15,17]` evicted, `[18,20]` re-fetched - leaves two that do not even
 * touch. Each carries that turn's whole record set, so the same record id lives
 * in both.
 *
 * That is only a problem if something picks between the copies by POSITION, and
 * for a while something did: {@link hydratedRecords} deduped in ordinal order,
 * so the EARLIEST span's copy won however old it was, and a turn re-served with
 * a new body kept rendering the previous one. The ledger closes that class
 * outright: the id resolves to ONE body, replaced at the seat, so position and
 * body cannot disagree.
 *
 * It must not be fixed HERE, by dropping the sharing span, and the reason is
 * worth stating because that is what this function used to do. Sharing is
 * symmetric: `[10,14]` and `[18,20]` hold each other's records, so seating
 * either one evicts the other. If both are on screen - which is precisely what
 * a steered turn looks like, an assistant slice, a steer bubble, another slice
 * - the planner re-requests whichever was just dropped, and its answer drops
 * the other. Nothing converges, no row ever finishes rendering, and the client
 * asks the host for the same two ranges for as long as the reader looks at that
 * turn. Row coverage is what makes a span worth keeping; the body it happens to
 * hold is not, because another span holding a fresher copy of that body renders
 * these rows perfectly well.
 *
 * The converse - keeping the rows and STRIPPING the shared records - is the
 * other tempting shape and is unsound for a reason this file makes easy to
 * miss: {@link evictTranscriptWindowToBudget} drops whole spans by LRU with no
 * notion of sharing, so the stripped span can outlive the one it borrowed from.
 * Its rows are then covered (the planner sees no gap) and bodyless (nothing can
 * render them), which is a silent blank with no route back.
 */
function insertSpan(
  /**
   * The ledger the spans' references resolve through, POST-seat - the merge
   * ceiling is derived from it at this moment and never retained (see
   * {@link derivedSpanBytes}): a retained figure is stored-at-insert with a
   * different source, and a streaming rewrite between merges would make it
   * stale again - the 900-KB-tail-absorbs-a-neighbour hazard the cap exists
   * to refuse.
   */
  ledger: RecordLedger,
  unsettled: ReadonlySet<string>,
  spans: readonly HydratedSpan[],
  incoming: HydratedSpan,
): {
  readonly spans: readonly HydratedSpan[];
  readonly retiredSetupCandidates: boolean;
} {
  const untouched: HydratedSpan[] = [];
  const overlapping: HydratedSpan[] = [];
  // An adjacent positional serve still awaiting identities stays separate.
  // A contradiction in an older neighbor must not discard its new records.
  // Named neighbors merge only while the result stays evictable.
  //
  // The ceiling metric is per-span and CHARGE-INCLUSIVE - each member's
  // records at full size, aliases not deduped. A deduped ceiling would let
  // spans sharing a turn's records merge into the unbounded tail the cap
  // exists to prevent.
  let mergedBytes = derivedSpanBytes(ledger, incoming, unsettled);
  const incomingUnverified = incoming.rowIds.includes("");
  for (const span of spans) {
    const disjoint =
      spanEnd(span) < incoming.fromOrdinal ||
      span.fromOrdinal > spanEnd(incoming);
    if (disjoint) {
      untouched.push(span);
      continue;
    }
    const touchesOnly =
      spanEnd(span) === incoming.fromOrdinal ||
      spanEnd(incoming) === span.fromOrdinal;
    const spanBytes = derivedSpanBytes(ledger, span, unsettled);
    if (
      touchesOnly &&
      (mergedBytes + spanBytes > SPAN_MERGE_MAX_BYTES ||
        incomingUnverified ||
        span.rowIds.includes(""))
    ) {
      untouched.push(span);
      continue;
    }
    mergedBytes += spanBytes;
    overlapping.push(span);
  }
  if (overlapping.length === 0) {
    return {
      spans: [...untouched, incoming].sort(
        (left, right) => left.fromOrdinal - right.fromOrdinal,
      ),
      retiredSetupCandidates: false,
    };
  }

  const members = [...overlapping, incoming].sort(
    (left, right) => left.fromOrdinal - right.fromOrdinal,
  );
  const fromOrdinal = Math.min(...members.map((span) => span.fromOrdinal));
  const toOrdinal = Math.max(...members.map(spanEnd));
  // Row ids are seated by ORDINAL rather than concatenated: the members
  // overlap, so appending would double-count the shared rows. Incoming last so
  // it overwrites where it disagrees.
  const rowIds: string[] = new Array<string>(toOrdinal - fromOrdinal).fill("");
  for (const span of [...overlapping, incoming]) {
    for (let index = 0; index < span.rowIds.length; index += 1) {
      rowIds[span.fromOrdinal + index - fromOrdinal] = span.rowIds[index];
    }
  }
  const messageIds = dedupeIdsInOrder(members.map((span) => span.messageIds));
  // An omitted context on a re-served row is authoritative too.
  const servedRows = new Set(incoming.rowIds);
  const rowContext = Object.fromEntries([
    ...overlapping.flatMap((span) =>
      Object.entries(span.rowContext).filter(
        ([rowId]) => !servedRows.has(rowId),
      ),
    ),
    ...Object.entries(incoming.rowContext),
  ]);
  const covered = { rowIds, served: servedRows };
  const setupEvidence: SetupSpanEvidence = {
    setupEventIdsByRow: mergedSetupRowEvidence(
      overlapping,
      incoming,
      covered,
      (span) => span.setupEventIdsByRow,
    ),
    setupEventMembersByRow: mergedSetupRowEvidence(
      overlapping,
      incoming,
      covered,
      (span) => span.setupEventMembersByRow,
    ),
    pendingSetupServesByOrdinal: mergeOrdinalEvidence(
      overlapping,
      incoming,
      (span) => span.pendingSetupServesByOrdinal,
    ),
  };
  const joinedEventIds = dedupeIdsInOrder(members.map((span) => span.eventIds));
  const eventIds = withoutRetiredSetupEvents(
    joinedEventIds,
    overlapping,
    setupEvidence,
    incoming.eventIds,
  );
  // Re-measured rather than summed from the members: the merge DEDUPES the
  // context map, so adding the members' charges would bill every row a
  // re-served span shares with the one it superseded.
  const contextBytes = contextByteLength(rowContext);
  const merged: HydratedSpan = {
    fromOrdinal,
    rowIds,
    rowContext,
    messageIds,
    eventIds,
    ...setupEvidence,
    positionalServesByOrdinal: mergeOrdinalEvidence(
      overlapping,
      incoming,
      (span) => span.positionalServesByOrdinal,
    ),
    contextBytes,
  };
  return {
    spans: [...untouched, merged].sort(
      (left, right) => left.fromOrdinal - right.fromOrdinal,
    ),
    retiredSetupCandidates: eventIds.length < joinedEventIds.length,
  };
}

function mergedSetupRowEvidence<T>(
  overlapping: readonly HydratedSpan[],
  incoming: HydratedSpan,
  covered: {
    readonly rowIds: readonly string[];
    readonly served: ReadonlySet<string>;
  },
  read: (span: HydratedSpan) => ReadonlyMap<string, T> | undefined,
): ReadonlyMap<string, T> | undefined {
  const { rowIds, served } = covered;
  const owners = new Map(read(incoming));
  for (const span of overlapping) {
    for (const [rowId, evidence] of read(span) ?? []) {
      if (!served.has(rowId)) owners.set(rowId, evidence);
    }
  }
  return selectSetupRows(owners, rowIds);
}

function mergeOrdinalEvidence<T>(
  previous: readonly HydratedSpan[],
  incoming: HydratedSpan,
  read: (span: HydratedSpan) => ReadonlyMap<number, T> | undefined,
): ReadonlyMap<number, T> | undefined {
  const held = new Map(read(incoming));
  const end = spanEnd(incoming);
  for (const span of previous) {
    for (const [ordinal, evidence] of read(span) ?? []) {
      if (ordinal < incoming.fromOrdinal || ordinal >= end)
        held.set(ordinal, evidence);
    }
  }
  return held.size === 0 ? undefined : held;
}

function setupEventReferenceGroups(
  evidence: SetupSpanEvidence,
): readonly (readonly string[])[] {
  return [
    ...(evidence.setupEventIdsByRow?.values() ?? []),
    ...(evidence.setupEventMembersByRow?.values() ?? []),
    ...[...new Set(evidence.pendingSetupServesByOrdinal?.values())].map(
      (serve) => serve.eventIds,
    ),
  ];
}

/** Release a setup event when the span has no remaining claim on it. */
function withoutRetiredSetupEvents(
  eventIds: readonly string[],
  previous: readonly SetupSpanEvidence[],
  evidence: SetupSpanEvidence,
  supplied: readonly string[],
): readonly string[] {
  const retained = new Set(setupEventReferenceGroups(evidence));
  const retired = new Set<string>();
  for (const old of previous) {
    for (const ids of setupEventReferenceGroups(old)) {
      if (retained.has(ids)) continue;
      for (const id of ids) retired.add(id);
    }
  }
  if (retired.size === 0) return eventIds;
  for (const ids of retained) {
    for (const id of ids) retired.delete(id);
  }
  for (const id of supplied) retired.delete(id);
  return retired.size === 0
    ? eventIds
    : eventIds.filter((id) => !retired.has(id));
}

/**
 * How a snapshot's revision relates to the one this window holds.
 *
 * Extracted so {@link applyWindowedSnapshot} states the three outcomes once
 * rather than re-deriving each from the same four conjuncts; the reasoning for
 * each is at the call site and on
 * {@link TranscriptWindow.indexRevisionRebuilding}.
 */
type SnapshotRevisionVerdict = "straggler" | "gap" | "current";

function classifySnapshotRevision(
  window: TranscriptWindow,
  indexRevision: number | null,
  rebased: boolean,
): SnapshotRevisionVerdict {
  // A rebase replaces the coordinate space outright, and `null` announces a
  // rebuild - neither is a comparison against the held counter.
  if (rebased || indexRevision === null) return "current";
  // One frame's exemption after a rebuild boundary: the counter behind this
  // frame may not be the counter the window holds.
  if (window.indexRevisionRebuilding) return "current";
  if (indexRevision < window.indexRevision) return "straggler";
  return indexRevision > window.indexRevision ? "gap" : "current";
}

function provisionalLiveMessagesForSnapshot(input: {
  readonly window: TranscriptWindow;
  readonly missedDeltas: boolean;
  readonly rebased: boolean;
  readonly rebuilding: boolean;
}): readonly OpenMessage[] {
  return input.window.liveMessages.filter(
    (message) =>
      (message.role === "assistant" &&
        isTransientLiveAssistantMessageId(message.messageId)) ||
      ((input.rebased ||
        input.missedDeltas ||
        input.window.invalidated ||
        input.rebuilding) &&
        message.role === "user"),
  );
}

function provisionalLiveEventsForSnapshot(input: {
  readonly window: TranscriptWindow;
  readonly missedDeltas: boolean;
  readonly rebased: boolean;
  readonly rebuilding: boolean;
}): readonly OpenChatEvent[] {
  return input.rebased ||
    input.missedDeltas ||
    input.window.invalidated ||
    input.rebuilding
    ? input.window.liveEvents
    : [];
}

function namedLiveEventIds(
  window: TranscriptWindow,
  skeletonRowIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const projectedRows = projectTranscriptRows({
    messages: window.liveMessages,
    events: window.liveEvents,
    activeTurnId: null,
    chatId: "",
  });
  const named = setupEventIdsNamedBySkeleton(projectedRows, skeletonRowIds);
  const namedAssistantTurnKeys = new Set(
    [...skeletonRowIds]
      .map(assistantRowTurnKey)
      .filter((turnKey): turnKey is string => turnKey !== null),
  );
  // A decorating event can survive a rebase after the old span carrying its
  // assistant dependency is discarded. Its turn key still provides the exact
  // link to the replacement skeleton row, so do not require local projection
  // to reconstruct an association the skeleton already names.
  for (const event of window.liveEvents) {
    if (
      isTurnDecoratingEvent(event) &&
      typeof event.turnId === "string" &&
      namedAssistantTurnKeys.has(event.turnId)
    ) {
      named.add(event.eventId);
    }
  }
  for (const row of projectedRows) {
    if (row.source.kind === "setup-card") continue;
    if (!skeletonRowIds.has(row.rowId)) continue;
    for (const eventId of rowRecordIds(row.source).eventIds) {
      named.add(eventId);
    }
  }
  return named;
}

function setupEventIdsNamedBySkeleton(
  projectedRows: readonly TranscriptRowDescriptor[],
  skeletonRowIds: ReadonlySet<string>,
): Set<string> {
  const setupCountByCreatedAt = new Map<string, number>();
  for (const rowId of skeletonRowIds) {
    if (!rowId.startsWith("setup-card:")) continue;
    const createdAt = rowId.slice(rowId.lastIndexOf(":") + 1);
    setupCountByCreatedAt.set(
      createdAt,
      (setupCountByCreatedAt.get(createdAt) ?? 0) + 1,
    );
  }
  const named = new Set<string>();
  const setupRowsByCreatedAt = new Map<string, TranscriptRowDescriptor[]>();
  for (const row of projectedRows) {
    if (row.source.kind !== "setup-card") continue;
    const createdAt = String(row.createdAt);
    const rows = setupRowsByCreatedAt.get(createdAt) ?? [];
    rows.push(row);
    setupRowsByCreatedAt.set(createdAt, rows);
  }
  for (const [createdAt, rows] of setupRowsByCreatedAt) {
    const count = setupCountByCreatedAt.get(createdAt) ?? 0;
    if (count === 0) continue;
    for (const row of rows.slice(-count)) {
      if (row.source.kind !== "setup-card") continue;
      for (const eventId of rowRecordIds(row.source).eventIds) {
        named.add(eventId);
      }
    }
  }
  return named;
}

function rowProducingEventIds(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const row of projectTranscriptRows({
    messages,
    events,
    activeTurnId: null,
    chatId: "",
  })) {
    for (const eventId of rowRecordIds(row.source).eventIds) ids.add(eventId);
  }
  return ids;
}

function reconcileSnapshotProvisionalRecords(
  window: TranscriptWindow,
): TranscriptWindow {
  if (
    !window.skeletonComplete ||
    (window.snapshotProvisionalMessageIds.length === 0 &&
      window.snapshotProvisionalEventIds.length === 0)
  ) {
    return window;
  }
  const provisionalIds = new Set(window.snapshotProvisionalMessageIds);
  const skeletonRowIds = new Set(
    window.skeleton.flatMap((entry) =>
      entry === undefined ? [] : [entry.rowId],
    ),
  );
  const skeletonAssistantTurnKeys = new Set(
    [...skeletonRowIds]
      .map(assistantRowTurnKey)
      .filter((turnKey): turnKey is string => turnKey !== null),
  );
  const liveMessages = window.liveMessages.filter((message) => {
    if (!provisionalIds.has(message.messageId)) return true;
    switch (message.role) {
      case "user":
        // The shared row projection keys a durable user row directly by its
        // message id (`row-projection.ts`), so these identity spaces coincide.
        return skeletonRowIds.has(message.messageId);
      case "assistant":
        return skeletonAssistantTurnKeys.has(assistantTurnKey(message));
    }
  });
  const provisionalEventIds = new Set(window.snapshotProvisionalEventIds);
  const namedEventIds = namedLiveEventIds(window, skeletonRowIds);
  const liveEvents = window.liveEvents.filter(
    (event) =>
      !provisionalEventIds.has(event.eventId) ||
      namedEventIds.has(event.eventId),
  );
  return {
    ...window,
    liveMessages,
    liveEvents,
    snapshotProvisionalMessageIds: [],
    snapshotProvisionalEventIds: setupEventRecords(liveEvents)
      .filter((event) => provisionalEventIds.has(event.eventId))
      .map((event) => event.eventId),
  };
}

function selectSnapshotLiveRecords<T>(
  current: readonly T[],
  provisional: readonly T[],
  replace: boolean,
): readonly T[] {
  return replace ? provisional : current;
}

/**
 * A concrete revision from an older epoch is a reordered frame. A null
 * revision can announce a fresh host whose transcript epoch starts over.
 */
export function isStaleSnapshotEpoch(
  currentEpoch: number,
  snapshotEpoch: number,
  indexRevision: number | null,
): boolean {
  return indexRevision !== null && snapshotEpoch < currentEpoch;
}

function lastClockBeforeEpoch(window: TranscriptWindow, epoch: number): number {
  return epoch === window.epoch ? window.epochStartedAfter : window.clock;
}

/** The epoch of a window nothing can be compared with: no host counts below 0. */
const NO_EPOCH = -1;

/**
 * `window` as a snapshot of the index `focused` names is to find it. The two
 * indexes count different rows under epochs of their own, so a snapshot of the
 * other one is a rebase whatever its epoch says: it is never older than the
 * window, and its ordinals never are the window's.
 */
export function windowInIndex(
  window: TranscriptWindow,
  focused: FocusedIndexIdentity | undefined,
): TranscriptWindow {
  if (window.focused?.ruleVersion === focused?.ruleVersion) return window;
  return { ...window, focused: focused ?? null, epoch: NO_EPOCH };
}

/**
 * Seat a windowed snapshot.
 *
 * A snapshot is authoritative about the epoch, the row count and the tail, and
 * about nothing else: the skeleton arrives separately, and the spans already
 * held stay held when the epoch is unchanged. That is what makes an aux-only
 * re-broadcast (a queue change, an approval) cheap - it must not throw away a
 * scrollback the reader is looking at.
 *
 * A changed epoch discards positional authority unless the host proves
 * a prefix against this subscription's complete index. That suffix snapshot
 * also completes the replacement index. No final chunk follows it.
 */
export function applyWindowedSnapshot(
  previous: TranscriptWindow,
  input: {
    readonly epoch: number;
    readonly rowCount: number;
    /**
     * The revision the HOST believes this client's index is at, or `null` when
     * it is about to restream the whole skeleton and there is nothing to
     * compare. See the field's doc on the wire schema.
     */
    readonly indexRevision: number | null;
    readonly recordGeneration?: number | undefined;
    readonly recordIndexRevision?: number | undefined;
    readonly indexSuffix?: OpenChatWindowedSnapshot["indexSuffix"];
    readonly openingRows?: OpenChatWindowedSnapshot["openingRows"];
    readonly tail: OpenChatTranscriptWindow;
    readonly focusedTurn?: FocusedTurn | undefined;
    readonly interviewAuthority?: SnapshotInterviewSeatAuthority | undefined;
  },
  /**
   * The streaming turn, if any. A bulk snapshot serialized before newer block
   * deltas can arrive after they were applied, and its tail seat must not let
   * the older served copy displace the delta-rewritten one - the same
   * held-copy preference the range seat applies. See
   * {@link preferFresherHeldMessages}.
   */
  activeTurnId: string | null,
  /**
   * The session's witness store, or `null` where none exists. An accepted
   * concrete snapshot RESETS lineage for the records it serves - it is the
   * authoritative-replacement member of the boundary, where a range seat
   * merely stamps.
   */
  witnesses: ImageWitnessStore | null,
): TranscriptWindow {
  const suffix = input.indexSuffix;
  if (isStaleSnapshotEpoch(previous.epoch, input.epoch, input.indexRevision)) {
    return previous;
  }
  if (suffix !== undefined && suffix.base !== null) {
    // Check the pre-snapshot coordinate. In particular the first revision
    // after an unnumbered restream cannot vouch for an untouched prefix.
    if (input.epoch <= previous.epoch) return previous;
    if (rejectsIndexSuffix(previous, input, suffix)) {
      return voidedTranscriptWindow(previous, {
        epoch: input.epoch,
        rowCount: input.rowCount,
        indexRevision: input.indexRevision ?? 0,
      });
    }
    // A live acceptance the old index placed is history. Make that
    // decision before replacing the only evidence that it had a seat.
    const carried = carryIndexedSends(previous);
    const window = replaceIndexSuffix(carried, suffix, input.epoch);
    const seated = seatWindowSnapshot(window, input, activeTurnId, witnesses);
    // There is no final skeleton chunk, even when the tail was omitted.
    return finishIndexTransition(
      previous,
      retireUnnamedStaleSpans(finishIndexedBodySeats(seated, true)),
    );
  }
  return finishIndexTransition(
    previous,
    seatWindowSnapshot(previous, input, activeTurnId, witnesses),
  );
}

type SnapshotInput = Parameters<typeof applyWindowedSnapshot>[1];
function recordBaseline(input: SnapshotInput, window: TranscriptWindow) {
  if (input.recordIndexRevision === undefined || input.indexRevision !== null)
    return {};
  const suffix = input.indexSuffix;
  let opening: OpeningPositions | undefined;
  if (window.turnLayout && (window.opening || window.turnLayout.hasPreview)) {
    const parts =
      suffix?.base === null
        ? addOpeningPart([], suffix, suffix.indexRevision)
        : [];
    // Use the very seats the list was drawing, including any moves
    // learned during the last, possibly unfinished, rebuild.
    const fallback = window.turnLayout.rows.filter(
      (row) => row.at < input.rowCount,
    );
    opening = { parts, fallback };
  }
  return {
    opening,
    recordGeneration: input.recordGeneration,
    recordParts: undefined,
    indexRevision: input.recordIndexRevision,
    indexRevisionRebuilding: false,
  };
}

type IndexSuffix = NonNullable<OpenChatWindowedSnapshot["indexSuffix"]>;

function rejectsIndexSuffix(
  previous: TranscriptWindow,
  input: SnapshotInput,
  suffix: IndexSuffix,
): boolean {
  return (
    suffix.base === null ||
    previous.invalidated ||
    !previous.skeletonComplete ||
    previous.skeletonStreamCoveredThrough !== previous.rowCount ||
    previous.indexRevisionRebuilding ||
    previous.epoch !== suffix.base.epoch ||
    previous.indexRevision !== suffix.base.indexRevision ||
    suffix.fromOrdinal > previous.rowCount ||
    suffix.fromOrdinal + suffix.entries.length !== input.rowCount ||
    input.indexRevision !== suffix.indexRevision ||
    !validPrefixUpdates(previous, suffix)
  );
}

function validPrefixUpdates(
  window: TranscriptWindow,
  suffix: IndexSuffix,
): boolean {
  const seen = new Set<number>();
  for (const { ordinal, entry } of suffix.updated ?? []) {
    if (
      ordinal >= suffix.fromOrdinal ||
      seen.has(ordinal) ||
      window.skeleton[ordinal]?.rowId !== entry.rowId
    )
      return false;
    seen.add(ordinal);
  }
  return true;
}

/** Shared by retained spans and requests still waiting for their answers. */
export function changedPrefixBodies(
  window: TranscriptWindow,
  suffix: IndexSuffix,
): readonly number[] {
  const changed = (suffix.updated ?? [])
    .filter(
      ({ ordinal, entry }) => !classedOnly(window.skeleton[ordinal], entry),
    )
    .map(({ ordinal }) => ordinal);
  return recordSharingOrdinals(window, changed);
}

function seatWindowSnapshot(
  window: TranscriptWindow,
  input: SnapshotInput,
  activeTurnId: string | null,
  witnesses: ImageWitnessStore | null,
): TranscriptWindow {
  const rebased = input.epoch !== window.epoch;
  const clock = window.clock + 1;
  // A same-epoch snapshot whose revision RAN AHEAD of this client's is proof
  // that index deltas were emitted against the skeleton it is holding and never
  // arrived. An aux-only snapshot restreams no skeleton, so nothing in this
  // frame would repair it; declaring the index void is what gets it
  // re-requested. Without this, a lost `updated`-only frame survives every
  // subsequent auxiliary snapshot and the stale body is permanent.
  //
  // `null` is the host saying it holds no index for this subscriber and a full
  // skeleton is on its way - a bootstrap or a post-resnapshot rebuild. Treating
  // that as a gap would invalidate the window the incoming chunks are about to
  // fill and request another resnapshot for it, which is a loop.
  //
  // And only AHEAD: a snapshot serialized before a delta this client already
  // applied is a straggler, not a gap.
  //
  // ## What `indexRevision === null` means to each counter, in one place
  //
  // Five readings hang off this one signal, and three of them move different
  // counters in different directions AT THE SAME BOUNDARY. That looks like
  // inconsistency and is not - each counter is scoped differently on the HOST -
  // so the set is stated together, because a reviewer who saw one of them alone
  // proposed "fixing" it to match the others, and that proposal was a livelock.
  //
  // 1. NOT a gap (here). `missedDeltas` requires a non-null revision: null is
  //    the host announcing a rebuild, and treating it as loss would invalidate
  //    the window the incoming chunks are about to fill.
  // 2. The REVISION is RETAINED (below). The host's counter is per-VIEW -
  //    `TranscriptViewCache` holds one per chat session and restarts it only on
  //    an epoch change - so the deltas after a rebuild carry it forward. A
  //    client that reset to 0 would read the next delta as a gap, invalidate,
  //    resnapshot, be told null again, and reset again: an unbounded loop.
  // 3. The SKELETON COVERAGE is RESET (below). Completeness is a per-STREAM
  //    fact, and the replacement stream merges into the array the previous one
  //    left - so coverage inherited from the old stream would vouch for a
  //    replacement chunk that never arrived.
  // 4. The SUMMARY GENERATION is RESET (`chat-session-store.ts`). That counter
  //    is per-SUBSCRIBER on the host, so a rebuild really can restart it at 1
  //    and collide with the value this client holds.
  // 5. The WATCHDOG DEADLINE restarts (`chat-session-store.ts`). A rebuild is a
  //    fresh stream arriving; an aux-only snapshot is not, and must not
  //    postpone a stall already being measured.
  // 6. The IN-FLIGHT RANGE SLOT is RELEASED (`chat-session-store.ts`). It names
  //    a request sent on THIS connection, so it is per-subscriber like the
  //    summary generation: a reconnect mints a fresh subscriber, its state is
  //    `none`, and the request really did die with the old connection.
  //    Releasing it on an aux-only snapshot instead re-asks for a range already
  //    being answered, once per aux frame, and the resulting requests evict the
  //    original's ledger entry at the cap - so the answer it was waiting for
  //    arrives untracked and is discarded.
  //
  // Per-view retains. Per-subscriber and per-stream reset. That is the whole
  // rule, and it is a fact about the host rather than a convention here.
  // A same-epoch snapshot BEHIND the revision this client has already applied,
  // with no rebuild between them, is describing an index the host has since
  // moved past - it can only have arrived late. Its TRANSCRIPT half is refused
  // whole: taking the revision rewinds a valid index, so the host's next delta
  // reads as a gap and voids it, and the same branch would adopt the older
  // `rowCount` and seat an older tail at the newest `servedAt`, outranking the
  // copy the client correctly holds.
  //
  // Its AUXILIARY half is still applied, by the caller, and that asymmetry is
  // the point rather than an oversight: the aux fields are last-write-wins and
  // every subsequent broadcast rewrites them, so an old one costs a frame of
  // staleness. The index has no such self-correction - that is the whole reason
  // this revision exists - so a rewind there is permanent.
  //
  // Two aux paths were checked against that claim rather than assumed to fit
  // it. `accumulatedFileChangeSummaries` is ACCUMULATED from chunks rather than
  // carried on the snapshot, and its generation reset is keyed on a `null`
  // revision, so a straggler cannot touch either. The one that does regress is
  // `clearResnapshotRequest()`, which the caller runs unconditionally on the
  // reasoning that "a fresh snapshot IS the answer an invalidated window was
  // waiting for" - untrue of a late one. It self-corrects: refusing this frame
  // leaves `invalidated` standing, so the caller's `requestPlannedHydration()`
  // asks again, and the cost is one redundant resnapshot rather than a stall.
  const verdict = classifySnapshotRevision(
    window,
    input.indexRevision,
    rebased,
  );
  if (verdict === "straggler") return window;
  const reconciledWindow = reconcileSnapshotForEpoch(
    window,
    rebased,
    input.rowCount,
  );
  const missedDeltas = verdict === "gap";
  const provisionalLiveMessages = provisionalLiveMessagesForSnapshot({
    window: reconciledWindow,
    missedDeltas,
    rebased,
    rebuilding: input.indexRevision === null,
  });
  const provisionalLiveEvents = provisionalLiveEventsForSnapshot({
    window: reconciledWindow,
    missedDeltas,
    rebased,
    rebuilding: input.indexRevision === null,
  });
  const replaceLiveRecords = reconciledWindow.invalidated;
  // Snapshots travel on the bulk lane and can be overtaken by interactive live
  // records even when they announce a new epoch. Their later skeleton may
  // prove where a record belongs, but absence from it cannot prove that a live
  // record already held by this client was deleted.
  const { spans: carriedStaleSpans, ledger: carriedLedger } = carriedStaleTier(
    reconciledWindow,
    rebased || missedDeltas,
    input.rowCount,
  );
  const base: TranscriptWindow =
    rebased || missedDeltas
      ? {
          ...emptyTranscriptWindow(),
          ...scopeForRows(reconciledWindow, input.rowCount),
          focused: window.focused,
          outsideView: window.outsideView,
          exchangePeers: window.exchangePeers,
          // A settling turn is frozen into an unplaced live record before the
          // host assigns its durable row an ordinal. That stand-in is not tied
          // to the old coordinate space, so carry it across a rebase. This is
          // load-bearing when the new tail row exceeds the inline snapshot
          // budget: without it the transcript is empty until loadRange returns.
          // Accepted users are equally ordinal-less and arrive on the same
          // interactive lane, so a bulk snapshot cannot use an epoch change to
          // distinguish deletion from an acceptance that overtook it.
          // The transient assistant retires when a freshly served span carries
          // the same turn (see pruneSupersededLiveRecords), despite its
          // intentionally different id.
          liveMessages: provisionalLiveMessages,
          liveEvents: provisionalLiveEvents,
          epoch: input.epoch,
          rowCount: input.rowCount,
          indexRevision: input.indexRevision ?? 0,
          // A concrete revision here IS the new baseline, so the flag the
          // spread armed is spent. `null` leaves it armed for the restream.
          indexRevisionRebuilding: input.indexRevision === null,
          // The discarded bodies stay renderable while the replacement
          // skeleton streams in - the completion rebase renames almost no row
          // id, so repainting the whole chat as placeholders for the length
          // of the restream trades held content for a flash. See
          // {@link TranscriptWindow.staleSpans}. The ledger entries the carry
          // references travel with it, deferred debt included.
          staleSpans: carriedStaleSpans,
          // The row identities stay displayable the same way. See
          // {@link TranscriptWindow.carriedSkeleton}.
          ...displayCarryAcrossVoid(
            reconciledWindow,
            input.rowCount,
            carriedLedger,
          ),
          records: carriedLedger,
          unsettledByteMessageIds:
            reconciledWindow.unsettledByteMessageIds.filter((id) =>
              carriedLedger.messages.has(id),
            ),
          invalidated: missedDeltas,
          // Carried for the same reason the void carries it: the reader has
          // not moved because the index was replaced, and the carry they are
          // looking at is bounded above before any new report can arrive.
          visibleOrdinals: reconciledWindow.visibleOrdinals,
          epochStartedAfter: lastClockBeforeEpoch(window, input.epoch),
          clock,
        }
      : {
          ...reconciledWindow,
          liveMessages: selectSnapshotLiveRecords(
            reconciledWindow.liveMessages,
            provisionalLiveMessages,
            replaceLiveRecords,
          ),
          liveEvents: selectSnapshotLiveRecords(
            reconciledWindow.liveEvents,
            provisionalLiveEvents,
            replaceLiveRecords,
          ),
          rowCount: input.rowCount,
          // A restreaming snapshot (`null`) leaves the held revision alone: the
          // skeleton chunks that follow do not carry one, so overwriting it here
          // would lose the client's place in the delta sequence.
          //
          // And the revision must NOT be reset to 0 here, which looks like the
          // symmetric thing to do and is a livelock. The host's counter is
          // per-VIEW, not per-subscriber - `TranscriptViewCache` holds one per
          // chat session and restarts it only on an epoch change - so the
          // deltas after a rebuild carry it forward from wherever it was. A
          // client that reset to 0 would read the very next delta as a gap
          // (`revision !== held + 1`), invalidate, resnapshot, receive `null`
          // again, and reset again, forever.
          //
          // While REBUILDING this adopts whatever the host sends, including a
          // lower number: the boundary said the counter may have restarted, and
          // this frame is the first authority on where it restarted at.
          indexRevision: input.indexRevision ?? window.indexRevision,
          // Spent by a concrete revision, re-armed by another rebuild. Exactly
          // one concrete frame is exempt from the direction rules, so the
          // suppression cannot outlive the boundary that granted it.
          indexRevisionRebuilding: input.indexRevision === null,
          // RE-DERIVED, never carried, and FALSE outright at a rebuild.
          //
          // Two different losses, one field. A same-epoch snapshot can raise
          // `rowCount` - an `indexChanged` append frame dropped while the
          // stream survived is exactly that - and spreading `...window` carried
          // `skeletonComplete: true` across the change, so the client declared
          // a SHORT skeleton complete and never repaired it.
          //
          // The other is the rebuild. `indexRevision === null` says a full
          // replacement skeleton is coming, and it streams into the array this
          // window already holds - so completeness assembled from the PREVIOUS
          // stream would vouch for a replacement chunk that never arrived. The
          // entries stay (an invalidated host emits no skeleton at all, and
          // blanking the transcript to detect a maybe-dropped chunk is a worse
          // trade); what goes is the CLAIM that they are a complete delivery.
          // `skeletonStreamCoveredThrough` below is what re-establishes it, and
          // the completion watchdog is what recovers a stream that never comes.
          // A same-epoch stream overwrites the old array a chunk at a time.
          // Save the complete order before the first chunk can displace a row.
          ...orderBeforeRestream(reconciledWindow, input),
          skeletonComplete:
            input.indexRevision !== null &&
            reconciledWindow.skeletonComplete &&
            coversEveryOrdinal(reconciledWindow.skeleton, input.rowCount, null),
          skeletonStreamCoveredThrough:
            input.indexRevision === null
              ? 0
              : reconciledWindow.skeletonStreamCoveredThrough,
          invalidated: false,
          clock,
        };
  const heldRecords = hydratedRecords(reconciledWindow);
  const provisionalRowProducingEventIds = rowProducingEventIds(
    heldRecords.messages,
    heldRecords.events,
  );
  const snapshotProvisionalMessageIds = new Set([
    ...reconciledWindow.snapshotProvisionalMessageIds,
    ...provisionalLiveMessages.map((message) => message.messageId),
  ]);
  const snapshotProvisionalEventIds = new Set([
    ...reconciledWindow.snapshotProvisionalEventIds,
    ...provisionalLiveEvents
      .filter((event) => provisionalRowProducingEventIds.has(event.eventId))
      .map((event) => event.eventId),
  ]);
  const heldProvisionalMessageIds = new Set(
    base.liveMessages.map((message) => message.messageId),
  );
  const heldProvisionalEventIds = new Set(
    base.liveEvents.map((event) => event.eventId),
  );
  const snapshotBase = {
    ...replacePendingPositionalServes(base, (serve) =>
      serve.retained
        ? serve
        : { ...serve, retained: true, unavailable: new Map() },
    ),
    ...retainSiblingAuthorityAt(window, input),
    ...recordBaseline(input, window),
    emptyPendingTail: emptyPendingTail(base, input),
    positionalIndexUpdates:
      input.indexRevision === null ? undefined : base.positionalIndexUpdates,
    snapshotProvisionalMessageIds: [...snapshotProvisionalMessageIds].filter(
      (messageId) => heldProvisionalMessageIds.has(messageId),
    ),
    snapshotProvisionalEventIds: [...snapshotProvisionalEventIds].filter(
      (eventId) => heldProvisionalEventIds.has(eventId),
    ),
    unavailableRowIds: [],
    unavailableRowOrdinals: [],
    unavailableRowProofWithheld: new Map(),
  };

  // `rowCount` is authoritative even when a same-epoch `null` revision merely
  // announces a replacement skeleton stream. A fresh host/view cache can
  // restart at the same numeric epoch, so neither `rebased` nor `missedDeltas`
  // necessarily fires. Bound the retained coordinate data now: otherwise old
  // ordinals beyond the new end make final-skeleton completeness impossible,
  // and a deleted transient can survive every rebuild.
  const boundedBase = primeIndexTail(
    input,
    beginRetainedBodyRestream(
      boundWindowToRowCount(snapshotBase, input.rowCount),
      input.indexRevision,
    ),
  );
  const tailRowIds = tailRowIdsFor(boundedBase, input);
  if (tailRowIds === null) {
    // Two different "no tail" answers, and only one of them is inert.
    //
    // `fromOrdinal >= rowCount` is a transcript with no tail rows at all -
    // nothing to seat and nothing held that could be stale.
    //
    // A tail that EXISTS and arrived empty is the other one: the snapshot
    // legitimately omitted it because its last row exceeds the inline budget.
    // A same-epoch reconnect gets here holding the PREVIOUS tail span, and
    // keeping it is what makes `isTailHydrated()` answer true - so no range is
    // ever planned and the client shows a pre-reconnect, possibly half-written
    // row for as long as the session lives. Drop what overlaps the omitted
    // region so the planner sees the gap and fetches the authoritative body.
    return input.rowCount - input.tail.fromOrdinal > 0
      ? keepSpansBefore(boundedBase, input.tail.fromOrdinal)
      : boundedBase;
  }
  let seated = boundedBase;
  const seat = (tail: OpenChatTranscriptWindow, rowIds: readonly string[]) => {
    const rowContext = tail.rowContext ?? {};
    const served = {
      fromOrdinal: tail.fromOrdinal,
      rowIds,
      rowContext,
      incompleteRowIds: tail.incompleteRowIds,
    };
    const base = separatePositionalTailFromOldPrefix(seated, tail, rowIds);
    return seatSnapshotTailSpan({
      base,
      tail,
      rowIds,
      rowContext,
      setupEvidence: setupEvidenceForRows(
        setupEventsForServe(
          base,
          served,
          tail.events,
          tail.rowIds !== undefined,
        ),
        served,
      ),
      clock,
      activeTurnId,
      witnesses,
      confirmsBodyProof: input.indexRevision !== null && base.skeletonComplete,
      focusedTurn: input.focusedTurn,
      interviewAuthority: input.interviewAuthority,
    });
  };
  if (input.openingRows) {
    for (const run of input.openingRows) {
      const ids = openingRunIds(boundedBase, run, input.tail.fromOrdinal);
      if (ids) seated = seat(run, ids);
    }
  }
  return seat(input.tail, tailRowIds);
}

// Only this primer can vouch for a sparse run. An absent or mismatched
// body remains an ordinary gap for the first-screen planner.
function openingRunIds(
  window: TranscriptWindow,
  tail: OpenChatTranscriptWindow,
  before: number,
) {
  if (
    window.openingSuffixFrom === undefined ||
    tail.fromOrdinal < window.openingSuffixFrom ||
    !tail.rowIds
  )
    return null;
  const ids = tailRowIdsFor(window, { rowCount: before, tail });
  if (!ids || tail.fromOrdinal + ids.length > before) return null;
  return ids.every(
    (id, i) => window.carriedSkeleton[tail.fromOrdinal + i]?.rowId === id,
  )
    ? ids
    : null;
}

/**
 * A silent turn can lose its body one frame before its index entry changes
 * from pending to none. An over-budget reply has no declared row, so it
 * cannot prove this. Keep the evidence for placement only, never hydration.
 */
function emptyPendingTail(
  window: TranscriptWindow,
  { tail, rowCount, indexRevision }: SnapshotInput,
): string | undefined {
  if (
    window.focused === null ||
    !window.skeletonComplete ||
    indexRevision === null ||
    tail.fromOrdinal !== rowCount - 1 ||
    tail.rowIds?.length !== 1 ||
    tail.messages.length ||
    tail.events.length ||
    tail.incompleteRowIds?.length
  )
    return undefined;
  const entry = window.skeleton[tail.fromOrdinal];
  return entry?.focusedClass === "pending" &&
    entry.role === "assistant" &&
    entry.rowId === tail.rowIds[0]
    ? entry.rowId
    : undefined;
}

function primeIndexTail(
  input: SnapshotInput,
  boundedBase: TranscriptWindow,
): TranscriptWindow {
  const suffix = input.indexSuffix;
  if (
    suffix?.base === null &&
    input.indexRevision === null &&
    suffix.fromOrdinal + suffix.entries.length === input.rowCount
  ) {
    // The stream still has to prove every position, starting at zero.
    // Never write over the skeleton used to prove a resume claim.
    const display = boundedBase.carriedSkeleton.slice(0, input.rowCount);
    let hasActivity = false;
    let ordinary =
      suffix.fromOrdinal === 0 ||
      hasNoOutsideFacts(boundedBase.carriedSkeleton);
    for (const [i, entry] of suffix.entries.entries()) {
      ordinary &&= entry.outside === undefined;
      hasActivity ||= indexedActivity(entry);
      display[suffix.fromOrdinal + i] = reuseEntry(
        boundedBase,
        suffix.fromOrdinal + i,
        entry,
        suffix.fromOrdinal,
      );
    }
    if (ordinary) withoutOutsideFacts.add(display);
    return {
      ...boundedBase,
      carriedSkeleton: display,
      openingSuffixFrom:
        hasActivity || input.recordIndexRevision !== undefined
          ? suffix.fromOrdinal
          : undefined,
      indexRevision: suffix.indexRevision,
      indexRevisionRebuilding: false,
    };
  }
  return boundedBase.openingSuffixFrom === undefined
    ? boundedBase
    : { ...boundedBase, openingSuffixFrom: undefined };
}

/** The prefix and this snapshot's priming suffix are the only places
 * whose current classes are known before a restream finishes. */
export function openingEntry(window: TranscriptWindow, ordinal: number) {
  if (window.skeletonComplete || ordinal < window.skeletonStreamCoveredThrough)
    return window.skeleton[ordinal];
  if (
    window.openingSuffixFrom !== undefined &&
    ordinal >= window.openingSuffixFrom
  )
    return window.carriedSkeleton[ordinal];
  return undefined;
}

/** Compare pre-live reads to the primer now, before its matching index
 * chunks replace the last evidence of what the opening read asked for. */
export function openingReadStillCurrent(
  before: TranscriptWindow,
  window: TranscriptWindow,
  range: OrdinalRange,
): boolean {
  if (window.openingSuffixFrom === undefined) return true;
  for (
    let at = Math.max(range.fromOrdinal, window.openingSuffixFrom);
    at < range.toOrdinal;
    at++
  ) {
    const held = openingEntry(before, at);
    const current = openingEntry(window, at);
    if (
      !held ||
      held.rowId !== current?.rowId ||
      held.bodyDigest !== current.bodyDigest
    )
      return false;
  }
  return true;
}

/** A fence follows its row across a move. A deleted row has no fence. */
function suffixBodyFences(
  window: TranscriptWindow,
  suffix: IndexSuffix,
): ReadonlyMap<number, string> {
  if (window.passiveFollowBodyFences.size === 0)
    return window.passiveFollowBodyFences;
  const fences = new Map<number, string>();
  const moved = new Set<string>();
  for (const [ordinal, rowId] of window.passiveFollowBodyFences) {
    if (ordinal < suffix.fromOrdinal) fences.set(ordinal, rowId);
    else moved.add(rowId);
  }
  for (const [offset, entry] of suffix.entries.entries()) {
    if (moved.has(entry.rowId))
      fences.set(suffix.fromOrdinal + offset, entry.rowId);
  }
  return fences;
}

/** Keep the exact prefix, including the front of a span crossing the cut. */
function replaceIndexSuffix(
  window: TranscriptWindow,
  suffix: NonNullable<OpenChatWindowedSnapshot["indexSuffix"]>,
  epoch: number,
): TranscriptWindow {
  const tiers: { kept: HydratedSpan[]; dropped: HydratedSpan[] } = {
    kept: [],
    dropped: [],
  };
  const changed = new Set(changedPrefixBodies(window, suffix));
  for (const span of window.spans) {
    partitionSpanRows(
      window,
      span,
      (i) =>
        span.fromOrdinal + i >= suffix.fromOrdinal ||
        changed.has(span.fromOrdinal + i),
      tiers,
    );
  }
  const skeleton = window.skeleton.slice(0, suffix.fromOrdinal);
  for (const { ordinal, entry } of suffix.updated ?? [])
    skeleton[ordinal] = reuseEntry(window, ordinal, entry, ordinal);
  for (const entry of suffix.entries)
    skeleton.push(
      reuseEntry(window, skeleton.length, entry, suffix.fromOrdinal),
    );
  return {
    ...demoteHydratedSpans(window, tiers.kept, tiers.dropped),
    epoch,
    epochStartedAfter: window.clock,
    passiveFollowBodyFences: suffixBodyFences(window, suffix),
    rowCount: skeleton.length,
    skeleton,
    indexRevision: suffix.indexRevision,
    skeletonStreamCoveredThrough: skeleton.length,
    skeletonRevision: window.skeletonRevision + 1,
    positionalIndexUpdates: undefined,
    retainedBodyRestream: null,
    interruptedSendOrdinals: null,
    carriedSkeleton: [],
    visibleOrdinals:
      window.visibleOrdinals &&
      window.visibleOrdinals.toOrdinal <= suffix.fromOrdinal
        ? window.visibleOrdinals
        : null,
  };
}

/** Keep the old prefix drawable while new positional rows await their IDs. */
function separatePositionalTailFromOldPrefix(
  window: TranscriptWindow,
  tail: OpenChatTranscriptWindow,
  seatedRowIds: readonly string[],
): TranscriptWindow {
  if (
    tail.rowIds !== undefined ||
    (!seatedRowIds.includes("") && !tail.incompleteRowIds?.length)
  )
    return window;
  const { fromOrdinal } = tail;
  const crossing = window.spans.find(
    (span) => span.fromOrdinal < fromOrdinal && spanEnd(span) > fromOrdinal,
  );
  if (crossing === undefined) return window;
  const retained = window.spans.filter((span) => span !== crossing);
  const replaced: HydratedSpan[] = [];
  splitRetainedBodySpan(
    window,
    crossing,
    (offset) => crossing.fromOrdinal + offset >= fromOrdinal,
    (span, overlaps) => (overlaps ? replaced : retained).push(span),
  );
  retained.sort((left, right) => left.fromOrdinal - right.fromOrdinal);
  return demoteHydratedSpans(window, retained, replaced);
}

/**
 * Stamp what a seat just landed: a served copy infers its per-source stamps
 * by unique content match, a held substitute already carries its own (the
 * stamping is idempotent per object). Shared by both seat leaves so neither
 * can drift to stamping a different set than it seated.
 */
function stampSeatedMessages(
  witnesses: ImageWitnessStore | null,
  messages: readonly OpenMessage[],
): void {
  if (witnesses === null) return;
  for (const message of messages) witnesses.stampSeatedCopy(message);
}

interface SnapshotTailSeat {
  readonly base: TranscriptWindow;
  readonly tail: OpenChatTranscriptWindow;
  readonly rowIds: readonly string[];
  readonly rowContext: Readonly<Record<string, TranscriptRowContext>>;
  readonly setupEvidence: SetupSpanEvidence;
  readonly clock: number;
  readonly activeTurnId: string | null;
  readonly witnesses: ImageWitnessStore | null;
  readonly confirmsBodyProof: boolean;
  readonly focusedTurn: FocusedTurn | undefined;
  readonly interviewAuthority: SnapshotInterviewSeatAuthority | undefined;
}

function seatSnapshotTailSpan(input: SnapshotTailSeat): TranscriptWindow {
  const conflicting = incompleteRowIdsToWithhold(input.tail.incompleteRowIds);
  if (input.tail.rowIds !== undefined || !input.rowIds.includes("")) {
    return conflicting.size === 0
      ? seatSnapshotTailRecords(input, undefined)
      : seatNonConflictingTailRuns(input, conflicting);
  }

  // The current stream supplies identity for both records and declarations.
  const { base, rowIds, rowContext } = input;
  if (conflicting.size === 0)
    return seatSnapshotTailRecords(input, conflicting);
  const tail = {
    ...input.tail,
    ...availableSnapshotRecords(input.tail, conflicting),
  };
  const { fromOrdinal } = tail;
  const served = {
    fromOrdinal,
    rowIds,
    rowContext,
    incompleteRowIds: tail.incompleteRowIds,
  };
  return seatSnapshotTailRecords(
    {
      ...input,
      tail,
      setupEvidence: setupEvidenceForRows(
        setupEventsForServe(base, served, tail.events, false),
        served,
      ),
    },
    conflicting,
  );
}

function positionalSnapshotSeats(
  span: HydratedSpan,
  unavailable: ReadonlySet<string> | undefined,
): HydratedSpan["positionalServesByOrdinal"] {
  if (unavailable === undefined) return undefined;
  const serve: PendingPositionalServe = {
    messageIds: span.messageIds,
    eventIds: span.eventIds,
    rowContext: span.rowContext,
    retained: false,
    unavailable: new Map([...unavailable].map((id) => [id, "declared"])),
  };
  return new Map(
    span.rowIds.map((_rowId, offset) => [span.fromOrdinal + offset, serve]),
  );
}

function seatSnapshotTailRecords(
  input: SnapshotTailSeat,
  positionalUnavailable: ReadonlySet<string> | undefined,
): TranscriptWindow {
  const { base, tail, rowIds, rowContext, clock, witnesses } = input;
  const servedBase = noteRestreamBodyServe(
    withoutUnavailableRows(
      base,
      declaredCompleteTailRowIds(tail),
      tail.fromOrdinal,
    ),
    tail.fromOrdinal,
    rowIds,
  );
  const contextBytes = contextByteLength(rowContext);
  // An accepted concrete snapshot is the authoritative-replacement member of
  // the lineage boundary: it RESETS witnesses and lineage for exactly the
  // records it seats here - conflicting/withheld records never reach this
  // leaf, so a record the snapshot did not actually serve keeps its evidence.
  // Reset BEFORE the comparison below, deliberately: a response already in
  // flight for a just-served record forfeits rule-2 protection (the corner
  // the design accepts knowingly - it sits inside the rule-4 residual).
  if (witnesses !== null) {
    for (const message of tail.messages) {
      if (message.role === "assistant") {
        witnesses.resetServedRecord(message.messageId);
      }
    }
  }
  // The same held-copy preference the range seat applies: a bulk snapshot
  // can be serialized before block deltas that arrive ahead of it, and its
  // tail must not displace the delta-rewritten copy of the streaming body.
  const preferred = preferFresherHeldMessages(
    servedBase,
    tail.messages,
    input.activeTurnId,
    { witnesses, focusedTurn: input.focusedTurn },
  );
  const { window: completeBase, messages: confirmed } =
    tail.rowIds !== undefined
      ? reconcileSnapshotTailBodies({
          window: servedBase,
          serve: {
            ...tail,
            rowIds: tail.rowIds,
            incompleteRowIds: tail.incompleteRowIds,
            rowContext,
          },
          selected: preferred,
          authority: input.interviewAuthority,
          confirmsBodyProof: input.confirmsBodyProof,
          witnesses,
        })
      : settleRetainedAssistantSiblings({
          window: servedBase,
          serve: { messages: tail.messages },
          selected: preferred,
          confirmsBodyProof: false,
          witnesses,
        });
  const retainedLiveInterviews = liveInterviewMessageIds(
    completeBase.liveMessages,
  );
  const messages = keepEqualHeldCopies(
    completeBase.records,
    confirmed,
    witnesses,
  );
  // Captures land post-reset: a snapshot-seated copy stamps against the
  // record's cleared occurrence list, which is the fresh-lineage floor rule 3
  // reads.
  stampSeatedMessages(witnesses, messages);
  // Records into the LEDGER first, so the span's references resolve and the
  // merge ceiling below derives from post-seat truth.
  const records = seatLedgerRecords(
    completeBase.records,
    messages,
    tail.events,
    clock,
  );
  const servedSpan: HydratedSpan = {
    fromOrdinal: tail.fromOrdinal,
    rowIds,
    rowContext,
    messageIds: messages.map((message) => message.messageId),
    eventIds: tail.events.map((event) => event.eventId),
    ...input.setupEvidence,
    contextBytes,
  };
  const tailSpan: HydratedSpan = {
    ...servedSpan,
    positionalServesByOrdinal: positionalSnapshotSeats(
      servedSpan,
      positionalUnavailable,
    ),
  };
  const { spans, retiredSetupCandidates } = insertSpan(
    records,
    new Set(completeBase.unsettledByteMessageIds),
    completeBase.spans,
    tailSpan,
  );
  const servedRowIds = declaredCompleteTailRowIds(tail);
  const seated: TranscriptWindow = {
    ...completeBase,
    records,
    spans,
    hydratedBytes: chargedWindowBytes(
      records,
      spans,
      completeBase.liveMessages,
      completeBase.liveEvents,
    ),
  };
  const pruned = retiredSetupCandidates
    ? pruneUnreferencedRecords(seated)
    : seated;
  const resolved =
    tailSpan.pendingSetupServesByOrdinal !== undefined && base.skeletonComplete
      ? reconcileSpansWithSkeleton(
          pruned,
          tail.fromOrdinal,
          spanEnd(tailSpan),
          retainedLiveInterviews,
        )
      : pruned;
  return reconcileServedTurnMembership(
    retireCoveredStaleSpans(
      pruneSupersededLiveRecords(
        resolved,
        servedAssistantTurns(servedRowIds, messages, tail.events),
        retainedLiveInterviews,
      ),
    ),
    servedTurnMembership(servedRowIds, messages, tail.events),
    input.activeTurnId,
    retainedLiveInterviews,
  );
}

function availableSnapshotRecords(
  tail: OpenChatTranscriptWindow,
  conflictingRowIds: ReadonlySet<string>,
): Pick<OpenChatTranscriptWindow, "messages" | "events"> {
  const conflictingTurnKeys = new Set(
    [...conflictingRowIds]
      .map(assistantRowTurnKey)
      .filter((turnKey): turnKey is string => turnKey !== null),
  );
  return {
    messages: tail.messages.filter(
      (message) =>
        !conflictingRowIds.has(message.messageId) &&
        (message.role !== "assistant" ||
          !conflictingTurnKeys.has(assistantTurnKey(message))),
    ),
    events: tail.events.filter(
      (event) =>
        typeof event.turnId !== "string" ||
        !conflictingTurnKeys.has(event.turnId),
    ),
  };
}

function seatNonConflictingTailRuns(
  input: SnapshotTailSeat,
  conflictingRowIds: ReadonlySet<string>,
): TranscriptWindow {
  const { messages, events } = availableSnapshotRecords(
    input.tail,
    conflictingRowIds,
  );
  const setup = setupEventsForServe(
    input.base,
    {
      fromOrdinal: input.tail.fromOrdinal,
      rowIds: input.rowIds,
      rowContext: input.rowContext,
      incompleteRowIds: input.tail.incompleteRowIds,
    },
    events,
    input.tail.rowIds !== undefined,
  );
  let next = keepSpansBefore(input.base, input.tail.fromOrdinal);
  let runStart = -1;
  for (let index = 0; index <= input.rowIds.length; index += 1) {
    const atEnd = index === input.rowIds.length;
    if (!atEnd && !conflictingRowIds.has(input.rowIds[index])) {
      if (runStart < 0) runStart = index;
      continue;
    }
    if (runStart >= 0) {
      const rowIds = input.rowIds.slice(runStart, index);
      const rowIdSet = new Set(rowIds);
      const fromOrdinal = input.tail.fromOrdinal + runStart;
      const records = recordsForRowIds(
        messages,
        events,
        { fromOrdinal, rowIds },
        setup,
      );
      const rowContext = Object.fromEntries(
        Object.entries(input.rowContext).filter(([id]) => rowIdSet.has(id)),
      );
      next = seatSnapshotTailSpan({
        base: next,
        confirmsBodyProof: input.confirmsBodyProof,
        tail: {
          ...input.tail,
          fromOrdinal,
          rowIds,
          incompleteRowIds: input.tail.incompleteRowIds?.filter((id) =>
            rowIdSet.has(id),
          ),
          messages: records.messages,
          events: records.events,
          rowContext,
        },
        rowIds,
        rowContext,
        setupEvidence: records.setupEvidence,
        clock: input.clock,
        activeTurnId: input.activeTurnId,
        witnesses: input.witnesses,
        focusedTurn: input.focusedTurn,
        interviewAuthority: input.interviewAuthority,
      });
      runStart = -1;
    }
  }
  return withUnavailableRows(
    next,
    input.rowIds,
    input.tail.fromOrdinal,
    conflictingRowIds,
  );
}

/** Apply a snapshot's authoritative row-space boundary to retained state. */
function boundWindowToRowCount(
  window: TranscriptWindow,
  rowCount: number,
): TranscriptWindow {
  const skeleton = window.skeleton.slice(0, rowCount);
  const spans = spansBefore(window, rowCount);
  // Zero rows is authority about the ROWS, not the coordinates: nothing the
  // stale bodies describe exists any more, whatever ordinals they carried.
  // A nonzero shrink keeps them - their rows may simply have been renumbered,
  // and the row merger already clamps display to the announced space.
  const staleSpans = rowCount === 0 ? [] : window.staleSpans;
  const changed =
    skeleton.length !== window.skeleton.length ||
    spans !== window.spans ||
    staleSpans.length !== window.staleSpans.length;
  if (!changed) return window;
  return pruneUnreferencedRecords({
    ...window,
    skeleton,
    spans,
    staleSpans,
    hydratedBytes: chargedWindowBytes(
      window.records,
      spans,
      window.liveMessages,
      window.liveEvents,
    ),
    skeletonStreamCoveredThrough: Math.min(
      window.skeletonStreamCoveredThrough,
      rowCount,
    ),
    skeletonComplete:
      window.skeletonComplete && coversEveryOrdinal(skeleton, rowCount, null),
  });
}

/**
 * Keep the prefix even when its last span also holds rows past the cut.
 * A span's records are shared across its rows, so split by their ownership
 * before pruning references to the omitted or deleted rows.
 */
function spansBefore(
  window: TranscriptWindow,
  fromOrdinal: number,
): readonly HydratedSpan[] {
  const first = window.spans.findIndex((span) => spanEnd(span) > fromOrdinal);
  if (first < 0) return window.spans;
  const kept = window.spans.slice(0, first);
  const crossing = window.spans[first];
  if (crossing.fromOrdinal < fromOrdinal) {
    const runs = provedSpanRuns(
      window,
      crossing,
      (offset) => crossing.fromOrdinal + offset >= fromOrdinal,
    );
    if (runs) kept.push(runs[0]);
  }
  return kept;
}

function keepSpansBefore(
  window: TranscriptWindow,
  fromOrdinal: number,
): TranscriptWindow {
  const kept = spansBefore(window, fromOrdinal);
  if (kept === window.spans) return window;
  return pruneUnreferencedRecords({
    ...window,
    spans: kept,
    hydratedBytes: chargedWindowBytes(
      window.records,
      kept,
      window.liveMessages,
      window.liveEvents,
    ),
  });
}

/**
 * Row ids for the tail the snapshot shipped inline.
 *
 * The tail names its own rows when the host says so, exactly as a range does.
 * A host that sends none falls back to the POSITIONAL read this path used
 * before the field existed: the extent is `fromOrdinal` to `rowCount`, and the
 * ids are filled from the skeleton where the client already has it - the empty
 * string wherever it does not, which {@link reconcileSpansWithSkeleton} later
 * adopts.
 *
 * `null` means "no tail to seat": an empty tail is a real answer (a last row
 * too large for the tail budget), and it is the case
 * {@link planTranscriptHydration} exists to notice.
 */
function tailRowIdsFor(
  base: TranscriptWindow,
  input: {
    readonly rowCount: number;
    readonly tail: OpenChatTranscriptWindow;
  },
): readonly string[] | null {
  const extent = input.rowCount - input.tail.fromOrdinal;
  if (extent <= 0) return null;
  if (
    input.tail.messages.length === 0 &&
    input.tail.events.length === 0 &&
    !input.tail.incompleteRowIds?.length
  ) {
    return null;
  }
  const declared = input.tail.rowIds;
  // A host that named its rows is believed, including when it named NONE - a
  // zero-extent span would claim an ordinal range it does not cover, and the
  // planner is the thing that answers "the tail served nothing".
  if (declared !== undefined) return declared.length === 0 ? null : declared;
  const rowIds: string[] = [];
  for (let offset = 0; offset < extent; offset += 1) {
    const ordinal = input.tail.fromOrdinal + offset;
    // A replacement stream can leave the previous skeleton visible while its
    // new identities are still unknown. The new payload owns only a position.
    rowIds.push(
      ordinal < base.skeletonStreamCoveredThrough
        ? (base.skeleton[ordinal]?.rowId ?? "")
        : "",
    );
  }
  return rowIds;
}

/** The digest omits display metadata. Compare the whole entry even at the same seat. */
function reuseEntry(
  window: TranscriptWindow,
  ordinal: number,
  entry: RowSkeletonEntry,
  replacedFrom: number,
): RowSkeletonEntry {
  const { skeleton, carriedSkeleton } = window;
  const current = skeleton[ordinal];
  if (current?.rowId === entry.rowId && sameEntry(current, entry))
    return current;
  const carried = carriedSkeleton[ordinal];
  if (carried?.rowId === entry.rowId && sameEntry(carried, entry))
    return carried;
  // A tail delta can extend a sparse prefix to the full chat length.
  // Never index that prefix just to look for moves before replacing it.
  // Use the start of the write because an insertion can move a row past
  // the old end. The carry stays stable throughout a restream.
  if (
    replacedFrom < skeleton.length &&
    current?.rowId !== entry.rowId &&
    skeleton !== carriedSkeleton
  ) {
    const moved = matchingRow(skeleton, entry, window.skeletonComplete);
    if (moved) return moved;
  }
  if (carriedSkeleton.length > 0 && carried?.rowId !== entry.rowId) {
    return matchingRow(carriedSkeleton, entry, true) ?? entry;
  }
  return entry;
}

function matchingRow(
  skeleton: Skeleton,
  entry: RowSkeletonEntry,
  canBuildLookup: boolean,
): RowSkeletonEntry | undefined {
  const positions = canBuildLookup
    ? skeletonOrdinalByRowId(skeleton)
    : skeletonOrdinalCache.get(skeleton);
  const at = positions?.get(entry.rowId);
  if (at === undefined) return undefined;
  const candidate = skeleton[at];
  return candidate && sameEntry(candidate, entry) ? candidate : undefined;
}

// A re-send compares every row. Enumerate one side in place to avoid a
// second key array per entry. Nested values still need a deep comparison.
function sameEntry(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  if (a === b) return true;
  let count = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue;
    if (!Object.hasOwn(b, key) || !jsonValuesEqual(a[key], b[key]))
      return false;
    count += 1;
  }
  return count === Object.keys(b).length;
}

// A restream or a streaming turn's index echo can leave every name in
// place. Only positions transfer to the new array, never prefix coverage.
function reuseOrdinals(previous: Skeleton, next: Skeleton): void {
  if (next.length !== previous.length) return;
  const positions = skeletonOrdinalCache.get(previous);
  if (positions) skeletonOrdinalCache.set(next, positions);
}

/** Whether seating `entry` over `previous` names a row not named there before. */
function namesDifferentRow(
  previous: RowSkeletonEntry | undefined,
  entry: RowSkeletonEntry,
): boolean {
  return previous === undefined || previous.rowId !== entry.rowId;
}

/**
 * Seats an index delta's entries into `skeleton` (see {@link applyIndexChange}
 * for why appends begin at `appendBase`): where the appends stopped, and
 * whether any entry named a row the skeleton did not name there before.
 */
function seatIndexChanges(
  window: TranscriptWindow,
  skeleton: (RowSkeletonEntry | undefined)[],
  changes: readonly ChatIndexChange[],
  {
    appendBase,
    ahead,
  }: { appendBase: number; ahead: TranscriptWindow["recordParts"] },
): { readonly appendCursor: number; readonly namesNewRow: boolean } {
  // Changes since the snapshot replay after the stream. A later part
  // already contains the effect of every earlier change.
  const replayEnd = ahead?.[0]?.from ?? Infinity;
  const readAtLaterRevision = (ordinal: number) =>
    ordinal >= replayEnd && ordinal < window.skeletonStreamCoveredThrough;
  let appendCursor = appendBase;
  let namesNewRow = false;
  for (const change of changes) {
    if (change.type === "appended") {
      for (const entry of change.entries) {
        if (readAtLaterRevision(appendCursor)) {
          appendCursor++;
          continue;
        }
        namesNewRow ||= namesDifferentRow(skeleton[appendCursor], entry);
        skeleton[appendCursor] = reuseEntry(
          window,
          appendCursor,
          entry,
          appendBase,
        );
        appendCursor += 1;
      }
      continue;
    }
    if (change.type === "updated") {
      for (const { ordinal, entry } of change.entries) {
        if (readAtLaterRevision(ordinal)) continue;
        namesNewRow ||= namesDifferentRow(skeleton[ordinal], entry);
        skeleton[ordinal] = reuseEntry(window, ordinal, entry, ordinal);
      }
    }
  }
  return { appendCursor, namesNewRow };
}

export function isStaleRecordChunk(
  window: TranscriptWindow,
  chunk: {
    readonly epoch: number;
    readonly recordIndexRevision?: number | undefined;
  },
): boolean {
  return (
    chunk.epoch === window.epoch &&
    chunk.recordIndexRevision !== undefined &&
    chunk.recordIndexRevision < placementRevision(window)
  );
}

/**
 * Place one chunk of the skeleton.
 *
 * Also the DELAYED identity resolution for anything hydrated before the
 * skeleton reached it: a chunk that lands on an ordinal whose held body claims
 * a different row id drops that body, and one that lands on a row seated with
 * no id at all supplies it. Both halves exist for the eager tail, which rides
 * the snapshot and is therefore always seated before any id is available to
 * check it against - see {@link reconcileSpansWithSkeleton}.
 */
export function applySkeletonChunk(
  window: TranscriptWindow,
  incoming: ChatSkeletonChunk & {
    readonly recordIndexRevision?: number | undefined;
  },
): TranscriptWindow {
  if (incoming.epoch !== window.epoch) return window;
  if (isStaleRecordChunk(window, incoming))
    return { ...window, invalidated: true };
  return seatSkeletonChunk(window, incoming);
}

function extendOpening(
  window: TranscriptWindow,
  chunk: Parameters<typeof applySkeletonChunk>[1],
) {
  if (!window.opening || chunk.isFinal) return undefined;
  const parts = addOpeningPart(
    window.opening.parts,
    chunk,
    chunk.recordIndexRevision ?? window.indexRevision,
  );
  return { ...window.opening, parts };
}

function seatSkeletonChunk(
  window: TranscriptWindow,
  incoming: Parameters<typeof applySkeletonChunk>[1],
): TranscriptWindow {
  const chunk = preservePositionalIndexUpdates(window, incoming);
  const skeleton = [...window.skeleton];
  let namesNewRow = false;
  let ordinary = !chunk.isFinal && hasNoOutsideFacts(window.skeleton);
  for (let index = 0; index < chunk.entries.length; index += 1) {
    ordinary &&= chunk.entries[index].outside === undefined;
    const ordinal = chunk.fromOrdinal + index;
    namesNewRow ||= namesDifferentRow(skeleton[ordinal], chunk.entries[index]);
    skeleton[ordinal] = reuseEntry(
      window,
      ordinal,
      chunk.entries[index],
      chunk.fromOrdinal,
    );
  }
  if (ordinary) withoutOutsideFacts.add(skeleton);
  if (!namesNewRow) reuseOrdinals(window.skeleton, skeleton);
  const complete = chunk.isFinal;
  // How far THIS stream has reached, contiguously from ordinal 0.
  //
  // A chunk that does not begin exactly where the stream left off means its
  // predecessor was dropped, and the prefix stops advancing there for the rest
  // of the stream - which is the whole point: nothing a later chunk delivers
  // can repair a hole behind it.
  const coveredThrough =
    chunk.fromOrdinal === window.skeletonStreamCoveredThrough
      ? chunk.fromOrdinal + chunk.entries.length
      : window.skeletonStreamCoveredThrough;
  // Chunks were lost. Serving ordinals off an index the client KNOWS is
  // incomplete is the one thing the coordinate cannot survive, so declare it
  // void and let the caller re-request rather than render a transcript that is
  // silently missing rows.
  //
  // Length alone does not detect it. The skeleton is a SPARSE array, so its
  // length is one past the highest ordinal ever assigned - a dropped INTERIOR
  // chunk followed by the final one still ends at `rowCount`, and the holes in
  // between read as complete. Only every ordinal being present is completeness.
  //
  // And on a REBUILD not even that is enough, which is why the prefix above
  // exists. The replacement stream merges into the array the previous one left,
  // so a dropped chunk's ordinals are already occupied: there are no holes to
  // find, and a scan alone would accept entries this stream never sent.
  // Both conditions are kept because they catch different losses - the prefix
  // catches a chunk the current stream dropped, the scan catches an array that
  // has a hole for any other reason.
  const lost =
    complete && !coversEveryOrdinal(skeleton, window.rowCount, coveredThrough);
  const next: TranscriptWindow = {
    ...window,
    skeleton,
    skeletonRevision: window.skeletonRevision + (namesNewRow ? 1 : 0),
    skeletonComplete: complete && !lost,
    skeletonStreamCoveredThrough: coveredThrough,
    passiveFollowBodyFences: observePassiveFollowBodies(window, chunk),
    invalidated: window.invalidated || lost,
    clock: window.clock + 1,
  };
  if (window.turns)
    return finishIndexTransition(window, {
      ...next,
      opening: extendOpening(window, incoming),
      recordParts: recordParts(window, incoming),
    });
  const toOrdinal = chunk.fromOrdinal + chunk.entries.length;
  const checked = checkRestreamedBodyDigests(
    next,
    window.skeleton,
    chunk.fromOrdinal,
    toOrdinal,
  );
  const unavailableReconciled = reconcileUnavailableRowsWithSkeleton(
    checked,
    chunk.fromOrdinal,
    toOrdinal,
    window.skeleton,
  );
  const identified = reconcileSpansWithSkeleton(
    withdrawSupersededPositionalAbsences(
      unavailableReconciled,
      window.skeleton,
    ),
    chunk.fromOrdinal,
    toOrdinal,
    undefined,
  );
  const result = retireCarriedSkeleton(
    retireUnnamedStaleSpans(
      finishIndexedBodySeats(
        identified,
        namesNewRow || !window.skeletonComplete,
      ),
    ),
  );
  return finishIndexTransition(window, result);
}

function withdrawSupersededPositionalAbsences(
  window: TranscriptWindow,
  previous: TranscriptWindow["skeleton"],
): TranscriptWindow {
  const superseded = new Set<string>();
  for (const span of window.spans) {
    for (const [ordinal, serve] of span.positionalServesByOrdinal ?? []) {
      if (serve.retained || serve.unavailable.size === 0) continue;
      const before = previous[ordinal];
      const current = window.skeleton[ordinal];
      if (
        current !== undefined &&
        before?.rowId === current.rowId &&
        before.bodyDigest !== current.bodyDigest &&
        serve.unavailable.has(current.rowId)
      ) {
        superseded.add(current.rowId);
      }
    }
  }
  return superseded.size === 0
    ? window
    : updatePendingPositionalAbsences(window, (rowId, evidence) =>
        superseded.has(rowId) ? "superseded" : evidence,
      );
}

function pendingRecordParts(window: TranscriptWindow, revision: number) {
  return window.recordParts?.filter((part) => part.revision > revision);
}

function recordParts(
  window: TranscriptWindow,
  chunk: Parameters<typeof applySkeletonChunk>[1],
) {
  const revision = chunk.recordIndexRevision;
  if (revision === undefined || revision <= placementRevision(window))
    return window.recordParts;
  return [...(window.recordParts ?? []), { from: chunk.fromOrdinal, revision }];
}

/** An update from the live index wins over the in-progress snapshot's chunk. */
function preservePositionalIndexUpdates(
  window: TranscriptWindow,
  chunk: ChatSkeletonChunk,
): ChatSkeletonChunk {
  let entries: RowSkeletonEntry[] | undefined;
  for (const [ordinal, update] of window.positionalIndexUpdates ?? []) {
    const offset = ordinal - chunk.fromOrdinal;
    if (
      chunk.entries[offset]?.rowId !== update.rowId ||
      chunk.entries[offset] === update
    )
      continue;
    entries ??= [...chunk.entries];
    entries[offset] = update;
  }
  return entries === undefined ? chunk : { ...chunk, entries };
}

/** The same accepted body evidence also supersedes earlier range requests. */
export function updatedPositionalBodyOrdinals(
  before: TranscriptWindow,
  accepted: TranscriptWindow,
  updated: readonly number[] | "all",
): readonly number[] {
  if (updated === "all" || accepted.invalidated) return [];
  return updated.filter((ordinal) => {
    const entry = accepted.skeleton[ordinal];
    // The prior stream's skeleton can draw rows outside current coverage.
    // Its digest cannot attest to the positional body served by this stream.
    const previous =
      before.positionalIndexUpdates?.get(ordinal) ??
      (ordinal < before.skeletonStreamCoveredThrough
        ? before.skeleton[ordinal]
        : undefined);
    return (
      entry !== undefined &&
      (previous?.rowId !== entry.rowId ||
        previous.bodyDigest !== entry.bodyDigest) &&
      before.spans.some((span) => span.positionalServesByOrdinal?.has(ordinal))
    );
  });
}

function notePositionalIndexUpdates(
  window: TranscriptWindow,
  before: TranscriptWindow,
  updated: readonly number[],
): TranscriptWindow {
  const ordinals = updatedPositionalBodyOrdinals(before, window, updated);
  if (ordinals.length === 0) return window;
  const updates = new Map(window.positionalIndexUpdates);
  const fences = new Map(window.passiveFollowBodyFences);
  for (const ordinal of ordinals) {
    const entry = window.skeleton[ordinal];
    if (entry === undefined || isRowLeftOut(window, ordinal)) continue;
    updates.set(ordinal, entry);
    // The chunk override can end in this same fold. The body check survives
    // it until settlement verifies the serve or a qualifying range repairs it.
    if (assistantRowTurnKey(entry.rowId) !== null)
      fences.set(ordinal, entry.rowId);
  }
  return {
    ...window,
    positionalIndexUpdates: updates,
    passiveFollowBodyFences: fences,
  };
}

/** Both index publications finish body authority after naming the last seat. */
function finishIndexedBodySeats(
  window: TranscriptWindow,
  indexNamesChanged: boolean,
): TranscriptWindow {
  const decided = finishRetainedBodyRestream(settlePositionalSeats(window));
  const scoped = indexNamesChanged
    ? reconcileRetainedSiblingRows(decided)
    : decided;
  const settled = fenceRetainedAssistantSiblings(scoped);
  return (settled.skeletonComplete || settled.invalidated) &&
    settled.positionalIndexUpdates !== undefined
    ? { ...settled, positionalIndexUpdates: undefined }
    : settled;
}

/** Whether a new index observation still needs evidence for this turn's body. */
export function hasIndexedTurnBodyFence(
  window: TranscriptWindow,
  turnId: string,
): boolean {
  for (const [ordinal, rowId] of window.passiveFollowBodyFences) {
    if (
      assistantRowTurnKey(rowId) === turnId &&
      window.skeleton[ordinal]?.rowId === rowId &&
      !isRowLeftOut(window, ordinal)
    )
      return true;
  }
  return false;
}

function settlePositionalSeats(window: TranscriptWindow): TranscriptWindow {
  if (!window.skeletonComplete || window.invalidated) return window;
  const declarations = new Map<number, UnavailableDeclaration>();
  const verified = new Map<number, string>();
  let changed = false;
  const kept: HydratedSpan[] = [];
  for (const span of window.spans) {
    const positional = span.positionalServesByOrdinal;
    if (positional === undefined) {
      kept.push(span);
      continue;
    }
    changed = true;
    const unserved = unservedPositionalOrdinals(window, span, positional, {
      declarations,
      verified,
    });
    const rowContext = settledPositionalRowContext(span, positional, unserved);
    const cleared = {
      ...span,
      positionalServesByOrdinal: undefined,
      rowContext,
      contextBytes:
        rowContext === span.rowContext
          ? span.contextBytes
          : contextByteLength(rowContext),
    };
    if (
      unserved.size === 0 &&
      ![...positional.values()].some((serve) => serve.retained)
    ) {
      kept.push(cleared);
      continue;
    }
    splitRetainedBodySpan(
      window,
      cleared,
      (index) => unserved.has(span.fromOrdinal + index),
      (run, missing) => {
        if (!missing) kept.push(run);
      },
    );
  }
  if (!changed) return window;
  // A named range can seat newer absence evidence while the index streams.
  for (const [index, ordinal] of window.unavailableRowOrdinals.entries()) {
    if (declarations.get(ordinal)?.rowId === window.unavailableRowIds[index])
      declarations.delete(ordinal);
  }
  const confirmed = confirmVerifiedPositionalRows(window, verified);
  return withUnavailableDeclarations(
    pruneUnreferencedRecords({
      ...confirmed,
      spans: kept,
      hydratedBytes: chargedWindowBytes(
        window.records,
        kept,
        window.liveMessages,
        window.liveEvents,
      ),
    }),
    declarations,
  );
}

function settledPositionalRowContext(
  span: HydratedSpan,
  positional: ReadonlyMap<number, PendingPositionalServe>,
  unserved: ReadonlySet<number>,
): HydratedSpan["rowContext"] {
  let context: Record<string, TranscriptRowContext> | undefined;
  for (const [ordinal, serve] of positional) {
    if (unserved.has(ordinal)) continue;
    const rowId = span.rowIds[ordinal - span.fromOrdinal];
    const served = Object.hasOwn(serve.rowContext, rowId)
      ? serve.rowContext[rowId]
      : undefined;
    if (served === span.rowContext[rowId]) continue;
    context ??= { ...span.rowContext };
    if (served === undefined) delete context[rowId];
    else context[rowId] = served;
  }
  return context ?? span.rowContext;
}

function confirmVerifiedPositionalRows(
  window: TranscriptWindow,
  verified: ReadonlyMap<number, string>,
): TranscriptWindow {
  if (verified.size === 0) return window;
  const fences = new Map(window.passiveFollowBodyFences);
  const restream = window.retainedBodyRestream;
  const changed = new Map(restream?.changed);
  for (const [ordinal, rowId] of verified) {
    if (fences.get(ordinal) === rowId) fences.delete(ordinal);
    if (changed.get(ordinal) === rowId) changed.delete(ordinal);
  }
  return {
    ...window,
    passiveFollowBodyFences: fences,
    retainedBodyRestream: restream === null ? null : { ...restream, changed },
  };
}

interface PositionalServeBodies {
  readonly rows: readonly TranscriptRowDescriptor[];
  readonly rowIds: ReadonlySet<string>;
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  digests: ReadonlyMap<string, string> | undefined;
}

function positionalServeBodies(
  window: TranscriptWindow,
  span: HydratedSpan,
  serve: PendingPositionalServe,
): PositionalServeBodies {
  const heldMessages = new Map(
    spanMessages(window, span).map((message) => [message.messageId, message]),
  );
  const heldEvents = new Map(
    spanEvents(window, span).map((event) => [event.eventId, event]),
  );
  const messages = serve.messageIds.flatMap((id) => {
    const record = heldMessages.get(id);
    return record === undefined ? [] : [record];
  });
  const events = serve.eventIds.flatMap((id) => {
    const record = heldEvents.get(id);
    return record === undefined ? [] : [record];
  });
  const rows = projectRangeRecordRows(messages, events).map((row) => ({
    ...row,
    context: serve.rowContext[row.rowId] ?? EMPTY_ROW_CONTEXT,
  }));
  return {
    rows,
    rowIds: new Set(rows.map((row) => row.rowId)),
    messages,
    events,
    digests: undefined,
  };
}

function unservedPositionalOrdinals(
  window: TranscriptWindow,
  span: HydratedSpan,
  positional: ReadonlyMap<number, PendingPositionalServe>,
  input: {
    readonly declarations: Map<number, UnavailableDeclaration>;
    readonly verified: Map<number, string>;
  },
): ReadonlySet<number> {
  const { declarations, verified } = input;
  const byServe = new Map<PendingPositionalServe, PositionalServeBodies>();
  const withheld = new Set<number>();
  for (const [ordinal, serve] of positional) {
    const rowId = span.rowIds[ordinal - span.fromOrdinal];
    const entry = window.skeleton[ordinal];
    if (entry === undefined || entry.rowId !== rowId) {
      withheld.add(ordinal);
      continue;
    }
    const absence = serve.unavailable.get(rowId);
    const updated =
      window.positionalIndexUpdates?.get(ordinal)?.rowId === rowId;
    if (absence !== undefined) {
      if (!updated && absence !== "superseded") {
        declarations.set(ordinal, {
          rowId,
          proofWithheld:
            absence === "overtaken-by-write" &&
            unavailableProofDependsOnWrite(rowId, entry, () => true),
        });
      }
      withheld.add(ordinal);
      continue;
    }
    let bodies = byServe.get(serve);
    if (bodies === undefined) {
      bodies = positionalServeBodies(window, span, serve);
      byServe.set(serve, bodies);
    }
    const verify = serve.retained || updated;
    if (
      !positionalBodyIsCurrent(
        span,
        {
          ordinal,
          entry,
          verify,
          context: serve.rowContext[rowId] ?? EMPTY_ROW_CONTEXT,
        },
        bodies,
      )
    ) {
      withheld.add(ordinal);
    } else if (verify) {
      verified.set(ordinal, rowId);
    }
  }
  return withheld;
}

function positionalBodyIsCurrent(
  span: HydratedSpan,
  seat: {
    readonly ordinal: number;
    readonly entry: RowSkeletonEntry;
    readonly verify: boolean;
    readonly context: TranscriptRowContext;
  },
  bodies: PositionalServeBodies,
): boolean {
  const { ordinal, entry, verify, context } = seat;
  const { rowId } = entry;
  if (rowId.startsWith("setup-card:")) {
    const setup = span.setupEventIdsByRow?.get(rowId);
    return verify
      ? setup !== undefined &&
          retainedSetupBodyMatches(context, bodies.events, setup, entry)
      : setup !== undefined ||
          span.pendingSetupServesByOrdinal?.has(ordinal) === true;
  }
  if (!bodies.rowIds.has(rowId)) return false;
  if (!verify) return true;
  bodies.digests ??= transcriptRowBodyDigests(bodies.rows, bodies);
  return bodies.digests.get(rowId) === entry.bodyDigest;
}

function retainedSetupBodyMatches(
  context: TranscriptRowContext,
  events: readonly OpenChatEvent[],
  ownerIds: readonly string[],
  entry: RowSkeletonEntry,
): boolean {
  const byId = new Map(events.map((event) => [event.eventId, event]));
  const group = ownerIds.flatMap((id) => {
    const event = byId.get(id);
    return event === undefined ? [] : [event];
  });
  if (group.length !== ownerIds.length) return false;
  return (
    setupCardEventsBodyDigest(group, context, new RecordFingerprintMemo()) ===
      entry.bodyDigest ||
    legacySetupCardEventsBodyDigest(group, context) === entry.bodyDigest
  );
}

function restreamBodyObservation(
  previous: RowSkeletonEntry | undefined,
  incoming: RowSkeletonEntry,
): boolean {
  return (
    previous === undefined ||
    (previous.rowId === incoming.rowId &&
      previous.bodyDigest !== incoming.bodyDigest)
  );
}

/** Range requests framed before these observations can carry the old body. */
export function restreamBodyObservations(
  window: TranscriptWindow,
  chunk: ChatSkeletonChunk,
): readonly number[] {
  if (window.epoch !== chunk.epoch || window.retainedBodyRestream === null)
    return [];
  return preservePositionalIndexUpdates(window, chunk).entries.flatMap(
    (entry, index) => {
      const ordinal = chunk.fromOrdinal + index;
      // The first live screen can already be reading the current primer.
      // Only a matching seat and body preserve a read across its index echo.
      if (
        window.openingSuffixFrom !== undefined &&
        ordinal >= window.openingSuffixFrom
      ) {
        const primed = openingEntry(window, ordinal);
        return primed?.rowId === entry.rowId &&
          primed.bodyDigest === entry.bodyDigest
          ? []
          : [ordinal];
      }
      return restreamBodyObservation(window.skeleton.at(ordinal), entry)
        ? [ordinal]
        : [];
    },
  );
}

function observePassiveFollowBodies(
  window: TranscriptWindow,
  chunk: ChatSkeletonChunk,
): ReadonlyMap<number, string> {
  const previous = window.passiveFollowBodyFences;
  if (window.retainedBodyRestream === null) return previous;
  let fences: Map<number, string> | null = null;
  let heldTurns: ReadonlySet<string> | undefined;
  let spanIndex = 0;
  for (const [index, entry] of chunk.entries.entries()) {
    const ordinal = chunk.fromOrdinal + index;
    const fencedId = previous.get(ordinal);
    if (fencedId !== undefined && fencedId !== entry.rowId) {
      fences ??= new Map(previous);
      fences.delete(ordinal);
    }
    if (!restreamBodyObservation(window.skeleton.at(ordinal), entry)) continue;
    while (
      spanIndex < window.spans.length &&
      spanEnd(window.spans[spanIndex]) <= ordinal
    )
      spanIndex += 1;
    const span = window.spans.at(spanIndex);
    if (span === undefined || span.fromOrdinal > ordinal) {
      const turn = assistantRowTurnKey(entry.rowId);
      if (turn === null) continue;
      heldTurns ??= heldAssistantTurnKeys(window);
      if (!heldTurns.has(turn)) continue;
    }
    fences ??= new Map(previous);
    fences.set(ordinal, entry.rowId);
  }
  return fences ?? previous;
}

function heldAssistantTurnKeys(window: TranscriptWindow): ReadonlySet<string> {
  const turns = new Set<string>();
  for (const { record } of window.records.messages.values()) {
    if (record.role === "assistant") turns.add(assistantTurnKey(record));
  }
  for (const message of window.liveMessages) {
    if (message.role === "assistant") turns.add(assistantTurnKey(message));
  }
  return turns;
}

interface BodyProofServe {
  readonly fromOrdinal: number;
  readonly rowIds: readonly string[];
  readonly incompleteRowIds: readonly string[] | undefined;
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly rowContext: HydratedSpan["rowContext"];
}

/**
 * A range's age describes its wire records. A retained copy substituted in
 * their place must match the indexed body's fingerprint to close its fence.
 */
function substitutedBodyProof(
  serve: BodyProofServe,
  installed: readonly OpenMessage[],
): {
  readonly affected: ReadonlySet<string>;
  readonly turns: ReadonlySet<string>;
  readonly digests: ReadonlyMap<string, string>;
} | null {
  if (installed === serve.messages) return null;
  const substituted = new Set<string>();
  const turns = new Set<string>();
  for (const [index, message] of installed.entries()) {
    const served = serve.messages[index];
    if (message === served || jsonValuesEqual(message, served)) continue;
    substituted.add(message.messageId);
    if (message.role === "assistant") turns.add(assistantTurnKey(message));
    if (served.role === "assistant") turns.add(assistantTurnKey(served));
  }
  if (substituted.size === 0) return null;
  const affected = new Set(
    projectRangeRecordRows(serve.messages, serve.events)
      .filter(({ source }) =>
        rowRecordIds(source).messageIds.some((id) => substituted.has(id)),
      )
      .map(({ rowId }) => rowId),
  );
  return {
    affected,
    turns,
    digests: servedBodyDigests(serve, installed),
  };
}

function servedBodyDigests(
  serve: Pick<BodyProofServe, "events" | "rowContext">,
  messages: readonly OpenMessage[],
): ReadonlyMap<string, string> {
  const rows = projectRangeRecordRows(messages, serve.events).map((row) => ({
    ...row,
    context: serve.rowContext[row.rowId] ?? EMPTY_ROW_CONTEXT,
  }));
  return transcriptRowBodyDigests(rows, { messages, events: serve.events });
}

function confirmPassiveFollowBodies(
  window: TranscriptWindow,
  serve: BodyProofServe,
  installed: readonly OpenMessage[],
): TranscriptWindow {
  const previous = window.passiveFollowBodyFences;
  if (
    previous.size === 0 ||
    !serve.rowIds.some(
      (id, index) => previous.get(serve.fromOrdinal + index) === id,
    )
  )
    return window;
  const incomplete = new Set(serve.incompleteRowIds);
  const proof = substitutedBodyProof(serve, installed);
  let fences: Map<number, string> | null = null;
  for (const [index, rowId] of serve.rowIds.entries()) {
    const ordinal = serve.fromOrdinal + index;
    if (previous.get(ordinal) !== rowId || incomplete.has(rowId)) continue;
    const turn = assistantRowTurnKey(rowId);
    if (
      proof !== null &&
      (proof.affected.has(rowId) || (turn !== null && proof.turns.has(turn)))
    ) {
      const digest = proof.digests.get(rowId);
      if (
        digest === undefined ||
        window.skeleton[ordinal]?.bodyDigest !== digest
      )
        continue;
    }
    fences ??= new Map(previous);
    fences.delete(ordinal);
  }
  return fences === null
    ? window
    : { ...window, passiveFollowBodyFences: fences };
}

function beginRetainedBodyRestream(
  window: TranscriptWindow,
  indexRevision: number | null,
): TranscriptWindow {
  if (indexRevision !== null) return window;
  const previous = window.retainedBodyRestream;
  const changed = new Map<number, string>();
  if (previous !== null) {
    // A partial skeleton may already describe a rewrite that overtook one
    // of its own body seats. Its digest cannot certify that seat after restart.
    let servedIndex = 0;
    for (const span of window.spans) {
      for (const [offset, heldId] of span.rowIds.entries()) {
        const ordinal = span.fromOrdinal + offset;
        while (
          servedIndex < previous.served.length &&
          previous.served[servedIndex].toOrdinal <= ordinal
        ) {
          servedIndex += 1;
        }
        const rowId = heldId || window.skeleton[ordinal]?.rowId;
        const servedRange = previous.served.at(servedIndex);
        if (
          rowId !== undefined &&
          (previous.changed.get(ordinal) === rowId ||
            (servedRange !== undefined && servedRange.fromOrdinal <= ordinal))
        ) {
          changed.set(ordinal, rowId);
        }
      }
    }
  }
  return {
    ...window,
    retainedBodyRestream: {
      unchecked: window.spans.map((span) => ({
        fromOrdinal: span.fromOrdinal,
        toOrdinal: spanEnd(span),
      })),
      changed,
      served: [],
    },
  };
}

function removeCheckedBodyRange(
  unchecked: readonly OrdinalRange[],
  fromOrdinal: number,
  toOrdinal: number,
): readonly OrdinalRange[] {
  return unchecked.flatMap((range) => {
    if (range.toOrdinal <= fromOrdinal || range.fromOrdinal >= toOrdinal) {
      return [range];
    }
    const remaining: OrdinalRange[] = [];
    if (range.fromOrdinal < fromOrdinal) {
      remaining.push({
        fromOrdinal: range.fromOrdinal,
        toOrdinal: fromOrdinal,
      });
    }
    if (range.toOrdinal > toOrdinal) {
      remaining.push({ fromOrdinal: toOrdinal, toOrdinal: range.toOrdinal });
    }
    return remaining;
  });
}

function addServedBodyRange(
  served: readonly OrdinalRange[],
  fromOrdinal: number,
  toOrdinal: number,
): readonly OrdinalRange[] {
  const ordered = [...served, { fromOrdinal, toOrdinal }].sort(
    (left, right) => left.fromOrdinal - right.fromOrdinal,
  );
  const merged: OrdinalRange[] = [];
  for (const range of ordered) {
    const last = merged.at(-1);
    if (last !== undefined && range.fromOrdinal <= last.toOrdinal) {
      merged[merged.length - 1] = {
        fromOrdinal: last.fromOrdinal,
        toOrdinal: Math.max(last.toOrdinal, range.toOrdinal),
      };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/** Record the real complete seat before adjacent spans can merge. */
function noteRestreamBodyServe(
  window: TranscriptWindow,
  fromOrdinal: number,
  rowIds: readonly string[],
): TranscriptWindow {
  const restream = window.retainedBodyRestream;
  if (restream === null) return window;
  const toOrdinal = fromOrdinal + rowIds.length;
  const unchecked = removeCheckedBodyRange(
    restream.unchecked,
    fromOrdinal,
    toOrdinal,
  );
  const changed = new Map(restream.changed);
  for (const ordinal of changed.keys()) {
    if (ordinal >= fromOrdinal && ordinal < toOrdinal) changed.delete(ordinal);
  }
  return {
    ...window,
    retainedBodyRestream: {
      unchecked,
      changed,
      served: addServedBodyRange(restream.served, fromOrdinal, toOrdinal),
    },
  };
}

function checkRestreamedBodyDigests(
  window: TranscriptWindow,
  previousSkeleton: TranscriptWindow["skeleton"],
  fromOrdinal: number,
  toOrdinal: number,
): TranscriptWindow {
  const restream = window.retainedBodyRestream;
  if (restream === null || restream.unchecked.length === 0) return window;
  const changed = new Map(restream.changed);
  for (const range of restream.unchecked) {
    const from = Math.max(range.fromOrdinal, fromOrdinal);
    const to = Math.min(range.toOrdinal, toOrdinal);
    for (let ordinal = from; ordinal < to; ordinal += 1) {
      const previous = previousSkeleton[ordinal];
      const entry = window.skeleton[ordinal];
      if (
        entry !== undefined &&
        (previous === undefined ||
          (previous.rowId === entry.rowId &&
            previous.bodyDigest !== entry.bodyDigest))
      ) {
        changed.set(ordinal, entry.rowId);
      }
    }
  }
  const unchecked = removeCheckedBodyRange(
    restream.unchecked,
    fromOrdinal,
    toOrdinal,
  );
  return {
    ...window,
    retainedBodyRestream: { ...restream, unchecked, changed },
  };
}

/**
 * A complete skeleton names every row itself, so the display carry has
 * nothing left to stand in for. See {@link TranscriptWindow.carriedSkeleton}.
 */
function retireCarriedSkeleton(window: TranscriptWindow): TranscriptWindow {
  return window.skeletonComplete &&
    (window.carriedSkeleton.length > 0 ||
      window.interruptedSendOrdinals !== null)
    ? {
        ...window,
        carriedSkeleton: [],
        openingSuffixFrom: undefined,
        interruptedSendOrdinals: null,
      }
    : window;
}

/** A steer can rename an assistant row while retaining the same turn. */
export function replacementOrdinal(
  positions: ReadonlyMap<string, number>,
  id: string,
): number | undefined {
  const direct = positions.get(id);
  if (direct !== undefined) return direct;
  const turn = assistantRowTurnKey(id);
  if (turn === null) return undefined;
  const whole = assistantRowId(turn);
  const first = assistantSliceRowId(turn, 0, true);
  if (id === whole) return positions.get(first);
  return id === first ? positions.get(whole) : undefined;
}

function heldThroughSplit(
  window: TranscriptWindow,
  named: ReadonlyMap<string, number>,
): (id: string) => boolean {
  const visible = displayedIds(window);
  return (id) => {
    if (!visible?.has(id)) return false;
    const at = replacementOrdinal(named, id);
    return (
      at !== undefined &&
      !isOrdinalSeated(window, at) &&
      !window.unavailableRowOrdinals.includes(at)
    );
  };
}

function scopeForRows(window: TranscriptWindow, rowCount: number) {
  return rowCount
    ? {
        screenScope: window.screenScope,
        checkingPosts: window.checkingPosts,
      }
    : { screenScope: {} };
}

function orderBeforeRestream(
  window: TranscriptWindow,
  input: { indexRevision: number | null; rowCount: number },
) {
  // An accepted empty snapshot retires the display even if the epoch
  // stayed the same and the previous reset already emptied all spans.
  if (input.rowCount === 0)
    return {
      screenScope: {},
      screenStream: {},
      openingSuffixFrom: undefined,
      carriedSkeleton: [],
      interruptedSendOrdinals: null,
    };
  const rebuilding = input.indexRevision === null;
  return {
    screenStream: rebuilding ? {} : window.screenStream,
    openingReadExpired: rebuilding ? undefined : window.openingReadExpired,
    carriedSkeleton:
      rebuilding && window.skeletonComplete
        ? window.skeleton
        : window.carriedSkeleton,
  };
}

/**
 * Once a replacement skeleton is COMPLETE, it is authority on which rows
 * exist: a stale span none of whose rows it names describes history that is
 * gone, and keeping it would let a deleted row render forever.
 *
 * Only on a complete skeleton - absence from a partial stream proves nothing -
 * and only from the skeleton-chunk path, which is where every post-rebase
 * restream ends. Whole spans: a kept span may still hold the odd unnamed row,
 * which the row merger simply never draws (it places by skeleton name or into
 * an entry-less hole, and a complete skeleton has no holes).
 *
 * That leniency is what makes {@link retireCoveredStaleSpans} the other half
 * of the rule rather than a duplicate of it: this pass keeps a span for its
 * survivors, and that one stops treating the unnamed rows beside them as
 * coverage still owed, so the span leaves once the survivors are served
 * instead of outliving the session.
 */
function retireUnnamedStaleSpans(window: TranscriptWindow): TranscriptWindow {
  if (!window.skeletonComplete || window.staleSpans.length === 0) {
    return window;
  }
  const named = skeletonOrdinalByRowId(window.skeleton);
  const awaiting = heldThroughSplit(window, named);
  const kept = window.staleSpans.flatMap((span) =>
    span.rowIds.some((rowId) => named.has(rowId) || awaiting(rowId))
      ? [retireUnnamedSetupOwners(span, named)]
      : [],
  );
  return kept.length === window.staleSpans.length &&
    kept.every((span, index) => span === window.staleSpans[index])
    ? window
    : pruneUnreferencedRecords({ ...window, staleSpans: kept });
}

/** A surviving message can hold a span after its setup card is gone. */
function retireUnnamedSetupOwners(
  span: HydratedSpan,
  named: ReadonlyMap<string, number>,
): HydratedSpan {
  if (
    span.setupEventIdsByRow === undefined &&
    span.setupEventMembersByRow === undefined &&
    span.pendingSetupServesByOrdinal === undefined
  )
    return span;
  const owners = new Map(span.setupEventIdsByRow);
  const members = new Map(span.setupEventMembersByRow);
  const pending = new Map(span.pendingSetupServesByOrdinal);
  let changed = false;
  for (const [offset, rowId] of span.rowIds.entries()) {
    if (rowId.startsWith("setup-card:") && named.has(rowId)) continue;
    changed = owners.delete(rowId) || changed;
    changed = members.delete(rowId) || changed;
    changed = pending.delete(span.fromOrdinal + offset) || changed;
  }
  if (!changed) return span;
  const evidence: SetupSpanEvidence = {
    setupEventIdsByRow: owners.size === 0 ? undefined : owners,
    setupEventMembersByRow: members.size === 0 ? undefined : members,
    pendingSetupServesByOrdinal: pending.size === 0 ? undefined : pending,
  };
  return {
    ...span,
    ...evidence,
    eventIds: withoutRetiredSetupEvents(span.eventIds, [span], evidence, []),
  };
}

type Skeleton = TranscriptWindow["skeleton"];
type Ordinals = ReadonlyMap<string, number>;

// A callback can outlive many index changes. A null value remembers that
// the array was retired without keeping either the array or its Map alive.
const skeletonOrdinalCache = new WeakMap<Skeleton, Ordinals | null>();
const prefixOrdinals = new WeakMap<
  Skeleton,
  { through: number; ordinals: Ordinals } | null
>();

function finishIndexTransition(
  previous: TranscriptWindow,
  next: TranscriptWindow,
): TranscriptWindow {
  if (previous.skeleton !== next.skeleton)
    prefixOrdinals.set(previous.skeleton, null);
  for (const array of [previous.skeleton, previous.carriedSkeleton]) {
    if (array !== next.skeleton && array !== next.carriedSkeleton) {
      skeletonOrdinalCache.set(array, null);
    }
  }
  if (previous.turns && previous !== next) {
    return seatTurnPublication(
      {
        ...next,
        turns: previous.turns,
        recordGeneration: next.recordGeneration ?? previous.recordGeneration,
        turnLayout: previous.turnLayout,
        screenScope: previous.screenScope,
      },
      previous.turns,
    );
  }
  return next;
}

export function isSupersededSkeleton(skeleton: Skeleton): boolean {
  return prefixOrdinals.get(skeleton) === null;
}

// A replay may alternate the retired prefix and carry for every row.
// Keep both through this turn, even if React abandons the render.
const replayOrdinals: { skeleton: Skeleton; ordinals: Ordinals }[] = [];

export function skeletonOrdinalByRowId(skeleton: Skeleton): Ordinals {
  const cached = skeletonOrdinalCache.get(skeleton);
  if (cached) return cached;
  if (cached === null) {
    for (const replay of replayOrdinals) {
      if (replay.skeleton === skeleton) return replay.ordinals;
    }
  }
  const ordinals = new Map<string, number>();
  skeleton.forEach((entry, ordinal) => {
    // The prefix just received takes precedence over an inherited copy
    // still standing in the suffix of a same-epoch restream.
    if (entry !== undefined && !ordinals.has(entry.rowId))
      ordinals.set(entry.rowId, ordinal);
  });
  if (cached === null) {
    if (replayOrdinals.length === 0)
      queueMicrotask(() => {
        replayOrdinals.length = 0;
      });
    if (replayOrdinals.length === 2) replayOrdinals.shift();
    replayOrdinals.push({ skeleton, ordinals });
  } else {
    skeletonOrdinalCache.set(skeleton, ordinals);
  }
  return ordinals;
}

/**
 * The row ids the FRESH tier DRAWS - one per row served, markers excluded.
 *
 * Two questions want it and both are about the stale tier losing to a fresh
 * copy: {@link retireCoveredStaleSpans} retires a carry the fresh tier has
 * replaced, and {@link staleSpanVisibleIn} refuses to warm a carry for a row
 * the fresh tier is the one putting on screen. Cached on the spans array for
 * the second of those, which runs on every viewport report.
 *
 * The marker is dropped rather than folded in, for the reason
 * {@link boundedStaleSpans} keeps two spaces: it is "identity unverified", not
 * an id, so one span's marker must never read as covering another's.
 */
const freshDrawnRowIdCache = new WeakMap<
  readonly HydratedSpan[],
  ReadonlySet<string>
>();

function freshDrawnRowIds(spans: readonly HydratedSpan[]): ReadonlySet<string> {
  const cached = freshDrawnRowIdCache.get(spans);
  if (cached !== undefined) return cached;
  const drawn = new Set<string>();
  for (const span of spans) {
    for (const rowId of span.rowIds) {
      if (rowId !== "") drawn.add(rowId);
    }
  }
  freshDrawnRowIdCache.set(spans, drawn);
  return drawn;
}

/**
 * Which carry the row merger would DRAW each row from, when two hold it.
 *
 * `seatStaleRows` walks the tier by descending derived serve stamp and places
 * a row at first encounter, so the freshest serve owns it and a staler
 * duplicate draws nothing. This reproduces that winner exactly rather than
 * approximating it: a forward scan of the STORED order taking `>` picks the
 * greatest stamp and, on a tie, the earliest span - which is what a stable
 * descending sort followed by first-match arrives at.
 *
 * The stamp is the record-grain derivation ({@link spanServeStamp}), so a
 * contested row resolves from the identical record-level figure both passes
 * read - two spans sharing the record tie by construction, and a span holding
 * a strictly fresher record for the turn outranks one holding only the older
 * slice. Cached on the array AND the ledger revision: a re-serve can move a
 * shared record's stamp without replacing the stale array, and revision is
 * bumped at exactly those structural moments.
 */
const staleRowOwnerCache = new WeakMap<
  readonly HydratedSpan[],
  {
    readonly revision: number;
    readonly owners: ReadonlyMap<string, HydratedSpan>;
  }
>();

/**
 * The stale tier by descending derived serve stamp - the walk order
 * `seatStaleRows` places rows in, exported so the row merger and
 * {@link staleRowOwners} cannot drift onto different orderings of the same
 * record-level figure. Stable, so a tie (two carries sharing the one ledger
 * copy) falls back to the stored ordinal order.
 */
export function staleSpansByFreshestServe(
  window: TranscriptWindow,
): readonly HydratedSpan[] {
  const stamps = new Map(
    window.staleSpans.map((span) => [span, spanServeStamp(window, span)]),
  );
  return [...window.staleSpans].sort(
    (left, right) => (stamps.get(right) ?? 0) - (stamps.get(left) ?? 0),
  );
}

function staleRowOwners(
  window: TranscriptWindow,
  spans: readonly HydratedSpan[],
): ReadonlyMap<string, HydratedSpan> {
  const cached = staleRowOwnerCache.get(spans);
  if (cached !== undefined && cached.revision === window.records.revision) {
    return cached.owners;
  }
  const stamps = new Map(
    spans.map((span) => [span, spanServeStamp(window, span)]),
  );
  const owners = new Map<string, HydratedSpan>();
  for (const span of spans) {
    const stamp = stamps.get(span) ?? 0;
    for (const rowId of span.rowIds) {
      if (rowId === "") continue;
      const seen = owners.get(rowId);
      if (seen === undefined || stamp > (stamps.get(seen) ?? 0)) {
        owners.set(rowId, span);
      }
    }
  }
  staleRowOwnerCache.set(spans, {
    revision: window.records.revision,
    owners,
  });
  return owners;
}

function reconcileUnavailableRowsWithSkeleton(
  window: TranscriptWindow,
  fromOrdinal: number,
  toOrdinal: number,
  previousSkeleton: TranscriptWindow["skeleton"],
): TranscriptWindow {
  const keptIndexes = window.unavailableRowOrdinals.flatMap(
    (ordinal, index) => {
      if (ordinal < fromOrdinal || ordinal >= toOrdinal) return [index];
      return window.skeleton[ordinal]?.rowId ===
        window.unavailableRowIds[index] &&
        previousSkeleton[ordinal]?.bodyDigest ===
          window.skeleton[ordinal]?.bodyDigest
        ? [index]
        : [];
    },
  );
  return retainUnavailableRows(window, keptIndexes);
}

// This describes only the entries present in this immutable array. Holes
// in a partial index can still receive activity on the next publication.
const withoutOutsideFacts = new WeakSet<Skeleton>();

export function hasNoOutsideFacts(skeleton: Skeleton): boolean {
  return skeleton.length === 0 || withoutOutsideFacts.has(skeleton);
}

/** Scan for holes on index updates. For streamed updates, first check that
 * the current stream supplied every ordinal, even those already in memory. */
function coversEveryOrdinal(
  skeleton: Skeleton,
  rowCount: number,
  coveredThrough: number | null,
): boolean {
  if (coveredThrough !== null && coveredThrough < rowCount) return false;
  if (skeleton.length !== rowCount) return false;
  let ordinary = true;
  for (let ordinal = 0; ordinal < rowCount; ordinal += 1) {
    const entry = skeleton[ordinal];
    if (entry === undefined) return false;
    ordinary &&= entry.outside === undefined;
  }
  if (ordinary) withoutOutsideFacts.add(skeleton);
  return true;
}

/**
 * Reconcile the spans an index delivery now has authority over, across
 * `[fromOrdinal, toOrdinal)`.
 *
 * Two things, because the delivery answers both at once for the same rows. A
 * span whose held ids CONTRADICT the skeleton is dropped - that body belongs to
 * a different row. A span holding UNVERIFIED ids (the empty string, which only
 * the inline tail produces) adopts them.
 *
 * The adopt half is not cosmetic. The tail is seated by the snapshot, which is
 * emitted BEFORE the skeleton streams, so on a fresh session every tail row's
 * id is empty; this delivery is the first authority to reach them. Left empty,
 * `transcriptListRows` cannot match those ordinals to their rendered models,
 * suppresses the ordinals, and re-emits the models as ordinal-less live rows -
 * so the inline tail never participates in viewport reporting or row-height
 * memory, on every windowed session, for exactly the rows the reader starts on.
 *
 * Both callers owe this, and by ordinal range rather than by frame shape: the
 * skeleton stream reaches a fresh session's tail ({@link applySkeletonChunk}),
 * and an `appended` delta reaches the rows that arrive AFTER that stream
 * finished ({@link applyIndexChange}) - which no chunk will ever revisit.
 */
function reconcileSpansWithSkeleton(
  window: TranscriptWindow,
  fromOrdinal: number,
  toOrdinal: number,
  retainedLiveInterviews: ReadonlySet<string> | undefined,
): TranscriptWindow {
  let changed = false;
  const kept: HydratedSpan[] = [];
  const adoptedAssistantTurns = new Map<
    string,
    Extract<OpenMessage, { role: "assistant" }>
  >();
  for (const span of window.spans) {
    const disjoint =
      spanEnd(span) <= fromOrdinal || span.fromOrdinal >= toOrdinal;
    if (disjoint) {
      const resolved =
        span.pendingSetupServesByOrdinal === undefined
          ? span
          : resolveSetupOwnershipFromIndex(window, span);
      changed ||= resolved !== span;
      kept.push(resolved);
      continue;
    }
    if (spanContradictsSkeleton(window, span)) {
      changed = true;
      continue;
    }
    const adopted = adoptSkeletonRowIds(window, span);
    if (adopted !== span) {
      changed = true;
      for (const [turnKey, message] of servedAssistantTurns(
        adopted.rowIds,
        spanMessages(window, adopted),
        spanEvents(window, adopted),
      )) {
        adoptedAssistantTurns.set(turnKey, message);
      }
    }
    const resolved = resolveSetupOwnershipFromIndex(window, adopted);
    changed ||= resolved !== adopted;
    kept.push(resolved);
  }
  if (!changed) return window;
  return pruneSupersededLiveRecords(
    pruneUnreferencedRecords({
      ...window,
      spans: kept,
      hydratedBytes: chargedWindowBytes(
        window.records,
        kept,
        window.liveMessages,
        window.liveEvents,
      ),
    }),
    adoptedAssistantTurns,
    retainedLiveInterviews,
  );
}

/** The index may verify members before it can settle a serve's full extent. */
function resolveSetupOwnershipFromIndex(
  window: TranscriptWindow,
  span: HydratedSpan,
): HydratedSpan {
  if (span.pendingSetupServesByOrdinal === undefined || window.invalidated)
    return span;
  const owners = new Map(span.setupEventIdsByRow);
  const members = new Map(span.setupEventMembersByRow);
  const pending = new Map(span.pendingSetupServesByOrdinal);
  const records = new Map(
    spanEvents(window, span).map((event) => [event.eventId, event]),
  );
  const assigned = new Set([...owners.values()].flat());
  let changed = retireNonSetupPositions(
    span,
    pending,
    window.skeletonStreamCoveredThrough,
  );
  for (const [serve, ordinals] of pendingSetupOrdinalsByServe(pending)) {
    const rows = heldSetupRows(
      span,
      serve,
      ordinals,
      window.skeletonStreamCoveredThrough,
    );
    const groups = indexedGroupsForSetupServe(window, serve, rows, {
      owners,
      records,
      assigned,
    });
    if (groups === null) continue;
    for (const { ordinal, rowId } of rows) {
      const exact = groups.exact.get(rowId);
      if (exact !== undefined) {
        owners.set(rowId, exact);
        for (const id of exact) assigned.add(id);
        members.delete(rowId);
        pending.delete(ordinal);
        changed = true;
        continue;
      }
      const indexed = groups.indexed.get(rowId);
      if (
        indexed !== undefined &&
        !jsonValuesEqual(members.get(rowId), indexed)
      ) {
        members.set(rowId, indexed);
        changed = true;
      }
    }
  }
  if (!changed) return span;
  const evidence: SetupSpanEvidence = {
    setupEventIdsByRow: owners.size === 0 ? undefined : owners,
    setupEventMembersByRow: members.size === 0 ? undefined : members,
    pendingSetupServesByOrdinal: pending.size === 0 ? undefined : pending,
  };
  return {
    ...span,
    ...evidence,
    eventIds: withoutRetiredSetupEvents(span.eventIds, [span], evidence, []),
  };
}

function retireNonSetupPositions(
  span: HydratedSpan,
  pending: Map<number, PendingSetupServe>,
  coveredThrough: number,
): boolean {
  let changed = false;
  for (const [ordinal, serve] of pending) {
    if (serve.kind !== "positional" || ordinal >= coveredThrough) continue;
    const rowId = span.rowIds[ordinal - span.fromOrdinal];
    if (rowId === "" || rowId.startsWith("setup-card:")) continue;
    pending.delete(ordinal);
    changed = true;
  }
  return changed;
}

function pendingSetupOrdinalsByServe(
  pending: ReadonlyMap<number, PendingSetupServe>,
): Map<PendingSetupServe, number[]> {
  const byServe = new Map<PendingSetupServe, number[]>();
  for (const [ordinal, serve] of pending) {
    const ordinals = byServe.get(serve);
    if (ordinals === undefined) byServe.set(serve, [ordinal]);
    else ordinals.push(ordinal);
  }
  return byServe;
}

function heldSetupRows(
  span: HydratedSpan,
  serve: PendingSetupServe,
  ordinals: readonly number[],
  coveredThrough: number,
): readonly IndexedSetupRow[] {
  if (serve.kind === "declared") {
    const held = new Set(ordinals);
    return serve.rows.filter((row) => held.has(row.ordinal));
  }
  return ordinals
    .toSorted((left, right) => left - right)
    .flatMap((ordinal) => {
      const rowId = span.rowIds[ordinal - span.fromOrdinal];
      return ordinal < coveredThrough && rowId.startsWith("setup-card:")
        ? [
            {
              rowId,
              ordinal,
              context: span.rowContext[rowId] ?? EMPTY_ROW_CONTEXT,
              incomplete: serve.incompleteRowIds.has(rowId),
            },
          ]
        : [];
    });
}

function indexedGroupsForSetupServe(
  window: TranscriptWindow,
  serve: PendingSetupServe,
  rows: readonly IndexedSetupRow[],
  input: {
    readonly owners: ReadonlyMap<string, readonly string[]>;
    readonly records: ReadonlyMap<string, OpenChatEvent>;
    readonly assigned: ReadonlySet<string>;
  },
): {
  readonly indexed: ReadonlyMap<string, readonly string[]>;
  readonly exact: ReadonlyMap<string, readonly string[]>;
} | null {
  if (rows.length === 0) return null;
  const unassigned: OpenChatEvent[] = [];
  for (const id of serve.eventIds) {
    if (input.assigned.has(id)) continue;
    const record = input.records.get(id);
    if (record === undefined) return null;
    unassigned.push(record);
  }
  const sourceRows =
    serve.kind === "declared"
      ? serve.rows.filter((row) => !input.owners.has(row.rowId))
      : rows;
  const indexed = matchIndexedSetupOwners(window, sourceRows, unassigned);
  if (serve.kind === "declared") {
    // A newer body can consume records from this serve. Its row remains a
    // boundary for surplus in the original order.
    return {
      indexed,
      exact: closeIndexedSetupGroups(
        serve.rows.map((row) => row.rowId),
        unassigned,
        indexed,
      ),
    };
  }
  const exact =
    window.skeletonStreamCoveredThrough < serve.toOrdinal
      ? new Map()
      : exactSetupCover(
          rows.map((row) => row.rowId),
          unassigned.map((record) => record.eventId),
          indexed,
        );
  return { indexed, exact };
}

/** A slice without its original wire extent can only use an exhaustive match. */
function exactSetupCover(
  rowIds: readonly string[],
  eventIds: readonly string[],
  indexed: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  return jsonValuesEqual(
    rowIds.flatMap((rowId) => indexed.get(rowId) ?? []),
    eventIds,
  )
    ? indexed
    : new Map();
}

/**
 * Fill a span's unverified row ids from the skeleton, or return it unchanged.
 *
 * Only the empty string is filled: a non-empty held id was checked against the
 * skeleton by {@link spanContradictsSkeleton} before this runs, so it either
 * agrees already or the span is gone.
 */
function adoptSkeletonRowIds(
  window: TranscriptWindow,
  span: HydratedSpan,
): HydratedSpan {
  const rowIds = span.rowIds.map((held, index) => {
    const ordinal = span.fromOrdinal + index;
    return held === "" && ordinal < window.skeletonStreamCoveredThrough
      ? (window.skeleton[ordinal]?.rowId ?? held)
      : held;
  });
  // Compared rather than flagged, for the narrowing reason in
  // {@link mapWindowMessages}.
  return rowIds.some((rowId, index) => rowId !== span.rowIds[index])
    ? { ...span, rowIds }
    : span;
}

function spanContradictsSkeleton(
  window: TranscriptWindow,
  span: HydratedSpan,
): boolean {
  const covered = Math.min(spanEnd(span), window.skeletonStreamCoveredThrough);
  for (let ordinal = span.fromOrdinal; ordinal < covered; ordinal += 1) {
    const known = window.skeleton[ordinal];
    const held = span.rowIds[ordinal - span.fromOrdinal];
    // An empty held id is an unverified tail row, not a claim - the skeleton
    // is the first authority to reach it, so adopt rather than contradict.
    if (known === undefined || held === "") continue;
    if (known.rowId !== held) return true;
  }
  return false;
}

/**
 * Whether the row at `ordinal` left the Focused view when its part of a turn
 * settled. The Focused index keeps such a row, so that no ordinal moves, but it
 * draws nothing and has no body to load: whatever asks what is still missing
 * passes over it.
 */
export function isRowLeftOut(
  window: TranscriptWindow,
  ordinal: number,
): boolean {
  return (
    window.focused !== null && window.skeleton[ordinal]?.focusedClass === "none"
  );
}

/**
 * Whether an entry of the Focused index draws nothing in this task as it is
 * now. A row that left the view (`none`) never does. A row only messages
 * between agents could draw (`exchange`) does when one of those agents is a
 * bot or a thread of the task, which the host does not know.
 */
export function focusedIndexLeavesOut(
  entry: RowSkeletonEntry,
  exchangePeers: ExchangePeerIds,
): boolean {
  if (entry.focusedClass === "none") return true;
  if (entry.focusedClass !== "exchange") return false;
  return !(entry.focusedExchangeAgentIds ?? []).some((agentId) =>
    exchangePeers.has(agentId),
  );
}

/**
 * Whether the row at `ordinal` takes no place in the Focused view, so that
 * nothing loads it for its own sake and no count of rows includes it. Unlike a
 * row that left the view ({@link isRowLeftOut}) it can come back, when an agent
 * it names joins the task, so what the window holds of it is kept current. The
 * row that ends a new bot's greeting turn draws nothing either, but decides how
 * the rows after it are drawn, and so loads.
 */
export function takesNoPlace(
  window: TranscriptWindow,
  ordinal: number,
): boolean {
  if (window.focused === null) return false;
  const entry =
    window.openingSuffixFrom === undefined
      ? window.skeleton[ordinal]
      : openingEntry(window, ordinal);
  return (
    entry !== undefined &&
    focusedIndexLeavesOut(entry, window.exchangePeers) &&
    (entry.focusedClass === "none" ||
      entry.rowId !== courierGreetingEndRowId(window))
  );
}

/** One past the last row a window still has to show; `rowCount` in Detailed. */
export function transcriptTailEnd(window: TranscriptWindow): number {
  let end = window.rowCount;
  while (end > 0 && takesNoPlace(window, end - 1)) end -= 1;
  return end;
}

/**
 * Whether the rows from `last + 1` to `newest` belong to the turn of the row at
 * `last`, whose records one answer for any of them brings. A row the index does
 * not name yet does while a turn is written: it follows the snapshot that
 * counted it.
 */
export function rowsContinueTurn(
  window: TranscriptWindow,
  last: number,
  newest: number,
  turnIsWritten: boolean,
): boolean {
  if (last >= newest) return true;
  const sharing = new Set(recordSharingOrdinals(window, [last]));
  for (let at = last + 1; at <= newest; at += 1) {
    if (sharing.has(at)) continue;
    if (!turnIsWritten || window.skeleton[at] !== undefined) return false;
  }
  return true;
}

/** How many rows that take a place stand in `range`. */
export function rowsTakingPlace(
  window: TranscriptWindow,
  range: OrdinalRange,
): number {
  let rows = 0;
  for (let at = range.fromOrdinal; at < range.toOrdinal; at += 1)
    if (!takesNoPlace(window, at)) rows += 1;
  return rows;
}

/**
 * Where the read of a page that ends at `toOrdinal` starts: over `rows` rows
 * that take a place, and less than `maxBytes` unless one row is more.
 */
export function historyPageStart(
  window: TranscriptWindow,
  toOrdinal: number,
  rows: number,
  maxBytes: number,
): number {
  let fromOrdinal = toOrdinal;
  let bytes = 0;
  let wanted = rows;
  while (fromOrdinal > 0 && wanted > 0) {
    const nextBytes =
      bytes + (window.skeleton[fromOrdinal - 1]?.byteLength ?? 0);
    if (fromOrdinal < toOrdinal && nextBytes >= maxBytes) break;
    fromOrdinal -= 1;
    bytes = nextBytes;
    if (!takesNoPlace(window, fromOrdinal)) wanted -= 1;
    if (bytes >= maxBytes) break;
  }
  return fromOrdinal;
}

/**
 * An index frame without the rows it only classed, or named with nothing of
 * them changed. The host names every row of a part of the turn when it stores
 * the part's copy, and again when it classes them. A person's message or a row
 * served whole keeps the body it had, so what this window holds is current.
 */
export function withoutClassedOnlyRows(
  before: TranscriptWindow,
  changes: readonly ChatIndexChange[],
): readonly ChatIndexChange[] {
  if (before.focused === null) return changes;
  return changes.map((change) =>
    change.type === "updated"
      ? {
          ...change,
          entries: change.entries.filter(
            ({ ordinal, entry }) =>
              !classedOnly(before.skeleton[ordinal], entry),
          ),
        }
      : change,
  );
}

function classedOnly(
  held: RowSkeletonEntry | undefined,
  entry: RowSkeletonEntry,
): boolean {
  return (
    held !== undefined &&
    held.rowId === entry.rowId &&
    held.bodyDigest === entry.bodyDigest &&
    (held.focusedClass !== entry.focusedClass || jsonValuesEqual(held, entry))
  );
}

/**
 * The ordinals whose BODIES a delta invalidates, or `"all"`.
 *
 * Exported because two readers have to reach the same answer and a second copy
 * of the rule would drift: {@link applyIndexChange} uses it to decide which
 * spans to drop, and the session store uses it to decide whether a range
 * request already in flight is about to be answered with bodies this very
 * frame superseded.
 *
 * `updated` is the only member that stales a body without renumbering it -
 * `appended` shifts nothing, and `reindexed` voids the coordinate space
 * itself, which is `"all"` rather than a list of ordinals in a space that no
 * longer means anything.
 */
export function bodyInvalidatingOrdinals(
  changes: readonly ChatIndexChange[],
): readonly number[] | "all" {
  if (changes.some((change) => change.type === "reindexed")) return "all";
  const ordinals: number[] = [];
  for (const change of changes) {
    if (change.type !== "updated") continue;
    for (const entry of change.entries) ordinals.push(entry.ordinal);
  }
  return ordinals;
}

/** The `steer:` row-id prefix, taken from the builder rather than restated. */
const STEER_ROW_ID_PREFIX = queueSteerRowId("");

/**
 * How the rows an index frame rewrote relate to the turn being streamed.
 *
 * `echoed` is the index's own echo of that turn. While a turn streams, the host
 * emits `blockDelta` frames per token batch and, on the same ordered stream, an
 * `updated` index frame naming the growing assistant slice. By the time that
 * `updated` arrives, every delta that produced it has already been applied in
 * place ({@link streamWindowMessage} rewrites the record wherever the window
 * holds it, live or span), so the client's copy of the turn's records is at
 * least as fresh as the body the index frame describes. Dropping spans and
 * superseding in-flight hydration for such a row buys nothing - and on a chat
 * dominated by one long-running turn it is a starvation loop: the
 * per-token-batch `updated` widens to the whole turn, so every hydration answer
 * for the turn's rows is discarded on arrival and every span that does seat is
 * destroyed before the next frame, leaving the entire mid-transcript as
 * placeholders for as long as the turn streams.
 *
 * `joined` is a person's or an agent's message that joined that turn. Its row
 * draws its own record and its own block, so its rewrite stales that one row.
 * The slices around it are still the delta stream's, and widening the rewrite
 * to them is the same starvation loop.
 *
 * `other` is every row the delta stream does not mirror. Those rewrites reach
 * whatever shares their records - see {@link recordSharingOrdinals}.
 *
 * Judged per row, because one frame routinely names all three. Reads the
 * window the frame was already folded into, so a row the frame itself appended
 * can place its neighbour. A row that left the Focused view is in none of them:
 * nothing draws its body, so nothing has to be read again ({@link isRowLeftOut}).
 */
export interface RewrittenRows {
  readonly echoed: readonly number[];
  readonly joined: readonly number[];
  readonly other: readonly number[];
}

export function classifyRewrittenRows(
  window: TranscriptWindow,
  changes: readonly ChatIndexChange[],
  activeTurnId: string | null,
): RewrittenRows {
  const echoed: number[] = [];
  const joined: number[] = [];
  const other: number[] = [];
  for (const change of changes) {
    if (change.type !== "updated") continue;
    for (const { ordinal, entry } of change.entries) {
      if (isRowLeftOut(window, ordinal)) continue;
      if (activeTurnId === null) other.push(ordinal);
      else if (assistantRowTurnKey(entry.rowId) === activeTurnId)
        echoed.push(ordinal);
      else if (joinsTurn(window, ordinal, entry, activeTurnId))
        joined.push(ordinal);
      else other.push(ordinal);
    }
  }
  return { echoed, joined, other };
}

/**
 * Every row of a turn carries the turn's anchor time, so a message that joined
 * it reaches one of its slices without crossing another time or a hole.
 */
function joinsTurn(
  window: TranscriptWindow,
  ordinal: number,
  message: RowSkeletonEntry,
  turnId: string,
): boolean {
  if (message.role !== "user") return false;
  for (const step of [-1, 1]) {
    for (let probe = ordinal + step; ; probe += step) {
      const entry = window.skeleton[probe];
      if (
        entry === undefined ||
        entry.role === "system" ||
        entry.createdAt !== message.createdAt
      )
        break;
      if (assistantRowTurnKey(entry.rowId) === turnId) return true;
    }
  }
  return false;
}

function turnKeyAt(window: TranscriptWindow, ordinal: number): string | null {
  const entry = window.skeleton[ordinal];
  return entry === undefined ? null : assistantRowTurnKey(entry.rowId);
}

/**
 * Widen an `updated`'s ordinals to every row its rewritten RECORDS can reach.
 *
 * ## Why an ordinal is the wrong unit here, in both readers
 *
 * A row is served from its TURN's shared records (`rowRecordIds` hands an
 * assistant slice the whole turn's `messageIds`, and a steer row the turn's
 * records plus its own steered message). So a record rewritten under ordinal 12
 * is held by every row of that turn - and `updated` names only the rows whose
 * skeleton ENTRY moved, which is the rows whose own blocks changed. The other
 * slices of the same turn hold a stale copy of the same record while looking
 * untouched.
 *
 * {@link dropSpansForUpdatedOrdinals} already computes a record reach, but it
 * seeds that reach from the spans CONTAINING an updated ordinal - so when the
 * rewritten row is not hydrated there is no containing span, the seed set is
 * empty, and a sibling span holding the same turn's records is kept. The store's
 * in-flight ledger has the same shape one step earlier: it intersects on the
 * ordinals a request ASKED for, so a request for a sibling slice is not
 * superseded and its answer seats pre-update records that nothing refetches.
 *
 * Both readers therefore widen through here, for the reason
 * {@link bodyInvalidatingOrdinals} is shared: a second copy of "which rows does
 * this frame stale" would drift from the one deciding which spans to drop.
 *
 * ## The walk is bounded by the TURN, not by the transcript
 *
 * A turn's rows are contiguous, so this expands outward from an updated
 * ordinal once per run while the row belongs to the same turn. An `updated`
 * arrives for the streaming row on every token batch, so an O(rowCount) reach
 * here would be O(history) work per token on a 20k-row chat, which is the cost
 * this whole line exists to delete.
 *
 * A persisted steer takes the user's message id, not the queue id. It
 * shares the turn's anchor time, even across a run of agent messages. An
 * update to the steer itself must also invalidate either slice. Equal times
 * can include a neighbour by coincidence, so they only widen invalidation,
 * never establish that a record was served.
 */
export function recordSharingOrdinals(
  window: TranscriptWindow,
  ordinals: readonly number[],
): readonly number[] {
  const widened = new Set<number>();
  const walked = new Set<number>();
  for (const ordinal of ordinals) {
    if (walked.has(ordinal)) continue;
    walked.add(ordinal);
    widened.add(ordinal);
    const origin = window.skeleton[ordinal];
    if (origin === undefined || origin.role === "system") continue;
    const turnKey = assistantRowTurnKey(origin.rowId);
    for (const step of [-1, 1]) {
      for (
        let probe = ordinal + step;
        probe >= 0 && probe < window.rowCount;
        probe += step
      ) {
        const entry = window.skeleton[probe];
        if (entry === undefined) break;
        const sameAnchor =
          entry.role !== "system" && entry.createdAt === origin.createdAt;
        const probeKey = assistantRowTurnKey(entry.rowId);
        const sameTurn =
          turnKey !== null &&
          (probeKey === turnKey || entry.rowId.startsWith(STEER_ROW_ID_PREFIX));
        if (!sameAnchor && !sameTurn) break;
        widened.add(probe);
        // Crossing a queued steer conservatively can reach a neighbour.
        // Only an identical walk can stand in for that row's own update.
        if (sameAnchor && probeKey === turnKey) walked.add(probe);
      }
    }
  }
  return [...widened];
}

/**
 * Across a hole the contiguous turn walk can miss a shared record. Compare
 * the served rows with the rewritten anchors, including entries delivered
 * since the change. An unnamed row can still carry a shared assistant body,
 * but an ordinary user-only read outside the rewrite stays usable.
 */
export function partialRewriteMatcher(
  window: TranscriptWindow,
  rewrites: ReadonlySet<number> | readonly number[],
): (source: OpenChatRangeResponse | HydratedSpan) => boolean {
  const anchors = new Set<number>();
  const turns = new Set<string>();
  for (const ordinal of rewrites) {
    const entry = window.skeleton[ordinal];
    if (entry === undefined) return () => true;
    if (entry.role === "system") continue;
    anchors.add(entry.createdAt);
    const key = assistantRowTurnKey(entry.rowId);
    if (key !== null) turns.add(key);
  }
  return (source) => {
    let unnamed = false;
    for (const [offset, rowId] of source.rowIds.entries()) {
      const entry = window.skeleton[source.fromOrdinal + offset];
      const key = assistantRowTurnKey(rowId);
      if (key !== null && (turns.has(key) || entry === undefined)) return true;
      if (entry === undefined) unnamed = true;
      else if (entry.role !== "system" && anchors.has(entry.createdAt))
        return true;
    }
    if (!unnamed) return false;
    return "messages" in source
      ? source.messages.some((message) => message.role === "assistant")
      : source.messageIds.some(
          (id) => window.records.messages.get(id)?.record.role === "assistant",
        );
  };
}

/**
 * What a rebase or void carries into {@link TranscriptWindow.staleSpans}.
 *
 * The freshly discarded spans plus whatever was already stale (a second rebase
 * before the first one's replacement landed), deduplicated by row coverage -
 * a span earns its place only by contributing at least one row id nothing
 * warmer already covers - and bounded by the window budget, warmest first, so
 * the rows the reader was just looking at are the ones that survive.
 */
function staleCarrySpans(window: TranscriptWindow): readonly HydratedSpan[] {
  const candidates = [...window.spans, ...window.staleSpans];
  // Zero live bytes: a rebase or void discards the fresh spans, so the whole
  // window budget is headroom for the carry.
  //
  // No settle-first pass any more: the deferred debt RIDES the carry - the
  // ledger entries and the filtered `unsettledByteMessageIds` both survive
  // into the voided window - so {@link settleWindowBytes} still collects the
  // true measure later and {@link boundStaleTierToBudget} re-judges the tier
  // then. The pre-ledger carry had to settle eagerly because the per-span
  // figures were about to become uncorrectable; a ledger figure never is.
  return boundedStaleSpans(
    // A rebase or void discards every fresh span, so nothing is drawn by that
    // tier any more and the candidates are exactly what remains on screen.
    { ...window, spans: [] },
    candidates,
    0,
  );
}

/**
 * The dedupe-and-bound shared by every path that demotes spans to stale:
 * warmest first and freshest-served within that, a span earns its place only by
 * contributing an uncovered row id, and the total stays within the window
 * budget.
 *
 * `liveBytes` is what the FRESH spans still hold, so stale and fresh share
 * ONE budget rather than each claiming `TRANSCRIPT_WINDOW_MAX_BYTES` -
 * without it a fully hydrated window that rebases retains roughly twice the
 * budget until authority retires the carry.
 *
 * That budget is SOFT against the warmest contributing span, for the same
 * reason {@link evictTranscriptWindowToBudget}'s is soft against the spans a
 * reader is looking at. `liveBytes` can arrive already over the limit - the
 * fresh tier is over budget between a seat and the eviction that answers it,
 * and eviction leaves it over budget for as long as protected spans alone
 * exceed the limit - and a hard test then fails for EVERY candidate and
 * discards the whole tier. What that costs is precise: the carry is the only
 * copy of rows whose replacement is still in flight, and warmth is arranged so
 * the warmest is the one being read or streamed (the viewport bump in
 * {@link touchTranscriptRange}, the write bump in
 * {@link rewriteWindowMessage}), so the span dropped first to make room for
 * cold fresh spans is the one on screen. Admitting one span cannot unbound the
 * window either, by the same argument the tail exemption rests on: a span is
 * itself bounded, and authority retires this one as soon as a replacement is
 * served.
 */
function boundedStaleSpans(
  /**
   * The window as it will be AFTER this bound - specifically its `spans`, the
   * fresh tier that survives. A carry loses a row the fresh tier draws, so
   * judging visibility against the tier being DISCARDED would find every
   * candidate invisible at a rebase, where the candidates are that tier.
   */
  after: TranscriptWindow,
  candidates: readonly HydratedSpan[],
  liveBytes: number,
): readonly HydratedSpan[] {
  // Warmth first, then the FRESHEST SERVE - and the second key is not a
  // tidiness preference, it is the only thing deciding which of two carries
  // holding one row survives.
  //
  // Coverage below is first-come, so the span that sorts earlier keeps the row
  // and the other is dropped for contributing nothing. `seatStaleRows` draws
  // that row from the greatest derived serve stamp, so ordering by anything
  // else can discard the copy the renderer had selected and regress the row's
  // body to an older serve - the loss this tier exists to prevent, reached
  // with no budget pressure at all.
  //
  // Both keys are the record-grain derivations over what each span DRAWS
  // ({@link spanTouchStamp}, {@link spanServeStamp}). Per-record clocks are
  // what closed the tie factory the per-span scalars were: a viewport report
  // and a streamed rewrite bump the RECORD once, so every span drawing it
  // moves identically and a span holding it only as a rider inherits nothing.
  // Duplicates sharing a record still tie - the same ledger entry answers for
  // both - and the stable sort then falls back to input order, which is
  // ordinal for the callers that pass the stored array and freshest-first for
  // the ones that prepend the spans they are demoting; the two passes
  // therefore keep answering "which copy of this row" from the identical
  // record-level figure, which is the by-construction agreement the record
  // grain exists to preserve.
  const touchStamps = new Map(
    candidates.map((span) => [span, spanTouchStamp(after, span)]),
  );
  const serveStamps = new Map(
    candidates.map((span) => [span, spanServeStamp(after, span)]),
  );
  const sorted = [...candidates].sort(
    (left, right) =>
      (touchStamps.get(right) ?? 0) - (touchStamps.get(left) ?? 0) ||
      (serveStamps.get(right) ?? 0) - (serveStamps.get(left) ?? 0),
  );
  // By row ID only, and a MARKER never counts as covered.
  //
  // The empty string is a positionally seated tail's "identity unverified"
  // marker rather than a row id (see {@link tailRowIdsFor}), so folding it
  // into the id set would make every unresolved row in the window the same
  // row - the warmest positional span would cover the lot, however disjoint
  // the ordinals the others hold.
  //
  // Its old ORDINAL cannot stand in for the identity either, and that is a
  // fact about these inputs rather than a preference. Spans are disjoint
  // within a coordinate space (see {@link TranscriptWindow.spans}), and the
  // stale tier's own dedupe keeps it so; every candidate list here is one
  // space, or a space mixed with an OLDER carry. Two candidates can therefore
  // share an ordinal ONLY when they come from different spaces, where the same
  // number names different rows - so an ordinal dedupe could never fire except
  // on that coincidence, and firing it discarded a held body whose replacement
  // had not arrived, which is the loss this tier exists to prevent.
  //
  // So a marker always contributes. That is already how
  // {@link retireCoveredStaleSpans} reads the same value - nothing has spoken
  // about the row until the replacement skeleton completes - and it cannot
  // unbound anything: the budget below still applies, and
  // {@link staleSpanVisibleIn} gives a marker no viewport warmth, so a
  // duplicated carry is the coldest thing here and the first a squeeze drops.
  //
  // Which is still not enough on its own, because the sort's PRIMARY key can
  // separate two duplicates before the serve stamp is ever consulted. A mixed
  // carry holding one still-uncovered row beside a freshly covered one earns
  // warmth from the row the reader is looking at, so it can legitimately
  // outrank the newer span holding the other - and then claims both ids and
  // eliminates its own fresher owner. Warmth earned by a DIFFERENT row is not
  // evidence about this one.
  //
  // So ownership is read per row, and as a reason to CONTRIBUTE rather than as
  // a veto. The distinction is the whole safety argument: a veto ("skip a span
  // that owns nothing freshest") would drop the staler copy of a row whose
  // owner is then squeezed out by the budget below, losing the row outright,
  // where today it survives. Contributing only ever admits more, and the
  // budget still bounds the total.
  const ownerOf = staleRowOwners(after, candidates);
  const drawsReported =
    after.visibleOrdinals === null
      ? (): boolean => false
      : staleSpanVisibleIn(after, candidates, after.visibleOrdinals);
  // A prefix can occupy the old seat before naming the moved row. Protect
  // what the list actually drew independently of the current read request.
  const screen = displayedIds(after);
  const drawsViewport = (span: HydratedSpan): boolean =>
    drawsReported(span) ||
    (screen !== null &&
      span.rowIds.some((id) => screen.has(id) && ownerOf.get(id) === span));
  const coveredRowIds = new Set<string>();
  const carried: HydratedSpan[] = [];
  // The stale charge is stale-EXCLUSIVE: a record the surviving fresh tier
  // references is already inside `liveBytes` (the fresh term), and a record an
  // already-admitted carry charged is one ledger entry however many carries
  // reference it - the aliasing double-charge is resolved here by the same
  // dedupe the ledger gives everything else. Structural bytes stay per span.
  const chargedIds = referencedRecordIds([after.spans]);
  const incrementalCharge = (span: HydratedSpan): number => {
    let increment = span.contextBytes;
    for (const id of span.messageIds) {
      if (chargedIds.messageIds.has(id)) continue;
      increment += after.records.messages.get(id)?.bytes ?? 0;
    }
    for (const id of span.eventIds) {
      if (chargedIds.eventIds.has(id)) continue;
      increment += after.records.events.get(id)?.bytes ?? 0;
    }
    return increment;
  };
  const commitCharge = (span: HydratedSpan): void => {
    for (const id of span.messageIds) chargedIds.messageIds.add(id);
    for (const id of span.eventIds) chargedIds.eventIds.add(id);
  };
  let bytes = liveBytes;
  for (const span of sorted) {
    const uncovered = (rowId: string): boolean =>
      rowId === "" || !coveredRowIds.has(rowId) || ownerOf.get(rowId) === span;
    // Coverage BEFORE the budget, so "the warmest contributing span" is the
    // one admitted below rather than whichever duplicate sorted first.
    //
    // A carry DRAWING the viewport contributes whatever the coverage test
    // says, because visibility protects against both ways a span is dropped
    // here and not only the budget one below. That matters for an UNNAMED row,
    // where ownership and seating can disagree: `staleRowOwners` names the
    // freshest serve, but `seatStaleRows` falls back to each carry's OWN old
    // ordinal, so the owner can be unable to seat (its hole already filled)
    // while an older duplicate at a different ordinal still draws. Rejecting
    // that older span on ownership discards the only copy on screen.
    // `staleSpanVisibleIn` already draws the distinction the right way - it
    // applies ownership on the named branch and not the unnamed one - so
    // deferring to it here is what keeps the two functions telling one story.
    if (!span.rowIds.some(uncovered) && !drawsViewport(span)) continue;
    // EVERY carry drawing the viewport is exempt, not just the first one
    // admitted. `carried.length > 0` alone made the exemption positional: a
    // reader whose viewport crosses two carries had the second dropped, and
    // because `applyRangeResponse` rebalances the tier BEFORE
    // `evictTranscriptWindowToBudget` frees the cold fresh spans, the drop was
    // decided against a fresh tier that was only transiently over budget and
    // was never reconsidered once capacity returned. Its rows flash back to
    // placeholders until a refetch lands, which is the loss this tier exists
    // to prevent.
    //
    // Explicit, not warmth. Warmth is one scalar that a viewport report and a
    // streamed rewrite both write, so it cannot say which of those it is
    // recording - see {@link TranscriptWindow.visibleOrdinals}.
    const increment = incrementalCharge(span);
    if (
      carried.length > 0 &&
      bytes + increment > TRANSCRIPT_WINDOW_MAX_BYTES &&
      !drawsViewport(span)
    ) {
      continue;
    }
    for (const rowId of span.rowIds) {
      if (rowId !== "") coveredRowIds.add(rowId);
    }
    carried.push(span);
    commitCharge(span);
    bytes += increment;
  }
  // Selected by warmth, STORED in ordinal order. `staleSpans` is read on the
  // per-token path (`hydratedRecords` merges it with the fresh tier in
  // transcript order), so the ordering cost is paid once here - at a rebase,
  // void, or demotion - never per delta.
  return carried.sort((left, right) => left.fromOrdinal - right.fromOrdinal);
}

/**
 * Drop every stale span whose rows a FRESH span now fully covers.
 *
 * Runs after each seat. Coverage is judged by row id rather than ordinal
 * because that is the axis a stale span is consumed on - an ordinal
 * comparison would compare two different coordinate spaces.
 *
 * "Covered" therefore means SERVED or PROVEN GONE, not served alone. A
 * complete replacement skeleton is authority on which rows exist, so a stale
 * row it does not name is deleted rather than pending, and no future serve can
 * ever cover it. Counting it as uncovered pins a mixed span - one naming both
 * surviving and deleted rows, which {@link retireUnnamedStaleSpans} keeps
 * precisely because it names a survivor - in the tier permanently: it holds
 * shared budget and keeps obsolete records in {@link hydratedRecords} while
 * the row merger never draws them.
 *
 * A row still carrying the unverified-identity marker settles on the same
 * axis, and only there: until the replacement skeleton completes nothing has
 * spoken about it, so it keeps its span; once the skeleton completes it can
 * never be named, so it is gone like any other unnamed row. Both halves are
 * load-bearing. The snapshot tail is where the marker comes from (see
 * {@link tailRowIdsFor}) AND where the ACTIVE turn's row lives, so retiring on
 * absence alone would destroy the only copy of a streaming body at the next
 * seat - the loss this tier exists to prevent. Treating it as permanently
 * unproven instead would pin any span that mixes a marker with a survivor for
 * the rest of the session, which is the very defect the paragraph above fixes.
 */
function retireCoveredStaleSpans(window: TranscriptWindow): TranscriptWindow {
  if (window.staleSpans.length === 0) return window;
  const fresh = freshDrawnRowIds(window.spans);
  const named = window.skeletonComplete
    ? skeletonOrdinalByRowId(window.skeleton)
    : null;
  const awaiting = named && heldThroughSplit(window, named);
  const uncovered = window.staleSpans.filter((span) =>
    span.rowIds.some((rowId) =>
      rowId === ""
        ? named === null
        : !fresh.has(rowId) &&
          (named === null || named.has(rowId) || awaiting?.(rowId)),
    ),
  );
  // Rebalanced against the bytes the fresh spans NOW hold, not only bounded
  // at the carry: every seat that grows the fresh tier shrinks the stale
  // tier's headroom, so the shared budget keeps holding as hydration
  // proceeds rather than only at the rebase that created the carry.
  const bounded = boundedStaleSpans(window, uncovered, window.hydratedBytes);
  const unchanged =
    bounded.length === window.staleSpans.length &&
    bounded.every((span) => window.staleSpans.includes(span));
  return unchanged
    ? window
    : pruneUnreferencedRecords({ ...window, staleSpans: bounded });
}

/**
 * The complete record membership of every turn a serve is authority on.
 *
 * A row the host serves COMPLETE (not in `incompleteRowIds`) comes with every
 * record of its turn - `rowRecordIds` hands an assistant slice the whole turn's
 * `messageIds`, and the host marks the row incomplete when any of them is
 * missing from its lookup. So for each turn one of those rows belongs to, the
 * served assistant records ARE the turn: a record of that turn the serve does
 * not carry is one the host no longer holds.
 *
 * Keyed by turn key, valued by the served assistant record ids. Turns reached
 * only through an incomplete row are absent, because an incomplete serve says
 * nothing about what the turn does not contain.
 */
function servedTurnMembership(
  rowIds: readonly string[],
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const membership = new Map<string, Set<string>>();
  for (const turnKey of assistantTurnKeysForServedRows(
    rowIds,
    messages,
    events,
  )) {
    membership.set(turnKey, new Set());
  }
  if (membership.size === 0) return membership;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    membership.get(assistantTurnKey(message))?.add(message.messageId);
  }
  return membership;
}

/**
 * Drop the records of a served turn that the serve proves gone.
 *
 * ## The gap this closes
 *
 * A steer that lands before the model has written anything makes the host
 * COLLAPSE the turn's original assistant row and continue the turn in a row
 * under a fresh `messageId` (`chat-session-manager.ts`, the steered user
 * split). Nothing on the wire retracts the original: the snapshot that follows
 * describes rows, and the original had already been served to this client
 * under the provisional live row it occupied. It then sits in the ledger with
 * the turn's `turnId`, receives the deltas routed to the turn while it is the
 * last record carrying that id, and is carried into the stale tier by the next
 * rebase.
 *
 * {@link retireCoveredStaleSpans} cannot reach it. That pass keeps a span for
 * its surviving rows, and a carry that mixes the collapsed row with rows the
 * fresh tier has not re-served yet is kept whole - records and all. Meanwhile
 * {@link hydratedRecords} merges the stale tier into `messages`, the renderer
 * folds every record sharing a `turnId` into one turn, the steer block splits
 * the merged list, and the turn's real content lands in a `part:1` row the
 * skeleton never names. Once the real record is span-seated and no longer
 * live-backed, the row merger drops that row, and the turn renders as its
 * collapsed prefix alone: no final text, no answered interview.
 *
 * ## Why membership, and not "a newer record with the same turn id"
 *
 * A non-empty original row legitimately survives a split as the turn's prefix
 * (the host keeps a row the model wrote to), so two records per turn is a
 * valid shape and record age proves nothing. The skeleton cannot arbitrate
 * either: it carries row ids, never record ids. What CAN decide is a complete
 * serve of the turn - see {@link servedTurnMembership} - which lists exactly
 * the records the host still holds for it. A record of that turn the client
 * holds outside the fresh tier, and the serve does not list, is retired.
 *
 * ## Scope
 *
 * - Only records the FRESH tier does not reference. A fresh reference is a
 *   serve too, and the two agree by construction.
 * - Protect the active turn and turns written after the range was requested.
 *   A late reply can predate a continuation record even after its turn ends.
 *   A current reply can confirm settled membership.
 * - Stale-span references and unplaced live records alike: the host pushes a
 *   record whole before the index places it, and a collapsed row can be held
 *   in either home.
 *
 * Runs after {@link retireCoveredStaleSpans}, on both seat paths (a range and
 * the snapshot tail), because those are the only two places a complete serve
 * enters the window.
 */
function reconcileServedTurnMembership(
  window: TranscriptWindow,
  membership: ReadonlyMap<string, ReadonlySet<string>>,
  heldAuthority: HeldBodyAuthority,
  retainedLiveInterviews: ReadonlySet<string> | undefined,
): TranscriptWindow {
  if (membership.size === 0) return window;
  if (window.staleSpans.length === 0 && window.liveMessages.length === 0) {
    return window;
  }
  const freshReferenced = referencedRecordIds([window.spans]).messageIds;
  const retired = (message: OpenMessage): boolean => {
    if (message.role !== "assistant") return false;
    if (freshReferenced.has(message.messageId)) return false;
    const turnKey = assistantTurnKey(message);
    if (hasHeldTurnAuthority(heldAuthority, turnKey)) return false;
    const served = membership.get(turnKey);
    // A served turn with no served record is not evidence of an empty turn -
    // a complete assistant row always carries at least the record it
    // projects from - so it decides nothing rather than everything.
    if (served === undefined || served.size === 0) return false;
    return !served.has(message.messageId);
  };
  let changed = false;
  const staleSpans = window.staleSpans.map((span) => {
    const messageIds = span.messageIds.filter((messageId) => {
      const entry = window.records.messages.get(messageId);
      return entry === undefined || !retired(entry.record);
    });
    if (messageIds.length === span.messageIds.length) return span;
    changed = true;
    return { ...span, messageIds };
  });
  const liveMessages = window.liveMessages.filter(
    (message) =>
      retainedLiveInterviews?.has(message.messageId) === true ||
      !retired(message),
  );
  if (liveMessages.length !== window.liveMessages.length) changed = true;
  if (!changed) return window;
  // A membership change on both tiers. The ledger releases what no span
  // references any more (and bumps the revision the row-backing memos key
  // on); the charge is re-derived because the live tail is a term of it.
  const pruned = pruneUnreferencedRecords({
    ...window,
    staleSpans,
    liveMessages,
  });
  return {
    ...pruned,
    hydratedBytes: chargedWindowBytes(
      pruned.records,
      pruned.spans,
      liveMessages,
      pruned.liveEvents,
    ),
  };
}

function retainSiblingAuthorityAt(
  window: TranscriptWindow,
  input: { readonly epoch: number; readonly rowCount: number },
): Pick<
  TranscriptWindow,
  "retainedAssistantSiblings" | "untrackedRetainedSiblingRows"
> {
  const sameIndexEpoch = input.epoch === window.epoch && input.rowCount > 0;
  return {
    retainedAssistantSiblings: sameIndexEpoch
      ? window.retainedAssistantSiblings
      : new Map(),
    untrackedRetainedSiblingRows: sameIndexEpoch
      ? window.untrackedRetainedSiblingRows
      : new Set(),
  };
}

/**
 * The window a frame has just proved unusable: void, at the frame's own
 * coordinates.
 *
 * Every caller has established the same thing by a different route - the host
 * declared the index invalid, or the client detected a loss the host does not
 * know about - and the remedy is identical, because there is only one: a
 * `resnapshot`. The frame's `epoch`, `rowCount` and `indexRevision` are adopted
 * rather than the held ones so the recovery ledger's resnapshot entry is keyed
 * on the space the client is being moved INTO, which is the space its next
 * request has to be framed against.
 */
function voidedTranscriptWindow(
  previous: TranscriptWindow,
  input: {
    readonly epoch: number;
    readonly rowCount: number;
    readonly indexRevision: number;
  },
): TranscriptWindow {
  const window =
    input.rowCount > 0 && input.epoch !== previous.epoch
      ? carryIndexedSends(previous)
      : previous;
  const liveMessages = window.liveMessages.filter(
    (message) =>
      input.rowCount > 0 &&
      (message.role === "user" ||
        isTransientLiveAssistantMessageId(message.messageId)),
  );
  const liveEvents = input.rowCount > 0 ? window.liveEvents : [];
  const carriedStaleSpans = input.rowCount > 0 ? staleCarrySpans(window) : [];
  const records = retainLedgerForSpans(window.records, carriedStaleSpans);
  return finishIndexTransition(previous, {
    ...emptyTranscriptWindow(),
    ...scopeForRows(window, input.rowCount),
    focused: window.focused,
    outsideView: window.outsideView,
    exchangePeers: window.exchangePeers,
    epoch: input.epoch,
    rowCount: input.rowCount,
    indexRevision: input.indexRevision,
    // `reindexed` is the middle frame of the held-subscriber completion
    // handoff: the rebasing snapshot has already frozen the assistant, while
    // the replacement skeleton/range have not arrived yet. The stand-in owns
    // no ordinal, so retain it across this void just as the snapshot rebase
    // does. A zero-row authority drops it immediately; otherwise the complete
    // replacement skeleton or durable range retires it.
    liveMessages,
    // A second reset does not make a provisional message newer than the
    // suffix already shown after it.
    snapshotProvisionalMessageIds: window.snapshotProvisionalMessageIds.filter(
      (id) => liveMessages.some((message) => message.messageId === id),
    ),
    // Live EVENTS travel with them, under the rule
    // {@link provisionalLiveEventsForSnapshot} already states for this same
    // question: an INVALIDATING transition retains what the client holds live.
    // A void is the most invalidating one there is - it sets `invalidated`
    // itself - and it was the only path answering differently, so a setup
    // card, a forked-chat link or a stopped-turn row that had arrived live and
    // owned no ordinal yet was discarded here and stayed gone until the
    // replacement index named it. Gated on `rowCount` for the same reason the
    // records are: a zero-row authority says those rows no longer exist.
    liveEvents,
    hydratedBytes: recordsByteLength(liveMessages, liveEvents),
    // The discarded bodies stay renderable while the replacement index
    // streams in - see {@link TranscriptWindow.staleSpans}. A zero-row
    // authority means the rows themselves are gone, so nothing is carried.
    // The ledger entries the carry references travel with it, deferred debt
    // included - see {@link retainLedgerForSpans}.
    staleSpans: carriedStaleSpans,
    // The row identities stay displayable the same way - see the field.
    ...displayCarryAcrossVoid(window, input.rowCount, records),
    records,
    ...retainSiblingAuthorityAt(previous, input),
    unsettledByteMessageIds: window.unsettledByteMessageIds.filter((id) =>
      records.messages.has(id),
    ),
    invalidated: true,
    // The reader has not moved because the index was replaced, and the carry
    // they are looking at is bounded before any new report can arrive. See the
    // field.
    visibleOrdinals: window.visibleOrdinals,
    epochStartedAfter: lastClockBeforeEpoch(window, input.epoch),
    clock: window.clock + 1,
  });
}

/**
 * Retain the display index through consecutive interruptions. A replacement
 * prefix can stop thousands of rows before the reader. It cannot supply keys
 * for those rows even though their records still live in the ledger.
 *
 * Both such folds call it - {@link voidedTranscriptWindow} and the rebase in
 * {@link applyWindowedSnapshot} - because the host's frames for one epoch bump
 * can land in either order, and the second must not lose what the first kept.
 */
function displayCarryAcrossVoid(
  window: TranscriptWindow,
  rowCount: number,
  records: RecordLedger,
): Pick<TranscriptWindow, "carriedSkeleton" | "interruptedSendOrdinals"> {
  if (rowCount === 0)
    return { carriedSkeleton: [], interruptedSendOrdinals: null };
  const carriedSkeleton =
    window.skeletonComplete || window.carriedSkeleton.length === 0
      ? window.skeleton
      : window.carriedSkeleton;
  if (window.skeletonComplete || records.messages.size === 0)
    return { carriedSkeleton, interruptedSendOrdinals: null };

  // A replacement may be interrupted before its prefix reaches a send.
  // Keep only seats belonging to records we still hold. A later inline
  // tail can place a row even before the first skeleton chunk arrives.
  let interruptedSendOrdinals: Map<string, InterruptedSeat> | null = null;
  const current = skeletonOrdinalByRowId(carriedSkeleton);
  const turns = new Set<string>();
  for (const { record } of records.messages.values()) {
    if (record.role === "assistant") turns.add(assistantTurnKey(record));
  }
  const remember = (id: string, seat: InterruptedSeat): void => {
    if (current.has(id)) return;
    const key = assistantRowTurnKey(id);
    if (
      records.messages.get(id)?.record.role !== "user" &&
      (key === null || !turns.has(key) || id === assistantRowId(key))
    )
      return;
    interruptedSendOrdinals ??= new Map();
    interruptedSendOrdinals.set(id, seat);
  };
  if (window.interruptedSendOrdinals !== null) {
    for (const [id, seat] of window.interruptedSendOrdinals) remember(id, seat);
  }
  const interrupted =
    carriedSkeleton === window.carriedSkeleton
      ? window.skeleton
      : window.carriedSkeleton;
  if (interrupted.length > 0) {
    for (const [id, ordinal] of skeletonOrdinalByRowId(interrupted)) {
      remember(id, {
        ordinal,
        createdAt: interrupted[ordinal]?.createdAt ?? null,
      });
    }
  }
  for (const span of window.spans) {
    span.rowIds.forEach((id, offset) =>
      remember(id, { ordinal: span.fromOrdinal + offset, createdAt: null }),
    );
  }
  return { carriedSkeleton, interruptedSendOrdinals };
}

/**
 * The all-invalidating fold: void at the frame's coordinates - or, for a
 * frame that merely REPEATS the void this window already is, the same window
 * by identity.
 *
 * Voiding an already-void window is IDEMPOTENT, never frame-dropping. A
 * same-epoch `reindexed` at an unchanged `rowCount` is legitimate repeat
 * authority - `withholdOversizedWindowedSnapshot` emits up to three per epoch
 * and the oversized-delta fallback and aux-only rebroadcast both re-announce
 * at the current epoch - so dropping such a frame would wedge the client (the
 * host records the index as held and suppresses further deltas), while
 * re-voiding rebuilds the carry and discards every cache keyed on window
 * identity once per repeat. Returning the SAME window is the whole point:
 * `projectedRowCache` and the backing lookups survive, and the bounded stale
 * carry is not re-bounded.
 *
 * Two exclusions, each load-bearing. A moved `rowCount` is ADVANCED
 * authority, not a repeat - the void must adopt it. And a NEWER epoch is never
 * a repeat, whatever else matches. The frame's `indexRevision` is deliberately
 * not compared - the first void armed `indexRevisionRebuilding`, in which
 * state the two counters may not be the same counter, and every consumer
 * refuses that comparison. Pending byte measurements USED to be a third
 * exclusion, when the full void's carry settled eagerly and a no-op would
 * silently skip that work; the ledger carries the debt through the void
 * intact (`unsettledByteMessageIds` and the entries both survive), so a
 * repeat with pending measurements skips nothing and is safely idempotent.
 *
 * Scoped to the all-invalidating frame deliberately: the revision-gap and
 * append-base voids stay unconditional - those frames are loss EVIDENCE, not
 * repeat authority, and their adopted coordinates are the news.
 */
function idempotentlyVoidedTranscriptWindow(
  window: TranscriptWindow,
  input: {
    readonly epoch: number;
    readonly rowCount: number;
    readonly indexRevision: number;
  },
): TranscriptWindow {
  const repeat =
    window.invalidated &&
    input.epoch === window.epoch &&
    input.rowCount === window.rowCount;
  return repeat ? window : voidedTranscriptWindow(window, input);
}

/**
 * Apply an `indexChanged` delta.
 *
 * The three cases are what the client can actually do to its row set, and each
 * costs something different:
 *
 * - `appended` shifts no existing ordinal, so nothing held is invalidated.
 * - `updated` rewrites rows in place. The named rows' bodies are stale and
 *   must go - see {@link dropSpansForUpdatedOrdinals} for why the whole
 *   containing span goes with them.
 * - `reindexed` moves rows, so every ordinal after the change names a
 *   different row. The client cannot repair that from a delta and must
 *   re-request; this only marks it.
 *
 * Applied as ONE atomic frame. Within a frame the members' ordinals are
 * disjoint by construction, so order between them does not matter - but
 * splitting a frame's changes across two applications would leave a skeleton
 * whose LENGTH already equals `rowCount` and which is wrong at one entry.
 *
 * ## An epoch MISMATCH is two findings, and only one of them is a straggler
 *
 * `appended` and `updated` deliberately retain the epoch, because neither
 * renumbers an ordinal - so a frame whose epoch differs from this window's is
 * always evidence of something. Which thing depends on the DIRECTION, and
 * collapsing the two into one `!==` was a silent data-loss bug.
 *
 * An epoch BELOW this window's is a space the client has already left. Its
 * ordinals were renumbered by the very change that moved this window on, so
 * nothing in it can be applied and nothing about it is news. Dropped.
 *
 * An epoch ABOVE it is a space the client has never REACHED, which is only
 * possible if the frame that would have carried it here - the snapshot at the
 * head of that broadcast, or the `reindexed` beside it - was lost. The pump
 * keeps drop-and-continue for a flaky socket write, so that is an ordinary
 * outcome and not a broken stream. Dropping it silently is the worst available
 * answer: the host has already recorded this index as HELD by this client
 * (`reconcileWindowedIndex` updates its per-subscriber state on emit, not on
 * delivery), so it will send only deltas from here on, every one of them
 * stamped with an epoch this client discards. Nothing re-requests anything -
 * the skeleton is complete, so the completion watchdog is disarmed - and after
 * a history mutation the chat is typically IDLE, so there is no later broadcast
 * whose snapshot would repair it. The transcript then renders the superseded
 * coordinate space for the life of the connection.
 *
 * So a newer epoch is handled exactly as `reindexed` is: void the index and let
 * {@link voidedTranscriptWindow}'s adopted coordinates drive one resnapshot.
 * That is not a coincidence of implementation - a newer epoch means a
 * `reindexed` happened and this client did not see it, so it IS the reindexed
 * case, learned late.
 */
export function applyIndexChange(
  window: TranscriptWindow,
  input: {
    readonly epoch: number;
    readonly rowCount: number;
    readonly indexRevision: number;
    readonly changes: readonly ChatIndexChange[];
    /**
     * The turn currently streaming, if any - the store's `activeTurn`. It
     * decides what an `updated` row's rewrite reaches (see
     * {@link RewrittenRows}); its skeleton entry is folded either way.
     */
    readonly activeTurnId: string | null;
  },
): TranscriptWindow {
  // Before the change kinds are even read: a straggler's `reindexed` describes
  // a space this window has left, and acting on it would wipe a live window and
  // rewind it onto dead coordinates.
  if (input.epoch < window.epoch) return window;
  const invalidated = bodyInvalidatingOrdinals(input.changes);
  if (invalidated === "all" || input.epoch > window.epoch) {
    return idempotentlyVoidedTranscriptWindow(window, input);
  }

  // Is this frame NEWS - and if so, is it the NEXT news? Revisions are
  // consecutive within an epoch, so anything but the immediate successor means
  // a frame this client never received - and for an `updated`-only frame that
  // is the difference between noticing and rendering a superseded body until
  // the connection drops.
  //
  // A revision that is not GREATER is a duplicate or a reordered straggler
  // rather than a gap: applying it again is what the atomic-frame rule already
  // forbids, so it is dropped rather than treated as loss.
  //
  // This runs BEFORE the append-count check below: the count is a consistency
  // claim ABOUT a frame's changes, so it is only asked of a frame this window
  // has not already seen - a duplicate or straggler is dropped on its
  // revision alone, never re-judged for loss.
  //
  // Both readings compare against a counter this window is assumed to share
  // with the sender, so both are suspended for exactly one frame after a
  // rebuild boundary - the delta path reaches that boundary whenever a delta
  // arrives before the next aux snapshot does, which is ordinary. See
  // {@link TranscriptWindow.indexRevisionRebuilding}. While suspended the count
  // check below is the only detector left, which is why it is not folded into
  // this block.
  if (!window.indexRevisionRebuilding) {
    if (input.indexRevision <= window.indexRevision) return window;
    if (input.indexRevision !== window.indexRevision + 1) {
      return voidedTranscriptWindow(window, input);
    }
  }

  // A frame can be LOST without the stream dying: the host's pump surfaces a
  // deterministic send failure as fatal, but keeps drop-and-continue for a
  // flaky socket write. So `rowCount` can grow by more than the entries that
  // reached this client.
  //
  // Seating the survivors from the stale `rowCount` would put them at the
  // MISSING frame's ordinals: the wrong entry lands at a real ordinal, the
  // ordinals those rows actually occupy stay holes, and nothing later repairs
  // either - every identity check against them rejects a valid range forever.
  // `skeletonComplete` merely goes false, which requests no repair.
  //
  // The count is the whole detector for that, because `appended` is the only
  // member that moves `rowCount` and it always appends contiguously at the end.
  //
  // The baseline is the FRAME's own pre-delta count, never this window's. The
  // two disagree on every append republish: the host's broadcast emits the
  // bounded snapshot FIRST - stamped with the post-append `rowCount` but the
  // subscriber's pre-delta `indexRevision` (see `applyWindowedSnapshot`'s
  // straggler doc for why that pair is the contract) - and the delta for that
  // same append lands on a window whose `rowCount` already includes it. Read
  // against `window.rowCount`, every such delta has the `0 !== appendedRows`
  // signature of a lost frame, so the whole transcript voids and resnapshots
  // once per append for the life of the turn. The frame is self-consistent:
  // its entries occupy exactly `[rowCount - appendedRows, rowCount)`, so a
  // genuine loss is a BASE the window has not reached - a hole no entry in
  // this frame fills - and an overlap is just the snapshot having run ahead,
  // re-seating entries the count already covers (idempotently: the entries are
  // the host's current truth for those ordinals either way).
  const appendedRows = input.changes.reduce(
    (total, change) =>
      change.type === "appended" ? total + change.entries.length : total,
    0,
  );
  const appendBase = input.rowCount - appendedRows;
  if (appendBase > window.rowCount) {
    return voidedTranscriptWindow(window, input);
  }

  const skeleton = [...window.skeleton];
  // Appended entries are seated at the ordinals they NAME - which begin at the
  // frame's own pre-delta `rowCount` (`appendBase`) - and never at
  // `skeleton.length`. The skeleton is deliberately sparse while its chunks
  // are still streaming: its length is then "one past the highest ordinal
  // delivered so far", which is BELOW `rowCount`. Appending by length in that
  // window seats the new tail rows over ordinals whose real entries have not
  // arrived yet, so every identity check against those ordinals rejects a
  // valid range or drops a held span, while the ordinals the rows actually
  // occupy stay holes forever. `window.rowCount` is wrong for the other
  // reason: on the snapshot-ran-ahead interleave above it already counts the
  // rows this delta delivers, and seating from it would shift every entry one
  // past its real ordinal.
  const ahead = pendingRecordParts(window, input.indexRevision);
  const { appendCursor, namesNewRow } = seatIndexChanges(
    window,
    skeleton,
    input.changes,
    { appendBase, ahead },
  );
  if (!namesNewRow) reuseOrdinals(window.skeleton, skeleton);
  // How far the skeleton STREAM has contiguously reached once this frame is
  // folded in.
  //
  // An `appended` delta seats its entries at the end and is part of the same
  // delivery, so a prefix that had caught up to where this append BEGINS
  // follows `rowCount` rather than being left behind - otherwise the next
  // stream-completeness question would report a gap the delta itself just
  // filled. `appendCursor` is where the appends stopped.
  //
  // Measured against `appendBase` for the same reason the loss check above is.
  // On the append republish the snapshot has already carried `window.rowCount`
  // past this prefix, so an equality against it can never hold again and the
  // prefix freezes at the pre-append count for the rest of the epoch. The two
  // agree on every frame the snapshot has NOT run ahead of.
  const coveredThrough =
    window.skeletonStreamCoveredThrough === appendBase
      ? Math.max(appendCursor, input.rowCount)
      : window.skeletonStreamCoveredThrough;
  const next = retireCarriedSkeleton({
    ...window,
    emptyPendingTail:
      input.rowCount === window.rowCount &&
      !invalidated.includes(window.rowCount - 1)
        ? window.emptyPendingTail
        : undefined,
    skeleton,
    skeletonRevision: window.skeletonRevision + (namesNewRow ? 1 : 0),
    rowCount: input.rowCount,
    indexRevision: input.indexRevision,
    // Spent: this delta's revision is now the baseline the next one is
    // compared against, whether it was adopted under the boundary or earned by
    // being the immediate successor.
    indexRevisionRebuilding: false,
    unavailableRowIds: [],
    unavailableRowOrdinals: [],
    unavailableRowProofWithheld: new Map(),
    // Whether the client holds a COMPLETE index once this frame is folded in,
    // re-derived from the two conditions {@link applySkeletonChunk} uses - and
    // deliberately NOT gated on the completeness this window arrived with.
    //
    // That gate was a third rule for the same question, and the append
    // republish is where it bites: the snapshot lands first at a `rowCount`
    // whose last ordinals only the delta behind it fills, so it correctly
    // declares the skeleton short - and a delta that then fills exactly those
    // ordinals could never say otherwise. Sticky-false completeness is not
    // inert: `chunkedDeliveryIncomplete()` reads it, so the completion
    // watchdog reads every healthy append as a stalled skeleton stream and
    // spends its whole per-epoch restream budget on resnapshots that repair
    // nothing.
    //
    // Both conditions are kept because they catch different losses. The PREFIX
    // catches a delivery that never arrived - a dropped chunk, or an append
    // frame the snapshot got ahead of - and is what still keeps a genuinely
    // short skeleton from reading as complete here. The SCAN catches a hole
    // from any other cause: the skeleton is sparse, so an append that seats
    // entries at `rowCount` can extend the array to exactly the new length
    // while an interior ordinal stays a hole, and a length test reads that as
    // complete.
    skeletonComplete: coversEveryOrdinal(
      skeleton,
      input.rowCount,
      coveredThrough,
    ),
    skeletonStreamCoveredThrough: coveredThrough,
    clock: window.clock + 1,
  });
  if (window.turns)
    return finishIndexTransition(window, {
      ...next,
      recordParts: ahead,
    });
  // This delta is the first authority to name the ordinals it just appended, so
  // it owes them the identity resolution a skeleton chunk owes its own - and it
  // is the LAST authority that will ever reach them, because the skeleton
  // stream that would otherwise adopt them finished before these rows existed.
  //
  // A tail seated positionally holds the empty string at exactly those
  // ordinals (a host that sends no `tail.rowIds`; see {@link tailRowIdsFor}).
  // Left unadopted, `transcriptListRows` finds no model named `""`, suppresses
  // the ordinal, and then drops the real model as one the skeleton has already
  // placed - so a row this client HOLDS renders nowhere until the next
  // snapshot re-seats the tail.
  const fenced = notePositionalIndexUpdates(next, window, invalidated);
  const reconciled =
    appendCursor > appendBase
      ? reconcileSpansWithSkeleton(fenced, appendBase, appendCursor, undefined)
      : fenced;
  const result = finishIndexedBodySeats(
    reconcileUpdatedBodies(reconciled, {
      changes: withoutClassedOnlyRows(window, input.changes),
      activeTurnId: input.activeTurnId,
    }),
    namesNewRow || !window.skeletonComplete,
  );
  return finishIndexTransition(window, result);
}

/**
 * The `updated` half of a delta's fold, by what each rewritten row is to the
 * turn being streamed (see {@link RewrittenRows}).
 *
 * An echoed slice drops nothing: its deltas have already rewritten the held
 * records in place. A message that joined the turn retires its own row alone.
 * Every other row drops the spans its records reach, widened to the turn BEFORE
 * the reach is computed: the containing-span seed inside the drop is exact only
 * when the rewritten row is hydrated, and a sibling slice holding the same
 * turn's records is the case where it is not. See {@link recordSharingOrdinals}.
 *
 * Whether the window HOLDS the active turn is deliberately not asked here.
 * Unheld is the state each drop re-creates, so gating on it starves the turn's
 * hydration. The store repairs a body that trails a dropped write instead - see
 * `chat-session-store`'s dropped-write mark.
 */
function reconcileUpdatedBodies(
  window: TranscriptWindow,
  input: {
    readonly changes: readonly ChatIndexChange[];
    readonly activeTurnId: string | null;
  },
): TranscriptWindow {
  const { activeTurnId } = input;
  const { echoed, joined, other } = classifyRewrittenRows(
    window,
    input.changes,
    activeTurnId,
  );
  const written =
    activeTurnId === null || echoed.length === 0
      ? window
      : withholdUnavailableProofForTurn(window, activeTurnId);
  const retired = retireRows(written, [
    ...joined,
    ...settledRowsLeftOut(window, input.changes, activeTurnId),
  ]);
  if (other.length === 0) return retired;
  const affected = recordSharingOrdinals(retired, other);
  if (retired.skeletonComplete)
    return dropSpansForUpdatedOrdinals(
      separateRewrittenRows(retired, affected),
      affected,
    );
  // Before the index is complete a hole can also hide a sibling whose
  // range already landed. Retire that span by the same rule as a late read.
  const shares = partialRewriteMatcher(retired, other);
  const held = retired.spans.filter(shares).map((span) => span.fromOrdinal);
  return dropSpansForUpdatedOrdinals(retired, [...affected, ...held]);
}

/**
 * The rows a frame takes out of the Focused view whose turn no longer runs.
 * Their bodies can go, each alone. A running turn's record is still written to,
 * so its rows keep their seat until the turn ends.
 */
function settledRowsLeftOut(
  window: TranscriptWindow,
  changes: readonly ChatIndexChange[],
  activeTurnId: string | null,
): readonly number[] {
  if (window.focused === null) return [];
  return changes.flatMap((change) =>
    change.type === "updated"
      ? change.entries.flatMap(({ ordinal, entry }) =>
          isRowLeftOut(window, ordinal) &&
          (activeTurnId === null ||
            assistantRowTurnKey(entry.rowId) !== activeTurnId)
            ? [ordinal]
            : [],
        )
      : [],
  );
}

/** Whether a current body is seated at this ordinal. */
export function isOrdinalSeated(
  window: TranscriptWindow,
  ordinal: number,
): boolean {
  return window.spans.some(
    (span) => ordinal >= span.fromOrdinal && ordinal < spanEnd(span),
  );
}

/**
 * Move just these rows to the stale tier: they stay drawn and read as gaps, so
 * the planner asks for them again, while the rows beside them keep their seats.
 */
export function retireRows(
  window: TranscriptWindow,
  ordinals: readonly number[],
): TranscriptWindow {
  if (window.turns) return window;
  if (ordinals.length === 0) return window;
  const retired = new Set(ordinals);
  const kept: HydratedSpan[] = [];
  const dropped: HydratedSpan[] = [];
  for (const span of window.spans) {
    partitionSpanRows(
      window,
      span,
      (index) => retired.has(span.fromOrdinal + index),
      { kept, dropped },
    );
  }
  return demoteHydratedSpans(window, kept, dropped);
}

/**
 * A deferred turn can be held entirely in a prefix. The next response
 * may carry only an unrelated message, so retire stale prefix spans by
 * their actual records before merging that response.
 */
export function refreshDeferredTurn(
  window: TranscriptWindow,
  turnId: string,
): TranscriptWindow {
  const belongs = assistantMessageOfTurn(turnId);
  const held: number[] = [];
  for (const span of window.spans) {
    if (
      span.messageIds.some((id) => {
        const entry = window.records.messages.get(id);
        return entry !== undefined && belongs(entry.record);
      })
    )
      held.push(span.fromOrdinal);
  }
  return dropSpansForUpdatedOrdinals(window, held);
}

/**
 * Retire the fresh spans holding `ordinals` into the stale tier so the planner
 * asks for those rows once more - the catch-up behind the streaming-echo
 * exemption.
 *
 * The exemption lets a `range` answer for the active turn's row seat even when
 * the client held no copy of that turn while the answer was in flight. Such an
 * answer was sliced BEFORE writes this client dropped (dropped because nothing
 * held the row to apply them to), so the body it seats can trail the host by
 * exactly those blocks - and nothing re-asks for a row that is hydrated. So the
 * store retires the span here: the body stays renderable from the stale tier,
 * the ordinal reads as a gap again, and the request the planner then sends is
 * sliced after every write the first one missed.
 *
 * Which answers get this treatment is the store's decision and rests on the
 * ANSWER's provenance, never on what happens to be held when it lands - see the
 * dropped-write mark in `chat-session-store`. Seating is also what ends the
 * condition: once any span or the ledger holds the turn's records, later deltas
 * are applied rather than dropped, so no further write goes missing.
 *
 * The same transition a non-echo `updated` performs - deliberately, so this
 * introduces no second way for a span to leave the fresh tier.
 */
export function refreshSeatedRows(
  window: TranscriptWindow,
  ordinals: readonly number[],
): TranscriptWindow {
  return dropSpansForUpdatedOrdinals(
    window,
    recordSharingOrdinals(window, ordinals),
  );
}

/**
 * A Focused snapshot can merge the new tail with its unchanged neighbours before
 * the corresponding update arrives. Separate the rewritten rows first so
 * only their records seed invalidation. If a projection cannot account for
 * every record, keep the span together for the conservative drop.
 */
function separateRewrittenRows(
  window: TranscriptWindow,
  ordinals: readonly number[],
): TranscriptWindow {
  if (window.focused === null) return window;
  const changed = new Set(ordinals);
  const spans = window.spans.flatMap((span) => {
    if (
      span.rowIds.length < 2 ||
      !ordinals.some(
        (ordinal) => ordinal >= span.fromOrdinal && ordinal < spanEnd(span),
      )
    )
      return [span];
    return (
      provedSpanRuns(window, span, (index) =>
        changed.has(span.fromOrdinal + index),
      ) ?? [span]
    );
  });
  return { ...window, spans };
}

/**
 * A positional serve still owns all its records together. A provider rename
 * can also leave a named row without a matching projection. In either case
 * the original span must be retired as a unit.
 */
function provedSpanRuns(
  window: TranscriptWindow,
  span: HydratedSpan,
  changedAt: (index: number) => boolean,
): HydratedSpan[] | null {
  if (
    span.positionalServesByOrdinal ||
    span.pendingSetupServesByOrdinal ||
    span.rowIds.includes("")
  )
    return null;
  const runs: HydratedSpan[] = [];
  const projected = splitRetainedBodySpan(window, span, changedAt, (run) =>
    runs.push(run),
  );
  if (!projected) return null;
  const ids = referencedRecordIds([runs]);
  return ids.messageIds.size === span.messageIds.length &&
    ids.eventIds.size === span.eventIds.length
    ? runs
    : null;
}

/**
 * Drop each affected span and any other span sharing its records.
 *
 * ## Geometry alone is not enough, and this is where that is paid for
 *
 * A rewritten row's records are held by every span its TURN reaches, and one
 * turn's slices routinely sit in several spans that never merged (see
 * {@link insertSpan}). So the span CONTAINING the changed ordinal is not the
 * only one that can hold what changed: a reader parked on an earlier slice of
 * the same turn keeps a copy in a span this ordinal never touches. Left behind,
 * it is the only copy once the containing span goes - it renders the
 * pre-update body, and its rows are covered, so the planner sees no gap and
 * nothing ever re-requests them.
 *
 * The reach is therefore computed rather than assumed: the containing spans are
 * found by ordinal, their record ids are collected, and any span holding one of
 * those ids goes with them. It terminates, because the trigger is one `updated`
 * frame rather than a seat. Every dropped span's rows become gaps the planner
 * re-requests, which is the price every other invalidation here pays.
 *
 * ## That seed is exact only while the rewritten row is HYDRATED
 *
 * Read alone it is not enough, and the gap is silent. The record ids come from
 * the spans CONTAINING an updated ordinal - so when the rewritten row has no
 * span, the seed set is empty, nothing is found to share, and a sibling slice
 * of the same turn keeps its stale copy of the very records the host rewrote.
 * That is the case this function was written to fix, arriving by the one route
 * its own geometry cannot see.
 *
 * The caller closes it by widening the ordinals to the turn first
 * ({@link recordSharingOrdinals}), which is a question about the SKELETON and
 * therefore answerable for a row this client has never hydrated. The two steps
 * compose rather than overlap: the widening finds the rows that may share, the
 * seed below finds what they actually hold.
 *
 * The cost lands where it is cheapest: an `updated` almost always names the
 * streaming row at the tail, whose span the next snapshot re-seeds inline.
 */
function dropSpansForUpdatedOrdinals(
  window: TranscriptWindow,
  ordinals: readonly number[],
): TranscriptWindow {
  if (ordinals.length === 0) return window;
  const containsUpdated = (span: HydratedSpan): boolean =>
    ordinals.some(
      (ordinal) => ordinal >= span.fromOrdinal && ordinal < spanEnd(span),
    );
  const staleRecordIds = new Set<string>();
  for (const span of window.spans) {
    if (!containsUpdated(span)) continue;
    for (const id of span.messageIds) staleRecordIds.add(id);
    for (const id of span.eventIds) staleRecordIds.add(id);
  }
  const kept: HydratedSpan[] = [];
  const dropped: HydratedSpan[] = [];
  for (const span of window.spans) {
    if (!containsUpdated(span) && !spanSharesRecord(span, staleRecordIds)) {
      kept.push(span);
    } else {
      dropped.push(span);
    }
  }
  return demoteHydratedSpans(window, kept, dropped);
}

function unassignedSetupEvents(
  span: HydratedSpan,
  events: readonly OpenChatEvent[],
): readonly string[] {
  if (
    span.pendingSetupServesByOrdinal === undefined &&
    !span.rowIds.some(
      (rowId) =>
        rowId.startsWith("setup-card:") && !span.setupEventIdsByRow?.has(rowId),
    )
  ) {
    return [];
  }
  const assigned = new Set<string>();
  for (const ids of span.setupEventIdsByRow?.values() ?? []) {
    for (const id of ids) assigned.add(id);
  }
  return setupEventRecords(events).flatMap((event) =>
    assigned.has(event.eventId) ? [] : [event.eventId],
  );
}

/** Retire changed old bodies without demoting adjacent current seats. */
function finishRetainedBodyRestream(
  window: TranscriptWindow,
): TranscriptWindow {
  const restream = window.retainedBodyRestream;
  if (restream === null || !window.skeletonComplete || window.invalidated) {
    return window;
  }
  const completed = { ...window, retainedBodyRestream: null };
  if (restream.changed.size === 0) return completed;
  const changedOrdinals = [...restream.changed.keys()].sort(
    (left, right) => left - right,
  );
  const kept: HydratedSpan[] = [];
  const dropped: HydratedSpan[] = [];
  let changedIndex = 0;
  for (const span of window.spans) {
    while (
      changedIndex < changedOrdinals.length &&
      changedOrdinals[changedIndex] < span.fromOrdinal
    ) {
      changedIndex += 1;
    }
    if (
      changedIndex === changedOrdinals.length ||
      changedOrdinals[changedIndex] >= spanEnd(span)
    ) {
      kept.push(span);
      continue;
    }
    const changedAt = (index: number) =>
      restream.changed.get(span.fromOrdinal + index) === span.rowIds[index];
    partitionSpanRows(window, span, changedAt, { kept, dropped });
  }
  return demoteHydratedSpans(completed, kept, dropped);
}

/** Sort one span's rows into the tiers, splitting it only when it holds both. */
function partitionSpanRows(
  window: TranscriptWindow,
  span: HydratedSpan,
  changedAt: (index: number) => boolean,
  tiers: { readonly kept: HydratedSpan[]; readonly dropped: HydratedSpan[] },
): void {
  if (!span.rowIds.some((_rowId, index) => changedAt(index))) {
    tiers.kept.push(span);
    return;
  }
  if (span.rowIds.every((_rowId, index) => changedAt(index))) {
    tiers.dropped.push(span);
    return;
  }
  splitRetainedBodySpan(window, span, changedAt, (run, stale) => {
    (stale ? tiers.dropped : tiers.kept).push(run);
  });
}

function splitRetainedBodySpan(
  window: TranscriptWindow,
  span: HydratedSpan,
  changedAt: (index: number) => boolean,
  onRun: (span: HydratedSpan, stale: boolean) => void,
): boolean {
  let projected = true;
  const events = spanEvents(window, span);
  const projections = projectRangeRecordRows(
    spanMessages(window, span),
    events,
  );
  const byRowId = new Map(projections.map((row) => [row.rowId, row]));
  const messageOrder = new Map(span.messageIds.map((id, index) => [id, index]));
  const eventOrder = new Map(span.eventIds.map((id, index) => [id, index]));
  const sharedSetupEvents = unassignedSetupEvents(span, events);
  const unassigned = new Set(sharedSetupEvents);
  const setupEventsByScope = new Map(
    [...new Set(span.pendingSetupServesByOrdinal?.values())].map((scope) => [
      scope,
      scope.eventIds.filter((id) => unassigned.has(id)),
    ]),
  );
  const turnMessageIds = new Map<string, readonly string[]>();
  const turnEventIds = new Map<string, readonly string[]>();
  const noIds: readonly string[] = [];
  const recordsForRow = (
    rowId: string,
    pending: PendingSetupServe | undefined,
  ): RowRecordIds | undefined => {
    if (
      rowId.startsWith("setup-card:") ||
      (rowId === "" && pending !== undefined)
    ) {
      return {
        messageIds: noIds,
        eventIds:
          span.setupEventIdsByRow?.get(rowId) ??
          (pending === undefined
            ? sharedSetupEvents
            : (setupEventsByScope.get(pending) ?? sharedSetupEvents)),
      };
    }
    const source = byRowId.get(rowId)?.source;
    if (source === undefined) return undefined;
    if (source.kind !== "assistant-slice" && source.kind !== "steer") {
      const ids = rowRecordIds(source);
      return {
        messageIds: heldRecordIdsInOrder([ids.messageIds], messageOrder),
        eventIds: heldRecordIdsInOrder([ids.eventIds], eventOrder),
      };
    }
    let messageIds = turnMessageIds.get(source.turnKey);
    if (messageIds === undefined) {
      messageIds = heldRecordIdsInOrder(
        [rowRecordIds(source).messageIds],
        messageOrder,
      );
      turnMessageIds.set(source.turnKey, messageIds);
    }
    if (source.kind === "steer") return { messageIds, eventIds: noIds };
    let eventIds = turnEventIds.get(source.turnKey);
    if (eventIds === undefined) {
      eventIds = heldRecordIdsInOrder([source.decoratingEventIds], eventOrder);
      turnEventIds.set(source.turnKey, eventIds);
    }
    return { messageIds, eventIds };
  };
  const recordsForRun = (
    rowIds: readonly string[],
    positional: HydratedSpan["positionalServesByOrdinal"],
    groups: {
      readonly messages: ReadonlySet<readonly string[]>;
      readonly events: ReadonlySet<readonly string[]>;
    },
  ): Pick<
    HydratedSpan,
    "rowContext" | "contextBytes" | "messageIds" | "eventIds"
  > => {
    // The original records are still candidates when a split precedes naming.
    if (positional !== undefined && rowIds.includes("")) {
      return {
        rowContext: span.rowContext,
        contextBytes: span.contextBytes,
        messageIds: span.messageIds,
        eventIds: span.eventIds,
      };
    }
    const rowContext = Object.fromEntries(
      rowIds.flatMap<[string, TranscriptRowContext]>((rowId) =>
        Object.hasOwn(span.rowContext, rowId)
          ? [[rowId, span.rowContext[rowId]]]
          : [],
      ),
    );
    return {
      rowContext,
      contextBytes: contextByteLength(rowContext),
      messageIds: unionRestreamRecordGroups(groups.messages, messageOrder),
      eventIds: unionRestreamRecordGroups(groups.events, eventOrder),
    };
  };
  let runStart = 0;
  for (let index = 1; index <= span.rowIds.length; index += 1) {
    const stale = changedAt(runStart);
    if (index !== span.rowIds.length && changedAt(index) === stale) continue;
    const rowIds = span.rowIds.slice(runStart, index);
    const messageGroups = new Set<readonly string[]>();
    const eventGroups = new Set<readonly string[]>();
    const pendingSetupServesByOrdinal = new Map<number, PendingSetupServe>();
    for (const [offset, rowId] of rowIds.entries()) {
      const ordinal = span.fromOrdinal + runStart + offset;
      const pending = span.pendingSetupServesByOrdinal?.get(ordinal);
      if (pending !== undefined)
        pendingSetupServesByOrdinal.set(ordinal, pending);
      const records = recordsForRow(rowId, pending);
      if (records === undefined) {
        if (!isRowLeftOut(window, ordinal)) projected = false;
        continue;
      }
      if (records.messageIds.length > 0) messageGroups.add(records.messageIds);
      if (records.eventIds.length > 0) eventGroups.add(records.eventIds);
    }
    const fromOrdinal = span.fromOrdinal + runStart;
    const positionalServesByOrdinal = ordinalEvidenceInRange(
      span.positionalServesByOrdinal,
      fromOrdinal,
      span.fromOrdinal + index,
    );
    const setupEventIdsByRow = selectSetupRows(span.setupEventIdsByRow, rowIds);
    const setupEventMembersByRow = selectSetupRows(
      span.setupEventMembersByRow,
      rowIds,
    );
    const run: HydratedSpan = {
      fromOrdinal,
      positionalServesByOrdinal,
      rowIds,
      ...recordsForRun(rowIds, positionalServesByOrdinal, {
        messages: messageGroups,
        events: eventGroups,
      }),
      pendingSetupServesByOrdinal:
        pendingSetupServesByOrdinal.size === 0
          ? undefined
          : pendingSetupServesByOrdinal,
      ...(setupEventMembersByRow === undefined
        ? {}
        : { setupEventMembersByRow }),
      ...(setupEventIdsByRow === undefined || setupEventIdsByRow.size === 0
        ? {}
        : { setupEventIdsByRow }),
    };
    onRun(run, stale);
    runStart = index;
  }
  return projected;
}

function ordinalEvidenceInRange<T>(
  evidence: ReadonlyMap<number, T> | undefined,
  fromOrdinal: number,
  toOrdinal: number,
): ReadonlyMap<number, T> | undefined {
  if (evidence === undefined) return undefined;
  const held = new Map(
    [...evidence].filter(
      ([ordinal]) => ordinal >= fromOrdinal && ordinal < toOrdinal,
    ),
  );
  return held.size === 0 ? undefined : held;
}

function unionRestreamRecordGroups(
  groups: ReadonlySet<readonly string[]>,
  order: ReadonlyMap<string, number>,
): readonly string[] {
  const ordered = [...groups];
  // An isolated turn's runs share the same dependency arrays.
  return ordered.length === 1
    ? ordered[0]
    : heldRecordIdsInOrder(ordered, order);
}

function heldRecordIdsInOrder(
  groups: readonly (readonly string[])[],
  order: ReadonlyMap<string, number>,
): readonly string[] {
  return dedupeIdsInOrder(groups)
    .flatMap((id) => {
      const index = order.get(id);
      return index === undefined ? [] : [{ id, index }];
    })
    .sort((left, right) => left.index - right.index)
    .map(({ id }) => id);
}

function demoteHydratedSpans(
  window: TranscriptWindow,
  kept: readonly HydratedSpan[],
  dropped: readonly HydratedSpan[],
): TranscriptWindow {
  if (dropped.length === 0) return window;
  const hydratedBytes = chargedWindowBytes(
    window.records,
    kept,
    window.liveMessages,
    window.liveEvents,
  );
  return pruneUnreferencedRecords({
    ...window,
    spans: kept,
    // The dropped bodies keep rendering while the refetch is in flight - a
    // rewrite's brief stale body beats a placeholder flash, and the gap the
    // drop opens still refetches either way. Bounded against the bytes the
    // KEPT spans still hold, so fresh and stale share one budget. See
    // {@link TranscriptWindow.staleSpans}.
    staleSpans: boundedStaleSpans(
      { ...window, spans: kept },
      [...dropped, ...window.staleSpans],
      hydratedBytes,
    ),
    hydratedBytes,
  });
}

/**
 * The window's own copy of a record - the one {@link hydratedRecords} RENDERS.
 *
 * Pre-ledger this had to MIRROR the freshest-span dedupe for a single key -
 * pick the greatest `servedAt` among however many span copies existed - and
 * the mirror was a contract two functions could drift apart on. Single
 * ownership makes the question trivial: the ledger holds the one copy, stale
 * and fresh tiers alike (a copy demoted to stale is the same entry, still
 * rewritten in place while its turn streams), so the render authority and this
 * lookup cannot disagree.
 *
 * Spans outrank live records wholesale - "a live copy never displaces a
 * span's" - so the live set answers only for an id the ledger does not hold.
 * It is a fallback, not a first look.
 */
export function heldMessageCopy(
  window: TranscriptWindow,
  messageId: string,
): OpenMessage | null {
  const entry = window.records.messages.get(messageId);
  if (entry !== undefined) return entry.record;
  for (const message of window.liveMessages) {
    if (message.messageId === messageId) return message;
  }
  return null;
}

/**
 * Does the window hold the active turn's assistant message ANYWHERE - live,
 * fresh span, or stale span?
 *
 * Not a precondition for the streaming-echo exemption - that gate was the
 * starvation loop and is gone. What this answers now is whether a delta the
 * echo reports was APPLIED or DROPPED: the stream rewrites a held copy in
 * place, while a write for a row nothing holds has nowhere to land. So the
 * store reads it to decide whether a dropped write happened at all, and an
 * answer sliced before one owes a catch-up (see `chat-session-store`'s
 * dropped-write mark). Because it counts the stale tier too, one seat is enough
 * to end the condition - a demoted body still receives the deltas that follow.
 *
 * O(records the window holds); the caller gates it on there being an
 * outstanding request at all, so it never runs on the bare per-token path.
 */
export function holdsActiveTurnAssistantMessage(
  window: TranscriptWindow,
  activeTurnId: string | null,
): boolean {
  if (activeTurnId === null) return false;
  if (window.liveMessages.some(assistantMessageOfTurn(activeTurnId))) {
    return true;
  }
  // The ledger IS the span tiers' holdings, fresh and stale alike.
  for (const entry of window.records.messages.values()) {
    if (assistantMessageOfTurn(activeTurnId)(entry.record)) return true;
  }
  return false;
}

/**
 * Will this range answer SEAT the active turn's own assistant records?
 *
 * The question the store asks of an answer that predates a dropped write, and
 * it is about RECORDS rather than ordinals deliberately. A dropped write can
 * only have staled the turn it was written for, so a scrollback answer from the
 * same era is current and must not be re-fetched. Conversely a turn's records
 * are shared by every row it produces - its slices and the steer bubbles
 * between them - so an answer serving any one of those rows carries the stale
 * copy even when the echo named a different ordinal. Matching on the records
 * catches both, where matching on the echoed ordinal catches neither.
 *
 * "Will seat" and not "carries", because {@link applyRangeResponse} can WITHHOLD
 * the very records the raw answer carries: a row the host declared incomplete
 * takes its whole turn's records out of the fold, so an answer that carries the
 * turn and lists one of its rows in `incompleteRowIds` seats none of it. Reading
 * `response.messages` alone there let a mixed answer - one historical row served
 * complete beside an incomplete active row - retire the COMPLETE row and re-ask
 * for it, discarding valid hydration to chase a body the fold had already
 * refused. So the withholding rule is applied here, exactly as the fold applies
 * it, before the records are looked at.
 */
export function rangeSeatsActiveTurn(
  response: OpenChatRangeResponse,
  activeTurnId: string | null,
): boolean {
  if (activeTurnId === null) return false;
  // The fold collects the TURN KEYS of every withheld row and filters by turn,
  // so one incomplete row of the active turn withholds all of it - including
  // the copy a sibling row in the same answer would otherwise have seated.
  for (const rowId of incompleteRowIdsToWithhold(response.incompleteRowIds)) {
    if (assistantRowTurnKey(rowId) === activeTurnId) return false;
  }
  return response.messages.some(assistantMessageOfTurn(activeTurnId));
}

/**
 * A deferred tail can end with just a steer. Its shared assistant
 * records cannot absorb live writes yet, so that served row can itself
 * need repair. Once the snapshot is live, only assistant rows may
 * displace the drawn copy and take on the repair obligation.
 *
 * The ordinals this answer served for the ACTIVE turn's own rows.
 *
 * A range can serve a settled row and the streaming row in one answer. Only the
 * streaming turn's rows are what a write staled, so only they are retired and
 * only they are what a repair request is for - retiring every ordinal the answer
 * happened to carry threw away a complete historical row's hydration, and
 * recording every ordinal as repair work let a later visit to that historical
 * row be charged against the streaming row's repair budget.
 *
 * Sibling slices need no special handling: {@link refreshSeatedRows} widens
 * whatever it is given along the turn's shared records.
 *
 * This reads the answer's row ids, not what the fold will seat, so it also
 * counts a row the fold withholds. That is safe only because withholding is
 * per turn and wholesale: an answer that withholds any row of the active turn
 * fails {@link rangeSeatsActiveTurn}, and nothing downstream of that gate
 * reads these ordinals.
 */
export function activeTurnOrdinalsOf(
  response: OpenChatRangeResponse,
  activeTurnId: string | null,
  deferred: boolean,
): readonly number[] {
  if (activeTurnId === null) return [];
  const ordinals: number[] = [];
  response.rowIds.forEach((rowId, offset) => {
    if (assistantRowTurnKey(rowId) === activeTurnId) {
      ordinals.push(response.fromOrdinal + offset);
    }
  });
  if (!deferred || ordinals.length > 0) return ordinals;
  const steers = new Set<string>();
  for (const message of response.messages) {
    if (
      message.role !== "assistant" ||
      assistantTurnKey(message) !== activeTurnId
    )
      continue;
    for (const block of message.blocks) {
      if (block.type !== "steer") continue;
      steers.add(queueSteerRowId(block.queueItemId));
      steers.add(block.messageId);
    }
  }
  response.rowIds.forEach((rowId, offset) => {
    if (steers.has(rowId)) ordinals.push(response.fromOrdinal + offset);
  });
  return ordinals;
}

/**
 * Did the fold actually INSTALL this answer's copies of the active turn?
 *
 * Seating an answer is not the same as its records reaching the ledger:
 * {@link preferFresherHeldMessages} can substitute a held copy for a served one,
 * and then the window holds the body that was already there. A request's mark
 * dates what the answer could contain and cannot see that - so certifying the
 * turn on the mark alone declared the row current while the copy on screen was
 * the torn one the answer had been sent to replace.
 *
 * So each record must pass two tests. THIS fold seated it: every seat stamps
 * `servedAt` past the clock of the window the answer was applied to, the held
 * object {@link keepEqualHeldCopies} kept included, while a record the fold
 * withheld (its row served incomplete) keeps the older stamp it already had.
 * And what it seated is the served body: the served object, or a held one
 * content-equal to it. A substituted copy that differs is refused.
 */
export function rangeRecordsInstalled(
  before: TranscriptWindow,
  seated: TranscriptWindow,
  messages: readonly OpenMessage[],
  activeTurnId: string | null,
): boolean {
  if (activeTurnId === null) return false;
  const served = messages.filter(assistantMessageOfTurn(activeTurnId));
  if (served.length === 0) return false;
  return served.every((message) => {
    const entry = seated.records.messages.get(message.messageId);
    return (
      entry !== undefined &&
      entry.servedAt > before.clock &&
      jsonValuesEqual(entry.record, message)
    );
  });
}

const assistantMessageOfTurn =
  (turnId: string) =>
  (message: OpenMessage): boolean =>
    message.role === "assistant" && assistantTurnKey(message) === turnId;

export interface InterviewSeatAuthority {
  readonly interviewObservations: readonly RangeInterviewObservation[];
  readonly servedInterviewProgress: readonly RangeInterviewProgress[];
  /** Indexed slices that still need evidence for their shared assistant body. */
  readonly interviewFenceRows: Set<number>;
  /** Unconfirmed rows only a range reply may make eligible for a retry. */
  readonly unconfirmedInterviewRows?: Set<number>;
}

export interface SnapshotInterviewSeatAuthority extends InterviewSeatAuthority {
  /** Local provisional decisions installed on named durable records. */
  readonly transferredInterviews: RangeInterviewObservation[];
}

export interface RangeBodyAuthority extends InterviewSeatAuthority {
  readonly focusedTurn?: FocusedTurn | undefined;
  readonly activeTurnId: string | null;
  readonly writtenTurns: ReadonlySet<string>;
  readonly servedOnly?: boolean;
  readonly unconfirmedInterviewRows: Set<number>;
}

type HeldBodyAuthority = string | null | RangeBodyAuthority;

function heldActiveTurnId(authority: HeldBodyAuthority): string | null {
  return authority === null || typeof authority === "string"
    ? authority
    : authority.activeTurnId;
}

function hasHeldTurnAuthority(
  authority: HeldBodyAuthority,
  turnId: string,
): boolean {
  return authority === null || typeof authority === "string"
    ? authority === turnId
    : authority.activeTurnId === turnId || authority.writtenTurns.has(turnId);
}

/**
 * While a turn streams, the held copy of its assistant message outranks any
 * served one.
 *
 * A range response is generated when the host slices it, and the BULK lane can
 * deliver it long after - during which the delta stream has kept rewriting the
 * client's copy in place. Seating the served copy verbatim would regress the
 * visible body, and worse: {@link pruneSupersededLiveRecords} drops a live
 * record the moment a span carries its id, so the older served copy would
 * *replace* the fresher one rather than sit beside it. The stream is the
 * authority on the active turn's body for as long as the turn is active, so
 * the served copy is substituted with the held one at the seat.
 *
 * The active turn gets this protection, as does a turn whose last observed
 * write overtook this request. A reply can outlive the turn it carries.
 *
 * TWO rules, because authority differs by record. For the ACTIVE turn the
 * stream is the authority: the held copy wins unless demonstrably BEHIND (see
 * {@link heldCopyIsBehindServed}). For a SETTLED record the host is the
 * authority and the served copy wins unless the held one is demonstrably
 * AHEAD (see {@link heldCopyIsAheadOfServed}) - which it can be, because the
 * client rewrites a settled record in place for a detached subagent's card and
 * for an image resolving, and a range sliced before that write would otherwise
 * seat the older body under the newest `servedAt`.
 *
 * "The stream is the authority" is a statement about which copy is USUALLY
 * ahead, not a guarantee that it always is, so the active-turn substitution is
 * gated on the held copy not being demonstrably BEHIND. Holding a copy is not the same as having
 * applied every delta to it: a write can be lost while the stream stays open,
 * and then this preference would pin the incomplete body in place. Nothing
 * would repair it, either - the row is hydrated, so it leaves no gap for the
 * planner to re-request.
 *
 * That gate is only as good as the copy handed to it, so the copy is the one
 * {@link hydratedRecords} renders rather than the first one found - see
 * {@link heldMessageCopy}. Comparing the served body against some OTHER held
 * copy decides the seat on a record the reader is not looking at.
 *
 * ## The arm is chosen by the CALLER, and a provisional body forfeits it
 *
 * The store controls which turns get the held-copy preference. It relinquishes
 * the active turn's preference deliberately when the held copy is one IT seated
 * provisionally - a body it accepted knowing the answer predated a write the
 * client dropped (see `chat-session-store`'s provisional-seat ledger). The
 * active arm's premise is that the held copy has every delta applied; for that
 * body the client itself recorded that it does not, so the premise is false and
 * the arm must not run. Under the settled arm the catch-up's copy seats unless
 * the held one is demonstrably ahead, which is the correct default for a record
 * whose incompleteness the client has already established.
 *
 * Without that, a catch-up requested precisely to repair the provisional body
 * was substituted away by the body it was sent to replace, and the row went on
 * rendering content the client knew to be short of the host with no gap left to
 * re-request it.
 */
function preferFresherHeldMessages(
  window: TranscriptWindow,
  messages: readonly OpenMessage[],
  heldAuthority: HeldBodyAuthority,
  {
    witnesses,
    focusedTurn,
  }: {
    readonly witnesses: ImageWitnessStore | null;
    readonly focusedTurn: FocusedTurn | undefined;
  },
): readonly OpenMessage[] {
  // A Map rather than a copied-array-in-a-closure: an assignment inside a
  // callback is invisible to control-flow narrowing, which this module has
  // paid for before (see {@link rewriteWindowMessage}).
  const hasHeldAuthority =
    heldAuthority !== null &&
    (typeof heldAuthority === "string" ||
      heldAuthority.activeTurnId !== null ||
      heldAuthority.writtenTurns.size > 0);
  const activeTurnId = heldActiveTurnId(heldAuthority);
  const substitutions = new Map<number, OpenMessage>();
  messages.forEach((message, index) => {
    if (message.role !== "assistant") return;
    // A delayed same-epoch range response framed before `turnStateChanged` can
    // still carry the provisional launch `turnId` for the active turn's
    // assistant record after the client already remapped the held copy to the
    // provider `turnId`. Check authority against both `message` and `held`
    // so that delayed response does not revert `turnId` back to the provisional
    // id while keeping the fast exit for idle versionless scrollback.
    if (!hasHeldAuthority && message.blocksVersion === undefined) return;
    const held = heldMessageCopy(window, message.messageId);
    if (held === null) return;
    const active =
      hasHeldTurnAuthority(heldAuthority, assistantTurnKey(message)) ||
      (held.role === "assistant" &&
        hasHeldTurnAuthority(heldAuthority, assistantTurnKey(held)));
    // The ARM decides which rules run: the active arm never consults the
    // settled evidence rules - the stream is its authority, and
    // `heldCopyIsBehindServed` alone displaces it. A SETTLED record is only
    // substituted on positive proof, so a serve with no version to compare is
    // not worth the evidence scan.
    if (!active && message.blocksVersion === undefined) return;
    if (
      active
        ? heldCopyIsBehindServed(held, message)
        : !heldCopyIsAheadOfServed(held, message, witnesses)
    ) {
      return;
    }
    if (holdsLaterPartOf(held, messages)) return;
    // A provider may bind a launch turn to a new ID while the stream is
    // away. Keep the newer blocks of this exact message under its current
    // turn, even when a later index chunk republishes the window.
    substitutions.set(
      index,
      held.role === "assistant" &&
        activeTurnId !== null &&
        message.turnId === activeTurnId &&
        held.turnId !== activeTurnId
        ? { ...held, turnId: activeTurnId }
        : held,
    );
  });
  if (substitutions.size === 0)
    return carryFocusedReplies(focusedTurn, messages, messages);
  const chosen = messages.map(
    (message, index) => substitutions.get(index) ?? message,
  );
  // Resolve the continuation first. It may itself be a newer held copy.
  for (let index = chosen.length - 1; index >= 0; index--) {
    if (chosen[index] !== messages[index])
      reconcileCheckingPosts(messages, chosen, index, witnesses);
  }
  return carryFocusedReplies(focusedTurn, messages, chosen);
}

interface ServedPost {
  readonly at: number;
  readonly offset: number;
  readonly post: Extract<OpenContentBlock, { type: "tool_call" }>;
}

function findServedPost(
  messages: readonly OpenMessage[],
  index: number,
  blockId: string,
  sendId: string,
): ServedPost | null {
  const source = messages[index];
  if (source.role !== "assistant") return null;
  const turn = assistantTurnKey(source);
  for (let at = index; at < messages.length; at++) {
    const owner = messages[at];
    if (owner.role !== "assistant" || assistantTurnKey(owner) !== turn)
      continue;
    const offset = owner.blocks.findIndex((other) => other.blockId === blockId);
    if (offset < 0) continue;
    const post = owner.blocks[offset];
    if (post.type === "tool_call" && post.connectorPost?.sendId === sendId)
      return { at, offset, post };
  }
  return null;
}

// A checking delta can beat the snapshot of a steer split. It carries no
// message ID, so it lands on the last assistant record the client knows.
// Move that write and its version bump only once the chosen continuation
// holds the same send. Otherwise a newer text delta there can hide the post.
function reconcileCheckingPosts(
  messages: readonly OpenMessage[],
  chosen: OpenMessage[],
  index: number,
  witnesses: ImageWitnessStore | null,
): void {
  const held = chosen[index];
  const served = messages[index];
  if (held.role !== "assistant" || served.role !== "assistant") return;
  let moved = 0;
  let blocks: OpenContentBlock[] | undefined;
  for (const [i, block] of held.blocks.entries()) {
    if (
      block.type !== "tool_call" ||
      block.connectorPost?.status !== "checking"
    )
      continue;
    const owner = findServedPost(
      messages,
      index,
      block.blockId,
      block.connectorPost.sendId,
    );
    if (!owner) continue;
    if (owner.at === index) {
      // The stamp may settle before the snapshot includes our newer text.
      if (owner.post.connectorPost?.status === "checking") continue;
      blocks ??= [...held.blocks];
      blocks[i - moved] = owner.post;
    } else if (keepPostOnContinuation(chosen, owner, witnesses)) {
      blocks ??= [...held.blocks];
      blocks.splice(i - moved, 1);
      moved++;
    }
  }
  if (!blocks) return;
  chosen[index] = correctedPostRecord(held, served, blocks, witnesses);
}

type PostRecord = Extract<OpenMessage, { role: "assistant" }>;

function correctedPostRecord(
  held: PostRecord,
  served: PostRecord,
  blocks: OpenContentBlock[],
  witnesses: ImageWitnessStore | null,
): PostRecord {
  if (
    jsonValuesEqual(blocks, served.blocks) &&
    jsonValuesEqual(held.imageResolutions, served.imageResolutions)
  )
    return served;
  const version = held.blocksVersion;
  const moved = held.blocks.length - blocks.length;
  const corrected = {
    ...held,
    blocks,
    ...(version === undefined
      ? {}
      : { blocksVersion: Math.max(0, version - moved) }),
  };
  if (heldCopyIsBehindServed(corrected, served)) return served;
  witnesses?.carryRewrittenCopy(held, corrected);
  return corrected;
}

function keepPostOnContinuation(
  chosen: OpenMessage[],
  { at, post, offset }: ServedPost,
  witnesses: ImageWitnessStore | null,
): boolean {
  const target = chosen[at];
  if (target.role !== "assistant") return false;
  const existing = target.blocks.find(
    (block) => block.blockId === post.blockId,
  );
  if (existing)
    return (
      existing.type === "tool_call" &&
      existing.connectorPost?.sendId === post.connectorPost?.sendId
    );
  const blocks = [...target.blocks];
  blocks.splice(offset, 0, post);
  const corrected = {
    ...target,
    blocks,
    ...(target.blocksVersion === undefined
      ? {}
      : { blocksVersion: target.blocksVersion + 1 }),
  };
  witnesses?.carryRewrittenCopy(target, corrected);
  chosen[at] = corrected;
  return true;
}

/**
 * Whether `held` has a block that `served` brings in a later part of the same
 * message, `<message id>:cont:<n>`.
 *
 * A host stores a long turn's message in such parts and sends it as one
 * message. A build that does not know them sends each part as a message, so
 * keeping a copy from before that build took over would show the other parts'
 * blocks twice. A held copy without any of them is the first part alone.
 */
function holdsLaterPartOf(
  held: OpenMessage,
  served: readonly OpenMessage[],
): boolean {
  if (held.role !== "assistant") return false;
  const laterParts = served.filter((message) =>
    message.messageId.startsWith(`${held.messageId}:cont:`),
  );
  if (laterParts.length === 0) return false;
  const laterBlocks = contentBlocksById(laterParts);
  return held.blocks.some((block) => laterBlocks.has(block.blockId));
}

/**
 * The seat's records, each content-equal serve replaced by the copy the
 * ledger already holds.
 *
 * What reads the transcript caches by object identity: a rendered user row by
 * its record, an assistant turn by its blocks array. An aux-only snapshot
 * re-serves the whole tail at each turn-state change, so seating every fresh
 * parse rebuilt each row's model and redrew every visible row several times
 * per Send, for records nothing had changed.
 *
 * A kept copy takes the image evidence the serve would have taken (see
 * {@link ImageWitnessStore.reseatHeldCopy}); after a snapshot's reset that is
 * a fresh capture with no stamps, as for a new object. A copy
 * {@link preferFresherHeldMessages} substituted is the ledger's own object
 * already, so it keeps its evidence.
 */
function keepEqualHeldCopies(
  ledger: RecordLedger,
  messages: readonly OpenMessage[],
  witnesses: ImageWitnessStore | null,
): readonly OpenMessage[] {
  let kept: OpenMessage[] | null = null;
  for (let index = 0; index < messages.length; index += 1) {
    const served = messages[index];
    const held = ledger.messages.get(served.messageId)?.record;
    if (held === undefined || held === served) continue;
    if (!jsonValuesEqual(held, served)) continue;
    witnesses?.reseatHeldCopy(held);
    kept ??= [...messages];
    kept[index] = held;
  }
  return kept ?? messages;
}

/**
 * Can the held copy be PROVEN newer than the one the host just served?
 *
 * The opposite polarity to {@link heldCopyIsBehindServed}, and the asymmetry is
 * the point rather than an oversight. For the ACTIVE turn the stream is the
 * authority, so the held copy wins by default and only demonstrable staleness
 * displaces it. For a SETTLED record the host is the authority, so the served
 * copy wins by default - the client rewrites one in place only for a detached
 * subagent's card or an image resolving, and a delayed range sliced before that
 * write would otherwise seat the older body under the newest `servedAt` and
 * regress it with no gap left for the planner to repair.
 *
 * So this requires proof in the other direction: both versions present and the
 * held one strictly greater. An absent field keeps the host's copy, which is
 * the safe default for a record the client is not authoring.
 */
function heldCopyIsAheadOfServed(
  held: OpenMessage,
  served: OpenMessage,
  witnesses: ImageWitnessStore | null,
): boolean {
  if (held.role !== "assistant" || served.role !== "assistant") return false;
  // Behind on BLOCKS disqualifies it whatever the images say: substituting
  // would trade block content the host has for image state the client has, and
  // the two are not exchangeable.
  if (heldCopyIsBehindServed(held, served)) return false;
  const heldVersion = held.blocksVersion;
  const servedVersion = served.blocksVersion;
  if (
    heldVersion !== undefined &&
    servedVersion !== undefined &&
    heldVersion > servedVersion
  ) {
    return true;
  }
  // `blocksVersion` alone cannot answer this: `image_resolution.updated`
  // rewrites `imageResolutions` and the runtime accumulator advances that
  // counter only for BLOCK changes, so copies differing in image state tie on
  // version. At the tie, only DIRECTIONAL evidence substitutes - see
  // {@link imageEvidenceSaysHeldAhead}.
  return imageEvidenceSaysHeldAhead(held, served, witnesses);
}

/**
 * The sources on which the two copies genuinely disagree - present on one
 * side only, or present on both with different CONTENT. Keyed on
 * `canonicalSource` because that is the entry's stable identity, and compared
 * by content rather than presence because `applyImageResolutionDelta` UPSERTS
 * on that key: a later update to a source both copies already list replaces
 * the entry in place, and asking only whether the source appears would miss
 * exactly the update that moved it.
 */
function differingImageSources(
  held: Extract<OpenMessage, { role: "assistant" }>,
  served: Extract<OpenMessage, { role: "assistant" }>,
): readonly string[] {
  const heldBySource = new Map(
    held.imageResolutions.map((entry) => [entry.canonicalSource, entry]),
  );
  const servedBySource = new Map(
    served.imageResolutions.map((entry) => [entry.canonicalSource, entry]),
  );
  const differing: string[] = [];
  for (const source of new Set([
    ...heldBySource.keys(),
    ...servedBySource.keys(),
  ])) {
    const heldEntry = heldBySource.get(source);
    const servedEntry = servedBySource.get(source);
    if (
      heldEntry === undefined ||
      servedEntry === undefined ||
      !imageResolutionEntriesEqual(heldEntry, servedEntry)
    ) {
      differing.push(source);
    }
  }
  return differing;
}

/**
 * The settled arm's image tiebreak: does DIRECTIONAL evidence say the held
 * copy is ahead?
 *
 * The predecessor here treated ANY content difference as "held is newer",
 * reasoning the held copy accumulates every write after the slice - but
 * "different" is not "newer": a held copy seated from an older slice differs
 * from a fresher serve in exactly the same way, and the preference then pins
 * the STALE copy with the row hydrated and no gap left for the planner. So a
 * difference substitutes only on evidence with a direction, in order:
 *
 * 1. Witnessed-write ordering, per differing source (rule 2): both sides'
 *    stamps against the witness store ({@link ImageWitnessStore}), and the
 *    rule fires only when BOTH carry one - a copy with no stamp brings no
 *    evidence in either direction, and known-vs-unknown is not directional.
 * 2. Cross-source dominance: held wins only when EVERY differing source has a
 *    held-later verdict. A source that says served-later defeats it; a SILENT
 *    differing source breaks dominance too (it cannot be shown
 *    later-or-equal), and a dominance failure goes to rule 4 - NOT to the
 *    superset rule, whose tie precondition is "witness silent everywhere".
 * 3. With every source silent: source-set STRICT SUPERSET (entries are
 *    upsert-only on both sides, so a strictly larger key set is later) -
 *    but only within the record's current lineage: superset evidence
 *    captured before the record's last authoritative replacement
 *    ({@link ImageWitnessStore.lineageFloor}) is directionless, because a
 *    snapshot may legitimately re-establish the record with a smaller set.
 * 4. Otherwise directionless: no substitution, the served copy stands, and
 *    repair of a wrong serve rides the host's `updated` index entry or the
 *    next revision-gap void - never a guess.
 */
function imageEvidenceSaysHeldAhead(
  held: Extract<OpenMessage, { role: "assistant" }>,
  served: Extract<OpenMessage, { role: "assistant" }>,
  witnesses: ImageWitnessStore | null,
): boolean {
  const differing = differingImageSources(held, served);
  if (differing.length === 0 || witnesses === null) return false;
  const servedBySource = new Map(
    served.imageResolutions.map((entry) => [entry.canonicalSource, entry]),
  );
  let dominance = true;
  let anyVerdict = false;
  for (const source of differing) {
    const heldSeq = witnesses.heldStamp(held, source);
    const servedEntry = servedBySource.get(source);
    const servedSeq =
      servedEntry === undefined
        ? null
        : witnesses.servedStamp(held.messageId, servedEntry);
    if (heldSeq === 0 || servedSeq === null || heldSeq === servedSeq) {
      // Silent for this source - no stamp on one side, or stamps that agree
      // while contents differ, which is no direction either.
      dominance = false;
      continue;
    }
    anyVerdict = true;
    if (servedSeq > heldSeq) return false;
  }
  if (anyVerdict) return dominance;
  const heldSources = new Set(
    held.imageResolutions.map((entry) => entry.canonicalSource),
  );
  const strictSuperset =
    served.imageResolutions.every((entry) =>
      heldSources.has(entry.canonicalSource),
    ) && heldSources.size > servedBySource.size;
  if (!strictSuperset) return false;
  return witnesses.capturedAt(held) > witnesses.lineageFloor(held.messageId);
}

/**
 * Can the held copy be PROVEN older than the one the host just served?
 *
 * `blocksVersion` is the host's monotonic per-record write counter, carried on
 * the record itself and advanced by the same block writes the client mirrors -
 * so comparing it is an exact answer where one exists, and costs no
 * serialization on a path that seats whole ranges.
 *
 * Deliberately "proven behind" rather than "not proven ahead". Absence is
 * ordinary - the field is optional and pre-dates records still in storage -
 * and a comparison that cannot be made must not become a reason to discard
 * the streamed copy, which is the regression this preference exists to
 * prevent. So an unanswerable comparison keeps the previous behaviour and only
 * a strictly lower version overrides it.
 */
function heldCopyIsBehindServed(
  held: OpenMessage,
  served: OpenMessage,
): boolean {
  if (held.role !== "assistant" || served.role !== "assistant") return false;
  const heldVersion = held.blocksVersion;
  const servedVersion = served.blocksVersion;
  if (heldVersion === undefined || servedVersion === undefined) return false;
  return heldVersion < servedVersion;
}

/**
 * Whether one `range` response seats, is dropped, or voids the window.
 *
 * Three ways an answer can fail to seat, and they are three different
 * judgements - collapsing any two of them was a defect each time.
 *
 * An epoch BELOW this window's is a straggler from a space the client has
 * already left. The frame that moved this window on has renumbered every
 * ordinal the answer names, so nothing in it applies and nothing about it is
 * news. Dropped, and the planner's next request is framed against the current
 * space.
 *
 * An epoch ABOVE this window's is a space the client has never reached, which
 * is only possible if the frame that would have carried it here - the
 * `reindexed` beside a history mutation - was lost. The pump keeps
 * drop-and-continue for a flaky socket write, so that is an ordinary outcome.
 * The host serves every range from its CURRENT index and stamps it with the
 * current epoch, so once that frame is gone every answer this window asks for
 * arrives from ahead of it. Dropping those and waiting was the original
 * design, on the premise that the newer epoch was "already on its way" - and
 * that premise is exactly what a lost frame falsifies. With the window left
 * valid, the planner saw the same still-missing span, asked again, and the
 * host answered from ahead again: a request/response loop at the round-trip
 * rate, for as long as the turn ran or, on an idle chat, for the life of the
 * connection. So a newer epoch is handled as {@link applyIndexChange} handles
 * it: it IS a `reindexed` this client did not see, learned late, and the
 * window is invalidated so that one `resnapshot` re-seats the space.
 *
 * A row-id mismatch under the CURRENT epoch is not self-healing either.
 * Nothing is en route to repair it: the planner sees the same still-missing
 * span, asks for the same ordinals, and the host answers with the same
 * contradicting ids - the same loop by another route. The disagreement is
 * about the coordinate space itself, which is exactly what `invalidated`
 * means, so it is raised here and only a `resnapshot` clears it.
 *
 * `truncatedAtOrdinal` is not an error and is not handled here - the response
 * is seated for what it did serve, and asking for the remainder is the
 * caller's job (see {@link planTranscriptHydration}).
 */
function admitRangeResponse(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
): "seat" | "drop" | "void" {
  if (response.epoch < window.epoch) return "drop";
  // Before the body is even looked at: the epoch alone is the evidence, and an
  // empty answer from ahead is as much a missed reindex as a full one.
  if (response.epoch > window.epoch) return "void";
  if (response.rowIds.length === 0) return "drop";
  return skeletonContradicts(window, response.fromOrdinal, response.rowIds)
    ? "void"
    : "seat";
}

/**
 * A complete assistant slice owns ALL the records, steers, decorating events
 * and context of its turn. A steer alone lacks the events. For an oversized
 * turn, asking for the next screen of slices would transfer the same multi-MiB
 * payload again. Share the existing references only when the protocol fold
 * and the current index agree on every seat, including the served slice.
 */
function coverSharedTurn(
  window: TranscriptWindow,
  span: HydratedSpan,
  records: RecordLedger,
  activeTurnId: string | null,
): HydratedSpan {
  const candidate = sharedTurnCandidate(span, records, activeTurnId);
  if (candidate === null) return span;
  const { sliceId, key } = candidate;
  const seated = { ...window, records };
  const siblings = projectTranscriptRows({
    messages: spanMessages(seated, span),
    events: spanEvents(seated, span),
    activeTurnId: null,
    chatId: "",
  }).filter(
    ({ source }) =>
      (source.kind === "assistant-slice" || source.kind === "steer") &&
      source.turnKey === key,
  );
  if (siblings.length <= span.rowIds.length) return span;
  const offset = siblings.findIndex((row) => row.rowId === span.rowIds[0]);
  if (
    offset < 0 ||
    !span.rowIds.every((id, i) => siblings[offset + i]?.rowId === id)
  )
    return span;
  const fromOrdinal = span.fromOrdinal - offset;
  const toOrdinal = fromOrdinal + siblings.length;
  // An isolated legacy turn can project a different time. The index must
  // still tie every sibling to the same anchor for recordSharingOrdinals.
  const anchor = window.skeleton[span.fromOrdinal]?.createdAt;
  if (
    fromOrdinal < 0 ||
    toOrdinal > window.rowCount ||
    !siblings.every((row, i) => {
      const entry = window.skeleton[fromOrdinal + i];
      return entry?.rowId === row.rowId && entry.createdAt === anchor;
    })
  )
    return span;
  if (
    !sharedTurnMatchesIndexedBodies({
      window,
      seated,
      span,
      sliceId,
      siblings,
      fromOrdinal,
    })
  )
    return span;
  // Never merge through an existing span or an unavailable row. They can
  // carry a newer decision than this fetch, including an incomplete body.
  const gaps = transcriptHydrationGaps(window, { fromOrdinal, toOrdinal });
  if (
    gaps.length !== 1 ||
    gaps[0].fromOrdinal !== fromOrdinal ||
    gaps[0].toOrdinal !== toOrdinal
  )
    return span;
  const rowIds = siblings.map((row) => row.rowId);
  return {
    ...span,
    fromOrdinal,
    rowIds,
    ...sharedTurnContext(span, sliceId, rowIds),
  };
}

function sharedTurnCandidate(
  span: HydratedSpan,
  records: RecordLedger,
  activeTurnId: string | null,
): { readonly sliceId: string; readonly key: string } | null {
  const sliceId = span.rowIds.find((id) => assistantRowTurnKey(id) !== null);
  if (sliceId === undefined) return null;
  const key = assistantRowTurnKey(sliceId);
  if (key === null || key === activeTurnId || sliceId === assistantRowId(key))
    return null;
  const bytes = derivedSpanBytes(records, span, new Set());
  // Bodies over the whole window budget need independently evictable seats.
  return bytes <= TRANSCRIPT_RANGE_MAX_BYTES ||
    bytes > TRANSCRIPT_WINDOW_MAX_BYTES
    ? null
    : { sliceId, key };
}

function sharedTurnMatchesIndexedBodies(input: {
  readonly window: TranscriptWindow;
  readonly seated: TranscriptWindow;
  readonly span: HydratedSpan;
  readonly sliceId: string;
  readonly siblings: readonly TranscriptRowDescriptor[];
  readonly fromOrdinal: number;
}): boolean {
  const { window, seated, span, sliceId, siblings, fromOrdinal } = input;
  const context = span.rowContext[sliceId] ?? EMPTY_ROW_CONTEXT;
  const digests = transcriptRowBodyDigests(
    siblings.map((row) => ({ ...row, context })),
    { messages: spanMessages(seated, span), events: spanEvents(seated, span) },
  );
  return siblings.every((row, index) => {
    const ordinal = fromOrdinal + index;
    return (
      !window.passiveFollowBodyFences.has(ordinal) &&
      window.skeleton[ordinal]?.bodyDigest === digests.get(row.rowId)
    );
  });
}

/** Add only positions. A confirmation carries no record and cannot change its serve stamp. */
export function insertHeldTurnSpan(
  window: TranscriptWindow,
  source: HydratedSpan,
  sliceId: string,
  { fromOrdinal, rowIds }: Pick<HydratedSpan, "fromOrdinal" | "rowIds">,
): TranscriptWindow {
  // A confirmed gap cannot overlap a seat. Keep the alias independently
  // evictable. A merge would price a deferred streaming record once per
  // neighbor before eviction settles the very same record.
  const alias: HydratedSpan = {
    fromOrdinal,
    rowIds,
    messageIds: source.messageIds,
    eventIds: source.eventIds,
    ...sharedTurnContext(source, sliceId, rowIds),
  };
  return {
    ...window,
    spans: [...window.spans, alias].sort(
      (a, b) => a.fromOrdinal - b.fromOrdinal,
    ),
    clock: window.clock + 1,
    hydratedBytes: window.hydratedBytes + alias.contextBytes,
  };
}

function sharedTurnContext(
  span: HydratedSpan,
  sliceId: string,
  rowIds: readonly string[],
): Pick<HydratedSpan, "rowContext" | "contextBytes"> {
  if (!Object.hasOwn(span.rowContext, sliceId))
    return { rowContext: {}, contextBytes: 0 };
  const context = span.rowContext[sliceId];
  // Charge the same JSON shape as contextByteLength without serializing a
  // potentially large shared context once per sibling. Each entry has a
  // colon and a comma, with the last comma replaced by the closing brace.
  return {
    rowContext: Object.fromEntries(rowIds.map((id) => [id, context])),
    contextBytes:
      1 +
      rowIds.length * (utf8ByteLength(JSON.stringify(context)) + 2) +
      rowIds.reduce((sum, id) => sum + utf8ByteLength(JSON.stringify(id)), 0),
  };
}

/**
 * The turns whose records a range over `range` can serve: every assistant row
 * in it, and the nearest one beyond each end across the steer rows there,
 * which share their turn's anchor. `null` while the current index does not
 * yet name every row of the range.
 */
export function turnsReachedBy(
  window: TranscriptWindow,
  range: OrdinalRange,
): ReadonlySet<string> | null {
  const turns = new Set<string>();
  for (
    let ordinal = range.fromOrdinal;
    ordinal < range.toOrdinal;
    ordinal += 1
  ) {
    if (
      window.invalidated ||
      ordinal >= window.skeletonStreamCoveredThrough ||
      window.skeleton[ordinal] === undefined
    )
      return null;
    const turn = turnKeyAt(window, ordinal);
    if (turn !== null) turns.add(turn);
  }
  const reach = (edge: number, step: number): void => {
    const anchor = window.skeleton[edge]?.createdAt;
    for (let probe = edge + step; ; probe += step) {
      const turn = turnKeyAt(window, probe);
      if (turn !== null) {
        turns.add(turn);
        return;
      }
      const entry = window.skeleton[probe];
      if (
        entry === undefined ||
        entry.role === "system" ||
        entry.createdAt !== anchor
      )
        return;
    }
  };
  reach(range.fromOrdinal, -1);
  reach(range.toOrdinal - 1, 1);
  return turns;
}

/** A repair or read started under a partial index can vouch only for served rows. */
type RangeSeatAuthority =
  | HeldBodyAuthority
  | { readonly servedOnly: true; readonly preferHeldTurnId: string | null };

function rangeSeatPolicy(authority: RangeSeatAuthority): {
  readonly heldAuthority: HeldBodyAuthority;
  readonly servedOnly: boolean;
} {
  if (authority !== null && typeof authority === "object") {
    if ("preferHeldTurnId" in authority)
      return { heldAuthority: authority.preferHeldTurnId, servedOnly: true };
    return {
      heldAuthority: authority,
      servedOnly: authority.servedOnly === true,
    };
  }
  return { heldAuthority: authority, servedOnly: false };
}

/**
 * Seat one `range` response {@link admitRangeResponse} let through - the
 * three ways an answer can fail to seat, and why they differ, are documented
 * there.
 */
export function applyRangeResponse(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
  /** Held body authority for this reply, including any observed range writes. */
  authority: RangeSeatAuthority,
  /**
   * The session's witness store, or `null` where none exists (the legacy
   * line). A range seat STAMPS the copies it lands - it never resets lineage;
   * destroying evidence at range seats is the delayed-bulk regression by
   * another route.
   */
  witnesses: ImageWitnessStore | null,
): TranscriptWindow {
  if (window.turns) return window;
  const { heldAuthority, servedOnly } = rangeSeatPolicy(authority);
  const admission = admitRangeResponse(window, response);
  if (admission === "drop") return window;
  if (admission === "void") {
    return window.invalidated ? window : { ...window, invalidated: true };
  }
  const conflictingRowIds = incompleteRowIdsToWithhold(
    response.incompleteRowIds,
  );
  if (conflictingRowIds.size > 0) {
    const conflictingTurnKeys = new Set(
      [...conflictingRowIds]
        .map(assistantRowTurnKey)
        .filter((turnKey): turnKey is string => turnKey !== null),
    );
    const messages = response.messages.filter(
      (message) =>
        message.role !== "assistant" ||
        !conflictingTurnKeys.has(assistantTurnKey(message)),
    );
    const events = response.events.filter(
      (event) =>
        !("turnId" in event) ||
        typeof event.turnId !== "string" ||
        !conflictingTurnKeys.has(event.turnId),
    );
    const setup = setupEventsForServe(window, response, events, true);
    let next = window;
    let runStart = -1;
    for (let index = 0; index <= response.rowIds.length; index += 1) {
      const atEnd = index === response.rowIds.length;
      if (!atEnd && !conflictingRowIds.has(response.rowIds[index])) {
        if (runStart < 0) runStart = index;
        continue;
      }
      if (runStart >= 0) {
        const rowIds = response.rowIds.slice(runStart, index);
        const rowIdSet = new Set(rowIds);
        const fromOrdinal = response.fromOrdinal + runStart;
        const records = recordsForRowIds(
          messages,
          events,
          { fromOrdinal, rowIds },
          setup,
        );
        next = seatCompleteRangeResponse(
          next,
          {
            ...response,
            fromOrdinal,
            rowIds,
            messages: records.messages,
            events: records.events,
            incompleteRowIds: response.incompleteRowIds?.filter((id) =>
              rowIdSet.has(id),
            ),
            rowContext: Object.fromEntries(
              Object.entries(response.rowContext).filter(([id]) =>
                rowIdSet.has(id),
              ),
            ),
            reachedStart: response.reachedStart && runStart === 0,
            reachedEnd: response.reachedEnd && index === response.rowIds.length,
          },
          {
            heldAuthority,
            witnesses,
            servedOnly,
            setupEvidence: records.setupEvidence,
          },
        );
        runStart = -1;
      }
    }
    return withUnavailableRows(
      next,
      response.rowIds,
      response.fromOrdinal,
      conflictingRowIds,
    );
  }
  return seatCompleteRangeResponse(window, response, {
    heldAuthority,
    witnesses,
    servedOnly,
    setupEvidence: setupEvidenceForRows(
      setupEventsForServe(window, response, response.events, true),
      response,
    ),
  });
}

/** What the store knows of an answer's rows that it cannot read off the answer. */
export interface RangeAnswerDoubts {
  /** Ordinals an index frame rewrote after the request went out. */
  readonly rewritten: ReadonlySet<number>;
  /** Whether this record's body may predate a write to it. */
  readonly mayPredateWrite: (message: OpenMessage) => boolean;
  readonly writingTurnId: string | null;
  /** Whether the answer may seat only the rows it serves, never a whole turn. */
  readonly servedRowsOnly: boolean;
}

/**
 * The longest run of a range answer whose rows are all current.
 *
 * An answer is read once, but its rows are rewritten one turn at a time, so a
 * rewrite of one turn says nothing about the rows of another. A row in doubt is
 * still current when its body is the one the index now describes: the host can
 * slice an answer after the rewrite whose frame overtook it.
 *
 * What is returned is a smaller answer of the same kind, as if the host had
 * stopped there. The rows left out stay gaps and are asked for again. `null`
 * when no row is current.
 */
export function currentRangePart(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
  doubts: RangeAnswerDoubts,
): OpenChatRangeResponse | null {
  const doubted = doubtedRowOffsets(window, response, doubts);
  if (doubted.size === 0) return response;
  let best = { from: 0, to: 0 };
  let from = 0;
  for (let offset = 0; offset <= response.rowIds.length; offset += 1) {
    if (offset < response.rowIds.length && !doubted.has(offset)) continue;
    if (offset - from > best.to - best.from) best = { from, to: offset };
    from = offset + 1;
  }
  return best.to === best.from
    ? null
    : rangeResponsePart(window, response, best);
}

/** What a complete index proves of an answer nothing tracked row by row. */
export interface ProvenRange {
  /** The longest run of rows to seat, at their ordinals in the index. */
  readonly part: OpenChatRangeResponse | null;
  /** Served rows the window already seats. */
  readonly seated: number;
  /** Served rows of the turn being written, which no index can prove. */
  readonly writing: number;
}

/** Names proved by this stream, excluding inherited or out-of-order entries. */
export function receivedOrdinals(
  window: TranscriptWindow,
): ReadonlyMap<string, number> {
  const { skeleton, skeletonStreamCoveredThrough: through } = window;
  if (window.skeletonComplete || through >= skeleton.length)
    return skeletonOrdinalByRowId(skeleton);
  const known = prefixOrdinals.get(skeleton);
  if (known && known.through === through) return known.ordinals;
  const ordinals = skeletonOrdinalByRowId(skeleton.slice(0, through));
  if (known !== null) prefixOrdinals.set(skeleton, { through, ordinals });
  return ordinals;
}

/** A range can carry records for a turn much longer than the range. Wait
 * for its last peer and the following entry before running the digest proof.
 * Project each waiting answer once, even when a long rebuild takes many chunks.
 */
const answerPeers = new WeakMap<OpenChatRangeResponse, readonly string[]>();
export function rangeCoveredByPrefix(
  window: TranscriptWindow,
  answer: OpenChatRangeResponse,
): boolean {
  // Reject an unreached answer without slicing and indexing a growing
  // prefix on each chunk. The complete proof still sees only this stream.
  const known = skeletonOrdinalByRowId(window.skeleton);
  const through = window.skeletonStreamCoveredThrough;
  if (!answer.rowIds.every((id) => (known.get(id) ?? Infinity) < through))
    return false;
  const positions = receivedOrdinals(window);
  if (
    positions.size !== window.skeletonStreamCoveredThrough ||
    !answer.rowIds.every((id) => positions.has(id))
  )
    return false;
  let peers = answerPeers.get(answer);
  if (!peers) {
    peers = projectRangeRecordRows(answer.messages, answer.events).flatMap(
      (row) =>
        row.source.kind === "assistant-slice" || row.source.kind === "steer"
          ? [row.rowId]
          : [],
    );
    answerPeers.set(answer, peers);
  }
  return peers.every((id) => {
    const at = positions.get(id);
    return (
      at !== undefined &&
      Math.min(window.rowCount, at + 2) <= window.skeletonStreamCoveredThrough
    );
  });
}

/**
 * The part of an answer this stream has proved current. A same-epoch
 * restart leaves populated entries beyond the received prefix. Those entries
 * can neither vouch for a row nor rule out another slice of the same turn.
 *
 * A rebuilt index moves rows and forgets what was in flight, so neither the
 * answer's ordinals nor its request say which of its rows still hold. Each row
 * is looked up by id instead, and holds when its body is the one the index
 * describes, whenever the host sliced it.
 *
 * It fills gaps only. A record a seated span already draws from is used in
 * place of the served one, because the digest does not cover every field of a
 * record and the served copy can be the older of the two. The rows left out
 * stay gaps and are asked for again, setup cards among them.
 */
export function provenRangePart(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
  writingTurnId: string | null,
): ProvenRange {
  const answer = withSeatedMessages(window, response);
  const ordinals = receivedOrdinals(window);
  const isProven = rowProof(
    window,
    answer,
    ordinals,
    window.skeletonComplete ? null : heldAssistantIds(window, [answer]),
  );
  let seated = 0;
  let writing = 0;
  let best = { from: 0, to: 0 };
  let from = 0;
  let next: number | undefined;
  for (const [offset, rowId] of answer.rowIds.entries()) {
    const ordinal = ordinals.get(rowId);
    const drawn = ordinal !== undefined && isOrdinalSeated(window, ordinal);
    const written =
      writingTurnId !== null && assistantRowTurnKey(rowId) === writingTurnId;
    if (drawn) seated += 1;
    else if (written) writing += 1;
    if (
      ordinal === undefined ||
      drawn ||
      !isProven(rowId, ordinal, writingTurnId)
    ) {
      from = offset + 1;
      next = undefined;
      continue;
    }
    if (ordinal !== next) from = offset;
    next = ordinal + 1;
    if (offset + 1 - from > best.to - best.from)
      best = { from, to: offset + 1 };
  }
  const start = ordinals.get(answer.rowIds[best.from]);
  if (best.to === best.from || start === undefined)
    return { part: null, seated, writing };
  const { truncatedAtOrdinal: _truncated, ...rest } = answer;
  const rowIds = answer.rowIds.slice(best.from, best.to);
  return {
    part: rangeResponsePart(
      window,
      {
        ...rest,
        epoch: window.epoch,
        fromOrdinal: start,
        rowIds,
        reachedStart: false,
        reachedEnd: false,
      },
      { from: 0, to: rowIds.length },
    ),
    seated,
    writing,
  };
}

function withSeatedMessages(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
): OpenChatRangeResponse {
  const drawn = new Set(window.spans.flatMap((span) => span.messageIds));
  return {
    ...response,
    messages: response.messages.map((message) =>
      drawn.has(message.messageId)
        ? (heldMessageCopy(window, message.messageId) ?? message)
        : message,
    ),
  };
}

type CachedPage = Pick<
  BodyProofServe,
  "rowIds" | "rowContext" | "messages" | "events"
>;

/**
 * A steer can replace the original assistant with another message ID.
 * The renderer joins both by turn key until a host serve retires the old
 * one. Include all candidate pages before accepting any of them. Two
 * answers can name different assistants for the same indexed turn.
 */
function heldAssistantIds(
  window: TranscriptWindow,
  pages: readonly CachedPage[],
): ReadonlyMap<string, readonly string[]> {
  const turns = new Map<string, string[]>();
  const add = (message: OpenMessage): void => {
    if (message.role !== "assistant") return;
    const key = assistantTurnKey(message);
    const ids = turns.get(key);
    if (ids === undefined) turns.set(key, [message.messageId]);
    else ids.push(message.messageId);
  };
  for (const message of window.liveMessages) add(message);
  for (const entry of window.records.messages.values()) add(entry.record);
  for (const page of pages) for (const message of page.messages) add(message);
  return turns;
}

/**
 * Reuse an accepted page's records in a gap after eviction or a new index.
 * A cache hit proves neither placement nor freshness. Re-project the bodies
 * against this index as for a late range. Only add missing rows: this is not
 * a new serve, and cannot retire live records, stamp witnesses or clear fences.
 */
export function reuseCachedRows(
  window: TranscriptWindow,
  range: OrdinalRange,
  pages: readonly CachedPage[],
  writingTurnId: string | null,
): TranscriptWindow {
  if (!pages.length || window.invalidated || !window.skeletonComplete)
    return window;
  const ordinals = skeletonOrdinalByRowId(window.skeleton);
  if (ordinals.size !== window.rowCount) return window;
  const unavailable = new Set(window.unavailableRowIds);
  const live = new Set(window.liveMessages.map((message) => message.messageId));
  const liveEvents = new Set(window.liveEvents.map((event) => event.eventId));
  const held = heldAssistantIds(window, pages);
  let result = window;
  for (const page of pages) {
    const isProven = rowProof(window, page, ordinals, held);
    const positions = page.rowIds.flatMap((id) => {
      const at = ordinals.get(id);
      return at !== undefined &&
        at >= range.fromOrdinal &&
        at < range.toOrdinal &&
        !isOrdinalSeated(window, at) &&
        !unavailable.has(id) &&
        !id.startsWith("setup-card:") &&
        isProven(id, at, writingTurnId)
        ? [at]
        : [];
    });
    for (let i = 0; i < positions.length;) {
      const start = i++;
      while (i < positions.length && positions[i] === positions[i - 1] + 1) i++;
      const fromOrdinal = positions[start];
      const rowIds = positions
        .slice(start, i)
        .map((at) => window.skeleton[at]?.rowId ?? "");
      result = insertCachedRun(
        result,
        page,
        { fromOrdinal, rowIds },
        { live, liveEvents },
      );
    }
  }
  if (result === window) return window;
  return retireCoveredStaleSpans({
    ...result,
    hydratedBytes: transcriptWindowChargedBytes(result),
  });
}

/** Leave all passive follow fences intact. A host read alone clears them. */
function insertCachedRun(
  window: TranscriptWindow,
  page: CachedPage,
  { fromOrdinal, rowIds }: Pick<HydratedSpan, "fromOrdinal" | "rowIds">,
  {
    live,
    liveEvents,
  }: { live: ReadonlySet<string>; liveEvents: ReadonlySet<string> },
): TranscriptWindow {
  const { messages, events } = recordsForRowIds(
    page.messages,
    page.events,
    { fromOrdinal, rowIds },
    NO_SETUP_EVENTS,
  );
  // Never replace an existing copy, even if only fields outside the digest differ.
  if (
    messages.some(
      (m) =>
        live.has(m.messageId) ||
        window.retainedAssistantSiblings.has(m.messageId) ||
        (window.records.messages.has(m.messageId) &&
          window.records.messages.get(m.messageId)?.record !== m),
    ) ||
    events.some(
      (e) =>
        liveEvents.has(e.eventId) ||
        (window.records.events.has(e.eventId) &&
          window.records.events.get(e.eventId)?.record !== e),
    )
  )
    return window;
  const rowContext = Object.fromEntries(
    rowIds
      .filter((id) => Object.hasOwn(page.rowContext, id))
      .map((id) => [id, page.rowContext[id]]),
  );
  const clock = window.clock + 1;
  const records = seatLedgerRecords(
    window.records,
    messages.filter((m) => !window.records.messages.has(m.messageId)),
    events.filter((e) => !window.records.events.has(e.eventId)),
    clock,
  );
  const { spans } = insertSpan(
    records,
    new Set(window.unsettledByteMessageIds),
    window.spans,
    {
      fromOrdinal,
      rowIds,
      rowContext,
      contextBytes: contextByteLength(rowContext),
      messageIds: messages.map((m) => m.messageId),
      eventIds: events.map((e) => e.eventId),
    },
  );
  return { ...window, records, spans, clock };
}

/** Whether the index describes a served row's body, for one answer. */
function rowProof(
  window: TranscriptWindow,
  answer: CachedPage & Partial<Pick<BodyProofServe, "incompleteRowIds">>,
  ordinals: ReadonlyMap<string, number>,
  held: ReadonlyMap<string, readonly string[]> | null,
): (rowId: string, ordinal: number, writingTurnId: string | null) => boolean {
  const incomplete = new Set(answer.incompleteRowIds);
  const projected = projectRangeRecordRows(answer.messages, answer.events);
  const byRowId = new Map(projected.map((row) => [row.rowId, row]));
  if (held !== null && byRowId.size !== projected.length) return () => false;
  const served =
    held === null
      ? null
      : new Set(
          answer.messages
            .filter((message) => message.role === "assistant")
            .map((message) => message.messageId),
        );
  const provenTurns = new Map<string, boolean>();
  let digests: ReadonlyMap<string, string> | null = null;
  const matches = (rowId: string): boolean => {
    digests ??= transcriptRowBodyDigests(
      projected
        .filter(
          ({ source }) =>
            source.kind !== "assistant-slice" && source.kind !== "steer",
        )
        .map((row) => ({
          ...row,
          context: answer.rowContext[row.rowId] ?? EMPTY_ROW_CONTEXT,
        })),
      answer,
    );
    const digest = digests.get(rowId);
    const ordinal = ordinals.get(rowId);
    return (
      digest !== undefined &&
      ordinal !== undefined &&
      (window.skeletonComplete ||
        ordinal < window.skeletonStreamCoveredThrough) &&
      window.skeleton[ordinal]?.bodyDigest === digest
    );
  };
  return (rowId, ordinal, writingTurnId) => {
    const source = byRowId.get(rowId)?.source;
    if (source === undefined || incomplete.has(rowId)) return false;
    if (source.kind === "stopped-turn") {
      // The digest covers the event alone, and the row draws the message too.
      return matches(rowId) && matches(source.triggeringMessageId);
    }
    if (source.kind !== "assistant-slice" && source.kind !== "steer")
      return matches(rowId);
    const { turnKey } = source;
    if (turnKey === writingTurnId) return false;
    let proven = provenTurns.get(turnKey);
    if (proven === undefined) {
      if (held?.get(turnKey)?.some((id) => !served?.has(id))) return false;
      proven = servedTurnMatchesIndex(window, answer, {
        turnRows: projected.filter(
          (row) =>
            (row.source.kind === "assistant-slice" ||
              row.source.kind === "steer") &&
            row.source.turnKey === turnKey,
        ),
        rowId,
        ordinal,
        servedRowsOnly: false,
        allowPrefix: true,
      });
      provenTurns.set(turnKey, proven);
    }
    return proven;
  };
}

function rangeResponsePart(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
  part: { readonly from: number; readonly to: number },
): OpenChatRangeResponse {
  const fromOrdinal = response.fromOrdinal + part.from;
  const rowIds = response.rowIds.slice(part.from, part.to);
  const kept = new Set(rowIds);
  const { messages, events } = recordsForRowIds(
    response.messages,
    response.events,
    { fromOrdinal, rowIds },
    setupEventsForServe(window, response, response.events, true),
  );
  return {
    ...response,
    fromOrdinal,
    rowIds,
    messages,
    events,
    incompleteRowIds: response.incompleteRowIds?.filter((id) => kept.has(id)),
    rowContext: Object.fromEntries(
      Object.entries(response.rowContext).filter(([id]) => kept.has(id)),
    ),
    reachedStart: response.reachedStart && part.from === 0,
    reachedEnd: response.reachedEnd && part.to === response.rowIds.length,
  };
}

function doubtedRowOffsets(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
  doubts: RangeAnswerDoubts,
): ReadonlySet<number> {
  const projected = projectRangeRecordRows(response.messages, response.events);
  const byRowId = new Map(projected.map((row) => [row.rowId, row]));
  const stale = new Set(
    response.messages
      .filter(doubts.mayPredateWrite)
      .map((message) => message.messageId),
  );
  const provenTurns = new Map<string, boolean>();
  const doubted = new Set<number>();
  for (const [offset, rowId] of response.rowIds.entries()) {
    const source = byRowId.get(rowId)?.source;
    // A row its records do not project cannot be told apart from their turn.
    const inDoubt =
      doubts.rewritten.has(response.fromOrdinal + offset) ||
      (source === undefined
        ? stale.size > 0
        : rowRecordIds(source).messageIds.some((id) => stale.has(id)));
    if (!inDoubt) continue;
    if (source?.kind !== "assistant-slice" && source?.kind !== "steer") {
      doubted.add(offset);
      continue;
    }
    let proven = provenTurns.get(source.turnKey);
    if (proven === undefined) {
      proven =
        source.turnKey !== doubts.writingTurnId &&
        servedTurnMatchesIndex(window, response, {
          turnRows: projected.filter(
            (row) =>
              (row.source.kind === "assistant-slice" ||
                row.source.kind === "steer") &&
              row.source.turnKey === source.turnKey,
          ),
          rowId,
          ordinal: response.fromOrdinal + offset,
          servedRowsOnly: doubts.servedRowsOnly,
        });
      provenTurns.set(source.turnKey, proven);
    }
    if (!proven) doubted.add(offset);
  }
  return doubted;
}

/**
 * Whether the index now describes exactly the turn this answer carries.
 *
 * The whole turn, because its rows share records: one slice can match while
 * the record behind it still holds a sibling's earlier body.
 *
 * A turn that asked a question is never proven this way. The answer to it can
 * reach this client before the index does, and an index behind it would vouch
 * for the question as still open.
 */
function servedTurnMatchesIndex(
  window: TranscriptWindow,
  response: CachedPage & Partial<Pick<BodyProofServe, "fromOrdinal">>,
  turn: {
    readonly turnRows: readonly TranscriptRowDescriptor[];
    /** One of the turn's rows, and where the answer served it. */
    readonly rowId: string;
    readonly ordinal: number;
    readonly servedRowsOnly: boolean;
    readonly allowPrefix?: boolean;
  },
): boolean {
  if (!window.skeletonComplete && !turn.allowPrefix) return false;
  const { turnRows, rowId, ordinal, servedRowsOnly } = turn;
  const recordIds = new Set(
    turnRows.flatMap((row) => rowRecordIds(row.source).messageIds),
  );
  if (
    response.messages.some(
      (message) =>
        message.role === "assistant" &&
        recordIds.has(message.messageId) &&
        message.blocks.some((block) => block.type === "interview"),
    )
  )
    return false;
  const fromOrdinal =
    ordinal - turnRows.findIndex((row) => row.rowId === rowId);
  const toOrdinal = fromOrdinal + turnRows.length;
  // Read the neighbour too. Otherwise an unseen continuation of a turn
  // could share the same records and invalidate every preceding slice.
  if (
    !window.skeletonComplete &&
    Math.min(window.rowCount, toOrdinal + 1) >
      window.skeletonStreamCoveredThrough
  )
    return false;
  // Seating part of a turn too large for one frame stops a later answer from
  // seating all of it, and every row left out downloads the turn again.
  if (
    servedRowsOnly &&
    (response.fromOrdinal === undefined ||
      fromOrdinal < response.fromOrdinal ||
      toOrdinal > response.fromOrdinal + response.rowIds.length)
  )
    return false;
  const anchor = window.skeleton[ordinal]?.createdAt;
  if (
    [fromOrdinal - 1, toOrdinal].some((edge) => {
      const entry = window.skeleton[edge];
      return entry?.role !== "system" && entry?.createdAt === anchor;
    })
  )
    return false;
  const context = response.rowContext[rowId] ?? EMPTY_ROW_CONTEXT;
  const digests = transcriptRowBodyDigests(
    turnRows.map((row) => ({
      ...row,
      context: response.rowContext[row.rowId] ?? context,
    })),
    response,
  );
  return turnRows.every((row, index) => {
    const entry = window.skeleton[fromOrdinal + index];
    return (
      entry?.rowId === row.rowId && entry.bodyDigest === digests.get(row.rowId)
    );
  });
}

interface InterviewFenceEvidence {
  readonly recordTurns: ReadonlyMap<string, string>;
  readonly authority: InterviewSeatAuthority | null;
}

export function indexedInterviewRows(
  window: TranscriptWindow,
  serve: Pick<BodyProofServe, "fromOrdinal" | "rowIds" | "messages" | "events">,
  recordTurns: ReadonlyMap<string, string>,
): ReadonlyMap<number, string> {
  const rows = new Map<number, string>();
  if (recordTurns.size === 0) return rows;
  // A persisted steer can carry a shared assistant body without serving
  // any assistant row ID. Include the indexed slices that render it.
  for (const [messageId, { indexed }] of rangeRecordScopes(
    window,
    serve,
    recordTurns,
  )) {
    const turn = recordTurns.get(messageId);
    for (
      let ordinal = indexed.fromOrdinal;
      ordinal < indexed.toOrdinal;
      ordinal += 1
    ) {
      // A named serve can place the record before the replacement skeleton.
      // Its row ID, when supplied, is the identity the fence must follow.
      const offset = ordinal - serve.fromOrdinal;
      const named = offset < 0 ? undefined : serve.rowIds.at(offset);
      const rowId = named ?? window.skeleton[ordinal]?.rowId;
      if (rowId !== undefined && assistantRowTurnKey(rowId) === turn)
        rows.set(ordinal, rowId);
    }
  }
  return rows;
}

function fenceRangeInterviewBodies(
  window: TranscriptWindow,
  serve: BodyProofServe,
  turns: ReadonlySet<string>,
  evidence: InterviewFenceEvidence | null,
): TranscriptWindow {
  if (turns.size === 0) return window;
  const incomplete = new Set(serve.incompleteRowIds);
  const fences = new Map(window.passiveFollowBodyFences);
  for (const [offset, rowId] of serve.rowIds.entries()) {
    const ordinal = serve.fromOrdinal + offset;
    const turnId = assistantRowTurnKey(rowId);
    const indexed = window.skeleton[ordinal];
    if (
      turnId !== null &&
      turns.has(turnId) &&
      (indexed === undefined || indexed.rowId === rowId)
    ) {
      fences.set(ordinal, rowId);
      if (!incomplete.has(rowId)) {
        evidence?.authority?.unconfirmedInterviewRows?.add(ordinal);
        evidence?.authority?.interviewFenceRows.add(ordinal);
      }
    }
  }
  if (evidence !== null) {
    for (const [ordinal, rowId] of indexedInterviewRows(
      window,
      serve,
      evidence.recordTurns,
    )) {
      fences.set(ordinal, rowId);
      evidence.authority?.interviewFenceRows.add(ordinal);
    }
  }
  return { ...window, passiveFollowBodyFences: fences };
}

function retainServedInterviewFences(
  window: TranscriptWindow,
  serve: BodyProofServe,
  authority: InterviewSeatAuthority,
): void {
  if (window.passiveFollowBodyFences.size === 0) return;
  const recordTurns = new Map<string, string>();
  for (const fact of authority.servedInterviewProgress) {
    recordTurns.set(fact.messageId, fact.turnId);
  }
  for (const observation of authority.interviewObservations) {
    recordTurns.set(observation.messageId, observation.turnId);
  }
  for (const [ordinal, rowId] of indexedInterviewRows(
    window,
    serve,
    recordTurns,
  )) {
    // A successful lifecycle reconciliation can still leave the installed
    // copy at odds with its indexed digest. Carry the decision into that
    // fence without making this another reason to spend a retry.
    if (window.passiveFollowBodyFences.get(ordinal) === rowId)
      authority.interviewFenceRows.add(ordinal);
  }
}

function fenceReconciledInterviewBodies(
  window: TranscriptWindow,
  serve: BodyProofServe,
  installed: readonly OpenMessage[],
  recordIds: ReadonlySet<string> | null,
): TranscriptWindow {
  if (recordIds === null || installed === serve.messages) return window;
  // A serve that needs a local interview correction has yet to prove its body.
  const rewritten = new Map<string, string>();
  for (const [index, message] of installed.entries()) {
    const wire = serve.messages[index];
    if (
      message.role === "assistant" &&
      wire.role === "assistant" &&
      recordIds.has(message.messageId) &&
      message !== wire &&
      !jsonValuesEqual(
        message.blocks.filter(({ type }) => type === "interview"),
        wire.blocks.filter(({ type }) => type === "interview"),
      )
    )
      rewritten.set(message.messageId, assistantTurnKey(message));
  }
  const rows = indexedInterviewRows(window, serve, rewritten);
  return rows.size === 0
    ? window
    : {
        ...window,
        passiveFollowBodyFences: new Map([
          ...window.passiveFollowBodyFences,
          ...rows,
        ]),
      };
}

function confirmInterviewBodyServe(input: {
  readonly window: TranscriptWindow;
  readonly serve: BodyProofServe;
  readonly selected: readonly OpenMessage[];
  readonly reconciled: ReconciledRangeInterviews | null;
  readonly authority: InterviewSeatAuthority | null;
  readonly recordsToVerify: ReadonlySet<string> | null;
  readonly confirmsBodyProof: boolean;
  readonly witnesses: ImageWitnessStore | null;
}): {
  readonly window: TranscriptWindow;
  readonly messages: readonly OpenMessage[];
} {
  const {
    window,
    serve,
    selected,
    reconciled,
    authority,
    recordsToVerify,
    confirmsBodyProof,
    witnesses,
  } = input;
  if (reconciled === null)
    return settleRetainedAssistantSiblings({
      window,
      serve,
      selected,
      confirmsBodyProof,
      witnesses,
    });
  const siblings = reconcileServedInterviewSiblings({
    window,
    serve,
    reconciled,
  });
  const seated = siblings.reconciled;
  const sourceWindow =
    siblings.liveMessages === window.liveMessages
      ? window
      : { ...window, liveMessages: siblings.liveMessages };
  if (witnesses !== null) {
    for (const { source, message } of seated.rewrites)
      witnesses.carryRewrittenCopy(source, message);
  }
  // A provisional settlement may be newer than the first durable body.
  // Confirm the installed copy, including any durable lifecycle rewrites.
  const bodyWindow = fenceRangeInterviewBodies(
    fenceReconciledInterviewBodies(
      sourceWindow,
      serve,
      seated.messages,
      recordsToVerify,
    ),
    serve,
    seated.changedTransferTurns,
    null,
  );
  const remembered = rememberRetainedAssistantSiblings(
    bodyWindow,
    serve,
    seated.messages,
    siblings.extendedBlocks,
  );
  const settled = settleRetainedAssistantSiblings({
    window: remembered,
    serve,
    selected: seated.messages,
    confirmsBodyProof,
    witnesses,
  });
  const fenced = fenceRangeInterviewBodies(
    settled.window,
    serve,
    seated.ambiguousTurns,
    {
      recordTurns: seated.ambiguousRecordTurns,
      authority,
    },
  );
  if (authority !== null) retainServedInterviewFences(fenced, serve, authority);
  return { window: fenced, messages: settled.messages };
}

function rememberSnapshotInterviewTransfers(
  output: RangeInterviewObservation[],
  reconciled: ReconciledRangeInterviews,
): void {
  for (const {
    observation,
    installed,
    seatedBlocks,
  } of reconciled.transferred) {
    // The reconciler returns the blocks of the exact durable copy it chose.
    // A separate same-turn record can reuse this interview's block ID.
    const owner = reconciled.messages.find(
      (message) =>
        message.role === "assistant" && message.blocks === seatedBlocks,
    );
    if (owner?.role !== "assistant") continue;
    output.push({
      ...observation,
      messageId: owner.messageId,
      block: installed,
      reusedBlockId: interviewBlockIdIsRepeated(
        owner.blocks,
        installed.blockId,
      ),
    });
  }
}

function uniqueSnapshotBlocks(
  blocks: readonly OpenContentBlock[],
): ReadonlyMap<string, OpenContentBlock | null> {
  const unique = new Map<string, OpenContentBlock | null>();
  for (const block of blocks)
    unique.set(block.blockId, unique.has(block.blockId) ? null : block);
  return unique;
}

/** A same-owner text delta can extend its prefix, including across a snapshot. */
function newerSnapshotSibling(
  body: OpenContentBlock,
  observed: OpenContentBlock | null | undefined,
): OpenContentBlock {
  if (
    body.type === "text" &&
    observed?.type === "text" &&
    body.parentBlockId === observed.parentBlockId &&
    (body.providerNotice ?? null) === null &&
    (observed.providerNotice ?? null) === null &&
    jsonValuesEqual(body.browserSession, observed.browserSession) &&
    observed.timestamp >= body.timestamp &&
    observed.text.length > body.text.length &&
    observed.text.startsWith(body.text)
  )
    return observed;
  return body;
}

function snapshotSiblingCovers(
  body: OpenContentBlock,
  local: OpenContentBlock,
): boolean {
  return (
    jsonValuesEqual(body, local) || newerSnapshotSibling(local, body) === body
  );
}

function siblingInImageContext(
  sibling: OpenContentBlock | null | undefined,
  message: Extract<OpenMessage, { role: "assistant" }>,
  other: Extract<OpenMessage, { role: "assistant" }> | null,
): OpenContentBlock | undefined {
  if (sibling === null || sibling === undefined) return undefined;
  if (
    sibling.type !== "text" ||
    (!sibling.text.includes("![") && !/<img\b/iu.test(sibling.text))
  )
    return sibling;
  if (other === null) return undefined;
  if (jsonValuesEqual(message.imageResolutions, other.imageResolutions))
    return sibling;
  // Only compare simple inline image syntax. Anything ambiguous stays separate.
  const sources: string[] = [];
  const rest = sibling.text.replace(
    /!\[[^\]\\]*\]\(([A-Za-z0-9._~:/?#@!$'*,;=%+-]+)\)/gu,
    (_whole, source: string) => {
      sources.push(source);
      return "";
    },
  );
  if (sources.length === 0 || rest.includes("![") || /<img\b/iu.test(rest))
    return undefined;
  const resolution = (
    record: Extract<OpenMessage, { role: "assistant" }>,
    source: string,
  ) =>
    findAssistantImageResolution(
      record.imageResolutions,
      source,
      (entry) => entry,
    );
  return sources.every((source) => {
    if (/%(?![0-9a-f]{2})/iu.test(source)) return false;
    // The renderer decodes local paths before matching a resolution and uses
    // the authored URL for remote images.
    const lookupSource = decodedLocalImageSource(source) ?? source;
    return jsonValuesEqual(
      resolution(message, lookupSource),
      resolution(other, lookupSource),
    );
  })
    ? sibling
    : undefined;
}

function mergeSnapshotSiblingBlocks(input: {
  readonly message: Extract<OpenMessage, { role: "assistant" }>;
  readonly turnBlocks: ReadonlyMap<string, OpenContentBlock | null>;
  readonly live: Extract<OpenMessage, { role: "assistant" }>;
  readonly held: OpenMessage | null;
  readonly retired: Set<OpenContentBlock>;
}): Extract<OpenMessage, { role: "assistant" }> {
  const { message, turnBlocks, live, held, retired } = input;
  const liveBlocks = uniqueSnapshotBlocks(live.blocks);
  const heldAssistant =
    held?.role === "assistant" &&
    assistantTurnKey(held) === assistantTurnKey(message)
      ? held
      : null;
  const heldBlocks =
    heldAssistant === null ? null : uniqueSnapshotBlocks(heldAssistant.blocks);
  const blocks = message.blocks.map((block) => {
    if (block.type === "interview" || turnBlocks.get(block.blockId) !== block)
      return block;
    const retained = newerSnapshotSibling(
      block,
      siblingInImageContext(
        heldBlocks?.get(block.blockId),
        message,
        heldAssistant,
      ),
    );
    const local = siblingInImageContext(
      liveBlocks.get(block.blockId),
      message,
      live,
    );
    const chosen = newerSnapshotSibling(retained, local);
    if (
      local &&
      local.type !== "interview" &&
      snapshotSiblingCovers(chosen, local)
    )
      retired.add(local);
    return chosen;
  });
  return blocks.every((block, index) => block === message.blocks[index])
    ? message
    : { ...message, blocks };
}

/** Keep a still-unmatched decision without also drawing served sibling blocks. */
function reconcileServedInterviewSiblings(input: {
  readonly window: TranscriptWindow;
  readonly serve: BodyProofServe;
  readonly reconciled: ReconciledRangeInterviews;
}): {
  readonly reconciled: ReconciledRangeInterviews;
  readonly liveMessages: readonly OpenMessage[];
  readonly extendedBlocks: ReadonlyMap<string, readonly AssistantTextBlock[]>;
} {
  const { window, serve, reconciled } = input;
  const liveMessages = retireTransferredInterviews(
    window.liveMessages,
    reconciled.transferred,
  );
  const retainedIds = liveInterviewMessageIds(window.liveMessages);
  if (retainedIds === undefined)
    return { reconciled, liveMessages, extendedBlocks: new Map() };
  const unresolvedIds = liveInterviewMessageIds(liveMessages);

  const complete = completeServedRowIds(serve.rowIds, serve.incompleteRowIds);
  const namedTurns = new Set(complete.map(assistantRowTurnKey));
  const served = servedAssistantTurns(
    complete,
    reconciled.messages,
    serve.events,
  );
  const pending = new Map<
    string,
    Extract<OpenMessage, { role: "assistant" }>
  >();
  for (const message of window.liveMessages) {
    if (message.role !== "assistant" || !retainedIds.has(message.messageId))
      continue;
    const turn = assistantTurnKey(message);
    if (namedTurns.has(turn) && served.has(turn)) pending.set(turn, message);
  }
  if (pending.size === 0)
    return { reconciled, liveMessages, extendedBlocks: new Map() };

  const retired = new Set<OpenContentBlock>();
  const ambiguousTurns = new Set([
    ...reconciled.ambiguousTurns,
    ...[...pending].flatMap(([turn, message]) =>
      unresolvedIds?.has(message.messageId) === true ? [turn] : [],
    ),
  ]);
  const turnBlocks = new Map(
    [...served].map(([turn, message]) => [
      turn,
      uniqueSnapshotBlocks(message.blocks),
    ]),
  );
  const rewrites = [...reconciled.rewrites];
  const extendedBlocks = new Map<string, readonly AssistantTextBlock[]>();
  const messages = reconciled.messages.map((message) => {
    if (message.role !== "assistant") return message;
    const turn = assistantTurnKey(message);
    const live = pending.get(turn);
    const blocks = turnBlocks.get(turn);
    if (live === undefined || blocks === undefined) return message;
    const installed = mergeSnapshotSiblingBlocks({
      message,
      turnBlocks: blocks,
      live,
      held: heldMessageCopy(window, message.messageId),
      retired,
    });
    if (installed !== message) {
      extendedBlocks.set(
        message.messageId,
        installed.blocks.filter(
          (block, index): block is AssistantTextBlock =>
            block.type === "text" && block !== message.blocks[index],
        ),
      );
      rewrites.push({ source: message, message: installed });
    }
    return installed;
  });
  return {
    extendedBlocks,
    reconciled: {
      ...reconciled,
      messages,
      rewrites,
      ambiguousTurns,
    },
    liveMessages:
      retired.size === 0
        ? liveMessages
        : liveMessages.map((message) => {
            if (
              message.role !== "assistant" ||
              pending.get(assistantTurnKey(message))?.messageId !==
                message.messageId
            )
              return message;
            const blocks = message.blocks.filter(
              (block) => !retired.has(block),
            );
            return blocks.length === message.blocks.length
              ? message
              : { ...message, blocks };
          }),
  };
}

function siblingPrefixFingerprint(
  block: AssistantTextBlock,
  length: number,
): string {
  return fingerprintRecord({
    type: "text",
    blockId: block.blockId,
    parentBlockId: block.parentBlockId ?? null,
    timestamp: 0,
    status: "completed",
    text: block.text.slice(0, length),
    providerNotice: block.providerNotice ?? null,
    browserSession: block.browserSession,
    externalReply: block.externalReply,
  }).digest;
}

function carriesSiblingPrefix(
  block: OpenContentBlock | null | undefined,
  prefix: RetainedSiblingPrefix,
): boolean {
  return (
    block?.type === "text" &&
    block.text.length >= prefix.length &&
    siblingPrefixFingerprint(block, prefix.length) === prefix.fingerprint
  );
}

function rememberRetainedAssistantSiblings(
  window: TranscriptWindow,
  serve: BodyProofServe,
  installed: readonly OpenMessage[],
  extended: ReadonlyMap<string, readonly AssistantTextBlock[]>,
): TranscriptWindow {
  if (extended.size === 0) return window;
  const rows = projectRangeRecordRows(installed, serve.events);
  const ordinals = new Map(skeletonOrdinalByRowId(window.skeleton));
  for (const [offset, rowId] of serve.rowIds.entries()) {
    if (rowId.length > 0) ordinals.set(rowId, serve.fromOrdinal + offset);
  }
  const retained = new Map(window.retainedAssistantSiblings);
  const overflow = window.untrackedRetainedSiblingRows;
  for (const message of installed) {
    if (message.role !== "assistant") continue;
    const blocks = extended.get(message.messageId);
    if (blocks === undefined) continue;
    const turnId = assistantTurnKey(message);
    const prefixes = new Map(
      retained
        .get(message.messageId)
        ?.prefixes.map((prefix) => [prefix.blockId, prefix]),
    );
    for (const block of blocks) {
      const scope = siblingBlockRows(
        rows,
        ordinals,
        message.messageId,
        block.blockId,
      );
      if (
        scope.size === 0 ||
        [...scope.values()].some((rowId) => overflow.has(rowId))
      )
        continue;
      const previous = prefixes.get(block.blockId);
      if (previous !== undefined && !carriesSiblingPrefix(block, previous))
        continue;
      prefixes.set(block.blockId, {
        blockId: block.blockId,
        length: block.text.length,
        fingerprint: siblingPrefixFingerprint(block, block.text.length),
        rows: scope,
      });
    }
    if (prefixes.size > 0) {
      retained.delete(message.messageId);
      retained.set(message.messageId, {
        turnId,
        prefixes: [...prefixes.values()],
      });
    }
  }
  return limitRetainedSiblingPrefixes(window, retained);
}

function limitRetainedSiblingPrefixes(
  window: TranscriptWindow,
  retained: Map<string, RetainedAssistantSiblings>,
): TranscriptWindow {
  let count = 0;
  for (const record of retained.values()) count += record.prefixes.length;
  if (count <= MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES)
    return { ...window, retainedAssistantSiblings: retained };

  const untracked = new Set(window.untrackedRetainedSiblingRows);
  for (const record of retained.values()) {
    for (const prefix of record.prefixes) {
      if (count <= MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES) break;
      for (const rowId of prefix.rows.values()) untracked.add(rowId);
      count -= 1;
    }
  }
  for (const [messageId, record] of retained) {
    const prefixes = record.prefixes.filter(
      ({ rows }) => ![...rows.values()].some((rowId) => untracked.has(rowId)),
    );
    if (prefixes.length === 0) retained.delete(messageId);
    else if (prefixes.length !== record.prefixes.length)
      retained.set(messageId, { ...record, prefixes });
  }
  return {
    ...window,
    retainedAssistantSiblings: retained,
    untrackedRetainedSiblingRows: untracked,
  };
}

function siblingBlockRows(
  rows: readonly TranscriptRowDescriptor[],
  ordinals: ReadonlyMap<string, number>,
  messageId: string,
  blockId: string,
): ReadonlyMap<number, string> {
  const scope = new Map<number, string>();
  for (const { rowId, source } of rows) {
    if (
      source.kind !== "assistant-slice" ||
      !source.messageIds.includes(messageId) ||
      !source.blockIds.includes(blockId)
    )
      continue;
    const ordinal = ordinals.get(rowId);
    if (ordinal !== undefined) scope.set(ordinal, rowId);
  }
  return scope;
}

function applySiblingPrefixes(
  window: TranscriptWindow,
  wire: Extract<OpenMessage, { role: "assistant" }>,
  installed: Extract<OpenMessage, { role: "assistant" }>,
  record: RetainedAssistantSiblings,
): {
  readonly message: typeof installed;
  readonly remaining: readonly RetainedSiblingPrefix[];
} {
  const raw = uniqueSnapshotBlocks(wire.blocks);
  const body = uniqueSnapshotBlocks(installed.blocks);
  const held = heldMessageCopy(window, installed.messageId);
  const heldAssistant =
    held?.role === "assistant" && assistantTurnKey(held) === record.turnId
      ? held
      : null;
  const heldBlocks =
    heldAssistant === null ? null : uniqueSnapshotBlocks(heldAssistant.blocks);
  const replacements = new Map<OpenContentBlock, OpenContentBlock>();
  const remaining = record.prefixes.filter((prefix) => {
    const servedBlock = raw.get(prefix.blockId);
    const currentBlock = body.get(prefix.blockId);
    if (
      currentBlock?.type === "text" &&
      carriesSiblingPrefix(servedBlock, prefix) &&
      carriesSiblingPrefix(currentBlock, prefix) &&
      siblingInImageContext(
        { ...currentBlock, text: currentBlock.text.slice(0, prefix.length) },
        wire,
        installed,
      ) !== undefined
    )
      return false;
    const kept = siblingInImageContext(
      heldBlocks?.get(prefix.blockId),
      installed,
      heldAssistant,
    );
    if (currentBlock?.type === "text" && carriesSiblingPrefix(kept, prefix)) {
      const replacement = newerSnapshotSibling(currentBlock, kept);
      if (replacement !== currentBlock)
        replacements.set(currentBlock, replacement);
    }
    return true;
  });
  const message =
    replacements.size === 0
      ? installed
      : {
          ...installed,
          blocks: installed.blocks.map(
            (block) => replacements.get(block) ?? block,
          ),
        };
  return { message, remaining };
}

/** An unnamed serve cannot place a block it omits or describes incompatibly. */
function keepPositionalSiblingBody(
  window: TranscriptWindow,
  selected: Extract<OpenMessage, { role: "assistant" }>,
  prefixes: readonly RetainedSiblingPrefix[],
): typeof selected {
  if (prefixes.length === 0) return selected;
  const held = heldMessageCopy(window, selected.messageId);
  if (
    held?.role !== "assistant" ||
    assistantTurnKey(held) !== assistantTurnKey(selected)
  )
    return selected;
  const oldBlocks = uniqueSnapshotBlocks(held.blocks);
  const newBlocks = uniqueSnapshotBlocks(selected.blocks);
  const losesPrefix = prefixes.some(
    (prefix) =>
      carriesSiblingPrefix(oldBlocks.get(prefix.blockId), prefix) &&
      !carriesSiblingPrefix(newBlocks.get(prefix.blockId), prefix),
  );
  return losesPrefix ? held : selected;
}

function settleRetainedAssistantSiblings(input: {
  readonly window: TranscriptWindow;
  readonly serve: BodyProofServe | Pick<BodyProofServe, "messages">;
  readonly selected: readonly OpenMessage[];
  readonly confirmsBodyProof: boolean;
  readonly witnesses: ImageWitnessStore | null;
}): {
  readonly window: TranscriptWindow;
  readonly messages: readonly OpenMessage[];
} {
  const { window, serve, selected, confirmsBodyProof, witnesses } = input;
  const namedServe = "rowIds" in serve ? serve : null;
  const confirmingServe = confirmsBodyProof ? namedServe : null;
  if (window.retainedAssistantSiblings.size === 0)
    return {
      window:
        confirmingServe === null
          ? window
          : confirmPassiveFollowBodies(window, confirmingServe, selected),
      messages: selected,
    };

  const retained = new Map(window.retainedAssistantSiblings);
  const messages = selected.map((message, index) => {
    const wire = serve.messages[index];
    const record = retained.get(message.messageId);
    if (
      message.role !== "assistant" ||
      wire.role !== "assistant" ||
      record?.turnId !== assistantTurnKey(message)
    )
      return message;
    const { message: installed, remaining } = applySiblingPrefixes(
      window,
      wire,
      message,
      record,
    );
    if (installed !== message)
      witnesses?.carryRewrittenCopy(message, installed);
    if (namedServe === null)
      return keepPositionalSiblingBody(window, installed, remaining);
    if (confirmingServe === null) return installed;
    if (remaining.length === 0) retained.delete(message.messageId);
    else if (remaining.length !== record.prefixes.length)
      retained.set(message.messageId, { ...record, prefixes: remaining });
    return installed;
  });
  // Positional tails can carry the same record before they name its row.
  if (namedServe === null) return { window, messages };
  if (confirmingServe !== null)
    retireReplacedSiblingOwners(window, confirmingServe, messages, retained);
  const withRetained = { ...window, retainedAssistantSiblings: retained };
  const proved =
    confirmingServe === null
      ? withRetained
      : confirmPassiveFollowBodies(withRetained, confirmingServe, messages);
  return { window: fenceRetainedAssistantSiblings(proved), messages };
}

function retireReplacedSiblingOwners(
  window: TranscriptWindow,
  serve: BodyProofServe,
  installed: readonly OpenMessage[],
  retained: Map<string, RetainedAssistantSiblings>,
): void {
  if (window.invalidated || !window.skeletonComplete || retained.size === 0)
    return;

  const present = new Set(serve.messages.map(({ messageId }) => messageId));
  const replaced = [...retained].filter(
    ([messageId]) => !present.has(messageId),
  );
  if (replaced.length === 0) return;

  const completeRows = new Set(
    completeServedRowIds(serve.rowIds, serve.incompleteRowIds),
  );
  const wireDigests = servedBodyDigests(serve, serve.messages);
  const installedDigests = servedBodyDigests(serve, installed);
  const confirmed = new Set<number>();
  for (const [offset, rowId] of serve.rowIds.entries()) {
    const ordinal = serve.fromOrdinal + offset;
    const entry = window.skeleton[ordinal];
    if (
      entry?.rowId === rowId &&
      completeRows.has(rowId) &&
      wireDigests.get(rowId) === entry.bodyDigest &&
      installedDigests.get(rowId) === entry.bodyDigest
    )
      confirmed.add(ordinal);
  }
  if (confirmed.size === 0) return;

  for (const [messageId, record] of replaced) {
    const prefixes = record.prefixes
      .map((prefix) => ({
        ...prefix,
        rows: new Map(
          [...prefix.rows].filter(
            ([ordinal, rowId]) =>
              !confirmed.has(ordinal) ||
              window.skeleton[ordinal]?.rowId !== rowId,
          ),
        ),
      }))
      .filter(({ rows }) => rows.size > 0);
    if (prefixes.length === 0) retained.delete(messageId);
    else retained.set(messageId, { ...record, prefixes });
  }
}

function rebindSiblingRows(
  rows: ReadonlyMap<number, string>,
  indexed: ReadonlyMap<string, readonly number[]>,
): ReadonlyMap<number, string> {
  const exact = new Map<number, string>();
  for (const rowId of new Set(rows.values())) {
    for (const ordinal of indexed.get(rowId) ?? []) exact.set(ordinal, rowId);
  }
  return exact;
}

function reconcileRetainedSiblingRows(
  window: TranscriptWindow,
): TranscriptWindow {
  if (
    (window.retainedAssistantSiblings.size === 0 &&
      window.untrackedRetainedSiblingRows.size === 0) ||
    !window.skeletonComplete ||
    window.invalidated
  )
    return window;

  const watched = new Set(window.untrackedRetainedSiblingRows.values());
  for (const record of window.retainedAssistantSiblings.values()) {
    for (const { rows } of record.prefixes)
      for (const rowId of rows.values()) watched.add(rowId);
  }
  const indexed = new Map<string, number[]>();
  for (const [ordinal, entry] of window.skeleton.entries()) {
    if (entry === undefined || !watched.has(entry.rowId)) continue;
    const ordinals = indexed.get(entry.rowId);
    if (ordinals === undefined) indexed.set(entry.rowId, [ordinal]);
    else ordinals.push(ordinal);
  }

  const retained = new Map<string, RetainedAssistantSiblings>();
  for (const [messageId, record] of window.retainedAssistantSiblings) {
    const prefixes = record.prefixes
      .map((prefix) => ({
        ...prefix,
        rows: rebindSiblingRows(prefix.rows, indexed),
      }))
      .filter(({ rows }) => rows.size > 0);
    if (prefixes.length > 0) retained.set(messageId, { ...record, prefixes });
  }
  return {
    ...window,
    retainedAssistantSiblings: retained,
    untrackedRetainedSiblingRows: new Set(
      [...window.untrackedRetainedSiblingRows].filter((id) => indexed.has(id)),
    ),
  };
}

function fenceRetainedAssistantSiblings(
  window: TranscriptWindow,
): TranscriptWindow {
  if (window.retainedAssistantSiblings.size === 0) return window;
  const fences = new Map(window.passiveFollowBodyFences);
  const withheld = new Map(window.unavailableRowProofWithheld);
  const unavailable = new Set(window.unavailableRowIds);
  for (const record of window.retainedAssistantSiblings.values()) {
    for (const { rows } of record.prefixes) {
      for (const [ordinal, rowId] of rows) {
        if (window.skeleton[ordinal]?.rowId !== rowId) continue;
        fences.set(ordinal, rowId);
        if (unavailable.has(rowId)) withheld.set(ordinal, rowId);
      }
    }
  }
  return {
    ...window,
    passiveFollowBodyFences: fences,
    unavailableRowProofWithheld: withheld,
  };
}

function reconcileSnapshotTailBodies(input: {
  readonly window: TranscriptWindow;
  readonly serve: BodyProofServe;
  readonly selected: readonly OpenMessage[];
  readonly authority: SnapshotInterviewSeatAuthority | undefined;
  readonly confirmsBodyProof: boolean;
  readonly witnesses: ImageWitnessStore | null;
}): {
  readonly window: TranscriptWindow;
  readonly messages: readonly OpenMessage[];
} {
  const { window, serve, selected, authority, confirmsBodyProof, witnesses } =
    input;
  const provisional = liveInterviewMessageIds(window.liveMessages);
  if (authority === undefined && provisional === undefined)
    return confirmInterviewBodyServe({
      window,
      serve,
      selected,
      authority: null,
      reconciled: null,
      recordsToVerify: null,
      confirmsBodyProof,
      witnesses,
    });
  const observations = authority?.interviewObservations ?? [];
  const progress = authority?.servedInterviewProgress ?? [];
  const onlyMessageIds = new Set(
    [...observations, ...progress].map(({ messageId }) => messageId),
  );
  if (provisional !== undefined) {
    const turns = new Set(
      window.liveMessages.flatMap((message) =>
        message.role === "assistant" && provisional.has(message.messageId)
          ? [assistantTurnKey(message)]
          : [],
      ),
    );
    for (const message of serve.messages) {
      if (message.role === "assistant" && turns.has(assistantTurnKey(message)))
        onlyMessageIds.add(message.messageId);
    }
  }
  const reconciled = reconcileRangeInterviews({
    served: serve.messages,
    selected,
    held: (id) => heldMessageCopy(window, id),
    live: window.liveMessages,
    observations,
    servedProgress: progress,
    onlyMessageIds,
  });
  if (authority !== undefined)
    rememberSnapshotInterviewTransfers(
      authority.transferredInterviews,
      reconciled,
    );
  return confirmInterviewBodyServe({
    window,
    serve,
    selected,
    reconciled,
    authority:
      authority === undefined
        ? null
        : {
            ...authority,
            interviewObservations: [
              ...observations,
              ...authority.transferredInterviews,
            ],
          },
    recordsToVerify: onlyMessageIds,
    confirmsBodyProof,
    witnesses,
  });
}

function liveInterviewMessageIds(
  liveMessages: readonly OpenMessage[],
): ReadonlySet<string> | undefined {
  const ids = liveMessages.flatMap((message) =>
    message.role === "assistant" &&
    isTransientLiveAssistantMessageId(message.messageId) &&
    message.blocks.some(
      (block) => block.type === "interview" && isInterviewBlockSettled(block),
    )
      ? [message.messageId]
      : [],
  );
  return ids.length === 0 ? undefined : new Set(ids);
}

function seatCompleteRangeResponse(
  window: TranscriptWindow,
  response: OpenChatRangeResponse,
  input: {
    readonly heldAuthority: HeldBodyAuthority;
    readonly witnesses: ImageWitnessStore | null;
    readonly servedOnly: boolean;
    readonly setupEvidence: SetupSpanEvidence;
  },
): TranscriptWindow {
  const { heldAuthority, witnesses } = input;
  const { servedOnly } = input;
  const activeTurnId = heldActiveTurnId(heldAuthority);
  const servedWindow = noteRestreamBodyServe(
    withoutUnavailableRows(
      window,
      completeServedRowIds(response.rowIds, response.incompleteRowIds),
      response.fromOrdinal,
    ),
    response.fromOrdinal,
    response.rowIds,
  );
  const interviewAuthority =
    typeof heldAuthority === "object" ? heldAuthority : null;
  const selected = preferFresherHeldMessages(
    servedWindow,
    response.messages,
    heldAuthority,
    { witnesses, focusedTurn: interviewAuthority?.focusedTurn },
  );
  const reconciled =
    interviewAuthority !== null
      ? reconcileRangeInterviews({
          served: response.messages,
          selected,
          held: (id) => heldMessageCopy(servedWindow, id),
          live: servedWindow.liveMessages,
          observations: interviewAuthority.interviewObservations,
          servedProgress: interviewAuthority.servedInterviewProgress,
        })
      : null;
  const { window: completeWindow, messages: preferred } =
    confirmInterviewBodyServe({
      window: servedWindow,
      serve: { ...response, incompleteRowIds: response.incompleteRowIds },
      selected,
      reconciled,
      authority: interviewAuthority,
      recordsToVerify: interviewAuthority?.interviewObservations.length
        ? new Set(
            interviewAuthority.interviewObservations.flatMap((fact) =>
              fact.awaitingBody === true ? [fact.messageId] : [],
            ),
          )
        : null,
      confirmsBodyProof: true,
      witnesses,
    });
  const liveMessages = completeWindow.liveMessages;
  // Reconciliation owns the handoff. Turn membership and timestamps cannot
  // retire an interview it left on the live record.
  const retainedLiveInterviews =
    reconciled === null ? undefined : liveInterviewMessageIds(liveMessages);
  const clock = completeWindow.clock + 1;
  const contextBytes = contextByteLength(response.rowContext);
  const messages = keepEqualHeldCopies(
    completeWindow.records,
    preferred,
    witnesses,
  );
  // A record restored from a declared copy is an object a seat may already
  // have stamped; as served, it takes the evidence this seat captures.
  const served = new Set(response.messages);
  for (const message of messages) {
    if (served.has(message)) witnesses?.reseatHeldCopy(message);
  }
  // Range seats stamp; they never reset.
  stampSeatedMessages(witnesses, messages);
  // Records into the LEDGER first, so the span's references resolve and the
  // merge ceiling derives from post-seat truth.
  const records = seatLedgerRecords(
    completeWindow.records,
    messages,
    response.events,
    clock,
  );
  const span: HydratedSpan = {
    fromOrdinal: response.fromOrdinal,
    rowIds: response.rowIds,
    rowContext: response.rowContext,
    messageIds: messages.map((message) => message.messageId),
    eventIds: response.events.map((event) => event.eventId),
    ...input.setupEvidence,
    contextBytes,
  };
  const { spans, retiredSetupCandidates } = insertSpan(
    records,
    new Set(completeWindow.unsettledByteMessageIds),
    completeWindow.spans,
    servedOnly
      ? span
      : coverSharedTurn(completeWindow, span, records, activeTurnId),
  );
  const servedRowIds = completeServedRowIds(
    response.rowIds,
    response.incompleteRowIds,
  );
  const folded: TranscriptWindow = {
    ...completeWindow,
    records,
    spans,
    liveMessages,
    hydratedBytes: chargedWindowBytes(
      records,
      spans,
      liveMessages,
      completeWindow.liveEvents,
    ),
    clock,
  };
  const seated = retiredSetupCandidates
    ? pruneUnreferencedRecords(folded)
    : folded;
  const resolved =
    span.setupEventIdsByRow !== undefined &&
    spans.some(
      (candidate) => candidate.pendingSetupServesByOrdinal !== undefined,
    )
      ? reconcileSpansWithSkeleton(
          seated,
          response.fromOrdinal,
          response.fromOrdinal + response.rowIds.length,
          retainedLiveInterviews,
        )
      : seated;
  return reconcileServedTurnMembership(
    retireCoveredStaleSpans(
      pruneSupersededLiveRecords(
        resolved,
        servedAssistantTurns(servedRowIds, messages, response.events),
        retainedLiveInterviews,
      ),
    ),
    servedTurnMembership(servedRowIds, messages, response.events),
    heldAuthority,
    retainedLiveInterviews,
  );
}

/**
 * Everything the hydrated spans can say about how their rows render, by row id.
 *
 * Merged across spans rather than looked up per span, because the renderer asks
 * by row id and has no idea which span a row came from. Later spans win on the
 * rare duplicate, matching the merge rule inside a span.
 *
 * Rebuilt per publish rather than cached: it is proportional to the CONTEXT-
 * BEARING rows currently hydrated, which is a small fraction of a bounded
 * window, and a cache here would need invalidating on every span mutation.
 */
export function hydratedRowContext(
  window: TranscriptWindow,
): Readonly<Record<string, TranscriptRowContext>> {
  if (window.turnLayout) return window.turnLayout.rowContext;
  const out: Record<string, TranscriptRowContext> = {};
  // Stale first, so a fresh span's context overwrites a carried copy of the
  // same row - the map is keyed by row id, which is the axis stale spans are
  // consumed on. Within the stale tier the NEWEST serve wins a shared row
  // (overlapping carried spans exist after a partial refetch followed by
  // another rebase), matching how {@link dedupeByFreshestSpan} resolves the
  // row's body - tracked per row rather than by sorting, since this runs on
  // the per-token publish path.
  const staleServe = new Map<string, number>();
  for (const span of window.staleSpans) {
    const stamp = spanServeStamp(window, span);
    for (const rowId of Object.keys(span.rowContext)) {
      const seen = staleServe.get(rowId);
      if (seen !== undefined && seen >= stamp) continue;
      staleServe.set(rowId, stamp);
      out[rowId] = span.rowContext[rowId];
    }
  }
  for (const span of window.spans) {
    for (const rowId of Object.keys(span.rowContext)) {
      out[rowId] = span.rowContext[rowId];
    }
    // A complete serve that omits a context key describes an empty context.
    // Consult fresh membership only when there is carried context to clear.
    if (staleServe.size === 0) continue;
    for (const rowId of span.rowIds) {
      if (staleServe.has(rowId) && !Object.hasOwn(span.rowContext, rowId))
        delete out[rowId];
    }
  }
  return out;
}

/**
 * Three-state because "not found" is not an answer on this line.
 *
 * The whole `state.messages` sweep is this distinction, and a boolean would
 * force every caller to pick a side of it silently.
 */
export type WindowRowPresence = "present" | "absent" | "unknown";

/**
 * Does this transcript hold a row that RENDERS as `user`?
 *
 * Answered from the SKELETON, which describes every row rather than the
 * hydrated ones - so it can say "yes" about a row whose body the client has
 * never held, which is exactly what a whole-transcript question needs.
 *
 * `role` is the row's RENDERED role, not a record's: a steer bubble renders as
 * `user` and so counts, while a setup card renders as `system` and does not.
 * That is the right reading here - "has a person already spoken in this chat"
 * is a question about rows.
 *
 * The three states, and why the order matters:
 *
 * - `rowCount === 0` is `absent` and must be checked FIRST. An empty
 *   transcript has an empty skeleton, and an empty skeleton is not `complete`
 *   (no chunk is ever sent for it) - so without this guard a brand-new chat
 *   would report `unknown` and never be answered.
 * - a delivered entry rendering as `user` is `present`, whatever else has yet
 *   to arrive. Chunks add entries; they never retract one.
 * - otherwise the answer turns on whether the skeleton is COMPLETE. A hole is
 *   "not delivered yet", never "no such row", so a partial skeleton with no
 *   user entry genuinely does not know.
 */
export function userRowPresence(window: TranscriptWindow): WindowRowPresence {
  if (window.rowCount === 0) return "absent";
  if (window.skeleton.some((entry) => entry?.role === "user")) return "present";
  return window.skeletonComplete ? "absent" : "unknown";
}

/** A closed line can draw these rows entirely from the index. */
export function indexedActivity(
  entry: RowSkeletonEntry | null | undefined,
): boolean {
  const kind = entry?.outside?.kind;
  return kind === "arrival" || kind === "work";
}

/** An empty chat needs no records. A drawable line alone cannot prove a send absent. */
export function hasTailRecords(window: TranscriptWindow): boolean {
  return lastRowSeated(window, transcriptTailEnd(window));
}

function lastRowSeated(window: TranscriptWindow, end: number): boolean {
  return end === 0 || isOrdinalSeated(window, end - 1);
}

/** Whether the view can show the tail, including a line drawn from its index. */
export function isTailHydrated(window: TranscriptWindow): boolean {
  const end = transcriptTailEnd(window);
  return (
    lastRowSeated(window, end) ||
    (window.outsideView !== undefined &&
      window.skeletonComplete &&
      indexedActivity(window.skeleton[end - 1]))
  );
}

/**
 * Does the window hold EVERY record at or after the one carrying `messageId`?
 *
 * The precondition of a DOWNWARD scan - "is there an undoable edit below this
 * message", "how many artifacts would a revert from here touch". Those read
 * `messages`/`events` as if they were the whole transcript, and on this line
 * they are a window, so a record below the edit point that is merely cold
 * reads identically to one that does not exist.
 *
 * ## Why this is a question and not a fetch
 *
 * The obvious repair - hydrate `[thisRow, rowCount)` before scanning - cannot
 * be built. A range is addressed by ORDINAL, and nothing maps a message id to
 * one: the skeleton is keyed by row id and carries no record identity
 * (`row-skeleton.ts` says so, and says why), and a span's records are a
 * DEDUPLICATED union rather than a parallel array to its `rowIds`. Even given
 * an address the request is unbounded - editing the third message of a 20k-row
 * chat asks for the whole transcript - and it would evict itself while it
 * streamed, since {@link evictTranscriptWindowToBudget} protects only the tail.
 * So the scan cannot be made to always succeed; it can only be made to know
 * when it has succeeded.
 *
 * ## The condition
 *
 * "Everything after this record is held" is a question about ORDINAL COVERAGE
 * from the record's own position onward, and the span that holds it is how that
 * position is found.
 *
 * A record can sit in more than one span - one turn's record set reaches every
 * span its rows do, and `SPAN_MERGE_MAX_BYTES` means those are not always
 * merged (see {@link insertSpan}). So the FIRST holder is the one to measure
 * from, and `spans` is kept sorted by `fromOrdinal`, which makes `find` return
 * exactly that. Measuring from a later copy would answer a weaker question -
 * whether everything after the turn's SECOND slice is held - and answer `true`
 * for a window missing the rows in between.
 *
 * A newly accepted record follows the placed rows. Once a snapshot
 * crosses it, the replacement can include later history. Until a range
 * seats that message, its live copy is displayed after the span records
 * and cannot prove their order for an edit.
 *
 * A Focused window never does: its index leaves out the rows that view does
 * not draw, so holding every row it lists says nothing of the records between
 * them.
 */
export function holdsEveryRecordFrom(
  window: TranscriptWindow,
  messageId: string,
): boolean {
  if (window.focused !== null) return false;
  if (!hasTailRecords(window)) return false;
  if (window.liveMessages.some((message) => message.messageId === messageId)) {
    if (window.snapshotProvisionalMessageIds.includes(messageId)) return false;
    const ordinal = skeletonOrdinalByRowId(window.skeleton).get(messageId);
    return ordinal === undefined || ordinal === window.rowCount - 1;
  }
  const holder = window.spans.find((span) =>
    span.messageIds.includes(messageId),
  );
  if (holder === undefined) return false;
  // Coverage, not a single span. Adjacent spans are no longer always merged
  // (see SPAN_MERGE_MAX_BYTES), so "held all the way to the end" is a question
  // about the CHAIN from this span onward - asking whether one span reaches
  // `rowCount` would answer false for a transcript that is fully held but
  // represented as several touching spans.
  return coversThroughEnd(window, holder.fromOrdinal);
}

/** Is every ordinal from `fromOrdinal` to the end held, across touching spans? */
function coversThroughEnd(
  window: TranscriptWindow,
  fromOrdinal: number,
): boolean {
  let cursor = fromOrdinal;
  for (const span of [...window.spans].sort(
    (left, right) => left.fromOrdinal - right.fromOrdinal,
  )) {
    if (spanEnd(span) <= cursor) continue;
    if (span.fromOrdinal > cursor) return false;
    cursor = spanEnd(span);
    if (cursor >= window.rowCount) return true;
  }
  return cursor >= window.rowCount;
}

/**
 * Every hydrated record, in transcript order, WITHOUT touching anything.
 *
 * What feeds `ChatSessionState.messages` / `.events`. Deliberately not
 * {@link touchTranscriptRange}: that one advances the LRU for the spans a
 * VIEWPORT is showing, and this read covers the whole window — so touching
 * here would warm every span on every frame and flatten the LRU into no order
 * at all.
 */
export function hydratedRecords(window: TranscriptWindow): {
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  /**
   * What these rows render WITH - returned HERE rather than read separately so
   * a consumer cannot publish the records without the context that describes
   * them. Two `set`s would leave a frame rendering rows against the previous
   * hydration's context, which is the bug this whole channel exists to close.
   */
  readonly rowContext: Readonly<Record<string, TranscriptRowContext>>;
} {
  if (window.turnLayout) {
    const { messages, events, rowContext } = window.turnLayout;
    return { messages: messages.records, events: events.records, rowContext };
  }
  // Fresh and stale merged in TRANSCRIPT order, because this function's
  // contract is transcript order and `dedupeByFreshestSpan` fixes each
  // record's POSITION at first encounter (only the body follows `servedAt`).
  // Stale spans keep their previous-coordinate `fromOrdinal`, which is the
  // best transcript-position estimate the client has for them - a completion
  // rebase preserves prefix ordering. Fresh spans win ties so a re-served
  // row's position comes from the current coordinates. The bodies are
  // unaffected: `servedAt` rides the window clock, continuous across a
  // rebase, so every post-rebase serve outranks every carried copy.
  //
  // A LINEAR merge, not a sort: this runs per streaming token, and both
  // tiers are already ordinal-ordered - the fresh spans by invariant, the
  // stale tier because `boundedStaleSpans` orders it at the write.
  const spans =
    window.staleSpans.length === 0
      ? window.spans
      : mergeSpansByOrdinal(window.spans, window.staleSpans);
  return {
    messages: dedupeLedgerRecordsInOrder(
      spans,
      (span) => span.messageIds,
      window.records.messages,
      { items: window.liveMessages, keyOf: (message) => message.messageId },
    ),
    events: dedupeLedgerRecordsInOrder(
      spans,
      (span) => span.eventIds,
      window.records.events,
      { items: window.liveEvents, keyOf: (event) => event.eventId },
    ),
    rowContext: hydratedRowContext(window),
  };
}

/**
 * Merge two ordinal-ordered span tiers, the FIRST winning ties.
 *
 * O(fresh + stale), no allocation beyond the output array - written for the
 * per-token path {@link hydratedRecords} sits on.
 */
function mergeSpansByOrdinal(
  fresh: readonly HydratedSpan[],
  stale: readonly HydratedSpan[],
): readonly HydratedSpan[] {
  const merged: HydratedSpan[] = [];
  let freshIndex = 0;
  let staleIndex = 0;
  while (freshIndex < fresh.length || staleIndex < stale.length) {
    const nextFresh = freshIndex < fresh.length ? fresh[freshIndex] : null;
    const nextStale = staleIndex < stale.length ? stale[staleIndex] : null;
    if (
      nextStale === null ||
      (nextFresh !== null && nextFresh.fromOrdinal <= nextStale.fromOrdinal)
    ) {
      // `nextFresh` is non-null here: the loop condition guarantees at least
      // one side remains, and this branch is taken only when stale is
      // exhausted or fresh leads.
      if (nextFresh !== null) merged.push(nextFresh);
      freshIndex += 1;
      continue;
    }
    merged.push(nextStale);
    staleIndex += 1;
  }
  return merged;
}

/**
 * Every record the window holds, positioned by ORDINAL and bodied by the
 * LEDGER.
 *
 * Position comes from the first span encountered, which the ordinal-ordered
 * walk makes the earliest - the same rule as ever. The body question the
 * pre-ledger version answered with a serve-stamp competition ("the newest
 * SERVE wins, wherever it sits") no longer exists: however many spans
 * reference an id, they resolve to the ONE ledger entry, and a seat replaces
 * that entry - so the newest serve wins by construction rather than by
 * comparison, and the position/body split this function used to enforce is
 * now unrepresentable to get wrong.
 *
 * Spans FIRST, live records after, and both facts matter. Chronologically an
 * unplaced record is the newest thing the client has, so it sorts last anyway;
 * and a live copy never displaces a ledger one, so if the record has already
 * landed in a span the authoritative copy wins even in the window between its
 * arrival and the prune.
 *
 * ONE pass, deliberately: this runs on the streaming path (a block delta
 * republishes `messages`), so it is held to the same standard as everything
 * else there - a constant factor over the records the window holds, never a
 * second walk and never a sort.
 */
function dedupeLedgerRecordsInOrder<T>(
  spans: readonly HydratedSpan[],
  pickIds: (span: HydratedSpan) => readonly string[],
  ledger: ReadonlyMap<string, LedgerRecordEntry<T>>,
  live: {
    readonly items: readonly T[];
    readonly keyOf: (item: T) => string;
  },
): readonly T[] {
  const out: T[] = [];
  const placed = new Set<string>();
  const groups = new Set<readonly string[]>();
  for (const span of spans) {
    const ids = pickIds(span);
    if (groups.has(ids)) continue;
    groups.add(ids);
    for (const id of ids) {
      if (placed.has(id)) continue;
      const entry = ledger.get(id);
      if (entry === undefined) continue;
      placed.add(id);
      out.push(entry.record);
    }
  }
  for (const item of live.items) {
    const key = live.keyOf(item);
    if (placed.has(key)) continue;
    placed.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Advance `touchedAt` on every span overlapping `range`.
 *
 * The read half of the LRU. The viewport report calls this for the region the
 * reader is actually looking at, so a span the reader RETURNED to is warm
 * even though no fetch was ever planned for it - already hydrated means no
 * gap, no gap means no request, and without this call nothing else would ever
 * re-touch it. The failure that leaves is concrete: a fast scroll puts
 * several requests in flight, the reader settles back on an old span, and the
 * late responses push the cache over budget - evicting the span under the
 * reader as "coldest" while keeping scrollback they already left.
 *
 * The STALE tier needs it more, not less. Warmth is the only thing that
 * speaks for a carried span - it has no tail, viewport or required-ordinal
 * protection - so a stale span the reader is looking at and that nothing
 * re-touches is the first thing {@link boundedStaleSpans} discards when an
 * unrelated late range grows the fresh tier. The rows on screen would then
 * repaint as placeholders until their own request lands, which is the flash
 * the tier exists to prevent.
 *
 * Identity-stable when nothing overlaps AND the range is unchanged, so a
 * viewport RESTING on placeholders or the unplaced live tail does not churn
 * the store. Deliberately weaker than "stable whenever nothing overlaps": the
 * range itself is recorded (see {@link TranscriptWindow.visibleOrdinals}), so
 * scrolling across a region no span holds now costs one window identity per
 * distinct range. That is the case the stale tier's protection most needs -
 * the reader is over rows only a carry is drawing - and gating the record on a
 * non-empty tier would withhold it at exactly the moment a rebase creates the
 * carry, since the bound runs before any new report can arrive.
 */
export function touchTranscriptRange(
  window: TranscriptWindow,
  range: OrdinalRange | null,
): TranscriptWindow {
  // `null` is "no placed row is visible" - the reader is on the unplaced live
  // tail. It warms nothing, but it must still CLEAR the stored range: a
  // retained one goes on exempting carries the reader has scrolled away from,
  // and an exemption is exactly what the budget cannot argue with. This is the
  // one entry point for "the viewport moved", so the clear belongs here rather
  // than beside the caller's early return.
  if (range === null) {
    return window.visibleOrdinals === null
      ? window
      : { ...window, visibleOrdinals: null };
  }
  if (window.turnLayout) {
    const clock = window.clock + 1;
    const touched = new Map(window.turnLayout.touched);
    for (const { ordinal, turnId } of window.turnLayout.rows) {
      if (ordinal !== null && overlapsDemand(range, ordinal, ordinal + 1))
        touched.set(turnId, clock);
    }
    return {
      ...window,
      clock,
      visibleOrdinals: range,
      turnLayout: { ...window.turnLayout, touched },
    };
  }
  return touchSpanRange(window, range);
}

function touchSpanRange(
  window: TranscriptWindow,
  range: OrdinalRange,
): TranscriptWindow {
  const overlaps = (span: HydratedSpan): boolean =>
    overlapsDemand(range, span.fromOrdinal, spanEnd(span));
  const staleDrawn = staleRowDrawnIn(window, window.staleSpans, range);
  const staleVisible = (span: HydratedSpan): boolean => {
    const rowDrawn = staleDrawn(span);
    return span.rowIds.some((rowId, offset) => rowDrawn(rowId, offset));
  };
  const touchedSpans = window.spans.some(overlaps);
  const touchedStale = window.staleSpans.some((span) => staleVisible(span));
  // The range is recorded even when nothing is warmed by it. The two answer
  // different questions: warmth is "which span did the reader just read", and
  // {@link TranscriptWindow.visibleOrdinals} is "where is the reader now" -
  // which the stale tier's budget needs precisely when the viewport is over
  // rows no span holds yet, since that is when a carry is drawing them.
  const sameRange =
    window.visibleOrdinals !== null &&
    sameOrdinalDemand(window.visibleOrdinals, range);
  if (!touchedSpans && !touchedStale) {
    return sameRange ? window : { ...window, visibleOrdinals: range };
  }
  const clock = window.clock + 1;
  // The bump lands on the records backing the rows each span is drawing IN
  // the range - per row, not per span. A span is warm because its drawn
  // records are, and the max-derivation ({@link spanTouchStamp}) turns one
  // in-range row's bump into whole-span warmth for eviction, so scoping loses
  // nothing there. What it buys is containment: a ledger record is shared, so
  // bumping one a span merely HOLDS for the range (a row the fresh tier
  // draws, a duplicate a fresher owner draws, a row outside the viewport)
  // would warm every other span referencing it - rider warmth crossing tiers
  // through the alias, the tie factory reborn one level down. The span arrays
  // keep their identity, which is what lets every (spans, revision)-keyed
  // memo survive a viewport report.
  const touchedMessageIds = new Set<string>();
  const touchedEventIds = new Set<string>();
  const collect = (
    span: HydratedSpan,
    drawn: (rowId: string, offset: number) => boolean,
  ): void => {
    const rows = new Set<string>();
    const turnKeys = new Set<string>();
    span.rowIds.forEach((rowId, offset) => {
      if (rowId === "" || !drawn(rowId, offset)) return;
      rows.add(rowId);
      const turnKey = assistantRowTurnKey(rowId);
      if (turnKey !== null) turnKeys.add(turnKey);
    });
    if (rows.size === 0) return;
    const draws = spanDrawsForRows(window, span, rows, turnKeys);
    for (const id of draws.messageIds) touchedMessageIds.add(id);
    for (const id of draws.eventIds) touchedEventIds.add(id);
  };
  if (touchedSpans) {
    for (const span of window.spans) {
      if (!overlaps(span)) continue;
      // The fresh tier draws its rows at its own ordinals, so "in range" is
      // plain arithmetic here; the stale tier's per-row rule is the seat
      // truth ({@link staleRowDrawnIn}).
      collect(span, (_rowId, offset) => {
        const ordinal = span.fromOrdinal + offset;
        return overlapsDemand(range, ordinal, ordinal + 1);
      });
    }
  }
  if (touchedStale) {
    for (const span of window.staleSpans) {
      collect(span, staleDrawn(span));
    }
  }
  // No revision bump: warmth is not something the structural memos read.
  const records = {
    messages: withTouchStamp(window.records.messages, touchedMessageIds, clock),
    events: withTouchStamp(window.records.events, touchedEventIds, clock),
    revision: window.records.revision,
  };
  inPlaceSteps.set(records, {
    from: new WeakRef(window.records),
    messageId: null,
  });
  return {
    ...window,
    visibleOrdinals: sameRange ? window.visibleOrdinals : range,
    records,
    clock,
  };
}

/**
 * Copy a ledger map with `touchedAt` advanced to `clock` on the given ids.
 * Ids the ledger does not hold are skipped - the touch is a bump, not a seat.
 */
function withTouchStamp<T>(
  entries: ReadonlyMap<string, LedgerRecordEntry<T>>,
  ids: ReadonlySet<string>,
  clock: number,
): ReadonlyMap<string, LedgerRecordEntry<T>> {
  const next = new Map(entries);
  for (const id of ids) {
    const entry = next.get(id);
    if (entry !== undefined) next.set(id, { ...entry, touchedAt: clock });
  }
  return next;
}

/**
 * Is this carried span drawing any of the rows currently on screen?
 *
 * Not an ordinal overlap: a stale span keeps its PREVIOUS coordinates, so
 * comparing them against a range expressed in the replacement space compares
 * two different spaces. The honest question is where the row merger actually
 * draws it, which is `seatStaleRows`' rule - so this REPRODUCES that rule
 * rather than approximating it, and every refusal below is one of its own:
 *
 * - The marker is "identity unverified" rather than an id, and `seatStaleRows`
 *   returns on it before considering position, so it is never drawn at all -
 *   not even at its old ordinal. Warming a marker-only carry credits it with
 *   rows it does not put on screen.
 * - A row the FRESH tier draws is seated from that copy, and the carry loses.
 * - A NAMED row draws at its name and never falls back, so name is decided
 *   BEFORE the hole rather than beside it. Read as either-or, a row the
 *   replacement index names off-screen still reads as visible whenever its old
 *   ordinal happens to land in an unarrived hole in view.
 * - Of two carries holding one row, only the FRESHEST SERVE draws it
 *   ({@link staleRowOwners}), so the staler duplicate earns no warmth from it.
 *   Equalizing them instead would hand the tie to {@link boundedStaleSpans}'
 *   secondary key and make a squeeze's outcome turn on that, when the answer
 *   here is already known.
 *
 *   Only on the NAMED branch, and the restriction is the difference between
 *   the two branches rather than caution: a named row resolves to ONE ordinal
 *   whichever carry holds it, so every later refusal in the merger falls the
 *   same way for both and the owner's win is unconditional. An unnamed row
 *   falls back to each carry's OWN old ordinal, so an owner that cannot seat
 *   (its hole already filled) leaves a duplicate at a different ordinal that
 *   still can - and refusing that one warmth would be a missed bump, the
 *   direction this function must not err in.
 *
 * What it cannot reproduce is the pair of refusals that depend on RENDERED
 * models - an ordinal another model already took, and a row whose model the
 * renderer withheld. Those live in the row merger and nothing here can see
 * them, so this stays a slight over-estimate; the direction is deliberate,
 * since the cost of a missed bump (the on-screen carry evicted) is the failure
 * the bump exists to prevent and the cost of a spare one is a colder span
 * surviving a squeeze.
 */
function staleSpanVisibleIn(
  window: TranscriptWindow,
  carries: readonly HydratedSpan[],
  range: OrdinalRange,
): (span: HydratedSpan) => boolean {
  const drawn = staleRowDrawnIn(window, carries, range);
  return (span) => {
    const rowDrawn = drawn(span);
    return span.rowIds.some((rowId, offset) => rowDrawn(rowId, offset));
  };
}

/**
 * The per-ROW half of {@link staleSpanVisibleIn}: is this carry drawing THIS
 * row inside `range`? {@link touchTranscriptRange} needs the row-level answer
 * because its bump lands on records, and a record is shared - crediting it for
 * a row this carry does NOT draw (one the fresh tier or a fresher owner does)
 * warms every other span referencing the same ledger entry, which is exactly
 * the rider warmth the draws relation exists to refuse.
 */
function staleRowDrawnIn(
  window: TranscriptWindow,
  carries: readonly HydratedSpan[],
  range: OrdinalRange,
): (span: HydratedSpan) => (rowId: string, offset: number) => boolean {
  // Over the CANDIDATE set rather than `window.staleSpans`, because
  // `boundedStaleSpans` asks this about spans it has not seated yet - and
  // ownership is only meaningful within the set being weighed.
  //
  // No carry, no question - and this runs on every viewport report, so the
  // ordinary window must not pay for the lookups below.
  if (carries.length === 0) return () => () => false;
  const from = Math.max(0, range.fromOrdinal);
  const to = Math.min(range.toOrdinal, window.rowCount);
  if (from >= to) return () => () => false;
  const namedAt = skeletonOrdinalByRowId(window.skeleton);
  const drawnByFreshTier = freshDrawnRowIds(window.spans);
  const ownerOf = staleRowOwners(window, carries);
  return (span) => (rowId, offset) => {
    if (rowId === "" || drawnByFreshTier.has(rowId)) return false;
    const named = namedAt.get(rowId);
    if (named !== undefined) {
      if (ownerOf.get(rowId) !== span) return false;
      return (
        named >= from && named < to && overlapsDemand(range, named, named + 1)
      );
    }
    const oldOrdinal = span.fromOrdinal + offset;
    return (
      oldOrdinal >= from &&
      oldOrdinal < to &&
      overlapsDemand(range, oldOrdinal, oldOrdinal + 1) &&
      window.skeleton[oldOrdinal] === undefined
    );
  };
}

/**
 * While the new index streams, request the first part of a gap that lacks
 * even a carried row. Use current positions for rows the index has moved.
 */
export function firstGapWithoutCarry(
  window: TranscriptWindow,
  range: OrdinalRange,
  visible: OrdinalRange | null,
): OrdinalRange | null {
  if (window.skeletonComplete || window.staleSpans.length === 0) return range;
  // The planner normally stops at the first gap. A carried first gap
  // must not delay a later visible gap on the other side of a fresh span.
  const later =
    visible !== null && !visible.runs && range.toOrdinal < visible.toOrdinal
      ? transcriptHydrationGaps(window, {
          fromOrdinal: Math.max(range.toOrdinal, visible.fromOrdinal),
          toOrdinal: visible.toOrdinal,
        })
      : [];
  const drawn = staleRowDrawnIn(window, window.staleSpans, {
    fromOrdinal: range.fromOrdinal,
    toOrdinal: Math.max(range.toOrdinal, visible?.toOrdinal ?? range.toOrdinal),
  });
  const named = skeletonOrdinalByRowId(window.skeleton);
  const covered = new Set<number>();
  for (const span of window.staleSpans) {
    const includes = drawn(span);
    span.rowIds.forEach((id, offset) => {
      if (includes(id, offset))
        covered.add(named.get(id) ?? span.fromOrdinal + offset);
    });
  }
  for (const gap of [range, ...later]) {
    let fromOrdinal = gap.fromOrdinal;
    while (fromOrdinal < gap.toOrdinal && covered.has(fromOrdinal))
      fromOrdinal++;
    if (fromOrdinal === gap.toOrdinal) continue;
    let toOrdinal = fromOrdinal + 1;
    while (toOrdinal < gap.toOrdinal && !covered.has(toOrdinal)) toOrdinal++;
    return { fromOrdinal, toOrdinal };
  }
  return null;
}

/**
 * The sub-ranges of `range` that are NOT hydrated, in ordinal order.
 *
 * Clamped to `rowCount`, so a caller that asks past the end of the transcript
 * gets no gap rather than a request the host would answer with nothing.
 */
function allTranscriptHydrationGaps(
  window: TranscriptWindow,
  range: OrdinalRange,
  skips: RowSkip,
): readonly OrdinalRange[] {
  const from = Math.max(0, range.fromOrdinal);
  const to = Math.min(window.rowCount, range.toOrdinal);
  if (to <= from) return [];
  // Spans are sorted and disjoint. A single required row should not
  // copy and scan every span in the chat to find the one that covers it.
  const { spans } = window;
  let start = 0;
  let end = spans.length;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (spanEnd(spans[mid]) <= from) start = mid + 1;
    else end = mid;
  }
  const gaps: OrdinalRange[] = [];
  let cursor = from;
  for (let i = start; i < spans.length; i++) {
    const span = spans[i];
    if (span.fromOrdinal >= to) break;
    if (span.fromOrdinal > cursor) {
      gaps.push({ fromOrdinal: cursor, toOrdinal: span.fromOrdinal });
    }
    cursor = Math.max(cursor, spanEnd(span));
    if (cursor >= to) break;
  }
  if (cursor < to) gaps.push({ fromOrdinal: cursor, toOrdinal: to });
  return window.focused === null ? gaps : gapsOfShownRows(window, gaps, skips);
}

/** Which rows of a Focused window a read passes over. */
type RowSkip = (window: TranscriptWindow, ordinal: number) => boolean;

/**
 * `gaps` from their first to their last row that is shown. A row that is not,
 * between two others, stays in the read around it: a turn whose parts such rows
 * separate is then one read, and its answer one copy of the turn.
 */
function gapsOfShownRows(
  window: TranscriptWindow,
  gaps: readonly OrdinalRange[],
  skips: RowSkip,
): readonly OrdinalRange[] {
  return gaps.flatMap((gap) => {
    let { fromOrdinal, toOrdinal } = gap;
    while (fromOrdinal < toOrdinal && skips(window, fromOrdinal))
      fromOrdinal += 1;
    while (fromOrdinal < toOrdinal && skips(window, toOrdinal - 1))
      toOrdinal -= 1;
    return fromOrdinal < toOrdinal ? [{ fromOrdinal, toOrdinal }] : [];
  });
}

/** `gaps` cut at every ordinal `skips` names. */
function gapsAround(
  gaps: readonly OrdinalRange[],
  skips: (ordinal: number) => boolean,
): readonly OrdinalRange[] {
  const kept: OrdinalRange[] = [];
  for (const gap of gaps) {
    let runStart: number | null = null;
    for (let ordinal = gap.fromOrdinal; ordinal < gap.toOrdinal; ordinal += 1) {
      if (skips(ordinal)) {
        if (runStart !== null) {
          kept.push({ fromOrdinal: runStart, toOrdinal: ordinal });
          runStart = null;
        }
        continue;
      }
      runStart ??= ordinal;
    }
    if (runStart !== null) {
      kept.push({ fromOrdinal: runStart, toOrdinal: gap.toOrdinal });
    }
  }
  return kept;
}

export function transcriptHydrationGaps(
  window: TranscriptWindow,
  range: OrdinalRange,
): readonly OrdinalRange[] {
  const gaps = availableHydrationGaps(window, range, takesNoPlace);
  // Explicit runs name the rows of opened conversations. A continuous
  // viewport or speculative page must never fill the closed lines between.
  if (window.outsideView === undefined || range.runs !== undefined) return gaps;
  return gapsAround(gaps, (at) => indexedActivity(window.skeleton[at]));
}

// A staged owner is not yet drawn. That does not make another range
// useful: a linked peer can hold up a complete target, and a steer carries
// every message but no decorating events (rowRecordIds). readTurn owns
// the outstanding work in both cases. Recompute from the current tags so a
// new missing message, a reconnect or eviction immediately allows a read.
function availableHydrationGaps(
  window: TranscriptWindow,
  range: OrdinalRange,
  skips: RowSkip,
): readonly OrdinalRange[] {
  const gaps = missingBodyGaps(window, range, skips);
  const turns = window.turns;
  if (!gaps.length || !turns?.frozen.size) return gaps;
  const staged = new Set<number>();
  for (const id of turns.frozen) {
    const target = turns.targets?.get(id);
    if (!target || target.manifest.state !== "present") continue;
    const missing = target.missing;
    if (missing.some((ref) => ref.kind === "message")) continue;
    markStagedRows(window, target, staged);
  }
  return staged.size ? gapsAround(gaps, (at) => staged.has(at)) : gaps;
}

function markStagedRows(
  window: TranscriptWindow,
  target: TurnTarget,
  staged: Set<number>,
) {
  const placement = target.manifest.placement;
  for (const row of placement.rows) {
    if (row.hidden || row.ordinal === null) continue;
    const ordinal = indexedOrdinal(window, row.rowId) ?? row.ordinal;
    const entry = window.skeleton[ordinal];
    if (entry && entry.rowId !== row.rowId) continue;
    if (
      !entry &&
      (placement.epoch !== window.epoch ||
        placement.indexRevision < placementRevision(window))
    )
      continue;
    if (!target.missing.length || entry?.role === "user") staged.add(ordinal);
  }
}

/** Opening still needs the actual body even when only readTurn can bring it. */
export function missingOpeningBody(
  window: TranscriptWindow,
  ordinal: number,
): boolean {
  return (
    missingBodyGaps(
      window,
      { fromOrdinal: ordinal, toOrdinal: ordinal + 1 },
      takesNoPlace,
    ).length > 0
  );
}

function missingBodyGaps(
  window: TranscriptWindow,
  range: OrdinalRange,
  skips: RowSkip,
): readonly OrdinalRange[] {
  const gaps =
    range.runs === undefined
      ? allTranscriptHydrationGaps(window, range, skips)
      : range.runs.flatMap((run) =>
          allTranscriptHydrationGaps(window, run, skips),
        );
  if (
    window.unavailableRowIds.length === 0 &&
    window.unavailableRowOrdinals.length === 0
  ) {
    return gaps;
  }
  const unavailable = new Set(window.unavailableRowIds);
  const unavailableOrdinals = new Set(window.unavailableRowOrdinals);
  return gapsAround(gaps, (ordinal) => {
    const rowId = window.skeleton[ordinal]?.rowId;
    return (
      unavailableOrdinals.has(ordinal) ||
      (rowId !== undefined && unavailable.has(rowId))
    );
  });
}

/**
 * How many rows no client-side scan can see.
 *
 * Find projects the records the window has HYDRATED, so on the windowed line
 * every count it reports is a count over a subset. A subset that presents
 * itself as a total is the failure this exists to make visible - the caller
 * turns it into the find bar's coverage caveat.
 *
 * Reuses {@link transcriptHydrationGaps} over the whole ordinal space rather
 * than summing span extents. Both would be correct today, and only one of them
 * stays correct if the definition of "covered" ever changes; this module has
 * already paid for a second implementation of a shared rule once.
 *
 * Zero on the legacy line, where the window is an inert empty value whose
 * `rowCount` is 0 and where the full transcript is materialized anyway.
 */
export function unhydratedRowCount(window: TranscriptWindow): number {
  const gaps = allTranscriptHydrationGaps(
    window,
    { fromOrdinal: 0, toOrdinal: window.rowCount },
    takesNoPlace,
  );
  return gaps.reduce(
    (total, gap) =>
      total +
      (window.focused === null
        ? gap.toOrdinal - gap.fromOrdinal
        : rowsTakingPlace(window, gap)),
    0,
  );
}

/**
 * What to fetch next, or `null` when the window is already sufficient.
 *
 * Three obligations, in priority order:
 *
 * 1. **The tail, when the LAST ROW is not hydrated.** A snapshot whose
 *    `rowCount` is positive and whose tail seated nothing means the host's tail
 *    budget could not fit even one row. The client must ask immediately and
 *    render a placeholder meanwhile - the alternative is a chat that has rows
 *    in it and displays as empty, with nothing on screen to suggest a retry.
 *
 *    Gated on {@link isTailHydrated} rather than on any gap inside the tail
 *    WINDOW, and the difference is not cosmetic: a chat whose inline tail
 *    covers its last five rows has no missing tail, and treating the fifteen
 *    rows above it as an outstanding obligation would prefetch scrollback the
 *    reader may never reach on every single snapshot. Once the tail is in,
 *    hydration is the viewport's business.
 * 2. **`required`** - rows something OTHER than the viewport is blocked on.
 *    Today that is exactly one thing: a row carrying a pending interview's
 *    question, which no scroll will ever bring into view because the card
 *    renders in the composer. A chat blocked on a question nobody can see is
 *    stuck, so this outranks scrollback the reader may never reach; it sits
 *    below the tail only because the tail is where the answer usually already
 *    is, and asking for it is the cheaper way to get there.
 * 3. **The visible span**, whichever part of it is not hydrated.
 *
 * An invalidated window returns `null`: no range can repair a void index, and
 * issuing one against a coordinate space the client has left would seat bodies
 * under the wrong rows. The caller owes a `resnapshot` instead, which is a
 * different frame and a different decision.
 *
 * @param required Ordinals that must be hydrated regardless of the viewport.
 * An ordinal outside the transcript selects itself out - see
 * {@link firstRequiredGap} - so a judgement carried across a `rowCount` change
 * cannot plan a request the host would answer with nothing.
 */
export function planTranscriptHydration(
  window: TranscriptWindow,
  visible: OrdinalRange | null,
  required: readonly number[],
): OrdinalRange | null {
  if (window.invalidated) return null;
  if (window.turns && visible) {
    const gap = transcriptHydrationGaps(window, visible).at(0);
    if (gap) return gap;
  }
  const tailEnd = transcriptTailEnd(window);
  // Until the index can identify folded rows, only a jump, a question
  // or another explicit hold can ask for a body.
  if (
    tailEnd === 0 ||
    (window.outsideView !== undefined && !window.skeletonComplete)
  )
    return firstRequiredGap(window, required);
  const tail = tailReadRange(window, visible, tailEnd);
  if (tail !== null) return tail;
  const requiredGap = firstRequiredGap(window, required);
  if (requiredGap !== null) return requiredGap;
  if (visible === null) return null;
  // The full index can serve Detailed after opening in Focused. Its
  // visible rows then ask for bodies that Focused left under a line.
  const shared = window.focused === null && window.outsideView === "focused";
  return (
    firstUnresolvedSetupRange(window, visible) ??
    (shared
      ? availableHydrationGaps(window, visible, takesNoPlace)
      : transcriptHydrationGaps(window, visible)
    ).at(0) ??
    null
  );
}

function tailReadRange(
  window: TranscriptWindow,
  visible: OrdinalRange | null,
  tailEnd: number,
): OrdinalRange | null {
  const pendingTail = firstUnresolvedSetupRange(window, {
    fromOrdinal: tailEnd - 1,
    toOrdinal: tailEnd,
  });
  if (pendingTail !== null) return pendingTail;
  // A retained conversation can be far from the tail. On a folded
  // index the tail gate already excludes every body the line can draw.
  if (
    (!visible?.runs || window.outsideView !== undefined) &&
    !isTailHydrated(window)
  ) {
    return missingTailRange(window, tailEnd, "view");
  }
  return null;
}

/** A pending send needs the same tail page even when the index can draw it. */
export function planTailRecordRead(
  window: TranscriptWindow,
): OrdinalRange | null {
  const end = transcriptTailEnd(window);
  if (window.invalidated || lastRowSeated(window, end)) return null;
  return missingTailRange(window, end, "records");
}

function missingTailRange(
  window: TranscriptWindow,
  tailEnd: number,
  purpose: "records" | "view",
): OrdinalRange | null {
  const range = {
    fromOrdinal:
      window.focused === null
        ? Math.max(0, tailEnd - EAGER_TAIL_ROW_COUNT)
        : historyPageStart(
            window,
            tailEnd,
            EAGER_TAIL_ROW_COUNT,
            TRANSCRIPT_RANGE_MAX_BYTES,
          ),
    toOrdinal: tailEnd,
  };
  const gaps =
    purpose === "records"
      ? availableHydrationGaps(window, range, takesNoPlace)
      : transcriptHydrationGaps(window, range);
  // An incomplete final row is excluded from the gaps until the index
  // changes. Fetching earlier gaps cannot end that wait and can loop if
  // the budget keeps evicting them. Only fetch those on actual demand.
  const last = gaps.at(-1);
  return last?.toOrdinal === tailEnd ? last : null;
}

/** Ask for one card so a repeated mixed serve cannot keep its membership ambiguous. */
function firstUnresolvedSetupRange(
  window: TranscriptWindow,
  range: OrdinalRange,
): OrdinalRange | null {
  if (!window.skeletonComplete) return null;
  const unavailable =
    window.unavailableRowOrdinals.length === 0
      ? null
      : new Set(window.unavailableRowOrdinals);
  for (const span of window.spans) {
    if (span.pendingSetupServesByOrdinal === undefined) continue;
    const end = Math.min(spanEnd(span), range.toOrdinal);
    for (
      let ordinal = Math.max(span.fromOrdinal, range.fromOrdinal);
      ordinal < end;
      ordinal += 1
    ) {
      if (!overlapsDemand(range, ordinal, ordinal + 1)) continue;
      const id = span.rowIds[ordinal - span.fromOrdinal];
      if (
        id.startsWith("setup-card:") &&
        span.pendingSetupServesByOrdinal.has(ordinal) &&
        !unavailable?.has(ordinal) &&
        !isRowLeftOut(window, ordinal)
      ) {
        return { fromOrdinal: ordinal, toOrdinal: ordinal + 1 };
      }
    }
  }
  return null;
}

/** A fenced body still draws, but the host may owe no further index frame. */
export function planPassiveFollowBodyRefresh(
  window: TranscriptWindow,
  covered: OrdinalRange,
): OrdinalRange | null {
  if (
    window.invalidated ||
    !window.skeletonComplete ||
    covered.fromOrdinal >= covered.toOrdinal
  )
    return null;
  if (window.untrackedRetainedSiblingRows.size > 0) {
    // A body read cannot confirm evidence that did not fit in the ledger.
    for (
      let at = covered.fromOrdinal;
      at < Math.min(covered.toOrdinal, window.rowCount);
      at += 1
    ) {
      const rowId = window.skeleton[at]?.rowId;
      if (rowId !== undefined && window.untrackedRetainedSiblingRows.has(rowId))
        return null;
    }
  }
  const ordinal = covered.fromOrdinal;
  const withheld = window.unavailableRowProofWithheld.get(ordinal);
  // A reader can explicitly challenge withheld absence evidence without
  // reopening ordinary hydration or fetching the rest of its suffix first.
  if (
    withheld !== undefined &&
    ordinal < window.rowCount &&
    window.skeleton[ordinal]?.rowId === withheld
  )
    return { fromOrdinal: ordinal, toOrdinal: ordinal + 1 };
  return (
    firstRequiredGap(window, [ordinal]) ??
    firstUnresolvedSetupRange(window, covered) ??
    firstFencedFollowRange(window, covered)
  );
}

function firstFencedFollowRange(
  window: TranscriptWindow,
  covered: OrdinalRange,
): OrdinalRange | null {
  if (window.passiveFollowBodyFences.size === 0) return null;
  const tail = transcriptTailEnd(window) - 1;
  const needsServe = (ordinal: number): boolean => {
    const rowId = window.passiveFollowBodyFences.get(ordinal);
    return (
      rowId !== undefined &&
      !takesNoPlace(window, ordinal) &&
      window.skeleton[ordinal]?.rowId === rowId &&
      !window.unavailableRowOrdinals.includes(ordinal)
    );
  };
  if (covered.toOrdinal > tail && needsServe(tail)) {
    const floor = Math.max(
      0,
      tail - EAGER_TAIL_ROW_COUNT + 1,
      covered.fromOrdinal,
    );
    let fromOrdinal = tail;
    while (fromOrdinal > floor && needsServe(fromOrdinal - 1)) fromOrdinal -= 1;
    return { fromOrdinal, toOrdinal: tail + 1 };
  }
  let start = Number.POSITIVE_INFINITY;
  for (const ordinal of window.passiveFollowBodyFences.keys()) {
    if (
      ordinal >= covered.fromOrdinal &&
      ordinal < covered.toOrdinal &&
      needsServe(ordinal)
    )
      start = Math.min(start, ordinal);
  }
  if (!Number.isFinite(start)) return null;
  const limit = Math.min(covered.toOrdinal, start + EAGER_TAIL_ROW_COUNT);
  let end = start + 1;
  while (end < limit && needsServe(end)) end += 1;
  return { fromOrdinal: start, toOrdinal: end };
}

/**
 * The lowest required ordinal this window does not hold, as a ONE-ROW range.
 *
 * One row rather than the gap around it because the caller wants that row and
 * nothing else: the host serves the first requested row whatever it costs
 * (`read-range.ts`), so a single-row ask always succeeds, while widening it to
 * the enclosing gap could spend the whole frame budget on scrollback nobody
 * asked for and still stop short of the row that matters.
 *
 * Lowest first so a chat blocked on several questions works through them in
 * transcript order, which is the order the notice lists them in.
 *
 * An ordinal outside the transcript needs no guard of its own, and deliberately
 * does not have one. {@link transcriptHydrationGaps} clamps to `[0, rowCount)`
 * and answers an empty range with no gap, so a row that does not exist reports
 * itself hydrated and is skipped by the same line that skips a row the window
 * already holds. A second bound here would be a restatement of that clamp -
 * correct today, and one more place to disagree with it later.
 *
 * A row that takes no place in the Focused view is planned all the same: a jump
 * to it lands once its body is there.
 */
function firstRequiredGap(
  window: TranscriptWindow,
  required: readonly number[],
): OrdinalRange | null {
  let lowest: number | null = null;
  for (const ordinal of required) {
    if (lowest !== null && ordinal >= lowest) continue;
    const range = { fromOrdinal: ordinal, toOrdinal: ordinal + 1 };
    if (availableHydrationGaps(window, range, isRowLeftOut).length === 0)
      continue;
    lowest = ordinal;
  }
  return lowest === null
    ? null
    : { fromOrdinal: lowest, toOrdinal: lowest + 1 };
}

/**
 * The spans no budget may drop: those that reach the end of the transcript,
 * and the one with the last row that takes a place. Rows that take none can
 * follow that row, and the planner asks for it wherever the reader is
 * ({@link tailReadRange}), so dropping it would fetch it again at once.
 */
function tailSpans(window: TranscriptWindow): (span: HydratedSpan) => boolean {
  const { rowCount } = window;
  const tailEnd = transcriptTailEnd(window);
  return (span) => {
    const end = spanEnd(span);
    return (
      (rowCount > 0 && end >= rowCount) ||
      (span.fromOrdinal < tailEnd && end >= tailEnd)
    );
  };
}

/**
 * Evict the coldest spans until the window fits its byte budget.
 *
 * The tail is never evicted, however cold it looks. It is where a live turn
 * happens and where every snapshot re-seats content, so evicting it would
 * trade a bounded cache for an unbounded re-fetch loop - and it is the one
 * span whose absence is visible immediately.
 *
 * That exemption is only safe because a span is BOUNDED: it protects the span
 * that reaches the end, so how much it protects is decided by how large that
 * span is allowed to grow. `SPAN_MERGE_MAX_BYTES` is what keeps it a tail
 * rather than the whole transcript - without the cap, reading a long chat
 * upward from the tail coalesces every visited row into the tail span and
 * this function is left with nothing it may drop.
 *
 * Spans overlapping `visible` are never evicted either, and the budget is
 * SOFT against them - the loop stops when only protected spans remain, even
 * over budget. That is not generosity; it is the same re-fetch-loop argument
 * as the tail. The host's range read always serves the first requested row
 * whatever it costs (see `read-range.ts`), so a single visible row larger
 * than the whole budget is a legal response - evicted here as "over budget",
 * its gap is still on screen, the planner re-requests it, and the client
 * hydrates/evicts/re-fetches that row forever while it never renders once.
 * Protecting what the reader is looking at bounds the overage by one
 * viewport's spans and ends when they scroll away.
 *
 * `required` is protected for the SAME reason and would otherwise reintroduce
 * that loop in its purest form. Those rows are re-planned unconditionally -
 * they are not gated on a viewport that could scroll away - so a required span
 * evicted as coldest is re-requested on the next plan, evicted again, and the
 * client fetches one row forever. It ends the way the viewport's does: when the
 * question settles and the ordinal stops being required.
 */
export function evictTranscriptWindowToBudget(
  input: TranscriptWindow,
  maxBytes: number,
  visible: OrdinalRange | null,
  required: readonly number[],
): TranscriptWindow {
  return evictTranscriptWindowWithRecordOverhead(input, maxBytes, {
    visible,
    required,
    recordOverheadBytes: 0,
    includeStaleBytes: false,
  });
}

/** The process budget uses the same span policy with each retained record's heap cost. */
export function evictTranscriptWindowToEstimatedBudget(
  input: TranscriptWindow,
  maxBytes: number,
  options: {
    readonly visible: OrdinalRange | null;
    readonly required: readonly number[];
    readonly recordOverheadBytes: number;
  },
): TranscriptWindow {
  return evictTranscriptWindowWithRecordOverhead(input, maxBytes, {
    ...options,
    includeStaleBytes: true,
  });
}

function evictTranscriptWindowWithRecordOverhead(
  input: TranscriptWindow,
  maxBytes: number,
  options: {
    readonly visible: OrdinalRange | null;
    readonly required: readonly number[];
    readonly recordOverheadBytes: number;
    readonly includeStaleBytes: boolean;
  },
): TranscriptWindow {
  if (input.turns) return evictTurns(input, maxBytes, options);
  return evictSpans(input, maxBytes, options);
}

function evictSpans(
  input: TranscriptWindow,
  maxBytes: number,
  options: Parameters<typeof evictTranscriptWindowWithRecordOverhead>[2],
): TranscriptWindow {
  const { visible, required, recordOverheadBytes, includeStaleBytes } = options;
  // The one place the byte figure is READ, and therefore the one place it has
  // to be true. Settling FIRST rather than after the early return is the whole
  // point: a window carrying a turn's worth of deferred growth would otherwise
  // read as under budget and evict nothing.
  const window = settleWindowBytes(input);
  let bytes =
    window.hydratedBytes +
    (includeStaleBytes ? staleTierBytes(window) : 0) +
    recordOverheadBytes *
      (window.records.messages.size +
        window.records.events.size +
        window.liveMessages.length +
        window.liveEvents.length);
  if (bytes <= maxBytes) {
    return window.evictionTerminal === "none"
      ? window
      : { ...window, evictionTerminal: "none" };
  }
  const screen = displayedIds(window);
  const holdsTail = tailSpans(window);
  const isProtected = (span: HydratedSpan): boolean => {
    // A fresh answer can move a reply before the next viewport report.
    // Keep its charged span until the newly drawn screen takes over.
    if (screen && span.rowIds.some((id) => screen.has(id))) return true;
    if (holdsTail(span)) return true;
    if (
      required.some(
        (ordinal) => span.fromOrdinal <= ordinal && spanEnd(span) > ordinal,
      )
    ) {
      return true;
    }
    return (
      visible !== null &&
      overlapsDemand(visible, span.fromOrdinal, spanEnd(span))
    );
  };
  // Coldest first, by the derived record-grain warmth - the eviction unit
  // stays the span, so the machinery's shape is unchanged; only where the
  // stamp COMES FROM moved (max over the records the span draws).
  const warmth = new Map(
    window.spans.map((span) => [span, spanTouchStamp(window, span)]),
  );
  const candidates = window.spans
    .filter((span) => !isProtected(span))
    .sort((left, right) => (warmth.get(left) ?? 0) - (warmth.get(right) ?? 0));
  // Reference counts over the SURVIVING fresh tier, maintained as spans drop:
  // savings are set-valued, not additive - a record two candidates share is
  // freed by neither alone - so each candidate's saving is its MARGINAL one
  // at this iteration, records no other surviving fresh span references plus
  // its structural bytes. A stale sharer neither joins nor blocks anything:
  // eviction demotes those bytes to stale-exclusive, and the fresh term
  // genuinely drops - which is what lets a post-rebase window (whose carry
  // holds every fresh span's records) make progress at all.
  const { messageRefs, eventRefs } = freshRecordRefCounts(window.spans);
  const staleRefs = referencedRecordIds([window.staleSpans]);
  const marginalSaving = (span: HydratedSpan): number => {
    let saving = span.contextBytes;
    for (const id of span.messageIds) {
      if (messageRefs.get(id) !== 1) continue;
      const entry = window.records.messages.get(id);
      if (entry === undefined) continue;
      const heldByStale = staleRefs.messageIds.has(id);
      if (!includeStaleBytes || !heldByStale) saving += entry.bytes;
      if (!heldByStale) saving += recordOverheadBytes;
    }
    for (const id of span.eventIds) {
      if (eventRefs.get(id) !== 1) continue;
      const entry = window.records.events.get(id);
      if (entry === undefined) continue;
      const heldByStale = staleRefs.eventIds.has(id);
      if (!includeStaleBytes || !heldByStale) saving += entry.bytes;
      if (!heldByStale) saving += recordOverheadBytes;
    }
    return saving;
  };
  const dropped = new Set<HydratedSpan>();
  const evictSpan = (span: HydratedSpan): void => {
    dropped.add(span);
    for (const id of span.messageIds) {
      messageRefs.set(id, (messageRefs.get(id) ?? 1) - 1);
    }
    for (const id of span.eventIds) {
      eventRefs.set(id, (eventRefs.get(id) ?? 1) - 1);
    }
  };
  // A zero-marginal candidate's records are all shared, so the correct unit is
  // its ALIAS CLOSURE: the transitive connected component of the fresh
  // span<->record sharing graph - a chain across two adjacent turns would
  // otherwise read as unbreakable when evicting the whole chain frees it.
  const aliasClosure = (seed: HydratedSpan): ReadonlySet<HydratedSpan> => {
    const members = new Set<HydratedSpan>([seed]);
    const queue: HydratedSpan[] = [seed];
    while (queue.length > 0) {
      const member = queue.pop();
      if (member === undefined) break;
      const ids = new Set<string>([...member.messageIds, ...member.eventIds]);
      for (const other of window.spans) {
        if (members.has(other) || dropped.has(other)) continue;
        if (spanSharesRecord(other, ids)) {
          members.add(other);
          queue.push(other);
        }
      }
    }
    return members;
  };
  let sawUnbreakableGroup = false;
  let madeProgress = false;
  do {
    sawUnbreakableGroup = false;
    madeProgress = false;
    for (const span of candidates) {
      if (bytes <= maxBytes) break;
      if (dropped.has(span)) continue;
      const saving = marginalSaving(span);
      if (saving > 0) {
        evictSpan(span);
        bytes -= saving;
        madeProgress = true;
        continue;
      }
      const closure = aliasClosure(span);
      if ([...closure].some((member) => isProtected(member))) {
        // Genuinely unevictable while its closure still reaches a protected
        // span. If a warmer bridge span drops later in this pass, the outer
        // loop revisits this span so it is not stranded behind a broken bridge.
        sawUnbreakableGroup = true;
        continue;
      }
      // Every member unprotected: evict the closure as one unit and charge the
      // union saving.
      const saved = evictClosureUnit(closure, window.records, evictSpan, {
        recordOverheadBytes,
        staleRefs,
        includeStaleBytes,
      });
      if (saved > 0) {
        bytes -= saved;
        madeProgress = true;
      }
    }
  } while (madeProgress && bytes > maxBytes);
  let evictionTerminal: TranscriptWindow["evictionTerminal"] = "none";
  if (bytes > maxBytes) {
    evictionTerminal = sawUnbreakableGroup
      ? "alias-group-unbreakable"
      : "over-budget-accepted";
  }
  if (dropped.size === 0) {
    return window.evictionTerminal === evictionTerminal
      ? window
      : { ...window, evictionTerminal };
  }
  const spans = window.spans.filter((span) => !dropped.has(span));
  return pruneUnreferencedRecords({
    ...window,
    spans,
    // Recomputed from the ledger rather than trusted from the loop's running
    // figure - the loop's arithmetic is control flow, the derivation is truth.
    hydratedBytes: chargedWindowBytes(
      window.records,
      spans,
      window.liveMessages,
      window.liveEvents,
    ),
    evictionTerminal,
  });
}

/**
 * Reference counts of every record over the fresh tier - the starting state
 * {@link evictTranscriptWindowToBudget} decrements as spans drop, which is
 * what makes each candidate's saving MARGINAL at its own iteration.
 */
function freshRecordRefCounts(spans: readonly HydratedSpan[]): {
  readonly messageRefs: Map<string, number>;
  readonly eventRefs: Map<string, number>;
} {
  const messageRefs = new Map<string, number>();
  const eventRefs = new Map<string, number>();
  for (const span of spans) {
    for (const id of span.messageIds) {
      messageRefs.set(id, (messageRefs.get(id) ?? 0) + 1);
    }
    for (const id of span.eventIds) {
      eventRefs.set(id, (eventRefs.get(id) ?? 0) + 1);
    }
  }
  return { messageRefs, eventRefs };
}

/**
 * Evict every member of an alias closure and return the union saving: each
 * member's structural bytes plus each of the closure's records charged ONCE -
 * all of their fresh references live inside the closure, by the definition of
 * a connected component.
 */
function evictClosureUnit(
  closure: ReadonlySet<HydratedSpan>,
  records: RecordLedger,
  evictSpan: (span: HydratedSpan) => void,
  options: {
    readonly recordOverheadBytes: number;
    readonly includeStaleBytes: boolean;
    readonly staleRefs: {
      readonly messageIds: ReadonlySet<string>;
      readonly eventIds: ReadonlySet<string>;
    };
  },
): number {
  const { recordOverheadBytes, staleRefs, includeStaleBytes } = options;
  let unionSaving = 0;
  const freedMessages = new Set<string>();
  const freedEvents = new Set<string>();
  for (const member of closure) {
    unionSaving += member.contextBytes;
    for (const id of member.messageIds) freedMessages.add(id);
    for (const id of member.eventIds) freedEvents.add(id);
  }
  for (const id of freedMessages) {
    const entry = records.messages.get(id);
    if (entry === undefined) continue;
    const heldByStale = staleRefs.messageIds.has(id);
    if (!includeStaleBytes || !heldByStale) unionSaving += entry.bytes;
    if (!heldByStale) unionSaving += recordOverheadBytes;
  }
  for (const id of freedEvents) {
    const entry = records.events.get(id);
    if (entry === undefined) continue;
    const heldByStale = staleRefs.eventIds.has(id);
    if (!includeStaleBytes || !heldByStale) unionSaving += entry.bytes;
    if (!heldByStale) unionSaving += recordOverheadBytes;
  }
  if (unionSaving > 0) {
    for (const member of closure) evictSpan(member);
  }
  return unionSaving;
}

/**
 * What a post-eviction window still holds that CANNOT be dropped, by kind.
 *
 * The classification mirrors `evictTranscriptWindowToBudget`'s own
 * `isProtected`, predicate for predicate and in the same order, so a span is
 * reported under the reason that actually saved it. Live records are `"tail"`:
 * they own no ordinal, so no range hydration can bring them back.
 *
 * Each kind's figure is derived from the LEDGER, not summed from a per-span
 * field - there is no longer such a field, and the derivation is also what
 * makes each kind internally deduplicated, matching how
 * {@link TranscriptWindow.hydratedBytes} itself is defined. Records aliased
 * ACROSS two kinds are counted in both; this is a report for the accountant's
 * `"over-protected"` reasoning rather than a budget decision, and a kind that
 * silently absorbed its neighbour's share would be the more misleading of the
 * two errors.
 */
export function transcriptWindowProtectedBytes(
  window: TranscriptWindow,
  visible: OrdinalRange | null,
  required: readonly number[],
): readonly ProtectedBytes[] {
  return transcriptWindowProtectedBytesWithRecordOverhead(
    window,
    visible,
    required,
    0,
  );
}

export function transcriptWindowProtectedEstimatedBytes(
  window: TranscriptWindow,
  visible: OrdinalRange | null,
  required: readonly number[],
  recordOverheadBytes: number,
): readonly ProtectedBytes[] {
  return transcriptWindowProtectedBytesWithRecordOverhead(
    window,
    visible,
    required,
    recordOverheadBytes,
  );
}

function transcriptWindowProtectedBytesWithRecordOverhead(
  window: TranscriptWindow,
  visible: OrdinalRange | null,
  required: readonly number[],
  recordOverheadBytes: number,
): readonly ProtectedBytes[] {
  const screen = displayedIds(window);
  const holdsTail = tailSpans(window);
  const byKind = new Map<ProtectedRegionKind, HydratedSpan[]>();
  const classify = (span: HydratedSpan): ProtectedRegionKind | null => {
    if (holdsTail(span)) return "tail";
    if (
      required.some(
        (ordinal) => span.fromOrdinal <= ordinal && spanEnd(span) > ordinal,
      )
    ) {
      return "required";
    }
    if (
      visible !== null &&
      overlapsDemand(visible, span.fromOrdinal, spanEnd(span))
    ) {
      return "visible";
    }
    if (screen && span.rowIds.some((id) => screen.has(id))) return "visible";
    return null;
  };
  for (const span of window.spans) {
    const kind = classify(span);
    if (kind === null) continue;
    const group = byKind.get(kind);
    if (group === undefined) byKind.set(kind, [span]);
    else group.push(span);
  }
  const reported: ProtectedBytes[] = [];
  for (const [kind, spans] of byKind) {
    const ids = referencedRecordIds([spans]);
    const bytes =
      freshTierBytes(window.records, spans) +
      recordOverheadBytes * (ids.messageIds.size + ids.eventIds.size);
    if (bytes > 0) reported.push({ kind, bytes });
  }
  const liveBytes =
    recordsByteLength(window.liveMessages, window.liveEvents) +
    recordOverheadBytes *
      (window.liveMessages.length + window.liveEvents.length);
  if (liveBytes > 0) {
    const tail = reported.find((entry) => entry.kind === "tail");
    if (tail === undefined) reported.push({ kind: "tail", bytes: liveBytes });
    else {
      reported[reported.indexOf(tail)] = {
        kind: "tail",
        bytes: tail.bytes + liveBytes,
      };
    }
  }
  return reported;
}
